/**
 * Cost and logistics for an event. An editor adds entries on the Events desk,
 * and they show on that event's public page. Ticket prices are read from
 * Registration setup each time, so the page and the register form agree.
 */

import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { getSql, withTransaction } from "@/lib/db";
import { authMiddleware } from "@/lib/auth/middleware";
import { recordAudit } from "./audit";
import { changedFields } from "./audit-rules";
import {
  moveDetail,
  publicDetails,
  ticketPrices,
  TICKETS_TITLE,
  type DetailTicket,
  type EventDetailRow,
  type PublicDetail,
} from "./event-detail-rules";
import { nid } from "./ids";
import { assertEditor, loadMember } from "./member";

type Sql = Awaited<ReturnType<typeof getSql>>;

async function requireEvent(sql: Sql, chapterId: string, eventId: string) {
  const rows = await sql<{ id: string }>`
    select id from events where id = ${eventId} and chapter_id = ${chapterId}
  `;
  if (!rows[0]) throw new Error("Event not found");
}

async function readDetails(sql: Sql, chapterId: string, eventId: string): Promise<EventDetailRow[]> {
  return sql<EventDetailRow>`
    select id, kind, title, body from event_details
    where event_id = ${eventId} and chapter_id = ${chapterId}
    order by sort_order, created_at, id
  `;
}

async function readTickets(sql: Sql, chapterId: string, eventId: string): Promise<DetailTicket[]> {
  return sql<DetailTicket>`
    select id, name, price_cents, active, needs_code, sales_start, sales_end from ticket_types
    where event_id = ${eventId} and chapter_id = ${chapterId}
    order by sort_order, name
  `;
}

/** For the public page of one website item. Reads only. */
export async function readPublicDetails(sql: Sql, chapterId: string, itemId: string): Promise<PublicDetail[]> {
  const events = await sql<{ id: string }>`
    select id from events
    where public_item_id = ${itemId} and chapter_id = ${chapterId}
    order by created_at
    limit 1
  `;
  const event = events[0];
  if (!event) return [];
  const rows = await readDetails(sql, chapterId, event.id);
  if (rows.length === 0) return [];
  const tickets = rows.some((row) => row.kind === "tickets") ? await readTickets(sql, chapterId, event.id) : [];
  return publicDetails(rows, tickets, new Date());
}

export const getEventDetails = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((eventId: string) => eventId)
  .handler(async ({ context, data: eventId }) => {
    const m = await loadMember(context.userId);
    const sql = await getSql();
    await requireEvent(sql, m.chapterId, eventId);
    const details = await readDetails(sql, m.chapterId, eventId);
    const prices = ticketPrices(await readTickets(sql, m.chapterId, eventId), new Date());
    return { details, prices };
  });

const heading = z.string().trim().min(1, "Type a heading.").max(120);

export const addEventDetail = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.discriminatedUnion("kind", [
      z.object({ eventId: z.string(), kind: z.literal("text"), title: heading }),
      z.object({ eventId: z.string(), kind: z.literal("tickets") }),
    ]).parse,
  )
  .handler(async ({ context, data }) => {
    const m = await loadMember(context.userId);
    assertEditor(m.role);
    return withTransaction(async (tx) => {
      await requireEvent(tx, m.chapterId, data.eventId);
      const rows = await readDetails(tx, m.chapterId, data.eventId);
      if (data.kind === "tickets" && rows.some((row) => row.kind === "tickets")) {
        throw new Error("Ticket prices are already in the list.");
      }
      const title = data.kind === "tickets" ? TICKETS_TITLE : data.title;
      const max = await tx<{ n: number }>`
        select coalesce(max(sort_order), 0)::int as n from event_details where event_id = ${data.eventId}
      `;
      const id = nid();
      await tx`
        insert into event_details (id, chapter_id, event_id, kind, title, sort_order)
        values (${id}, ${m.chapterId}, ${data.eventId}, ${data.kind}, ${title}, ${(max[0]?.n ?? 0) + 1})
      `;
      await recordAudit(tx, {
        chapterId: m.chapterId,
        actor: m.userId,
        action: "event_detail_added",
        entity: "event",
        entityId: data.eventId,
        detail: { what: "cost and logistics", name: title },
      });
      return { id };
    });
  });

export const saveEventDetail = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({ eventId: z.string(), detailId: z.string(), title: heading, body: z.string().max(20_000) }).parse,
  )
  .handler(async ({ context, data }) => {
    const m = await loadMember(context.userId);
    assertEditor(m.role);
    return withTransaction(async (tx) => {
      const rows = await readDetails(tx, m.chapterId, data.eventId);
      const before = rows.find((row) => row.id === data.detailId);
      if (!before) throw new Error("That entry is no longer on this event. Reload the page.");
      const next = { title: data.title, body: data.body.trim() || null };
      if (changedFields(before, next, ["title", "body"]).length === 0) return { ok: true };
      await tx`
        update event_details set title = ${next.title}, body = ${next.body}
        where id = ${data.detailId} and event_id = ${data.eventId} and chapter_id = ${m.chapterId}
      `;
      await recordAudit(tx, {
        chapterId: m.chapterId,
        actor: m.userId,
        action: "event_detail_saved",
        entity: "event",
        entityId: data.eventId,
        detail: { what: "cost and logistics", name: next.title },
      });
      return { ok: true };
    });
  });

export const moveEventDetail = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ eventId: z.string(), detailId: z.string(), direction: z.enum(["up", "down"]) }).parse)
  .handler(async ({ context, data }) => {
    const m = await loadMember(context.userId);
    assertEditor(m.role);
    return withTransaction(async (tx) => {
      const rows = await readDetails(tx, m.chapterId, data.eventId);
      const moved = rows.find((row) => row.id === data.detailId);
      if (!moved) throw new Error("That entry is no longer on this event. Reload the page.");
      const ids = rows.map((row) => row.id);
      const next = moveDetail(ids, data.detailId, data.direction);
      if (next.join() === ids.join()) return { ok: true };
      for (const [index, id] of next.entries()) {
        await tx`
          update event_details set sort_order = ${index + 1}
          where id = ${id} and event_id = ${data.eventId} and chapter_id = ${m.chapterId}
        `;
      }
      await recordAudit(tx, {
        chapterId: m.chapterId,
        actor: m.userId,
        action: "event_detail_moved",
        entity: "event",
        entityId: data.eventId,
        detail: { what: "cost and logistics", name: moved.title },
      });
      return { ok: true };
    });
  });

export const removeEventDetail = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ eventId: z.string(), detailId: z.string() }).parse)
  .handler(async ({ context, data }) => {
    const m = await loadMember(context.userId);
    assertEditor(m.role);
    return withTransaction(async (tx) => {
      const removed = await tx<{ title: string }>`
        delete from event_details
        where id = ${data.detailId} and event_id = ${data.eventId} and chapter_id = ${m.chapterId}
        returning title
      `;
      if (removed[0]) {
        await recordAudit(tx, {
          chapterId: m.chapterId,
          actor: m.userId,
          action: "event_detail_removed",
          entity: "event",
          entityId: data.eventId,
          detail: { what: "cost and logistics", name: removed[0].title },
        });
      }
      return { ok: true };
    });
  });
