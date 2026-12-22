import { recordAudit } from "@/lib/crm/audit";
import { getSql, withTransaction } from "@/lib/db";
import {
  MAY_BE_DELIVERED,
  fromHeader,
  mailAddress,
  mailSwitch,
  mightSendTwice,
  retryMinutes,
  staleMailReason,
  type MailSwitch,
} from "./mail-rules";
import { sendWithResend, type SendResult } from "./resend";
import type { MailEvent } from "./webhook-rules";

/** Server only. Reads the host's variables at call time. */
export function mailSwitchNow(): MailSwitch {
  return mailSwitch({
    VERCEL_ENV: process.env.VERCEL_ENV,
    MAIL_PROVIDER: process.env.MAIL_PROVIDER,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
  });
}

/** The status of a new outbox row: waiting to send, or held until mail is switched on. */
export function newMailStatus(): "queued" | "held" {
  return mailSwitchNow().on ? "queued" : "held";
}

type Claimed = {
  id: string;
  chapter_id: string;
  template_key: string | null;
  to_address: string;
  registration_id: string | null;
  subject: string;
  text_body: string;
  attempts: number;
  provider_message_id: string | null;
  send_key: string | null;
  send_key_at: Date | string | null;
};

type Context = {
  from_name: string | null;
  from_address: string | null;
  reply_to: string | null;
  registration_status: string | null;
  registered_at: Date | string | null;
  hold_hours: number | string | null;
  event_ends_at: Date | string | null;
};

export type DrainResult = { sent: number; failed: number; stopped: string | null };

/** Same message, same key, so a retry after a lost answer is not delivered twice. */
function idempotencyKey(id: string, payload: unknown): string {
  const hash = process
    .getBuiltinModule("node:crypto")
    .createHash("sha256")
    .update(JSON.stringify(payload))
    .digest("hex")
    .slice(0, 32);
  return `${id}-${hash}`;
}

/**
 * Sends waiting mail, one message at a time. Held mail is never touched.
 *
 * Each row is claimed in one statement, so two runs cannot take the same one.
 * `send_after` is the lease while a row is being sent: if the process dies,
 * the row can be claimed again ten minutes later.
 *
 * `send_key` is saved before each send and cleared when the service answers.
 * A row that still has one may have been delivered, so it is retried only while
 * the service would recognize the same key. After that an editor decides.
 */
export async function drainOutbox(input: {
  limit: number;
  budgetMs: number;
  /** Rows to send before any others. */
  first?: string[];
  /** Send only the rows in `first`. */
  only?: boolean;
}): Promise<DrainResult> {
  const result: DrainResult = { sent: 0, failed: 0, stopped: null };
  const mail = mailSwitchNow();
  if (!mail.on) return result;
  const sql = await getSql();
  const first = input.first ?? [];
  const only = input.only === true;
  const deadline = Date.now() + input.budgetMs;

  for (let count = 0; count < input.limit && Date.now() < deadline; count += 1) {
    const claimed = await sql<Claimed>`
      update mail_outbox set
        status = 'sending', attempts = attempts + 1, send_after = now() + interval '10 minutes'
      where id = (
        select id from mail_outbox
        where stream = 'transactional'
          and (
            (status = 'queued' and (send_after is null or send_after <= now()))
            or (status = 'sending' and send_after <= now())
          )
          and (${only}::boolean = false or id = any(${first}::text[]))
        order by (id = any(${first}::text[])) desc, created_at, id
        limit 1
        for update skip locked
      )
      returning id, chapter_id, template_key, to_address, registration_id, subject, text_body, attempts,
        provider_message_id, send_key, send_key_at
    `;
    const row = claimed[0];
    if (!row) break;

    const contexts = await sql<Context>`
      select c.from_name, c.from_address, c.reply_to, r.status as registration_status,
        r.created_at as registered_at, rp.hold_hours, coalesce(e.ends_at, e.starts_at) as event_ends_at
      from chapters c
      left join registrations r on r.id = ${row.registration_id} and r.chapter_id = c.id
      left join events e on e.id = r.event_id and e.chapter_id = c.id
      left join registration_pages rp on rp.event_id = e.id and rp.chapter_id = c.id
      where c.id = ${row.chapter_id}
    `;
    const context = contexts[0];
    const stale = staleMailReason(
      {
        templateKey: row.template_key,
        registrationId: row.registration_id,
        registrationStatus: context?.registration_status ?? null,
        registeredAt: context?.registered_at ?? null,
        holdHours: context?.hold_hours == null ? null : Number(context.hold_hours),
        eventEndsAt: context?.event_ends_at ?? null,
      },
      new Date(),
    );
    if (stale) {
      await sql`
        update mail_outbox set status = 'cancelled', send_after = null, last_error = ${`Not sent. ${stale}`}
        where id = ${row.id} and status = 'sending'
      `;
      continue;
    }

    const from = fromHeader(context?.from_name, context?.from_address);
    let outcome: SendResult;
    if (!from) {
      outcome = { kind: "setup", error: "The From address on the Chapter page is empty or not an address." };
    } else {
      const message = {
        from,
        to: row.to_address,
        replyTo: mailAddress(context?.reply_to),
        subject: row.subject.replace(/\s+/g, " ").trim(),
        text: row.text_body,
        outboxId: row.id,
      };
      // An earlier message id means an operator asked for a fresh send, which needs a new key.
      const key = idempotencyKey(row.id, [message, row.provider_message_id]);
      if (mightSendTwice({ key: row.send_key, at: row.send_key_at }, key, new Date())) {
        await sql`
          update mail_outbox set status = 'failed', send_after = null, last_error = ${MAY_BE_DELIVERED}
          where id = ${row.id} and status = 'sending'
        `;
        result.failed += 1;
        continue;
      }
      const ready = await sql<{ id: string }>`
        update mail_outbox set send_key = ${key}, send_key_at = coalesce(send_key_at, now())
        where id = ${row.id} and status = 'sending'
        returning id
      `;
      // Cancelled or forgotten since it was claimed.
      if (!ready[0]) continue;
      outcome = await sendWithResend(mail.apiKey, { ...message, idempotencyKey: key });
    }

    if (outcome.kind === "sent") {
      // Recorded even if the row was cancelled meanwhile, because the message did go out.
      await sql`
        update mail_outbox set
          status = 'sent', sent_at = now(), send_after = null, last_error = null, send_key = null, send_key_at = null,
          provider_message_id = ${outcome.id}
        where id = ${row.id} and status in ('sending', 'cancelled')
      `;
      result.sent += 1;
      continue;
    }

    // This send was refused, so only an earlier one can still have been delivered.
    const unsure = row.send_key !== null || (outcome.kind === "retry" && outcome.unsure);
    if (!unsure) {
      await sql`update mail_outbox set send_key = null, send_key_at = null where id = ${row.id}`;
    }

    if (outcome.kind === "setup" || outcome.kind === "paused") {
      // Not this message's fault, so it does not use up an attempt. Nothing else would send either.
      const minutes = outcome.kind === "paused" ? outcome.waitMinutes : 15;
      await sql`
        update mail_outbox set
          status = 'queued', attempts = greatest(attempts - 1, 0), last_error = ${outcome.error},
          send_after = now() + ${minutes}::int * interval '1 minute'
        where id = ${row.id} and status = 'sending'
      `;
      result.stopped = outcome.error;
      break;
    }

    const minutes = outcome.kind === "retry" ? retryMinutes(row.attempts) : null;
    if (minutes === null) {
      await sql`
        update mail_outbox set status = 'failed', send_after = null,
          last_error = ${unsure ? `${outcome.error} ${MAY_BE_DELIVERED}` : outcome.error}
        where id = ${row.id} and status = 'sending'
      `;
      result.failed += 1;
    } else {
      await sql`
        update mail_outbox set
          status = 'queued', last_error = ${outcome.error},
          send_after = now() + ${minutes}::int * interval '1 minute'
        where id = ${row.id} and status = 'sending'
      `;
    }
  }
  return result;
}

/**
 * Sends one new message now, and a couple of waiting ones.
 * Call it after the transaction commits. It never throws: what was saved stays
 * saved, and a message that could not go waits for the next run.
 */
export async function sendSoon(outboxId: string | null): Promise<void> {
  if (!outboxId || !mailSwitchNow().on) return;
  try {
    await drainOutbox({ limit: 3, budgetMs: 4000, first: [outboxId] });
  } catch (err) {
    console.error("[mail] send failed:", err instanceof Error ? err.message : String(err));
  }
}

/** "later" when the message is still being recorded, so the event should be sent again. */
export async function applyMailEvent(event: MailEvent): Promise<"done" | "ignored" | "later"> {
  return withTransaction(async (tx) => {
    const rows = await tx<{
      id: string;
      chapter_id: string;
      status: string;
      person_id: string | null;
      to_address: string;
      last_error: string | null;
    }>`
      select id, chapter_id, status, person_id, to_address, last_error
      from mail_outbox where provider_message_id = ${event.messageId}
      for update
    `;
    const row = rows[0];
    if (!row) {
      if (!event.outboxId) return "ignored";
      const sending = await tx<{ id: string }>`
        select id from mail_outbox where id = ${event.outboxId} and status = 'sending'
      `;
      return sending[0] ? "later" : "ignored";
    }

    if (event.kind === "complained") {
      if (row.last_error === event.reason) return "done";
      await tx`update mail_outbox set last_error = ${event.reason} where id = ${row.id}`;
      await tx`
        update persons set email_unsubscribed = true
        where id = ${row.person_id} and chapter_id = ${row.chapter_id}
          and lower(email) = lower(${row.to_address})
      `;
    } else {
      // Only a sent message can bounce. A repeat of the same event finds it already marked.
      if (row.status !== "sent") return "done";
      await tx`
        update mail_outbox set status = ${event.kind}, last_error = ${event.reason} where id = ${row.id}
      `;
      if (event.kind === "bounced") {
        await tx`
          update persons set email_bounce_count = coalesce(email_bounce_count, 0) + 1
          where id = ${row.person_id} and chapter_id = ${row.chapter_id}
            and lower(email) = lower(${row.to_address})
        `;
      }
    }
    await recordAudit(tx, {
      chapterId: row.chapter_id,
      actor: "mail",
      action: event.kind === "complained" ? "mail_complaint" : event.kind === "bounced" ? "mail_bounced" : "mail_failed",
      entity: "person",
      entityId: row.person_id,
      detail: {},
    });
    return "done";
  });
}
