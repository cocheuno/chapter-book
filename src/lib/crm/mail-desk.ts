import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { getSql, withTransaction } from "@/lib/db";
import { authMiddleware } from "@/lib/auth/middleware";
import { mailAddress, mailTemplateLabel, staleMailReason } from "@/lib/mail/mail-rules";
import { drainOutbox, mailSwitchNow } from "@/lib/mail/outbox";
import { recordAudit } from "./audit";
import { nid } from "./ids";
import { assertEditor, loadMember } from "./member";

type Sql = Awaited<ReturnType<typeof getSql>>;

const idList = z.object({ ids: z.array(z.string().min(1).max(64)).min(1).max(200) }).parse;

const NOT_ON = "Email is not switched on here, so nothing was sent.";

async function editor(userId: string) {
  const member = await loadMember(userId);
  assertEditor(member.role);
  return member;
}

type OutboxRow = {
  id: string;
  status: string;
  template_key: string | null;
  to_address: string;
  subject: string;
  last_error: string | null;
  created_at: string;
  registration_id: string | null;
  registration_status: string | null;
  registered_at: string | null;
  hold_hours: number | string | null;
  event_id: string | null;
  event_title: string | null;
  event_ends_at: string | null;
  unsure: boolean;
};

/** Everything that has not gone out, or came back. `ids` null reads them all. */
async function openMail(sql: Sql, chapterId: string, ids: string[] | null): Promise<OutboxRow[]> {
  return sql<OutboxRow>`
    select m.id, m.status, m.template_key, m.to_address, m.subject, m.last_error, m.created_at,
      m.send_key is not null as unsure,
      m.registration_id, r.status as registration_status, r.created_at as registered_at, rp.hold_hours,
      e.id as event_id, e.title as event_title, coalesce(e.ends_at, e.starts_at) as event_ends_at
    from mail_outbox m
    left join registrations r on r.id = m.registration_id and r.chapter_id = m.chapter_id
    left join events e on e.id = r.event_id and e.chapter_id = m.chapter_id
    left join registration_pages rp on rp.event_id = e.id and rp.chapter_id = m.chapter_id
    where m.chapter_id = ${chapterId}
      and m.stream = 'transactional'
      and m.status in ('held', 'queued', 'sending', 'failed', 'bounced')
      and (${ids}::text[] is null or m.id = any(${ids}::text[]))
    order by m.created_at, m.id
    limit 500
  `;
}

function staleReason(row: OutboxRow): string | null {
  return staleMailReason(
    {
      templateKey: row.template_key,
      registrationId: row.registration_id,
      registrationStatus: row.registration_status,
      registeredAt: row.registered_at,
      holdHours: row.hold_hours == null ? null : Number(row.hold_hours),
      eventEndsAt: row.event_ends_at,
    },
    new Date(),
  );
}

/** A viewer sees whether mail is on. Addresses and errors are for editors. */
export const getMailDesk = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const member = await loadMember(context.userId);
    const mail = mailSwitchNow();
    const state = mail.on ? ("on" as const) : mail.reason;
    const missing = mail.on ? [] : mail.missing;
    const fromReady = mailAddress(member.fromAddress) !== null;
    if (member.role === "viewer") return { canEdit: false, state, missing, fromReady, sent: 0, messages: [] };
    const sql = await getSql();
    const counts = await sql<{ n: number }>`
      select count(*)::int as n from mail_outbox
      where chapter_id = ${member.chapterId} and status = 'sent'
    `;
    const rows = await openMail(sql, member.chapterId, null);
    return {
      canEdit: true,
      state,
      missing,
      fromReady,
      sent: Number(counts[0]?.n ?? 0),
      messages: rows.map((row) => ({
        id: row.id,
        status: row.status,
        kind: mailTemplateLabel(row.template_key),
        to: row.to_address,
        subject: row.subject,
        error: row.last_error,
        createdAt: new Date(row.created_at).toISOString(),
        eventId: row.event_id,
        eventTitle: row.event_title,
        stale: staleReason(row),
        unsure: row.unsure,
      })),
    };
  });

/** Moves chosen held messages to the queue. A message that is no longer true stays held. */
export const releaseHeldMail = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(idList)
  .handler(async ({ context, data }) => {
    const member = await editor(context.userId);
    if (!mailSwitchNow().on) throw new Error(NOT_ON);
    return withTransaction(async (tx) => {
      const rows = await openMail(tx, member.chapterId, data.ids);
      const current = rows.filter((row) => row.status === "held" && !staleReason(row)).map((row) => row.id);
      const released = await tx<{ id: string }>`
        update mail_outbox set status = 'queued', send_after = null
        where chapter_id = ${member.chapterId} and status = 'held' and id = any(${current}::text[])
        returning id
      `;
      if (released.length) {
        await recordAudit(tx, {
          chapterId: member.chapterId,
          actor: member.userId,
          action: "mail_released",
          entity: "mail",
          entityId: null,
          detail: { count: released.length },
        });
      }
      return { released: released.length, kept: data.ids.length - released.length };
    });
  });

/** Marks chosen messages as not to be sent. The rows stay. */
export const discardMail = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(idList)
  .handler(async ({ context, data }) => {
    const member = await editor(context.userId);
    return withTransaction(async (tx) => {
      const discarded = await tx<{ id: string }>`
        update mail_outbox set status = 'cancelled', send_after = null
        where chapter_id = ${member.chapterId} and id = any(${data.ids}::text[])
          and status in ('held', 'queued', 'failed')
        returning id
      `;
      if (discarded.length) {
        await recordAudit(tx, {
          chapterId: member.chapterId,
          actor: member.userId,
          action: "mail_discarded",
          entity: "mail",
          entityId: null,
          detail: { count: discarded.length },
        });
      }
      return { discarded: discarded.length };
    });
  });

/** Puts one failed or bounced message back in the queue, with a fresh set of attempts. */
export const retryMail = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((id: string) => z.string().min(1).max(64).parse(id))
  .handler(async ({ context, data: id }) => {
    const member = await editor(context.userId);
    if (!mailSwitchNow().on) throw new Error(NOT_ON);
    return withTransaction(async (tx) => {
      const rows = await openMail(tx, member.chapterId, [id]);
      const row = rows[0];
      if (!row || (row.status !== "failed" && row.status !== "bounced")) {
        throw new Error("That message is not waiting for another try.");
      }
      const stale = staleReason(row);
      if (stale) throw new Error(`Not sent. ${stale}`);
      const saved = await tx<{ id: string }>`
        update mail_outbox set status = 'queued', attempts = 0, send_after = null, last_error = null,
          send_key = null, send_key_at = null
        where id = ${id} and chapter_id = ${member.chapterId} and status in ('failed', 'bounced')
        returning id
      `;
      if (!saved[0]) throw new Error("That message is not waiting for another try.");
      await recordAudit(tx, {
        chapterId: member.chapterId,
        actor: member.userId,
        action: "mail_retried",
        entity: "mail",
        entityId: id,
        detail: {},
      });
      return { ok: true as const };
    });
  });

/**
 * Sends waiting mail for a few seconds and says how much is left, so the page
 * can call again. `start` clears the waits left by earlier failures.
 */
export const sendWaitingMail = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ start: z.boolean() }).parse)
  .handler(async ({ context, data }) => {
    const member = await editor(context.userId);
    if (!mailSwitchNow().on) throw new Error(NOT_ON);
    const sql = await getSql();
    if (data.start) {
      await sql`
        update mail_outbox set send_after = null
        where chapter_id = ${member.chapterId} and status = 'queued' and stream = 'transactional'
      `;
    }
    const result = await drainOutbox({ limit: 25, budgetMs: 6000 });
    const left = await sql<{ n: number }>`
      select count(*)::int as n from mail_outbox
      where chapter_id = ${member.chapterId} and stream = 'transactional' and status = 'queued'
        and (send_after is null or send_after <= now())
    `;
    return { ...result, left: Number(left[0]?.n ?? 0) };
  });

/** Sends one message to the operator who asked, and says what the mail service answered. */
export const sendTestMail = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const member = await editor(context.userId);
    if (!mailSwitchNow().on) throw new Error(NOT_ON);
    const id = nid();
    await withTransaction(async (tx) => {
      const users = await tx<{ email: string | null }>`select email from "user" where id = ${member.userId}`;
      const to = mailAddress(users[0]?.email);
      if (!to) throw new Error("Your sign-in has no email address.");
      await tx`
        insert into mail_outbox (id, chapter_id, stream, template_key, to_address, subject, text_body, status)
        values (
          ${id}, ${member.chapterId}, ${"transactional"}, ${"operator_test"}, ${to},
          ${`Test message from ${member.chapterName}`},
          ${[
            "This is a test from the chapter's book.",
            "",
            "If you can read it, email is working. Reply to it to check that replies reach the right mailbox.",
          ].join("\n")},
          ${"queued"}
        )
      `;
      await recordAudit(tx, {
        chapterId: member.chapterId,
        actor: member.userId,
        action: "mail_test_sent",
        entity: "mail",
        entityId: null,
        detail: {},
      });
    });
    await drainOutbox({ limit: 1, budgetMs: 6000, first: [id], only: true });
    const sql = await getSql();
    const rows = await sql<{ status: string; to_address: string; last_error: string | null }>`
      select status, to_address, last_error from mail_outbox
      where id = ${id} and chapter_id = ${member.chapterId}
    `;
    const row = rows[0];
    if (row?.status !== "sent") {
      // A test is only useful now, so a failed one does not wait in the queue.
      await sql`
        update mail_outbox set status = 'cancelled', send_after = null
        where id = ${id} and chapter_id = ${member.chapterId} and status in ('queued', 'failed')
      `;
      throw new Error(`The test was not sent. ${row?.last_error ?? "Please try again."}`);
    }
    return { to: row.to_address };
  });
