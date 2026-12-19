import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { getSql, withTransaction } from "@/lib/db";
import { authMiddleware } from "@/lib/auth/middleware";
import { publicCopyHtml } from "./announcement-html";
import { recordAudit } from "./audit";
import { changedFields } from "./audit-rules";
import { bookRegistrationAllowed } from "./book-registration";
import { PERSON_ROLES } from "./constants";
import { maySetBookRegistration } from "./handler-roles";
import { nid } from "./ids";
import { assertAdmin, assertEditor, loadMember } from "./member";
import { paymentLinkError, priceChangeCheck } from "@/lib/payments/payment-link-rules";
import { parsePriceCents } from "@/lib/payments/pricing";
import { ticketPartsUnchanged } from "@/lib/payments/registration-desk";
import { spamModeNow } from "./registration-gate";

type Sql = Awaited<ReturnType<typeof getSql>>;

const AGREEMENT_KINDS = ["guardian", "privacy", "refund", "conduct", "photo"] as const;

type PartRow = {
  id: string;
  chapter_id: string;
  event_id: string;
  title: string;
  starts_at: Date | string | null;
  ends_at: Date | string | null;
  capacity: number | null;
  held: number;
  taken: number;
  is_meal: boolean;
  sort_order: number;
};

type TicketRow = {
  id: string;
  chapter_id: string;
  event_id: string;
  kind: string;
  name: string;
  description: string | null;
  price_cents: number;
  currency: string;
  for_minors: boolean;
  needs_code: boolean;
  sales_start: Date | string | null;
  sales_end: Date | string | null;
  active: boolean;
  sort_order: number;
  payment_link: string | null;
  affiliation_prompt: string | null;
  person_role: string | null;
};

function iso(value: Date | string | null | undefined): string | null {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return value;
  return new Date(parsed).toISOString();
}

function blankToNull(value: string | null | undefined): string | null {
  const text = value?.trim() ?? "";
  return text ? text : null;
}

function whenOrNull(value: string | null | undefined): string | null {
  const text = value?.trim() ?? "";
  if (!text) return null;
  if (Number.isNaN(Date.parse(text))) throw new Error("Enter a date and time.");
  return text;
}

function capacityOrNull(value: number | null | undefined): number | null {
  if (value == null) return null;
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error("Capacity is a positive number, or empty for no limit.");
  }
  return value;
}

function storedHoldHours(value: number | string | null | undefined): number | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isInteger(n) ? n : null;
}

function requireText(value: string, message: string): string {
  const text = value.trim();
  if (!text) throw new Error(message);
  return text;
}

function storedPersonRole(value: string | null | undefined): string | null {
  const key = (value ?? "").trim();
  if (!key) return null;
  if (!PERSON_ROLES.some((role) => role.key === key)) throw new Error("Choose a role in People.");
  return key;
}

async function requireEvent(sql: Sql, chapterId: string, eventId: string) {
  const rows = await sql<{
    id: string;
    title: string;
    timezone: string;
    public_item_id: string | null;
    slug: string | null;
  }>`
    select e.id, e.title, e.timezone, e.public_item_id, i.slug
    from events e
    left join site_items i on i.id = e.public_item_id and i.chapter_id = e.chapter_id
    where e.id = ${eventId} and e.chapter_id = ${chapterId}
  `;
  const event = rows[0];
  if (!event) throw new Error("Event not found");
  return event;
}

async function editor(userId: string) {
  const member = await loadMember(userId);
  assertEditor(member.role);
  return member;
}

async function auditSetup(
  sql: Sql,
  member: { chapterId: string; userId: string },
  eventId: string,
  detail: {
    what: string;
    name: string;
    price_cents?: number;
    stripePayment?: string | null;
    affiliationPrompt?: string | null;
    personRole?: string | null;
  },
) {
  await recordAudit(sql, {
    chapterId: member.chapterId,
    actor: member.userId,
    action: "registration_setup_saved",
    entity: "event",
    entityId: eventId,
    detail,
  });
}

async function partsOfEvent(sql: Sql, chapterId: string, eventId: string, partIds: string[]) {
  const unique = [...new Set(partIds)];
  if (!unique.length) return unique;
  const found = await sql<{ id: string }>`
    select id from event_parts
    where event_id = ${eventId} and chapter_id = ${chapterId}
  `;
  const ids = new Set(found.map((row) => row.id));
  if (unique.some((id) => !ids.has(id))) throw new Error("Choose parts of this gathering.");
  return unique;
}

async function pendingHoldsForTicket(sql: Sql, chapterId: string, eventId: string, ticketTypeId: string) {
  const rows = await sql<{ id: string }>`
    select distinct r.id
    from attendee_items ai
    join registration_attendees a on a.id = ai.attendee_id and a.chapter_id = ${chapterId}
    join registrations r on r.id = a.registration_id and r.chapter_id = a.chapter_id
    where ai.ticket_type_id = ${ticketTypeId}
      and r.chapter_id = ${chapterId}
      and r.event_id = ${eventId}
      and r.status = 'pending'
  `;
  return rows.length;
}

export const getRegistrationSetup = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((eventId: string) => z.string().min(1).parse(eventId))
  .handler(async ({ context, data: eventId }) => {
    const member = await loadMember(context.userId);
    const sql = await getSql();
    const event = await requireEvent(sql, member.chapterId, eventId);
    const parts = await sql<PartRow>`
      select id, chapter_id, event_id, title, starts_at, ends_at, capacity, held, taken, is_meal, sort_order
      from event_parts
      where event_id = ${eventId} and chapter_id = ${member.chapterId}
      order by sort_order, starts_at nulls last
    `;
    const tickets = await sql<TicketRow>`
      select id, chapter_id, event_id, kind, name, description, price_cents, currency,
             for_minors, needs_code, sales_start, sales_end, active, sort_order, payment_link,
             affiliation_prompt, person_role
      from ticket_types
      where event_id = ${eventId} and chapter_id = ${member.chapterId}
      order by sort_order, name
    `;
    const links = await sql<{ ticket_type_id: string; part_id: string }>`
      select l.ticket_type_id, l.part_id
      from ticket_type_parts l
      join event_parts p on p.id = l.part_id
      where p.event_id = ${eventId} and p.chapter_id = ${member.chapterId}
    `;
    const pages = await sql<{
      use_book_registration: boolean;
      intro: string | null;
      for_schools: string | null;
      manage_message: string | null;
      housing_info: string | null;
      housing_nights: string | null;
      refund_policy: string | null;
      hold_hours: number | string | null;
    }>`
      select use_book_registration, intro, for_schools, manage_message,
             housing_info, housing_nights, refund_policy, hold_hours
      from registration_pages
      where event_id = ${eventId} and chapter_id = ${member.chapterId}
    `;
    const agreements = await sql<{ id: string; kind: string; html: string; created_at: Date | string }>`
      select distinct on (kind) id, kind, html, created_at
      from consent_texts
      where event_id = ${eventId} and chapter_id = ${member.chapterId}
      order by kind, created_at desc, id desc
    `;
    const issuedRows = await sql<{ ticket_type_id: string }>`
      select distinct ai.ticket_type_id
      from attendee_items ai
      join ticket_types t on t.id = ai.ticket_type_id
      where t.chapter_id = ${member.chapterId} and t.event_id = ${eventId}
    `;
    const issuedIds = new Set(issuedRows.map((row) => row.ticket_type_id));
    const page = pages[0];
    return {
      event: { title: event.title, timezone: event.timezone, slug: event.slug },
      parts: parts.map((part) => ({
        id: part.id,
        chapter_id: part.chapter_id,
        event_id: part.event_id,
        title: part.title,
        starts_at: iso(part.starts_at),
        ends_at: iso(part.ends_at),
        capacity: part.capacity,
        held: part.held,
        taken: part.taken,
        is_meal: part.is_meal,
        sort_order: part.sort_order,
      })),
      tickets: tickets.map((ticket) => ({
        id: ticket.id,
        chapter_id: ticket.chapter_id,
        event_id: ticket.event_id,
        kind: ticket.kind === "add_on" ? "add_on" : "admission",
        name: ticket.name,
        description: ticket.description,
        price_cents: ticket.price_cents,
        currency: ticket.currency,
        for_minors: ticket.for_minors,
        needs_code: ticket.needs_code,
        sales_start: iso(ticket.sales_start),
        sales_end: iso(ticket.sales_end),
        active: ticket.active,
        sort_order: ticket.sort_order,
        payment_link: ticket.payment_link,
        affiliation_prompt: ticket.affiliation_prompt,
        person_role: ticket.person_role,
        issued: issuedIds.has(ticket.id),
        partIds: links.filter((link) => link.ticket_type_id === ticket.id).map((link) => link.part_id),
      })),
      page: page
        ? {
            use_book_registration: page.use_book_registration,
            intro: page.intro,
            for_schools: page.for_schools,
            manage_message: page.manage_message,
            housing_info: page.housing_info,
            housing_nights: page.housing_nights,
            refund_policy: page.refund_policy,
            hold_hours: storedHoldHours(page.hold_hours),
          }
        : {
            use_book_registration: false,
            intro: null,
            for_schools: null,
            manage_message: null,
            housing_info: null,
            housing_nights: null,
            refund_policy: null,
            hold_hours: null,
          },
      bookRegistrationAllowed: bookRegistrationAllowed(
        typeof process === "undefined" ? undefined : process.env.BOOK_REGISTRATION,
      ),
      isAdmin: member.role === "admin",
      spamCheck: spamModeNow(),
      agreements: agreements.map((row) => ({
        id: row.id,
        kind: row.kind,
        html: row.html,
        created_at: iso(row.created_at) ?? "",
      })),
    };
  });

export const savePart = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      eventId: z.string().min(1),
      partId: z.string().min(1).optional(),
      title: z.string(),
      startsAt: z.string().nullable().optional(),
      endsAt: z.string().nullable().optional(),
      capacity: z.number().nullable().optional(),
      isMeal: z.boolean(),
      sortOrder: z.number().int(),
    }).parse,
  )
  .handler(async ({ context, data }) => {
    const member = await editor(context.userId);
    const sql = await getSql();
    await requireEvent(sql, member.chapterId, data.eventId);
    const title = requireText(data.title, "Enter a title.");
    const starts = whenOrNull(data.startsAt);
    const ends = whenOrNull(data.endsAt);
    const capacity = capacityOrNull(data.capacity);
    return withTransaction(async (tx) => {
      if (data.partId) {
        const beforeRows = await tx<{
          title: string;
          starts_at: Date | string | null;
          ends_at: Date | string | null;
          capacity: number | null;
          is_meal: boolean;
          sort_order: number;
        }>`
          select title, starts_at, ends_at, capacity, is_meal, sort_order
          from event_parts
          where id = ${data.partId} and event_id = ${data.eventId} and chapter_id = ${member.chapterId}
        `;
        const saved = await tx<{ id: string }>`
          update event_parts set
            title = ${title},
            starts_at = ${starts},
            ends_at = ${ends},
            capacity = ${capacity},
            is_meal = ${data.isMeal},
            sort_order = ${data.sortOrder}
          where id = ${data.partId} and event_id = ${data.eventId} and chapter_id = ${member.chapterId}
          returning id
        `;
        if (!saved[0]) throw new Error("Part not found");
        const before = beforeRows[0];
        if (
          before &&
          changedFields(
            {
              title: before.title,
              starts_at: iso(before.starts_at),
              ends_at: iso(before.ends_at),
              capacity: before.capacity,
              is_meal: before.is_meal,
              sort_order: before.sort_order,
            },
            {
              title,
              starts_at: iso(starts),
              ends_at: iso(ends),
              capacity,
              is_meal: data.isMeal,
              sort_order: data.sortOrder,
            },
            ["title", "starts_at", "ends_at", "capacity", "is_meal", "sort_order"],
          ).length
        ) {
          await auditSetup(tx, member, data.eventId, { what: "part", name: title });
        }
        return { id: saved[0].id };
      }
      const id = nid();
      await tx`
        insert into event_parts (
          id, chapter_id, event_id, title, starts_at, ends_at, capacity, is_meal, sort_order
        ) values (
          ${id}, ${member.chapterId}, ${data.eventId}, ${title}, ${starts}, ${ends},
          ${capacity}, ${data.isMeal}, ${data.sortOrder}
        )
      `;
      await auditSetup(tx, member, data.eventId, { what: "part", name: title });
      return { id };
    });
  });

export const removePart = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ eventId: z.string().min(1), partId: z.string().min(1) }).parse)
  .handler(async ({ context, data }) => {
    const member = await editor(context.userId);
    return withTransaction(async (tx) => {
      await requireEvent(tx, member.chapterId, data.eventId);
      const rows = await tx<{ held: number; taken: number }>`
        select held, taken from event_parts
        where id = ${data.partId} and event_id = ${data.eventId} and chapter_id = ${member.chapterId}
      `;
      const part = rows[0];
      if (!part) throw new Error("Part not found");
      if (Number(part.held) !== 0 || Number(part.taken) !== 0) {
        throw new Error("Seats are held or taken for this part.");
      }
      const removed = await tx<{ title: string }>`
        delete from event_parts
        where id = ${data.partId} and event_id = ${data.eventId} and chapter_id = ${member.chapterId}
        returning title
      `;
      if (removed[0]) {
        await auditSetup(tx, member, data.eventId, { what: "part_removed", name: removed[0].title });
      }
      return { id: data.partId };
    });
  });

function ticketPaymentLink(cents: number, raw: string | null | undefined): string | null {
  if (cents <= 0) return null;
  const url = (raw ?? "").trim();
  if (!url) return null;
  const message = paymentLinkError(url, typeof process === "undefined" ? undefined : process.env.VERCEL_ENV);
  if (message) throw new Error(message);
  return url;
}

export const saveTicketType = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      eventId: z.string().min(1),
      ticketTypeId: z.string().min(1).optional(),
      kind: z.enum(["admission", "add_on"]),
      name: z.string(),
      description: z.string().nullable().optional(),
      price: z.string(),
      forMinors: z.boolean(),
      needsCode: z.boolean(),
      salesStart: z.string().nullable().optional(),
      salesEnd: z.string().nullable().optional(),
      active: z.boolean(),
      sortOrder: z.number().int(),
      partIds: z.array(z.string()),
      paymentLink: z.string().max(500).optional(),
      confirmPrice: z.string().max(40).optional(),
      affiliationPrompt: z.string().max(80).optional(),
      personRole: z.string().max(40).optional(),
    }).parse,
  )
  .handler(async ({ context, data }) => {
    const member = await editor(context.userId);
    const sql = await getSql();
    await requireEvent(sql, member.chapterId, data.eventId);
    const cents = parsePriceCents(data.price);
    if (cents == null) throw new Error("Enter a price like 25 or 25.50.");
    const name = requireText(data.name, "Enter a name.");
    const description = blankToNull(data.description);
    const salesStart = whenOrNull(data.salesStart);
    const salesEnd = whenOrNull(data.salesEnd);
    const isAdmin = member.role === "admin";
    const confirmMatches = parsePriceCents(data.confirmPrice ?? "") === cents;
    return withTransaction(async (tx) => {
      const partIds = await partsOfEvent(tx, member.chapterId, data.eventId, data.partIds);
      const paymentLink = ticketPaymentLink(cents, data.paymentLink);
      const affiliationPrompt = blankToNull(data.affiliationPrompt);
      const personRole = storedPersonRole(data.personRole);
      let id = data.ticketTypeId;
      let replaceParts = true;
      let changed = true;
      let priceAudit: {
        from: { price_cents: number; payment_link: string | null };
        to: { price_cents: number; payment_link: string | null };
      } | null = null;
      if (id) {
        const current = await tx<{
          kind: string;
          name: string;
          description: string | null;
          price_cents: number;
          for_minors: boolean;
          needs_code: boolean;
          sales_start: Date | string | null;
          sales_end: Date | string | null;
          active: boolean;
          sort_order: number;
          payment_link: string | null;
          affiliation_prompt: string | null;
          person_role: string | null;
        }>`
          select kind, name, description, price_cents, for_minors, needs_code,
                 sales_start, sales_end, active, sort_order, payment_link,
                 affiliation_prompt, person_role
          from ticket_types
          where id = ${id} and event_id = ${data.eventId} and chapter_id = ${member.chapterId}
        `;
        const issued = await tx<{ attendee_id: string }>`
          select ai.attendee_id
          from attendee_items ai
          join registration_attendees a on a.id = ai.attendee_id and a.chapter_id = ${member.chapterId}
          where ai.ticket_type_id = ${id}
          limit 1
        `;
        const currentParts = await tx<{ part_id: string }>`
          select l.part_id
          from ticket_type_parts l
          join event_parts p on p.id = l.part_id and p.chapter_id = ${member.chapterId} and p.event_id = ${data.eventId}
          where l.ticket_type_id = ${id}
        `;
        const sameParts = ticketPartsUnchanged(
          currentParts.map((part) => part.part_id),
          partIds,
        );
        if (issued[0] && !sameParts) {
          throw new Error("Tickets were already issued, so its parts can't change. Add a new ticket instead.");
        }
        const stored = current[0];
        const storedLink = (stored?.payment_link ?? "").trim() || null;
        const linkChanged = storedLink !== paymentLink;
        const priceChanged = stored != null && Number(stored.price_cents) !== cents;
        const alreadyIssued = Boolean(issued[0]);
        const pendingHolds =
          alreadyIssued && priceChanged ? await pendingHoldsForTicket(tx, member.chapterId, data.eventId, id) : 0;
        const refusal = priceChangeCheck({
          issued: alreadyIssued,
          pendingHolds,
          isAdmin,
          linkChanged,
          priceChanged,
          confirmMatches,
        });
        if (refusal) throw new Error(refusal);
        if (alreadyIssued && stored && (priceChanged || linkChanged)) {
          priceAudit = {
            from: { price_cents: Number(stored.price_cents), payment_link: stored.payment_link },
            to: { price_cents: cents, payment_link: paymentLink },
          };
        }
        replaceParts = !sameParts;
        const saved = await tx<{ id: string }>`
          update ticket_types set
            kind = ${data.kind},
            name = ${name},
            description = ${description},
            price_cents = ${cents},
            for_minors = ${data.forMinors},
            needs_code = ${data.needsCode},
            sales_start = ${salesStart},
            sales_end = ${salesEnd},
            active = ${data.active},
            sort_order = ${data.sortOrder},
            payment_link = ${paymentLink},
            affiliation_prompt = ${affiliationPrompt},
            person_role = ${personRole}
          where id = ${id} and event_id = ${data.eventId} and chapter_id = ${member.chapterId}
          returning id
        `;
        if (!saved[0]) throw new Error("Ticket not found");
        if (priceAudit) {
          await recordAudit(tx, {
            chapterId: member.chapterId,
            actor: member.userId,
            action: "ticket_price_changed",
            entity: "event",
            entityId: data.eventId,
            detail: { name, from: priceAudit.from, to: priceAudit.to },
          });
        }
        const row = current[0];
        const columnChanges = row
          ? changedFields(
              {
                kind: row.kind,
                name: row.name,
                description: row.description,
                price_cents: row.price_cents,
                for_minors: row.for_minors,
                needs_code: row.needs_code,
                sales_start: iso(row.sales_start),
                sales_end: iso(row.sales_end),
                active: row.active,
                sort_order: row.sort_order,
                payment_link: row.payment_link,
                affiliation_prompt: row.affiliation_prompt,
                person_role: row.person_role,
              },
              {
                kind: data.kind,
                name,
                description,
                price_cents: cents,
                for_minors: data.forMinors,
                needs_code: data.needsCode,
                sales_start: iso(salesStart),
                sales_end: iso(salesEnd),
                active: data.active,
                sort_order: data.sortOrder,
                payment_link: paymentLink,
                affiliation_prompt: affiliationPrompt,
                person_role: personRole,
              },
              [
                "kind",
                "name",
                "description",
                "price_cents",
                "for_minors",
                "needs_code",
                "sales_start",
                "sales_end",
                "active",
                "sort_order",
                "payment_link",
                "affiliation_prompt",
                "person_role",
              ],
            )
          : [];
        changed = columnChanges.length > 0 || !sameParts;
      } else {
        const refusal = priceChangeCheck({
          issued: false,
          pendingHolds: 0,
          isAdmin,
          linkChanged: paymentLink != null,
          priceChanged: false,
          confirmMatches,
        });
        if (refusal) throw new Error(refusal);
        id = nid();
        await tx`
          insert into ticket_types (
            id, chapter_id, event_id, kind, name, description, price_cents,
            for_minors, needs_code, sales_start, sales_end, active, sort_order, payment_link,
            affiliation_prompt, person_role
          ) values (
            ${id}, ${member.chapterId}, ${data.eventId}, ${data.kind}, ${name}, ${description}, ${cents},
            ${data.forMinors}, ${data.needsCode}, ${salesStart}, ${salesEnd}, ${data.active}, ${data.sortOrder},
            ${paymentLink}, ${affiliationPrompt}, ${personRole}
          )
        `;
      }
      if (replaceParts) {
        await tx`delete from ticket_type_parts where ticket_type_id = ${id}`;
        for (const partId of partIds) {
          await tx`
            insert into ticket_type_parts (ticket_type_id, part_id) values (${id}, ${partId})
          `;
        }
      }
      if (changed) {
        await auditSetup(tx, member, data.eventId, {
          what: "ticket",
          name,
          price_cents: cents,
          stripePayment: paymentLink,
          affiliationPrompt,
          personRole,
        });
      }
      return { id };
    });
  });

export const removeTicketType = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ eventId: z.string().min(1), ticketTypeId: z.string().min(1) }).parse)
  .handler(async ({ context, data }) => {
    const member = await editor(context.userId);
    return withTransaction(async (tx) => {
      await requireEvent(tx, member.chapterId, data.eventId);
      const tickets = await tx<{ id: string; name: string }>`
        select id, name from ticket_types
        where id = ${data.ticketTypeId} and event_id = ${data.eventId} and chapter_id = ${member.chapterId}
      `;
      if (!tickets[0]) throw new Error("Ticket not found");
      const used = await tx<{ attendee_id: string }>`
        select attendee_id from attendee_items
        where ticket_type_id = ${data.ticketTypeId}
        limit 1
      `;
      if (used[0]) throw new Error("Tickets were already issued. Set it inactive instead.");
      const removed = await tx<{ name: string }>`
        delete from ticket_types
        where id = ${data.ticketTypeId} and event_id = ${data.eventId} and chapter_id = ${member.chapterId}
        returning name
      `;
      if (removed[0]) {
        await auditSetup(tx, member, data.eventId, { what: "ticket_removed", name: removed[0].name });
      }
      return { id: data.ticketTypeId };
    });
  });

export const saveRegistrationPage = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      eventId: z.string().min(1),
      intro: z.string().nullable().optional(),
      forSchools: z.string().nullable().optional(),
      manageMessage: z.string().nullable().optional(),
      housingInfo: z.string().nullable().optional(),
      housingNights: z.string().nullable().optional(),
      refundPolicy: z.string().nullable().optional(),
      holdHours: z.number().int().min(1).max(336).nullable(),
    }).parse,
  )
  .handler(async ({ context, data }) => {
    const member = await editor(context.userId);
    const intro = blankToNull(data.intro);
    const forSchools = blankToNull(data.forSchools);
    const manageMessage = blankToNull(data.manageMessage);
    const housingInfo = blankToNull(data.housingInfo);
    const housingNights = blankToNull(data.housingNights);
    if (housingNights) {
      const lines = housingNights
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      if (lines.length > 7 || lines.some((line) => line.length > 80)) {
        throw new Error("Housing nights: up to 7 lines of 80 characters.");
      }
    }
    const refundPolicy = blankToNull(data.refundPolicy);
    const holdHours = data.holdHours;
    return withTransaction(async (tx) => {
      const event = await requireEvent(tx, member.chapterId, data.eventId);
      const existing = await tx<{
        intro: string | null;
        for_schools: string | null;
        manage_message: string | null;
        housing_info: string | null;
        housing_nights: string | null;
        refund_policy: string | null;
        hold_hours: number | string | null;
      }>`
        select intro, for_schools, manage_message, housing_info, housing_nights, refund_policy, hold_hours
        from registration_pages
        where event_id = ${data.eventId} and chapter_id = ${member.chapterId}
      `;
      const before = existing[0] ?? {
        intro: null,
        for_schools: null,
        manage_message: null,
        housing_info: null,
        housing_nights: null,
        refund_policy: null,
        hold_hours: null,
      };
      // The on/off switch stays untouched. setBookRegistration is the only writer.
      await tx`
        insert into registration_pages (
          event_id, chapter_id, intro, for_schools, manage_message,
          housing_info, housing_nights, refund_policy, hold_hours, updated_at, updated_by
        ) values (
          ${data.eventId}, ${member.chapterId}, ${intro}, ${forSchools}, ${manageMessage},
          ${housingInfo}, ${housingNights}, ${refundPolicy}, ${holdHours}, now(), ${member.userId}
        )
        on conflict (event_id) do update set
          chapter_id = excluded.chapter_id,
          intro = excluded.intro,
          for_schools = excluded.for_schools,
          manage_message = excluded.manage_message,
          housing_info = excluded.housing_info,
          housing_nights = excluded.housing_nights,
          refund_policy = excluded.refund_policy,
          hold_hours = excluded.hold_hours,
          updated_at = now(),
          updated_by = excluded.updated_by
      `;
      if (
        changedFields(
          before,
          {
            intro,
            for_schools: forSchools,
            manage_message: manageMessage,
            housing_info: housingInfo,
            housing_nights: housingNights,
            refund_policy: refundPolicy,
            hold_hours: holdHours,
          },
          ["intro", "for_schools", "manage_message", "housing_info", "housing_nights", "refund_policy", "hold_hours"],
        ).length
      ) {
        await auditSetup(tx, member, data.eventId, { what: "page", name: event.title });
      }
      return { ok: true };
    });
  });

export const saveAgreement = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      eventId: z.string().min(1),
      kind: z.enum(AGREEMENT_KINDS),
      html: z.string(),
    }).parse,
  )
  .handler(async ({ context, data }) => {
    const member = await editor(context.userId);
    if (data.kind === "refund") throw new Error("Use the Refund policy box under Page copy.");
    const trimmed = data.html.trim();
    const html = publicCopyHtml(trimmed) ?? trimmed;
    return withTransaction(async (tx) => {
      await requireEvent(tx, member.chapterId, data.eventId);
      const latest = await tx<{ html: string }>`
        select html from consent_texts
        where event_id = ${data.eventId} and chapter_id = ${member.chapterId} and kind = ${data.kind}
        order by created_at desc, id desc
        limit 1
      `;
      if (html === (latest[0]?.html ?? "").trim()) return { saved: false };
      const id = nid();
      await tx`
        insert into consent_texts (id, chapter_id, event_id, kind, html, created_by)
        values (${id}, ${member.chapterId}, ${data.eventId}, ${data.kind}, ${html}, ${member.userId})
      `;
      await auditSetup(tx, member, data.eventId, { what: "agreement", name: data.kind });
      return { saved: true, id };
    });
  });

export const setBookRegistration = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ eventId: z.string().min(1), enabled: z.boolean() }).parse)
  .handler(async ({ context, data }) => {
    const member = await loadMember(context.userId);
    assertAdmin(member.role);
    if (!maySetBookRegistration(member.role)) throw new Error("Only an admin can do that.");
    if (data.enabled) {
      if (
        !bookRegistrationAllowed(typeof process === "undefined" ? undefined : process.env.BOOK_REGISTRATION)
      ) {
        throw new Error("Set BOOK_REGISTRATION=on on this deployment first.");
      }
      if (spamModeNow() === "misconfigured") {
        throw new Error("Add the spam check keys on this deployment first.");
      }
    }
    return withTransaction(async (tx) => {
      const event = await requireEvent(tx, member.chapterId, data.eventId);
      if (!event.public_item_id) throw new Error("This event has no public page.");
      if (data.enabled) {
        const tickets = await tx<{ id: string }>`
          select id from ticket_types
          where event_id = ${data.eventId} and chapter_id = ${member.chapterId}
            and kind = 'admission' and active
          limit 1
        `;
        if (!tickets[0]) throw new Error("Add a ticket first.");
      }
      await tx`
        insert into registration_pages (
          event_id, chapter_id, use_book_registration, updated_at, updated_by
        ) values (
          ${data.eventId}, ${member.chapterId}, ${data.enabled}, now(), ${member.userId}
        )
        on conflict (event_id) do update set
          use_book_registration = excluded.use_book_registration,
          updated_at = now(),
          updated_by = excluded.updated_by
      `;
      await recordAudit(tx, {
        chapterId: member.chapterId,
        actor: member.userId,
        action: "registration_switch",
        entity: "event",
        entityId: data.eventId,
        detail: { enabled: data.enabled },
      });
      return { ok: true };
    });
  });
