import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { getSql, withSavepoint, withTransaction } from "@/lib/db";
import { authMiddleware } from "@/lib/auth/middleware";
import { nid, lowerEmail, partySizeInRange } from "./ids";
import { CONFERENCE_CHECKLIST, GOLD_MASS_CHECKLIST, OCCASIONS, isSingularOffice, roleLabel } from "./constants";
import { missingChecklistItems } from "./checklist";
import { doorUndoIds } from "./door-rules";
import { lastDayOfWeek, splitHomeTasks } from "./home-tasks";
import { rolesToSave } from "./person-role-rules";
import { eventTimesProblem, todayIn } from "./dates";
import { formatWhen, schoolYearStartIso } from "./format";
import {
  CLERGY_CHECK_TITLE,
  audienceSkipReason,
  clergyReminderDue,
  isContactable,
  isPersonStatus,
} from "./person-status";
import { composedHonorific, LIST_KEYS, LIST_SEEDS, type ListKey } from "./lists";
import { foldName } from "./match";
import { findPersonByEmail } from "./person-emails";
import { composePersonName, listedName, postNominalsText, salutation, splitMiddle, splitWalkupName } from "./names";
import { toHonorificGreeting, toSalutationGreeting } from "./templates";
import { ensureEventWebPage } from "./event-page";
import { mayExportAttendeeEmails, mayExportNametags, mayPreviewMail } from "./handler-roles";
import { assertAdmin, assertEditor, loadMember, type MemberContext } from "./member";
import { attendeeEmailCsv, attendeeEmailFilename, attendeeEmailList } from "./attendee-emails";
import { csvRow } from "./csv";
import { recordAudit } from "./audit";
import { changedFields } from "./audit-rules";
import { readSafeEnvironment, safeEnvironmentView, withoutSafeEnvironment } from "./safe-environment";
import { parseSegmentFilter, segmentWhere } from "./segment-rules";
import { paymentStateLabel } from "@/lib/payments/payment-link-rules";
import { seatsLeft } from "@/lib/payments/pricing";
import {
  closedTicket,
  closedTicketStops,
  holdLapsed,
  type ClosedTicket,
} from "@/lib/payments/registration-rules";
import { withAssignee, type AssigneeRow } from "./task-assign-rules";
import { assertPersonOpen } from "./person-open";
import { organizationForRole, personForRole, seesContactDetails } from "./viewer-rules";

type Row = Record<string, string | number | boolean | null>;

function isUniqueViolation(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /duplicate key|unique constraint|unique index/i.test(msg);
}

async function ctx(userId: string) {
  return loadMember(userId);
}

function asEmailList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  if (typeof value !== "string" || !value.trim()) return [];
  const text = value.trim();
  const inner = text.startsWith("{") && text.endsWith("}") ? text.slice(1, -1) : text;
  return inner
    .split(/[\n,]/)
    .map((part) => part.trim().replace(/^"|"$/g, ""))
    .filter(Boolean);
}

function addDays(isoDate: string, days: number): string {
  const d = new Date(isoDate + (isoDate.includes("T") ? "" : "T12:00:00"));
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function tasksForRole<T extends AssigneeRow>(role: string, rows: T[]) {
  if (seesContactDetails(role)) return rows.map(withAssignee);
  return rows.map((row) => withAssignee({ ...row, assignee_email: null }));
}

async function bumpTouch(
  sql: Awaited<ReturnType<typeof getSql>>,
  args: { personId?: string | null; orgId?: string | null },
) {
  if (args.personId) {
    await sql`update persons set last_touch_at = now() where id = ${args.personId}`;
  }
  if (args.orgId) {
    await sql`update organizations set last_touch_at = now() where id = ${args.orgId}`;
  }
}

export const getHome = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const m = await ctx(context.userId);
    const sql = await getSql();
    const events = await sql<{
      id: string;
      title: string;
      type_key: string;
      status: string;
      starts_at: string | null;
      timezone: string | null;
      venue_name: string | null;
      celebrant_name: string | null;
    }>`
      select e.id, e.title, e.type_key, e.status, e.starts_at, e.timezone,
             o.name as venue_name, p.display_name as celebrant_name
      from events e
      left join organizations o on o.id = e.venue_organization_id
      left join persons p on p.id = e.celebrant_id
      where e.chapter_id = ${m.chapterId}
        and e.status not in ('complete', 'cancelled')
      order by e.starts_at nulls last
      limit 1
    `;
    const next = events[0] ?? null;
    const rsvp = { attending: 0, notAnswered: 0, declined: 0 };
    let openChecklist = 0;
    if (next) {
      const counts = await sql<{ guest_status: string | null; n: number }>`
        select guest_status, coalesce(sum(party_size), 0)::int as n
        from participations
        where event_id = ${next.id} and party_type = 'person' and guest_status is not null
        group by guest_status
      `;
      for (const c of counts) {
        if (c.guest_status === "attending" || c.guest_status === "attended") rsvp.attending += c.n;
        else if (c.guest_status === "declined") rsvp.declined += c.n;
        else rsvp.notAnswered += c.n;
      }
      const t = await sql<{ n: number }>`
        select count(*)::int as n from tasks
        where event_id = ${next.id} and status = 'open'
      `;
      openChecklist = t[0]?.n ?? 0;
    }
    const today = todayIn(m.timezone);
    const taskRows = await sql<{
      id: string;
      title: string;
      due_on: string | null;
      event_id: string | null;
      hat: string | null;
      assignee_user_id: string | null;
      assignee_user_name: string | null;
      assignee_email: string | null;
    }>`
      select t.id, t.title, t.due_on, t.event_id, t.hat, t.assignee_user_id,
        u.name as assignee_user_name, u.email as assignee_email
      from tasks t
      left join "user" u on u.id = t.assignee_user_id
      where t.chapter_id = ${m.chapterId}
        and t.status = 'open'
        and (t.due_on is null or t.due_on <= ${lastDayOfWeek(today)}::date)
      order by t.due_on nulls last, t.title, t.id
    `;
    const homeTasks = splitHomeTasks(tasksForRole(m.role, taskRows), today);
    const myTaskRows = await sql<{
      id: string;
      title: string;
      due_on: string | null;
      hat: string | null;
      event_id: string | null;
      event_title: string | null;
      assignee_user_id: string | null;
      assignee_user_name: string | null;
      assignee_email: string | null;
    }>`
      select t.id, t.title, t.due_on, t.hat, t.event_id, e.title as event_title,
        t.assignee_user_id, u.name as assignee_user_name, u.email as assignee_email
      from tasks t
      left join events e on e.id = t.event_id and e.chapter_id = t.chapter_id
      left join "user" u on u.id = t.assignee_user_id
      where t.chapter_id = ${m.chapterId}
        and t.status = 'open'
        and t.assignee_user_id = ${m.userId}
      order by t.due_on nulls last
      limit 20
    `;
    const myTasks = tasksForRole(m.role, myTaskRows);
    const quiet = await sql<{
      id: string;
      name: string;
      city: string | null;
      has_chair: boolean;
    }>`
      select o.id, o.name, o.city,
        exists (
          select 1 from affiliations a
          where a.organization_id = o.id and a.is_current and a.role_key = 'science_chair'
        ) as has_chair
      from organizations o
      where o.chapter_id = ${m.chapterId} and o.status = 'active'
        and o.type_key in ('high_school', 'university')
        and (o.last_touch_at is null or o.last_touch_at < ${schoolYearStartIso()}::date)
      order by o.name
      limit 5
    `;
    const clergyDue = `${today.slice(0, 4)}-06-30`;
    const clergyTask = await sql<{ id: string }>`
      select id from tasks
      where chapter_id = ${m.chapterId} and title = ${CLERGY_CHECK_TITLE} and due_on = ${clergyDue}
      limit 1
    `;
    const registrationEvents = await sql<{
      id: string;
      title: string;
      since_yesterday: number;
      active_attendees: number;
    }>`
      select e.id, e.title,
        count(distinct r.id) filter (
          where r.status in ('free', 'paid', 'pending')
            and r.created_at >= now() - interval '24 hours'
        )::int as since_yesterday,
        count(distinct a.id) filter (
          where r.status in ('free', 'paid', 'pending') and a.cancelled_at is null
        )::int as active_attendees
      from events e
      left join registration_pages rp on rp.event_id = e.id and rp.chapter_id = e.chapter_id
      left join registrations r on r.event_id = e.id and r.chapter_id = e.chapter_id
      left join registration_attendees a on a.registration_id = r.id and a.chapter_id = r.chapter_id
      where e.chapter_id = ${m.chapterId}
        and (
          coalesce(rp.use_book_registration, false)
          or exists (
            select 1 from registrations existing
            where existing.event_id = e.id and existing.chapter_id = e.chapter_id
          )
        )
      group by e.id, e.title
      order by e.title
    `;
    const partRows = registrationEvents.length
      ? await sql<{ event_id: string; capacity: number | null; held: number; taken: number }>`
          select event_id, capacity, held, taken
          from event_parts
          where chapter_id = ${m.chapterId}
        `
      : [];
    const registrations = registrationEvents.map((event) => {
      let left: number | null = null;
      for (const part of partRows) {
        if (part.event_id !== event.id) continue;
        const seats = seatsLeft({
          capacity: part.capacity == null ? null : Number(part.capacity),
          held: Number(part.held ?? 0),
          taken: Number(part.taken ?? 0),
        });
        if (seats == null) continue;
        if (left == null || seats < left) left = seats;
      }
      return {
        eventId: event.id,
        title: event.title,
        sinceYesterday: Number(event.since_yesterday ?? 0),
        activeAttendees: Number(event.active_attendees ?? 0),
        seatsLeft: left,
      };
    });
    return {
      member: m,
      nextEvent: next,
      rsvp,
      openChecklist,
      tasks: homeTasks.week,
      overdueTasks: homeTasks.overdue,
      undatedTasks: homeTasks.undated,
      myTasks,
      quietSchools: quiet,
      clergyReminder: clergyReminderDue(today),
      clergyTaskExists: Boolean(clergyTask[0]),
      registrations,
    };
  });

export const addClergyCheckTask = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const m = await ctx(context.userId);
    assertEditor(m.role);
    const today = todayIn(m.timezone);
    if (!clergyReminderDue(today)) return { added: false };
    const dueOn = `${today.slice(0, 4)}-06-30`;
    const sql = await getSql();
    const existing = await sql<{ id: string }>`
      select id from tasks
      where chapter_id = ${m.chapterId} and title = ${CLERGY_CHECK_TITLE} and due_on = ${dueOn}
      limit 1
    `;
    if (existing[0]) return { added: false };
    await sql`
      insert into tasks (id, chapter_id, title, due_on, status, hat)
      values (${nid()}, ${m.chapterId}, ${CLERGY_CHECK_TITLE}, ${dueOn}, ${"open"}, ${"secretary"})
    `;
    return { added: true };
  });

export const searchAll = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((q: string) => q.trim())
  .handler(async ({ context, data: q }) => {
    const m = await ctx(context.userId);
    if (q.length < 2) return [] as { kind: string; id: string; label: string; hint: string }[];
    const sql = await getSql();
    const like = `%${q}%`;
    const seeContact = seesContactDetails(m.role);
    const people = seeContact
      ? await sql<{ id: string; display_name: string; email: string | null; matched_email: string | null; given_name: string | null; family_name: string | null; honorific: string | null; religious_title: string | null; academic_title: string | null; middle_name: string | null; suffix: string | null }>`
          select p.id, p.display_name, p.email, p.given_name, p.family_name, p.honorific, p.religious_title,
                 p.academic_title, coalesce(p.middle_name, p.middle_initial) as middle_name, p.suffix,
                 (
                   select e.email from person_emails e
                   where e.person_id = p.id and e.chapter_id = p.chapter_id and e.email ilike ${like}
                   order by e.created_at
                   limit 1
                 ) as matched_email
          from persons p
          where p.chapter_id = ${m.chapterId}
            and p.forgotten_at is null
            and (
              p.display_name ilike ${like}
              or coalesce(p.given_name,'') ilike ${like}
              or coalesce(p.family_name,'') ilike ${like}
              or coalesce(p.email,'') ilike ${like}
              or exists (
                select 1 from person_emails e
                where e.person_id = p.id and e.chapter_id = p.chapter_id and e.email ilike ${like}
              )
            )
          limit 6
        `
      : await sql<{ id: string; display_name: string; email: string | null; matched_email: string | null; given_name: string | null; family_name: string | null; honorific: string | null; religious_title: string | null; academic_title: string | null; middle_name: string | null; suffix: string | null }>`
          select p.id, p.display_name, null::text as email, p.given_name, p.family_name, p.honorific, p.religious_title,
                 p.academic_title, coalesce(p.middle_name, p.middle_initial) as middle_name, p.suffix,
                 null::text as matched_email
          from persons p
          where p.chapter_id = ${m.chapterId}
            and p.forgotten_at is null
            and (
              p.display_name ilike ${like}
              or coalesce(p.given_name,'') ilike ${like}
              or coalesce(p.family_name,'') ilike ${like}
            )
          limit 6
        `;
    const orgs = await sql<{ id: string; name: string; type_key: string }>`
      select id, name, type_key from organizations
      where chapter_id = ${m.chapterId} and name ilike ${like}
      limit 8
    `;
    return [
      ...people.map((p) => ({
        kind: "person" as const,
        id: p.id,
        label: listedName(p),
        hint: seeContact ? (p.matched_email ?? p.email ?? "Person") : "Person",
      })),
      ...orgs.map((o) => ({
        kind: "org" as const,
        id: o.id,
        label: o.name,
        hint: o.type_key.replaceAll("_", " "),
      })),
    ];
  });

const personInput = z.object({
  givenName: z.string().min(1),
  familyName: z.string().min(1),
  middleName: z.string().optional(),
  middleInitial: z.string().optional(),
  suffix: z.string().optional(),
  religiousTitle: z.string().optional(),
  academicTitle: z.string().optional(),
  postNominals: z.string().optional(),
  salutationOverride: z.string().optional(),
  email: z.string().optional(),
  phone: z.string().optional(),
  mobile: z.string().optional(),
  street: z.string().optional(),
  street2: z.string().optional(),
  city: z.string().optional(),
  state: z.string().optional(),
  postalCode: z.string().optional(),
  country: z.string().optional(),
  website: z.string().optional(),
  dietary: z.string().optional(),
  notes: z.string().optional(),
  roles: z.array(z.string()).min(1),
});

function readPeopleQuery(input: unknown): { role: string | null; tagId: string | null } {
  if (typeof input === "string") {
    const role = input.trim();
    return { role: role || null, tagId: null };
  }
  if (input && typeof input === "object") {
    const row = input as { role?: unknown; tagId?: unknown };
    const role = typeof row.role === "string" ? row.role.trim() : "";
    const tagId = typeof row.tagId === "string" ? row.tagId.trim() : "";
    return { role: role || null, tagId: tagId || null };
  }
  return { role: null, tagId: null };
}

export const listPeople = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(readPeopleQuery)
  .handler(async ({ context, data }) => {
    const role = data.role;
    const tagId = data.tagId;
    const m = await ctx(context.userId);
    const sql = await getSql();
    const rows = await sql<{
      id: string;
      display_name: string;
      email: string | null;
      city: string | null;
      last_touch_at: string | null;
      given_name: string | null;
      family_name: string | null;
      middle_name: string | null;
      suffix: string | null;
      honorific: string | null;
      religious_title: string | null;
      academic_title: string | null;
      post_nominals: string | null;
      status: string;
    }>`
      select p.id, p.display_name, p.email, p.city, p.last_touch_at,
             p.given_name, p.family_name, coalesce(p.middle_name, p.middle_initial) as middle_name, p.suffix,
             p.honorific, p.religious_title, p.academic_title, p.post_nominals, p.status
      from persons p
      where p.chapter_id = ${m.chapterId}
        and p.forgotten_at is null
        and (${role ?? null}::text is null or exists (
          select 1 from person_roles r where r.person_id = p.id and r.role_key = ${role ?? ""}
        ))
        and (${tagId ?? null}::text is null or exists (
          select 1 from person_tags pt
          join tags tg on tg.id = pt.tag_id and tg.chapter_id = ${m.chapterId}
          where pt.person_id = p.id and pt.tag_id = ${tagId ?? ""}
        ))
      order by coalesce(p.family_name, p.display_name), p.given_name, p.display_name
    `;
    const roles = await sql<{ person_id: string; role_key: string }>`
      select person_id, role_key from person_roles
      where person_id in (select id from persons where chapter_id = ${m.chapterId})
    `;
    const aff = await sql<{
      person_id: string;
      role_key: string;
      org_name: string | null;
    }>`
      select a.person_id, a.role_key, o.name as org_name
      from affiliations a
      left join organizations o on o.id = a.organization_id
      where a.chapter_id = ${m.chapterId} and a.is_current and a.is_primary
    `;
    const extraEmails = await sql<{ person_id: string; emails: unknown }>`
      select person_id, array_agg(email order by created_at) as emails
      from person_emails
      where chapter_id = ${m.chapterId}
      group by person_id
    `;
    const otherByPerson = new Map(extraEmails.map((row) => [row.person_id, asEmailList(row.emails)]));
    const seeContact = seesContactDetails(m.role);
    return rows.map((p) => ({
      ...p,
      display_name: listedName(p),
      email: seeContact ? p.email : null,
      roles: roles.filter((r) => r.person_id === p.id).map((r) => r.role_key),
      primary: aff.find((a) => a.person_id === p.id) ?? null,
      other_emails: seeContact ? (otherByPerson.get(p.id) ?? []) : [],
    }));
  });

export const getPerson = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((id: string) => id)
  .handler(async ({ context, data: id }) => {
    const m = await ctx(context.userId);
    const sql = await getSql();
    const rows = await sql<Row>`
      select * from persons where id = ${id} and chapter_id = ${m.chapterId}
    `;
    if (!rows[0]) throw new Error("Person not found");
    const source = rows[0];
    const safeEnvironment = safeEnvironmentView(m.role, readSafeEnvironment(source), todayIn(m.timezone));
    const person = personForRole(m.role, withoutSafeEnvironment(source));
    const roles = await sql<{ role_key: string }>`select role_key from person_roles where person_id = ${id}`;
    const affiliations = await sql<{
      id: string;
      role_key: string;
      is_primary: boolean;
      org_id: string | null;
      org_name: string | null;
    }>`
      select a.id, a.role_key, a.is_primary,
             a.organization_id as org_id, o.name as org_name
      from affiliations a
      left join organizations o on o.id = a.organization_id
      where a.person_id = ${id} and a.is_current
    `;
    const pastAffiliations = await sql<{
      role_key: string;
      org_name: string | null;
      started_on: string | null;
      ended_on: string | null;
    }>`
      select a.role_key, o.name as org_name, a.started_on, a.ended_on
      from affiliations a
      left join organizations o on o.id = a.organization_id
      where a.person_id = ${id} and a.chapter_id = ${m.chapterId} and a.is_current = false
      order by a.ended_on desc nulls last
    `;
    const gatherings = await sql<{
      event_id: string;
      title: string;
      type_key: string;
      guest_status: string | null;
      kind_key: string;
      starts_at: string | null;
      timezone: string | null;
      checked_in: boolean;
      registration_status: string | null;
    }>`
      select e.id as event_id, e.title, e.type_key, p.guest_status, p.kind_key, e.starts_at, e.timezone,
        p.checked_in_at is not null as checked_in, r.status as registration_status
      from participations p
      join events e on e.id = p.event_id
      left join registration_attendees a on a.id = p.registration_attendee_id and a.chapter_id = p.chapter_id
      left join registrations r on r.id = a.registration_id and r.chapter_id = a.chapter_id
      where p.person_id = ${id}
      order by e.starts_at desc nulls last
    `;
    const celebrated = await sql<{ id: string; title: string; starts_at: string | null }>`
      select id, title, starts_at from events where celebrant_id = ${id} and chapter_id = ${m.chapterId}
    `;
    const touches = await sql<{
      id: string;
      kind: string;
      happened_at: string;
      summary: string;
    }>`
      select id, kind, happened_at, summary from touches
      where person_id = ${id} order by happened_at desc limit 12
    `;
    // countsAsAttended: guest_status attended, or a check-in time.
    const attendanceRows = await sql<{ count: number; last_date: string | null }>`
      select count(distinct p.event_id)::int as count,
        max(to_char(e.starts_at at time zone ${m.timezone}, 'YYYY-MM-DD')) as last_date
      from participations p
      join events e on e.id = p.event_id and e.chapter_id = p.chapter_id
      where p.chapter_id = ${m.chapterId}
        and p.person_id = ${id}
        and p.party_type = 'person'
        and (p.guest_status = 'attended' or p.checked_in_at is not null)
    `;
    const attendance = {
      count: Number(attendanceRows[0]?.count ?? 0),
      lastDate: attendanceRows[0]?.last_date ?? null,
    };
    const tags = await sql<{ id: string; name: string }>`
      select t.id, t.name
      from person_tags pt
      join tags t on t.id = pt.tag_id and t.chapter_id = ${m.chapterId}
      where pt.person_id = ${id}
      order by lower(t.name), t.name
    `;
    return {
      person,
      safeEnvironment,
      roles: roles.map((r) => r.role_key),
      affiliations,
      pastAffiliations,
      gatherings,
      celebrated,
      touches: seesContactDetails(m.role) ? touches : touches.map((touch) => ({ ...touch, summary: "" })),
      attendance,
      tags,
    };
  });

export const createPerson = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    personInput.extend({
      partners: z.array(z.object({ organizationId: z.string(), roleKey: z.string() })).optional(),
    }).parse,
  )
  .handler(async ({ context, data }) => {
    const m = await ctx(context.userId);
    assertEditor(m.role);
    const email = lowerEmail(data.email);
    const given = data.givenName.trim();
    const family = data.familyName.trim();
    const mid = splitMiddle(data.middleName ?? data.middleInitial);
    const suffix = (data.suffix ?? "").trim() || null;
    const postNominals = postNominalsText(data.postNominals) || null;
    const salutationOverride = (data.salutationOverride ?? "").trim() || null;
    const honorific = composedHonorific(data.religiousTitle, data.academicTitle);
    const name = composePersonName({
      religiousTitle: data.religiousTitle,
      academicTitle: data.academicTitle,
      givenName: given,
      middleName: mid.middleName,
      familyName: family,
      suffix,
      postNominals,
    });
    return withTransaction(async (tx) => {
      if (email) {
        const dup = await findPersonByEmail(tx, m.chapterId, email);
        if (dup) {
          return { id: dup.id, duplicate: true, name: dup.display_name, reason: "email" as const };
        }
      } else {
        const dup = await tx<{ id: string; display_name: string }>`
          select id, display_name from persons
          where chapter_id = ${m.chapterId}
            and forgotten_at is null
            and (
              lower(display_name) = ${foldName(name)}
              or (
                lower(coalesce(given_name, '')) = ${foldName(given)}
                and lower(coalesce(family_name, '')) = ${foldName(family)}
              )
            )
        `;
        if (dup[0]) {
          return { id: dup[0].id, duplicate: true, name: dup[0].display_name, reason: "name" as const };
        }
      }
      const id = nid();
      try {
        await withSavepoint(tx, async () => {
          await tx`
            insert into persons (
              id, chapter_id, display_name, given_name, family_name, middle_name, middle_initial, suffix,
              honorific, religious_title, academic_title, post_nominals, salutation_override,
              email, phone, mobile, street, street2, city, state, postal_code, country, website, dietary, notes, created_by
            )
            values (
              ${id}, ${m.chapterId}, ${name}, ${given}, ${family}, ${mid.middleName}, ${mid.middleInitial}, ${suffix},
              ${honorific}, ${data.religiousTitle || null}, ${data.academicTitle || null}, ${postNominals}, ${salutationOverride},
              ${email}, ${data.phone || null}, ${data.mobile || null}, ${data.street || null}, ${data.street2 || null},
              ${data.city || null}, ${data.state || null}, ${data.postalCode || null},
              ${data.country || "United States"}, ${data.website || null}, ${data.dietary || null}, ${data.notes || null}, ${m.userId}
            )
          `;
        });
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        if (email) {
          const again = await findPersonByEmail(tx, m.chapterId, email);
          if (again) {
            return { id: again.id, duplicate: true, name: again.display_name, reason: "email" as const };
          }
        } else {
          const again = await tx<{ id: string; display_name: string }>`
            select id, display_name from persons
            where chapter_id = ${m.chapterId}
              and forgotten_at is null
              and lower(display_name) = ${foldName(name)}
          `;
          if (again[0]) {
            return { id: again[0].id, duplicate: true, name: again[0].display_name, reason: "name" as const };
          }
        }
        throw new Error("That person is already in the book.");
      }
      for (const r of data.roles) {
        await tx`insert into person_roles (person_id, role_key) values (${id}, ${r})`;
      }
      const seenOrg = new Set<string>();
      for (const p of data.partners ?? []) {
        if (!p.organizationId || seenOrg.has(p.organizationId)) continue;
        seenOrg.add(p.organizationId);
        const org = await tx<{ id: string }>`
          select id from organizations where id = ${p.organizationId} and chapter_id = ${m.chapterId}
        `;
        if (!org[0]) continue;
        try {
          await withSavepoint(tx, async () => {
            await tx`
              insert into affiliations (id, chapter_id, person_id, target_type, organization_id, role_key, is_primary)
              values (
                ${nid()}, ${m.chapterId}, ${id}, ${"organization"},
                ${p.organizationId}, ${p.roleKey || "other"}, ${false}
              )
            `;
          });
        } catch (err) {
          if (!isUniqueViolation(err)) throw err;
        }
      }
      return { id, duplicate: false };
    });
  });

export const updatePerson = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(personInput.extend({ id: z.string() }).parse)
  .handler(async ({ context, data }) => {
    const m = await ctx(context.userId);
    assertEditor(m.role);
    const sql = await getSql();
    await assertPersonOpen(sql, m.chapterId, data.id);
    const email = lowerEmail(data.email);
    const given = data.givenName.trim();
    const family = data.familyName.trim();
    const mid = splitMiddle(data.middleName ?? data.middleInitial);
    const suffix = (data.suffix ?? "").trim() || null;
    return withTransaction(async (tx) => {
      const currentRoles = await tx<{ role_key: string }>`
        select r.role_key from person_roles r
        join persons p on p.id = r.person_id and p.chapter_id = ${m.chapterId}
        where r.person_id = ${data.id}
      `;
      const roles = rolesToSave(
        data.roles,
        currentRoles.map((row) => row.role_key),
      );
      let postSource = data.postNominals;
      let saluteSource = data.salutationOverride;
      if (postSource === undefined || saluteSource === undefined) {
        const stored = await tx<{ post_nominals: string | null; salutation_override: string | null }>`
          select post_nominals, salutation_override from persons
          where id = ${data.id} and chapter_id = ${m.chapterId}
        `;
        if (!stored[0]) throw new Error("Person not found");
        if (postSource === undefined) postSource = stored[0].post_nominals ?? "";
        if (saluteSource === undefined) saluteSource = stored[0].salutation_override ?? "";
      }
      const postNominals = postNominalsText(postSource) || null;
      const salutationOverride = (saluteSource ?? "").trim() || null;
      const honorific = composedHonorific(data.religiousTitle, data.academicTitle);
      const name = composePersonName({
        religiousTitle: data.religiousTitle,
        academicTitle: data.academicTitle,
        givenName: given,
        middleName: mid.middleName,
        familyName: family,
        suffix,
        postNominals,
      });
      if (email) {
        const taken = await findPersonByEmail(tx, m.chapterId, email);
        if (taken && taken.id !== data.id) {
          throw new Error(`That email already belongs to ${taken.display_name}.`);
        }
        if (taken && taken.id === data.id && taken.via === "other") {
          await tx`
            delete from person_emails
            where person_id = ${data.id} and chapter_id = ${m.chapterId} and lower(email) = ${email}
          `;
        }
      } else {
        const taken = await tx<{ id: string; display_name: string }>`
          select id, display_name from persons
          where chapter_id = ${m.chapterId}
            and forgotten_at is null
            and id <> ${data.id}
            and (
              lower(display_name) = ${foldName(name)}
              or (
                lower(coalesce(given_name, '')) = ${foldName(given)}
                and lower(coalesce(family_name, '')) = ${foldName(family)}
              )
            )
        `;
        if (taken[0]) {
          throw new Error(`${taken[0].display_name} is already in the book. Add an email if this is someone else.`);
        }
      }
      await tx`
        update persons set
          display_name = ${name},
          given_name = ${given},
          family_name = ${family},
          middle_name = ${mid.middleName},
          middle_initial = ${mid.middleInitial},
          suffix = ${suffix},
          honorific = ${honorific},
          religious_title = ${data.religiousTitle || null},
          academic_title = ${data.academicTitle || null},
          email = ${lowerEmail(data.email)},
          phone = ${data.phone || null},
          mobile = ${data.mobile || null},
          street = ${data.street || null},
          street2 = ${data.street2 || null},
          city = ${data.city || null},
          state = ${data.state || null},
          postal_code = ${data.postalCode || null},
          country = ${data.country || null},
          website = ${data.website || null},
          dietary = ${data.dietary || null},
          notes = ${data.notes || null},
          post_nominals = ${postNominals},
          salutation_override = ${salutationOverride}
        where id = ${data.id} and chapter_id = ${m.chapterId}
      `;
      await tx`delete from person_roles where person_id = ${data.id}`;
      for (const r of roles) {
        await tx`insert into person_roles (person_id, role_key) values (${data.id}, ${r})`;
      }
      return { ok: true };
    });
  });

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const setPersonStatus = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      id: z.string(),
      status: z.string(),
      deceasedOn: z.string().optional(),
    }).parse,
  )
  .handler(async ({ context, data }) => {
    const m = await ctx(context.userId);
    assertEditor(m.role);
    if (!isPersonStatus(data.status)) throw new Error("Unknown status.");
    let deceasedOn: string | null = null;
    if (data.status === "deceased") {
      const raw = (data.deceasedOn ?? "").trim();
      if (raw && !isoDate.safeParse(raw).success) throw new Error("Enter a date as YYYY-MM-DD.");
      deceasedOn = raw || null;
    }
    const sql = await getSql();
    await assertPersonOpen(sql, m.chapterId, data.id);
    await sql`
      update persons set status = ${data.status}, deceased_on = ${deceasedOn}
      where id = ${data.id} and chapter_id = ${m.chapterId}
    `;
    return { ok: true };
  });

export const addAffiliation = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      personId: z.string(),
      organizationId: z.string(),
      roleKey: z.string(),
      isPrimary: z.boolean().optional(),
    }).parse,
  )
  .handler(async ({ context, data }) => {
    const m = await ctx(context.userId);
    assertEditor(m.role);
    const sql = await getSql();
    await assertPersonOpen(sql, m.chapterId, data.personId);
    const person = await sql<{ display_name: string }>`
      select display_name from persons where id = ${data.personId} and chapter_id = ${m.chapterId}
    `;
    if (!person[0]) throw new Error("Person not found.");
    const onFile = await sql<{ id: string; role_key: string; is_current: boolean }>`
      select id, role_key, is_current from affiliations
      where person_id = ${data.personId} and organization_id = ${data.organizationId} and is_current
    `;
    const sameOffice = onFile.find((a) => a.role_key === data.roleKey);
    if (sameOffice) {
      throw new Error(`${person[0].display_name} is already ${roleLabel(data.roleKey)} here.`);
    }
    if (onFile[0]) {
      throw new Error(
        `${person[0].display_name} is already ${roleLabel(onFile[0].role_key)} here. Remove that office first if this is a change.`,
      );
    }
    if (isSingularOffice(data.roleKey)) {
      const holder = await sql<{ display_name: string }>`
        select p.display_name from affiliations a
        join persons p on p.id = a.person_id
        where a.organization_id = ${data.organizationId} and a.role_key = ${data.roleKey} and a.is_current
      `;
      if (holder[0]) {
        throw new Error(
          `${roleLabel(data.roleKey)} is already ${holder[0].display_name}. Remove them first if this is a change.`,
        );
      }
    }
    try {
      await sql`
        insert into affiliations (id, chapter_id, person_id, target_type, organization_id, role_key, is_primary, started_on)
        values (
          ${nid()}, ${m.chapterId}, ${data.personId}, ${"organization"},
          ${data.organizationId}, ${data.roleKey}, ${data.isPrimary ?? false}, ${null}
        )
      `;
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new Error(`${person[0].display_name} is already ${roleLabel(data.roleKey)} here.`);
      }
      throw err;
    }
    return { ok: true };
  });

export const removeAffiliation = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.string() }).parse)
  .handler(async ({ context, data }) => {
    const m = await ctx(context.userId);
    assertEditor(m.role);
    const sql = await getSql();
    await sql`
      update affiliations set is_current = false, ended_on = ${todayIn(m.timezone)}
      where id = ${data.id} and chapter_id = ${m.chapterId}
    `;
    return { ok: true };
  });

export const setAffiliationStart = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.string(), startedOn: z.string() }).parse)
  .handler(async ({ context, data }) => {
    const m = await ctx(context.userId);
    assertEditor(m.role);
    const raw = data.startedOn.trim();
    if (raw && !isoDate.safeParse(raw).success) throw new Error("Enter a date as YYYY-MM-DD.");
    const sql = await getSql();
    await sql`
      update affiliations set started_on = ${raw || null}
      where id = ${data.id} and chapter_id = ${m.chapterId}
    `;
    return { ok: true };
  });

export const logTouch = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      kind: z.string(),
      summary: z.string().min(1),
      personId: z.string().optional(),
      organizationId: z.string().optional(),
      eventId: z.string().optional(),
    }).parse,
  )
  .handler(async ({ context, data }) => {
    const m = await ctx(context.userId);
    assertEditor(m.role);
    return withTransaction(async (tx) => {
      if (data.personId) await assertPersonOpen(tx, m.chapterId, data.personId);
      await tx`
        insert into touches (id, chapter_id, person_id, organization_id, kind, summary, event_id, author_id)
        values (
          ${nid()}, ${m.chapterId}, ${data.personId ?? null}, ${data.organizationId ?? null},
          ${data.kind}, ${data.summary.trim()}, ${data.eventId ?? null}, ${m.userId}
        )
      `;
      await bumpTouch(tx, { personId: data.personId, orgId: data.organizationId });
      return { ok: true };
    });
  });

export const listPartners = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((typeKey: string | undefined) => typeKey)
  .handler(async ({ context, data: typeKey }) => {
    const m = await ctx(context.userId);
    const sql = await getSql();
    return sql<{
      id: string;
      name: string;
      type_key: string;
      city: string | null;
      state: string | null;
      last_touch_at: string | null;
    }>`
      select o.id, o.name, o.type_key, o.city, o.state, o.last_touch_at
      from organizations o
      where o.chapter_id = ${m.chapterId}
        and (${typeKey ?? null}::text is null or o.type_key = ${typeKey ?? ""})
      order by o.name
    `;
  });

export const getOrganization = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((id: string) => id)
  .handler(async ({ context, data: id }) => {
    const m = await ctx(context.userId);
    const sql = await getSql();
    const rows = await sql<Row>`
      select o.*, p.name as diocese_name
      from organizations o
      left join organizations p on p.id = o.parent_id
      where o.id = ${id} and o.chapter_id = ${m.chapterId}
    `;
    if (!rows[0]) throw new Error("Partner not found");
    const contacts = await sql<{
      id: string;
      person_id: string;
      display_name: string;
      given_name: string | null;
      family_name: string | null;
      middle_name: string | null;
      suffix: string | null;
      honorific: string | null;
      religious_title: string | null;
      academic_title: string | null;
      role_key: string;
      email: string | null;
      phone: string | null;
      is_primary: boolean;
      started_on: string | null;
      status: string;
    }>`
      select a.id, a.person_id, p.display_name, p.given_name, p.family_name,
             coalesce(p.middle_name, p.middle_initial) as middle_name, p.suffix,
             p.honorific, p.religious_title, p.academic_title, a.role_key, p.email, p.phone, a.is_primary,
             a.started_on, p.status
      from affiliations a
      join persons p on p.id = a.person_id
      where a.organization_id = ${id} and a.is_current
      order by a.is_primary desc, p.family_name, p.given_name
    `;
    const hosted = await sql<{ id: string; title: string; starts_at: string | null }>`
      select id, title, starts_at from events
      where venue_organization_id = ${id} or id in (
        select event_id from event_slots where slot_key = 'host_parish' and organization_id = ${id}
      )
      order by starts_at desc nulls last
    `;
    const children = await sql<{ id: string; name: string; type_key: string }>`
      select id, name, type_key from organizations
      where parent_id = ${id}
      order by name
    `;
    const groups = await sql<{
      event_id: string;
      title: string;
      party_size: number;
      guest_status: string | null;
      lead_name: string | null;
    }>`
      select p.event_id, e.title, p.party_size, p.guest_status, pe.display_name as lead_name
      from participations p
      join events e on e.id = p.event_id
      left join persons pe on pe.id = p.person_id
      where p.organization_id = ${id} and p.kind_key = 'group_lead'
      order by e.starts_at desc nulls last
    `;
    // countsAsAttended, for anyone with a current or past affiliation here.
    const cameRows = await sql<{ count: number }>`
      select count(distinct a.person_id)::int as count
      from affiliations a
      join persons pe on pe.id = a.person_id and pe.chapter_id = a.chapter_id
      where a.chapter_id = ${m.chapterId}
        and a.organization_id = ${id}
        and exists (
          select 1
          from participations p
          join events e on e.id = p.event_id and e.chapter_id = p.chapter_id
          where p.chapter_id = a.chapter_id
            and p.person_id = a.person_id
            and p.party_type = 'person'
            and (p.guest_status = 'attended' or p.checked_in_at is not null)
        )
    `;
    return {
      org: organizationForRole(m.role, rows[0]),
      contacts: contacts.map((c) => ({
        ...c,
        display_name: listedName(c),
        email: seesContactDetails(m.role) ? c.email : null,
        phone: seesContactDetails(m.role) ? c.phone : null,
      })),
      hosted,
      children,
      groups,
      peopleCount: Number(cameRows[0]?.count ?? 0),
    };
  });

export const createOrganization = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      name: z.string().min(1),
      typeKey: z.string(),
      city: z.string().optional(),
      state: z.string().optional(),
      country: z.string().optional(),
      parentId: z.string().optional(),
      street: z.string().optional(),
      street2: z.string().optional(),
      postalCode: z.string().optional(),
      website: z.string().optional(),
      mainEmail: z.string().optional(),
      mainPhone: z.string().optional(),
      notes: z.string().optional(),
      people: z.array(z.object({ personId: z.string(), roleKey: z.string() })).optional(),
    }).parse,
  )
  .handler(async ({ context, data }) => {
    const m = await ctx(context.userId);
    assertEditor(m.role);
    const name = data.name.trim();
    const city = (data.city ?? "").trim();
    const schoolish = data.typeKey === "high_school" || data.typeKey === "university";
    return withTransaction(async (tx) => {
      const dup = await tx<{ id: string; name: string }>`
        select id, name from organizations
        where chapter_id = ${m.chapterId}
          and lower(name) = ${foldName(name)}
          and lower(coalesce(city, '')) = ${city.toLowerCase()}
      `;
      if (dup[0]) {
        throw new Error(
          city ? `${dup[0].name} is already a partner in ${city}.` : `${dup[0].name} is already a partner.`,
        );
      }
      const id = nid();
      try {
        await tx`
          insert into organizations (
            id, chapter_id, name, type_key, parent_id, street, street2, city, state, postal_code, country,
            website, main_email, main_phone, notes, is_venue, is_invitation_partner, preferred_door
          )
          values (
            ${id}, ${m.chapterId}, ${data.name.trim()}, ${data.typeKey}, ${data.parentId ?? null},
            ${data.street?.trim() || null}, ${data.street2?.trim() || null},
            ${data.city || null}, ${data.state || null}, ${data.postalCode?.trim() || null},
            ${data.country || "United States"},
            ${data.website?.trim() || null}, ${lowerEmail(data.mainEmail)}, ${data.mainPhone || null},
            ${data.notes?.trim() || null},
            ${data.typeKey !== "diocese" && data.typeKey !== "high_school"}, ${true},
            ${schoolish ? "science_chair" : null}
          )
        `;
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw new Error(
            city ? `${name} is already a partner in ${city}.` : `${name} is already a partner.`,
          );
        }
        throw err;
      }
      const seen = new Set<string>();
      for (const p of data.people ?? []) {
        if (!p.personId || seen.has(p.personId)) continue;
        seen.add(p.personId);
        const exists = await tx<{ id: string }>`
          select id from persons where id = ${p.personId} and chapter_id = ${m.chapterId}
        `;
        if (!exists[0]) continue;
        try {
          await withSavepoint(tx, async () => {
            await tx`
              insert into affiliations (id, chapter_id, person_id, target_type, organization_id, role_key, is_primary)
              values (
                ${nid()}, ${m.chapterId}, ${p.personId}, ${"organization"},
                ${id}, ${p.roleKey || "other"}, ${false}
              )
            `;
          });
        } catch (err) {
          if (!isUniqueViolation(err)) throw err;
        }
      }
      return { id };
    });
  });

export const updateOrganization = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      id: z.string(),
      name: z.string().min(1),
      city: z.string().optional(),
      state: z.string().optional(),
      country: z.string().optional(),
      street: z.string().optional(),
      street2: z.string().optional(),
      postalCode: z.string().optional(),
      website: z.string().optional(),
      mainEmail: z.string().optional(),
      mainPhone: z.string().optional(),
      capacityChurch: z.number().optional(),
      capacityHall: z.number().optional(),
      typicalMassTimes: z.string().optional(),
      bulletinDeadline: z.string().optional(),
      hallNotes: z.string().optional(),
      parkingNotes: z.string().optional(),
      liturgicalNotes: z.string().optional(),
      preferredDoor: z.string().optional(),
      scienceDeptNotes: z.string().optional(),
      canBus: z.string().optional(),
      calendarNotes: z.string().optional(),
      notes: z.string().optional(),
    }).parse,
  )
  .handler(async ({ context, data }) => {
    const m = await ctx(context.userId);
    assertEditor(m.role);
    const sql = await getSql();
    const name = data.name.trim();
    const city = (data.city ?? "").trim();
    const dup = await sql<{ id: string; name: string }>`
      select id, name from organizations
      where chapter_id = ${m.chapterId}
        and id <> ${data.id}
        and lower(name) = ${foldName(name)}
        and lower(coalesce(city, '')) = ${city.toLowerCase()}
    `;
    if (dup[0]) {
      throw new Error(
        city ? `${dup[0].name} is already a partner in ${city}.` : `${dup[0].name} is already a partner.`,
      );
    }
    await sql`
      update organizations set
        name = ${name},
        street = ${data.street?.trim() || null},
        street2 = ${data.street2?.trim() || null},
        city = ${data.city || null},
        state = ${data.state || null},
        postal_code = ${data.postalCode?.trim() || null},
        country = ${data.country || null},
        website = ${data.website?.trim() || null},
        main_email = ${lowerEmail(data.mainEmail)},
        main_phone = ${data.mainPhone || null},
        capacity_church = ${data.capacityChurch ?? null},
        capacity_hall = ${data.capacityHall ?? null},
        typical_mass_times = ${data.typicalMassTimes || null},
        bulletin_deadline = ${data.bulletinDeadline || null},
        hall_notes = ${data.hallNotes || null},
        parking_notes = ${data.parkingNotes || null},
        liturgical_notes = ${data.liturgicalNotes || null},
        preferred_door = ${data.preferredDoor || null},
        science_dept_notes = ${data.scienceDeptNotes || null},
        can_bus_students = ${data.canBus || null},
        academic_calendar_notes = ${data.calendarNotes || null},
        notes = ${data.notes || null}
      where id = ${data.id} and chapter_id = ${m.chapterId}
    `;
    return { ok: true };
  });

export const listDioceses = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const m = await ctx(context.userId);
    const sql = await getSql();
    return sql<{ id: string; name: string }>`
      select id, name from organizations where chapter_id = ${m.chapterId} and type_key = 'diocese' order by name
    `;
  });

export const listParishes = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const m = await ctx(context.userId);
    const sql = await getSql();
    return sql<{ id: string; name: string }>`
      select id, name from organizations
      where chapter_id = ${m.chapterId} and type_key in ('parish', 'university')
      order by name
    `;
  });

async function spawnChecklist(
  sql: Awaited<ReturnType<typeof getSql>>,
  chapterId: string,
  eventId: string,
  typeKey: string,
  startsAt: string | null,
) {
  const items = typeKey === "conference" ? CONFERENCE_CHECKLIST : GOLD_MASS_CHECKLIST;
  const base = startsAt ?? new Date().toISOString();
  for (const item of items) {
    await sql`
      insert into tasks (id, chapter_id, title, due_on, status, event_id, checklist_key, hat)
      values (
        ${nid()}, ${chapterId}, ${item.title},
        ${addDays(base.slice(0, 10), item.offsetDays)},
        ${"open"}, ${eventId}, ${item.key}, ${item.hat}
      )
    `;
  }
}

export const listEvents = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const m = await ctx(context.userId);
    const sql = await getSql();
    return sql<{
      id: string;
      title: string;
      type_key: string;
      status: string;
      admission: string;
      starts_at: string | null;
      timezone: string | null;
      venue_name: string | null;
    }>`
      select e.id, e.title, e.type_key, e.status, e.admission, e.starts_at, e.timezone, o.name as venue_name
      from events e
      left join organizations o on o.id = e.venue_organization_id
      where e.chapter_id = ${m.chapterId}
      order by e.starts_at desc nulls last
    `;
  });

async function readDoorUndoIds(
  sql: Awaited<ReturnType<typeof getSql>>,
  chapterId: string,
  eventId: string,
): Promise<string[]> {
  const rows = await sql<{ action: string; detail: unknown }>`
    select action, detail from audit_log
    where chapter_id = ${chapterId} and entity = 'event' and entity_id = ${eventId}
      and action in ('door_closed', 'door_reopened')
    order by at desc, id desc
  `;
  return doorUndoIds(rows);
}

export const getEvent = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((id: string) => id)
  .handler(async ({ context, data: id }) => {
    const m = await ctx(context.userId);
    const sql = await getSql();
    const rows = await sql<Row>`
      select e.*, o.name as venue_name, p.display_name as celebrant_name
      from events e
      left join organizations o on o.id = e.venue_organization_id
      left join persons p on p.id = e.celebrant_id
      where e.id = ${id} and e.chapter_id = ${m.chapterId}
    `;
    if (!rows[0]) throw new Error("Event not found");
    const slots = await sql<{ slot_key: string; text_value: string | null; person_id: string | null; organization_id: string | null }>`
      select slot_key, text_value, person_id, organization_id from event_slots where event_id = ${id}
    `;
    const pieces = await sql<{
      id: string;
      kind_key: string;
      title: string | null;
      location: string | null;
      speaker_person_id: string | null;
      speaker_name: string | null;
    }>`
      select pp.id, pp.kind_key, pp.title, pp.location, pp.speaker_person_id, pe.display_name as speaker_name
      from program_pieces pp
      left join persons pe on pe.id = pp.speaker_person_id
      where pp.event_id = ${id}
      order by pp.sort_order
    `;
    const sessions = await sql<{ id: string; title: string; room: string | null; speaker_person_id: string | null }>`
      select id, title, room, speaker_person_id from event_sessions where event_id = ${id} order by sort_order
    `;
    const taskRows = await sql<{
      id: string;
      title: string;
      due_on: string | null;
      status: string;
      checklist_key: string | null;
      hat: string | null;
      assignee_user_id: string | null;
      assignee_user_name: string | null;
      assignee_email: string | null;
    }>`
      select t.id, t.title, t.due_on, t.status, t.checklist_key, t.hat, t.assignee_user_id,
        u.name as assignee_user_name, u.email as assignee_email
      from tasks t
      left join "user" u on u.id = t.assignee_user_id
      where t.event_id = ${id} and t.chapter_id = ${m.chapterId}
      order by t.due_on nulls last
    `;
    const tasks = tasksForRole(m.role, taskRows);
    const counts = await sql<{ guest_status: string | null; n: number }>`
      select guest_status, coalesce(sum(party_size), 0)::int as n from participations
      where event_id = ${id} and party_type = 'person' and guest_status is not null
      group by guest_status
    `;
    const undoIds = await readDoorUndoIds(sql, m.chapterId, id);
    const door = await sql<{ waiting: number; undo: number }>`
      select
        count(*) filter (where guest_status = 'attending')::int as waiting,
        count(*) filter (where guest_status = 'no_show' and id = any(${undoIds}::text[]))::int as undo
      from participations
      where event_id = ${id} and chapter_id = ${m.chapterId} and party_type = 'person'
    `;
    const companion = await sql<{ id: string; title: string }>`
      select e.id, e.title from event_links l
      join events e on e.id = case when l.event_id_a = ${id} then l.event_id_b else l.event_id_a end
      where l.event_id_a = ${id} or l.event_id_b = ${id}
    `;
    const start = await sql<{ d: string | null }>`
      select to_char(starts_at at time zone timezone, 'YYYY-MM-DD') as d
      from events
      where id = ${id} and chapter_id = ${m.chapterId}
    `;
    return {
      event: rows[0],
      slots,
      pieces,
      sessions,
      tasks,
      role: m.role,
      counts,
      door: { waiting: door[0]?.waiting ?? 0, undo: door[0]?.undo ?? 0 },
      companion: companion[0] ?? null,
      checklistStart: start[0]?.d ?? null,
    };
  });

export const createEvent = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      typeKey: z.enum(["gold_mass", "conference"]),
      title: z.string().min(1),
      startsAt: z.string().optional(),
      venueOrganizationId: z.string().optional(),
      venueDetail: z.string().optional(),
      occasion: z.string().optional(),
      hostParishId: z.string().optional(),
      theme: z.string().optional(),
      companionEventId: z.string().optional(),
      admission: z.enum(["private", "free", "paid"]).optional(),
      webPage: z.boolean().optional(),
    }).parse,
  )
  .handler(async ({ context, data }) => {
    const m = await ctx(context.userId);
    assertEditor(m.role);
    const id = nid();
    const venue = data.hostParishId || data.venueOrganizationId || null;
    const title = data.title.trim();
    return withTransaction(async (tx) => {
      const sameTitle = await tx<{ id: string; title: string }>`
        select id, title from events
        where chapter_id = ${m.chapterId}
          and lower(title) = ${foldName(title)}
          and status <> 'cancelled'
      `;
      if (sameTitle[0]) {
        throw new Error(`${sameTitle[0].title} is already on the calendar.`);
      }
      try {
        await tx`
          insert into events (id, chapter_id, type_key, title, status, admission, starts_at, timezone, venue_organization_id, venue_detail)
          values (
            ${id}, ${m.chapterId}, ${data.typeKey}, ${title}, ${"planning"}, ${data.admission ?? "free"},
            ${data.startsAt || null}, ${m.timezone}, ${venue}, ${data.venueDetail || null}
          )
        `;
      } catch (err) {
        if (isUniqueViolation(err)) throw new Error(`${title} is already on the calendar.`);
        throw err;
      }
      if (data.typeKey === "gold_mass") {
        await tx`
          insert into event_slots (event_id, slot_key, text_value, organization_id)
          values (${id}, ${"liturgical_occasion"}, ${data.occasion || "st_albert"}, null)
        `;
        if (data.hostParishId) {
          await tx`
            insert into event_slots (event_id, slot_key, organization_id)
            values (${id}, ${"host_parish"}, ${data.hostParishId})
          `;
        }
      }
      if (data.theme) {
        await tx`insert into event_slots (event_id, slot_key, text_value) values (${id}, ${"theme"}, ${data.theme})`;
      }
      if (data.companionEventId) {
        const a = data.companionEventId < id ? data.companionEventId : id;
        const b = data.companionEventId < id ? id : data.companionEventId;
        await tx`insert into event_links (event_id_a, event_id_b) values (${a}, ${b})`;
      }
      await spawnChecklist(tx, m.chapterId, id, data.typeKey, data.startsAt || null);
      if (data.webPage) await ensureEventWebPage(tx, m.chapterId, id);
      return { id };
    });
  });

export const updateEvent = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      id: z.string(),
      title: z.string().trim().min(1).max(200).optional(),
      status: z.string().optional(),
      startsAt: z.string().optional(),
      endsAt: z.string().nullable().optional(),
      venueOrganizationId: z.string().nullable().optional(),
      venueDetail: z.string().optional(),
      celebrantId: z.string().nullable().optional(),
      summary: z.string().optional(),
      internalNotes: z.string().optional(),
      occasion: z.string().optional(),
      hostParishId: z.string().nullable().optional(),
      homilistId: z.string().nullable().optional(),
      intendedAudience: z.string().optional(),
      theme: z.string().optional(),
      admission: z.enum(["private", "free", "paid"]).optional(),
    }).parse,
  )
  .handler(async ({ context, data }) => {
    const m = await ctx(context.userId);
    assertEditor(m.role);
    return withTransaction(async (tx) => {
      const cur = await tx<{
        title: string;
        status: string;
        type_key: string;
        starts_at: string | null;
        ends_at: string | null;
        venue_organization_id: string | null;
        venue_detail: string | null;
      }>`
        select title, status, type_key, starts_at, ends_at, venue_organization_id, venue_detail from events where id = ${data.id} and chapter_id = ${m.chapterId}
      `;
      if (!cur[0]) throw new Error("Event not found");
      if (data.startsAt !== undefined || data.endsAt !== undefined) {
        const problem = eventTimesProblem(
          data.startsAt ?? cur[0].starts_at,
          data.endsAt === undefined ? cur[0].ends_at : data.endsAt,
        );
        if (problem) throw new Error(problem);
      }
      const nextTitle = data.title ?? cur[0].title;
      const nextStatus = data.status ?? cur[0].status;
      if (nextStatus !== "cancelled" && (nextTitle !== cur[0].title || cur[0].status === "cancelled")) {
        const sameTitle = await tx<{ title: string }>`
          select title from events
          where chapter_id = ${m.chapterId}
            and lower(title) = ${foldName(nextTitle)}
            and status <> 'cancelled'
            and id <> ${data.id}
        `;
        if (sameTitle[0]) throw new Error(`${sameTitle[0].title} is already on the calendar.`);
      }
      if (data.status === "confirmed" || data.status === "complete") {
        const starts = data.startsAt ?? cur[0].starts_at;
        const venue = data.venueOrganizationId !== undefined ? data.venueOrganizationId : cur[0].venue_organization_id;
        const detail = data.venueDetail !== undefined ? data.venueDetail : cur[0].venue_detail;
        const host = await tx<{ organization_id: string | null }>`
          select organization_id from event_slots where event_id = ${data.id} and slot_key = 'host_parish'
        `;
        const hostId = data.hostParishId !== undefined ? data.hostParishId : host[0]?.organization_id;
        if (!starts) throw new Error("Set a date before confirming.");
        if (!venue && !detail) throw new Error("Set a venue before confirming.");
        if (cur[0].type_key === "gold_mass" && !hostId) throw new Error("Set host parish before confirming.");
      }
      const storedCelebrant =
        data.celebrantId === undefined
          ? (
              await tx<{ celebrant_id: string | null }>`
                select celebrant_id from events where id = ${data.id}
              `
            )[0]?.celebrant_id
          : data.celebrantId;
      try {
        await tx`
          update events set
            title = coalesce(${data.title ?? null}, title),
            status = coalesce(${data.status ?? null}, status),
            admission = coalesce(${data.admission ?? null}, admission),
            starts_at = coalesce(${data.startsAt ?? null}, starts_at),
            ends_at = case when ${data.endsAt !== undefined}::boolean then ${data.endsAt ?? null}::timestamptz else ends_at end,
            venue_organization_id = ${data.venueOrganizationId === undefined ? cur[0].venue_organization_id : data.venueOrganizationId},
            venue_detail = coalesce(${data.venueDetail ?? null}, venue_detail),
            celebrant_id = ${storedCelebrant},
            summary = coalesce(${data.summary ?? null}, summary),
            internal_notes = coalesce(${data.internalNotes ?? null}, internal_notes)
          where id = ${data.id} and chapter_id = ${m.chapterId}
        `;
      } catch (err) {
        if (isUniqueViolation(err)) throw new Error(`${nextTitle} is already on the calendar.`);
        throw err;
      }
      async function upsertSlot(key: string, text: string | null, person: string | null, org: string | null) {
        await tx`delete from event_slots where event_id = ${data.id} and slot_key = ${key}`;
        if (text || person || org) {
          await tx`
            insert into event_slots (event_id, slot_key, text_value, person_id, organization_id)
            values (${data.id}, ${key}, ${text}, ${person}, ${org})
          `;
        }
      }
      if (data.occasion) await upsertSlot("liturgical_occasion", data.occasion, null, null);
      if (data.hostParishId !== undefined) await upsertSlot("host_parish", null, null, data.hostParishId);
      if (data.homilistId !== undefined) await upsertSlot("homilist", null, data.homilistId, null);
      if (data.intendedAudience !== undefined) await upsertSlot("intended_audience", data.intendedAudience || null, null, null);
      if (data.theme !== undefined) await upsertSlot("theme", data.theme || null, null, null);
      return { ok: true };
    });
  });

export const addProgramPiece = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      eventId: z.string(),
      kindKey: z.string(),
      title: z.string().optional(),
      location: z.string().optional(),
      speakerPersonId: z.string().optional(),
    }).parse,
  )
  .handler(async ({ context, data }) => {
    const m = await ctx(context.userId);
    assertEditor(m.role);
    const sql = await getSql();
    await sql`
      insert into program_pieces (id, event_id, kind_key, title, location, speaker_person_id, sort_order)
      values (${nid()}, ${data.eventId}, ${data.kindKey}, ${data.title || null}, ${data.location || null}, ${data.speakerPersonId || null}, 10)
    `;
    return { ok: true };
  });

export const addSession = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ eventId: z.string(), title: z.string().min(1), room: z.string().optional() }).parse)
  .handler(async ({ context, data }) => {
    const m = await ctx(context.userId);
    assertEditor(m.role);
    const sql = await getSql();
    await sql`
      insert into event_sessions (id, event_id, title, room, sort_order)
      values (${nid()}, ${data.eventId}, ${data.title}, ${data.room || null}, 10)
    `;
    return { ok: true };
  });

export const setTaskStatus = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.string(), status: z.enum(["open", "done", "skipped"]) }).parse)
  .handler(async ({ context, data }) => {
    const m = await ctx(context.userId);
    assertEditor(m.role);
    const sql = await getSql();
    await sql`update tasks set status = ${data.status} where id = ${data.id} and chapter_id = ${m.chapterId}`;
    return { ok: true };
  });

export const addMissingChecklistItems = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ eventId: z.string() }).parse)
  .handler(async ({ context, data }) => {
    const m = await ctx(context.userId);
    assertEditor(m.role);
    return withTransaction(async (tx) => {
      const rows = await tx<{ type_key: string; d: string | null }>`
        select type_key, to_char(starts_at at time zone timezone, 'YYYY-MM-DD') as d
        from events
        where id = ${data.eventId} and chapter_id = ${m.chapterId}
      `;
      if (!rows[0]) throw new Error("Event not found");
      if (!rows[0].d) throw new Error("Set the event's date first.");
      const existing = await tx<{ checklist_key: string | null }>`
        select checklist_key from tasks where event_id = ${data.eventId}
      `;
      const missing = missingChecklistItems(
        rows[0].type_key,
        rows[0].d,
        existing.map((task) => task.checklist_key),
      );
      for (const item of missing) {
        await tx`
          insert into tasks (id, chapter_id, title, due_on, status, event_id, checklist_key, hat)
          values (
            ${nid()}, ${m.chapterId}, ${item.title},
            ${item.dueOn},
            ${"open"}, ${data.eventId}, ${item.key}, ${item.hat}
          )
        `;
      }
      return { added: missing.length };
    });
  });

export const setTaskDueOn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.string(), dueOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).parse)
  .handler(async ({ context, data }) => {
    const m = await ctx(context.userId);
    assertEditor(m.role);
    const sql = await getSql();
    await sql`
      update tasks set due_on = ${data.dueOn}
      where id = ${data.id} and chapter_id = ${m.chapterId}
    `;
    return { ok: true };
  });

/** Throws "Event not found" unless the event belongs to this chapter. */
async function assertChapterEvent(
  sql: Awaited<ReturnType<typeof getSql>>,
  chapterId: string,
  eventId: string,
) {
  const rows = await sql<{ id: string }>`
    select id from events where id = ${eventId} and chapter_id = ${chapterId}
  `;
  if (!rows[0]) throw new Error("Event not found");
}

export const cloneEvent = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ eventId: z.string() }).parse)
  .handler(async ({ context, data }) => {
    const m = await ctx(context.userId);
    assertEditor(m.role);
    return withTransaction(async (tx) => {
      const ev = await tx<Record<string, string | null>>`
        select * from events where id = ${data.eventId} and chapter_id = ${m.chapterId}
      `;
      if (!ev[0]) throw new Error("Event not found");
      const src = ev[0];
      const id = nid();
      let title = src.title ?? "Gathering";
      let starts: string | null = src.starts_at;
      let year = new Date().getFullYear() + 1;
      if (starts) {
        const d = new Date(starts);
        d.setFullYear(d.getFullYear() + 1);
        year = d.getFullYear();
        starts = d.toISOString();
      }
      title = title.replace(/20\d{2}/, String(year));
      if (!/20\d{2}/.test(title)) title = `${title}, ${year}`;
      const clash = await tx<{ id: string }>`
        select id from events
        where chapter_id = ${m.chapterId} and lower(title) = ${foldName(title)} and status <> 'cancelled'
      `;
      if (clash[0]) {
        title = `${title} (copy)`;
      }
      await tx`
        insert into events (id, chapter_id, type_key, title, status, admission, starts_at, timezone, venue_organization_id, venue_detail, celebrant_id, cloned_from_id)
        values (
          ${id}, ${m.chapterId}, ${src.type_key}, ${title}, ${"idea"}, ${src.admission === "private" ? "private" : "free"}, ${starts}, ${src.timezone},
          ${src.venue_organization_id}, ${src.venue_detail}, ${src.celebrant_id}, ${data.eventId}
        )
      `;
      const slots = await tx<{ slot_key: string; text_value: string | null; person_id: string | null; organization_id: string | null }>`
        select slot_key, text_value, person_id, organization_id from event_slots where event_id = ${data.eventId}
      `;
      for (const s of slots) {
        await tx`
          insert into event_slots (event_id, slot_key, text_value, person_id, organization_id)
          values (${id}, ${s.slot_key}, ${s.text_value}, ${s.person_id}, ${s.organization_id})
        `;
      }
      const pieces = await tx<{ kind_key: string; title: string | null; location: string | null }>`
        select kind_key, title, location from program_pieces where event_id = ${data.eventId}
      `;
      let i = 0;
      for (const p of pieces) {
        await tx`
          insert into program_pieces (id, event_id, kind_key, title, location, sort_order)
          values (${nid()}, ${id}, ${p.kind_key}, ${p.title}, ${p.location}, ${i++})
        `;
      }
      await spawnChecklist(tx, m.chapterId, id, src.type_key ?? "gold_mass", starts);
      const guests = await tx<{
        party_type: string;
        person_id: string | null;
        organization_id: string | null;
        kind_key: string;
        party_size: number;
        guest_name: string | null;
        coming_to_mass: boolean;
        coming_to_dinner: boolean;
        coming_to_lecture: boolean;
      }>`
        select p.party_type, p.person_id, p.organization_id, p.kind_key, p.party_size, p.guest_name,
               p.coming_to_mass, p.coming_to_dinner, p.coming_to_lecture
        from participations p
        left join persons pe on pe.id = p.person_id
        where p.event_id = ${data.eventId}
          and (
            (p.kind_key in ('guest','group_lead') and p.guest_status in ('attended','attending'))
            or p.kind_key = 'org_publicity'
          )
          and (pe.id is null or (pe.forgotten_at is null and pe.status not in ('deceased', 'do_not_contact')))
      `;
      for (const g of guests) {
        await tx`
          insert into participations (
            id, chapter_id, event_id, party_type, person_id, organization_id, kind_key, guest_status, publicity_status, party_size, source,
            guest_name, coming_to_mass, coming_to_dinner, coming_to_lecture
          )
          values (
            ${nid()}, ${m.chapterId}, ${id}, ${g.party_type}, ${g.person_id}, ${g.organization_id}, ${g.kind_key},
            ${g.kind_key === "org_publicity" ? null : "no_response"},
            ${g.kind_key === "org_publicity" ? "asked" : null},
            ${g.party_size}, ${"invite"}, ${g.guest_name},
            ${g.coming_to_mass ?? true}, ${g.coming_to_dinner ?? false}, ${g.coming_to_lecture ?? false}
          )
        `;
      }
      return { id, warnedCelebrant: Boolean(src.celebrant_id) };
    });
  });

export const listInvites = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((eventId: string) => eventId)
  .handler(async ({ context, data: eventId }) => {
    const m = await ctx(context.userId);
    const sql = await getSql();
    const people = await sql<{
      id: string;
      person_id: string | null;
      display_name: string | null;
      given_name: string | null;
      family_name: string | null;
      middle_name: string | null;
      suffix: string | null;
      honorific: string | null;
      religious_title: string | null;
      academic_title: string | null;
      kind_key: string;
      guest_status: string | null;
      party_size: number;
      org_name: string | null;
      dietary: string | null;
      person_dietary: string | null;
      guest_name: string | null;
      coming_to_mass: boolean;
      coming_to_dinner: boolean;
      coming_to_lecture: boolean;
    }>`
      select p.id, p.person_id, pe.display_name, pe.given_name, pe.family_name,
             coalesce(pe.middle_name, pe.middle_initial) as middle_name, pe.suffix,
             pe.honorific, pe.religious_title, pe.academic_title,
             p.kind_key, p.guest_status, p.party_size,
             o.name as org_name, p.dietary_for_this_event as dietary, pe.dietary as person_dietary,
             p.guest_name, p.coming_to_mass, p.coming_to_dinner, p.coming_to_lecture
      from participations p
      join events e on e.id = p.event_id and e.chapter_id = ${m.chapterId}
      left join persons pe on pe.id = p.person_id
      left join organizations o on o.id = p.organization_id
      where p.event_id = ${eventId} and p.party_type = 'person'
      order by pe.family_name, pe.given_name, pe.display_name
    `;
    const partners = await sql<{
      id: string;
      organization_id: string | null;
      name: string | null;
      type_key: string | null;
      publicity_status: string | null;
    }>`
      select p.id, p.organization_id, o.name, o.type_key, p.publicity_status
      from participations p
      join events e on e.id = p.event_id and e.chapter_id = ${m.chapterId}
      left join organizations o on o.id = p.organization_id
      where p.event_id = ${eventId} and p.party_type = 'organization'
    `;
    // Own select so the chapter-scope test still sees exactly two participation joins.
    const titled = await sql<{ title: string | null }>`
      select title from events where id = ${eventId} and chapter_id = ${m.chapterId}
    `;
    // Separate select. Another event join here would fail the chapter-scope count.
    const missingConsent = await sql<{ id: string }>`
      select p.id
      from participations p
      join registration_attendees a
        on a.id = p.registration_attendee_id and a.chapter_id = p.chapter_id
      left join guardian_consents g
        on g.attendee_id = a.id and g.chapter_id = a.chapter_id
      where p.event_id = ${eventId}
        and p.chapter_id = ${m.chapterId}
        and a.is_minor
        and a.cancelled_at is null
        and g.id is null
    `;
    const missingConsentIds = new Set(missingConsent.map((row) => row.id));
    // Separate select. Another event join here would fail the chapter-scope count.
    const throughRegistration = await sql<{
      id: string;
      attendee_id: string;
      cancelled: boolean;
      status: string;
      created_at: string;
      hold_hours: number | string | null;
    }>`
      select p.id, a.id as attendee_id, a.cancelled_at is not null as cancelled, r.status,
        to_char(r.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as created_at,
        rp.hold_hours
      from participations p
      join registration_attendees a
        on a.id = p.registration_attendee_id and a.chapter_id = p.chapter_id
      join registrations r on r.id = a.registration_id and r.chapter_id = a.chapter_id
      left join registration_pages rp on rp.event_id = r.event_id and rp.chapter_id = r.chapter_id
      where p.event_id = ${eventId} and p.chapter_id = ${m.chapterId} and p.party_type = 'person'
    `;
    const now = new Date();
    const attendeeIds = new Map(throughRegistration.map((row) => [row.id, row.attendee_id]));
    const hidden = new Set<string>();
    const payment = new Map<string, "Paid" | "Awaiting payment" | "Free">();
    const closed = new Map<string, ClosedTicket>();
    for (const row of throughRegistration) {
      const hours = row.hold_hours == null || row.hold_hours === "" ? null : Number(row.hold_hours);
      if (row.status === "pending" && holdLapsed(row.created_at, now, hours)) {
        hidden.add(row.id);
        continue;
      }
      const why = closedTicket(row);
      if (why) {
        closed.set(row.id, why);
        continue;
      }
      const label = paymentStateLabel(row.status);
      if (label === "Paid" || label === "Awaiting payment" || label === "Free") payment.set(row.id, label);
    }
    return {
      title: titled[0]?.title ?? "",
      people: people
        .filter((p) => !hidden.has(p.id))
        .map((p) => ({
          ...p,
          display_name: p.person_id ? listedName(p) : p.guest_name || p.display_name,
          dietary: seesContactDetails(m.role) ? p.dietary : null,
          person_dietary: seesContactDetails(m.role) ? p.person_dietary : null,
          consentMissing: seesContactDetails(m.role) ? missingConsentIds.has(p.id) : false,
          registrationPayment: payment.get(p.id) ?? null,
          closedTicket: closed.get(p.id) ?? null,
          attendeeId: attendeeIds.get(p.id) ?? null,
        })),
      partners,
    };
  });

export const getAttendanceReport = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((eventId: string) => eventId)
  .handler(async ({ context, data: eventId }) => {
    const m = await ctx(context.userId);
    const sql = await getSql();
    const ev = await sql<{ id: string; title: string; starts_at: string | null; timezone: string | null; venue_name: string | null }>`
      select e.id, e.title, e.starts_at, e.timezone, o.name as venue_name
      from events e
      left join organizations o on o.id = e.venue_organization_id
      where e.id = ${eventId} and e.chapter_id = ${m.chapterId}
    `;
    if (!ev[0]) throw new Error("Event not found");
    const invites = await listInvites({ data: eventId });
    const rows = invites.people;
    const counted = (p: (typeof rows)[number]) =>
      p.guest_status !== "declined" && p.guest_status !== "no_show";
    const sum = (pred: (p: (typeof rows)[number]) => boolean) =>
      rows.filter(pred).reduce((n, p) => n + (p.party_size || 1), 0);
    return {
      event: ev[0],
      rows,
      totals: {
        attendees: sum(counted),
        mass: sum((p) => counted(p) && p.coming_to_mass),
        dinner: sum((p) => counted(p) && p.coming_to_dinner),
        lecture: sum((p) => counted(p) && p.coming_to_lecture),
      },
    };
  });

export const addInvite = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      eventId: z.string(),
      partyType: z.enum(["person", "organization"]),
      personId: z.string().optional(),
      organizationId: z.string().optional(),
      kindKey: z.string().optional(),
      partySize: z.number().optional(),
      comingToMass: z.boolean().optional(),
      comingToDinner: z.boolean().optional(),
      comingToLecture: z.boolean().optional(),
    }).parse,
  )
  .handler(async ({ context, data }) => {
    const m = await ctx(context.userId);
    assertEditor(m.role);
    const sql = await getSql();
    await assertChapterEvent(sql, m.chapterId, data.eventId);
    return withTransaction(async (tx) => {
      if (data.personId) {
        await assertPersonOpen(tx, m.chapterId, data.personId);
        const blocked = await tx<{ status: string; dietary: string | null; display_name: string }>`
          select status, dietary, display_name from persons where id = ${data.personId} and chapter_id = ${m.chapterId}
        `;
        if (!blocked[0]) throw new Error("Person not found.");
        if (blocked[0].status === "deceased") throw new Error("This person is marked deceased.");
        if (blocked[0].status === "do_not_contact") throw new Error("This person is marked do not contact.");
        const already = await tx<{ id: string }>`
          select id from participations
          where event_id = ${data.eventId} and person_id = ${data.personId} and party_type = 'person'
        `;
        if (already[0]) {
          const size = partySizeInRange(data.partySize);
          await tx`
            update participations set
              party_size = ${size},
              guest_status = 'attending',
              coming_to_mass = ${data.comingToMass ?? true},
              coming_to_dinner = ${data.comingToDinner ?? false},
              coming_to_lecture = ${data.comingToLecture ?? false}
            where id = ${already[0].id} and chapter_id = ${m.chapterId}
          `;
          return { ok: true, updated: true };
        }
        const kind = data.kindKey || "guest";
        try {
          await tx`
            insert into participations (
              id, chapter_id, event_id, party_type, person_id, organization_id, kind_key, guest_status, party_size, source,
              dietary_for_this_event, coming_to_mass, coming_to_dinner, coming_to_lecture
            )
            values (
              ${nid()}, ${m.chapterId}, ${data.eventId}, ${"person"}, ${data.personId}, ${data.organizationId ?? null},
              ${kind}, ${"attending"}, ${partySizeInRange(data.partySize)}, ${"invite"}, ${blocked[0]?.dietary ?? null},
              ${data.comingToMass ?? true}, ${data.comingToDinner ?? false}, ${data.comingToLecture ?? false}
            )
          `;
        } catch (err) {
          if (isUniqueViolation(err)) throw new Error("That person is already on the invite list.");
          throw err;
        }
      } else if (data.organizationId) {
        const already = await tx<{ id: string }>`
          select id from participations
          where event_id = ${data.eventId} and organization_id = ${data.organizationId} and party_type = 'organization'
        `;
        if (already[0]) throw new Error("That partner is already on the invite list.");
        await tx`
          insert into participations (id, chapter_id, event_id, party_type, organization_id, kind_key, publicity_status, source)
          values (${nid()}, ${m.chapterId}, ${data.eventId}, ${"organization"}, ${data.organizationId}, ${"org_publicity"}, ${"asked"}, ${"invite"})
        `;
      }
      return { ok: true };
    });
  });

export const addNamedGuest = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      eventId: z.string(),
      guestName: z.string().min(1),
      comingToMass: z.boolean().optional(),
      comingToDinner: z.boolean().optional(),
      comingToLecture: z.boolean().optional(),
      partySize: z.number().optional(),
      dietary: z.string().optional(),
    }).parse,
  )
  .handler(async ({ context, data }) => {
    const m = await ctx(context.userId);
    assertEditor(m.role);
    const sql = await getSql();
    await assertChapterEvent(sql, m.chapterId, data.eventId);
    const name = data.guestName.trim();
    if (!name) throw new Error("Enter a name.");
    await sql`
      insert into participations (
        id, chapter_id, event_id, party_type, kind_key, guest_status, party_size, source,
        guest_name, dietary_for_this_event, coming_to_mass, coming_to_dinner, coming_to_lecture
      )
      values (
        ${nid()}, ${m.chapterId}, ${data.eventId}, ${"person"}, ${"guest"}, ${"attending"}, ${partySizeInRange(data.partySize)}, ${"invite"},
        ${name}, ${data.dietary?.trim() || null},
        ${data.comingToMass ?? true}, ${data.comingToDinner ?? false}, ${data.comingToLecture ?? false}
      )
    `;
    return { ok: true };
  });

export const removeParticipation = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.string() }).parse)
  .handler(async ({ context, data }) => {
    const m = await ctx(context.userId);
    assertEditor(m.role);
    const sql = await getSql();
    await sql`delete from participations where id = ${data.id} and chapter_id = ${m.chapterId}`;
    return { ok: true };
  });

/** A minor with no consent row on file cannot be marked attended. */
async function assertAdmitConsent(
  sql: Awaited<ReturnType<typeof getSql>>,
  chapterId: string,
  participationId: string,
) {
  const blocked = await sql<{ id: string }>`
    select p.id
    from participations p
    join registration_attendees a
      on a.id = p.registration_attendee_id and a.chapter_id = p.chapter_id
    left join guardian_consents g
      on g.attendee_id = a.id and g.chapter_id = a.chapter_id
    where p.id = ${participationId}
      and p.chapter_id = ${chapterId}
      and a.is_minor
      and a.cancelled_at is null
      and g.id is null
  `;
  if (blocked[0]) throw new Error("Do not admit: consent missing");
}

/** Why this guest's ticket stops check-in, or null when it does not. */
async function stoppedTicket(
  sql: Awaited<ReturnType<typeof getSql>>,
  chapterId: string,
  participationId: string,
): Promise<ClosedTicket | null> {
  const rows = await sql<{ guest_status: string | null; status: string; cancelled: boolean }>`
    select p.guest_status, r.status, a.cancelled_at is not null as cancelled
    from participations p
    join registration_attendees a on a.id = p.registration_attendee_id and a.chapter_id = p.chapter_id
    join registrations r on r.id = a.registration_id and r.chapter_id = a.chapter_id
    where p.id = ${participationId} and p.chapter_id = ${chapterId}
  `;
  const row = rows[0];
  if (!row) return null;
  const why = closedTicket(row);
  return closedTicketStops(why, row.guest_status) ? why : null;
}

export const updateParticipation = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      id: z.string(),
      guestStatus: z.string().optional(),
      publicityStatus: z.string().optional(),
      partySize: z.number().optional(),
      dietaryForThisEvent: z.string().optional(),
      comingToMass: z.boolean().optional(),
      comingToDinner: z.boolean().optional(),
      comingToLecture: z.boolean().optional(),
    }).parse,
  )
  .handler(async ({ context, data }) => {
    const m = await ctx(context.userId);
    assertEditor(m.role);
    const sql = await getSql();
    if (data.guestStatus === "attended") {
      await assertAdmitConsent(sql, m.chapterId, data.id);
      const why = await stoppedTicket(sql, m.chapterId, data.id);
      if (why) {
        throw new Error(
          `Do not admit: ticket ${why}. To let this person in anyway, set them to attending on the guest list first.`,
        );
      }
    }
    await sql`
      update participations set
        guest_status = coalesce(${data.guestStatus ?? null}, guest_status),
        publicity_status = coalesce(${data.publicityStatus ?? null}, publicity_status),
        party_size = coalesce(${data.partySize !== undefined ? partySizeInRange(data.partySize) : null}, party_size),
        dietary_for_this_event = coalesce(${data.dietaryForThisEvent ?? null}, dietary_for_this_event),
        coming_to_mass = coalesce(${data.comingToMass ?? null}, coming_to_mass),
        coming_to_dinner = coalesce(${data.comingToDinner ?? null}, coming_to_dinner),
        coming_to_lecture = coalesce(${data.comingToLecture ?? null}, coming_to_lecture),
        checked_in_at = case when ${data.guestStatus ?? ""} = 'attended' then now() else checked_in_at end
      where id = ${data.id} and chapter_id = ${m.chapterId}
    `;
    return { ok: true };
  });

export const walkUpCheckIn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      eventId: z.string(),
      displayName: z.string().min(1),
      email: z.string().optional(),
      dietary: z.string().optional(),
      /** Staff saw that this person's ticket is closed, and let them in anyway. */
      admitAnyway: z.boolean().optional(),
    }).parse,
  )
  .handler(async ({ context, data }) => {
    const m = await ctx(context.userId);
    assertEditor(m.role);
    const sql = await getSql();
    await assertChapterEvent(sql, m.chapterId, data.eventId);
    const email = lowerEmail(data.email);
    const name = data.displayName.trim();
    const parts = splitWalkupName(name);
    return withTransaction(async (tx) => {
      let personId: string | null = null;
      if (email) {
        const found = await findPersonByEmail(tx, m.chapterId, email);
        personId = found?.id ?? null;
      }
      if (!personId) {
        const found = await tx<{ id: string; email: string | null }>`
          select id, email from persons
          where chapter_id = ${m.chapterId}
            and forgotten_at is null
            and (
              lower(display_name) = ${foldName(name)}
              or (
                lower(coalesce(given_name, '')) = ${foldName(parts.givenName)}
                and lower(coalesce(family_name, '')) = ${foldName(parts.familyName ?? "")}
                and ${parts.familyName}::text is not null
              )
            )
        `;
        if (found.length > 1 && !email) {
          throw new Error(`Several people are named ${name}. Add an email so we can tell them apart.`);
        }
        if (found.length === 1) personId = found[0].id;
      }
      if (!personId) {
        personId = nid();
        await tx`
          insert into persons (id, chapter_id, display_name, given_name, family_name, email, dietary, source, created_by, country)
          values (${personId}, ${m.chapterId}, ${name}, ${parts.givenName || null}, ${parts.familyName}, ${email}, ${data.dietary || null}, ${"walkup"}, ${m.userId}, ${"United States"})
        `;
        await tx`insert into person_roles (person_id, role_key) values (${personId}, ${"friend"})`;
      } else {
        await assertPersonOpen(tx, m.chapterId, personId);
        if (data.dietary) {
          await tx`
            update persons set dietary = coalesce(dietary, ${data.dietary})
            where id = ${personId} and chapter_id = ${m.chapterId} and forgotten_at is null
          `;
        }
      }
      const existing = await tx<{ id: string; guest_status: string | null }>`
        select id, guest_status from participations
        where event_id = ${data.eventId} and person_id = ${personId} and party_type = 'person'
      `;
      if (existing[0]) {
        await assertAdmitConsent(tx, m.chapterId, existing[0].id);
        const why = data.admitAnyway ? null : await stoppedTicket(tx, m.chapterId, existing[0].id);
        if (why) return { personId, alreadyInvited: true, stopped: why };
        await tx`
          update participations set
            guest_status = 'attended',
            checked_in_at = coalesce(checked_in_at, now()),
            dietary_for_this_event = coalesce(dietary_for_this_event, ${data.dietary || null})
          where id = ${existing[0].id}
        `;
        return { personId, alreadyInvited: true, stopped: null };
      }
      await tx`
        insert into participations (id, chapter_id, event_id, party_type, person_id, kind_key, guest_status, source, dietary_for_this_event, checked_in_at)
        values (${nid()}, ${m.chapterId}, ${data.eventId}, ${"person"}, ${personId}, ${"guest"}, ${"attended"}, ${"walkup"}, ${data.dietary || null}, now())
      `;
      return { personId, alreadyInvited: false, stopped: null };
    });
  });

export const closeDoor = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.string().min(1).parse)
  .handler(async ({ context, data: eventId }) => {
    const m = await ctx(context.userId);
    assertEditor(m.role);
    return withTransaction(async (tx) => {
      await assertChapterEvent(tx, m.chapterId, eventId);
      const marked = await tx<{ id: string }>`
        update participations set guest_status = 'no_show'
        where event_id = ${eventId} and chapter_id = ${m.chapterId}
          and party_type = 'person' and guest_status = 'attending'
        returning id
      `;
      if (marked.length > 0) {
        await recordAudit(tx, {
          chapterId: m.chapterId,
          actor: m.userId,
          action: "door_closed",
          entity: "event",
          entityId: eventId,
          detail: { count: marked.length, participationIds: marked.map((row) => row.id) },
        });
      }
      return { count: marked.length };
    });
  });

/** Sets back to attending the guests that "Close door" marked no-show and nobody has changed since. */
export const reopenDoor = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.string().min(1).parse)
  .handler(async ({ context, data: eventId }) => {
    const m = await ctx(context.userId);
    assertEditor(m.role);
    return withTransaction(async (tx) => {
      await assertChapterEvent(tx, m.chapterId, eventId);
      const ids = await readDoorUndoIds(tx, m.chapterId, eventId);
      if (ids.length === 0) return { count: 0 };
      const restored = await tx<{ id: string }>`
        update participations set guest_status = 'attending'
        where event_id = ${eventId} and chapter_id = ${m.chapterId}
          and guest_status = 'no_show' and id = any(${ids}::text[])
        returning id
      `;
      if (restored.length > 0) {
        await recordAudit(tx, {
          chapterId: m.chapterId,
          actor: m.userId,
          action: "door_reopened",
          entity: "event",
          entityId: eventId,
          detail: { count: restored.length },
        });
      }
      return { count: restored.length };
    });
  });

export const listMail = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const m = await ctx(context.userId);
    const sql = await getSql();
    const templates = await sql<{
      id: string;
      key: string;
      name: string;
      audience_hint: string;
      subject: string;
      body: string;
      event_type_key: string | null;
    }>`select id, key, name, audience_hint, subject, body, event_type_key from mail_templates where chapter_id = ${m.chapterId} order by name`;
    const mailings = await sql<{
      id: string;
      subject_snapshot: string | null;
      status: string;
      audience_count: number | null;
      created_at: string;
      event_title: string | null;
    }>`
      select m.id, m.subject_snapshot, m.status, m.audience_count, m.created_at, e.title as event_title
      from mailings m
      left join events e on e.id = m.event_id
      where m.chapter_id = ${m.chapterId}
      order by m.created_at desc
      limit 20
    `;
    return { templates, mailings, mailbox: { fromName: m.fromName, fromAddress: m.fromAddress, replyTo: m.replyTo } };
  });

type Recipient = {
  kind: "person" | "org_main";
  personId?: string;
  organizationId?: string;
  address: string;
  displayName: string;
  honorific: string;
  givenName: string;
  familyName: string;
  orgName: string;
  roleAt: string;
  salutation: string;
};

function mergeFields(
  text: string,
  rec: Recipient,
  event: { title: string; date: string; time: string; venue: string; detail: string },
  chapter: MemberContext,
) {
  const map: Record<string, string> = {
    honorific: rec.honorific,
    salutation: rec.salutation,
    given_name: rec.givenName,
    family_name: rec.familyName,
    display_name: rec.displayName,
    org_or_school_name: rec.orgName,
    role_at_institution: rec.roleAt,
    event_title: event.title,
    event_date: event.date,
    event_time: event.time,
    venue_name: event.venue,
    venue_detail: event.detail,
    rsvp_line: "Please reply to this email with attending, regrets, or the number from your school.",
    chapter_name: chapter.chapterName,
    chapter_contact: chapter.contactLine ?? "",
    unsubscribe_url: "(unsubscribe)",
  };
  return text.replace(/\{\{(\w+)\}\}/g, (_, k: string) => map[k] ?? "");
}

async function resolveAudience(
  sql: Awaited<ReturnType<typeof getSql>>,
  m: MemberContext,
  source: string,
  eventId?: string,
): Promise<{ recipients: Recipient[]; skips: { partyType: string; id: string; name: string; reason: string }[] }> {
  const recipients: Recipient[] = [];
  const skips: { partyType: string; id: string; name: string; reason: string }[] = [];
  const seen = new Set<string>();

  const pushPerson = (p: {
    id: string;
    display_name: string;
    honorific: string | null;
    given_name: string | null;
    family_name: string | null;
    email: string | null;
    email_unsubscribed: boolean;
    status: string;
    orgName?: string;
    roleAt?: string;
    organizationId?: string;
    religious_title?: string | null;
    academic_title?: string | null;
    post_nominals?: string | null;
    salutation_override?: string | null;
  }) => {
    if (seen.has(`p:${p.id}`)) return;
    const reason = audienceSkipReason(p);
    if (reason) {
      skips.push({ partyType: "person", id: p.id, name: p.display_name, reason });
      return;
    }
    if (!p.email) return;
    seen.add(`p:${p.id}`);
    recipients.push({
      kind: "person",
      personId: p.id,
      organizationId: p.organizationId,
      address: p.email,
      displayName: p.display_name,
      honorific: p.honorific ?? "",
      givenName: p.given_name ?? "",
      familyName: p.family_name ?? "",
      orgName: p.orgName ?? "",
      roleAt: p.roleAt ?? "",
      salutation: salutation({
        religiousTitle: p.religious_title,
        academicTitle: p.academic_title,
        givenName: p.given_name,
        familyName: p.family_name,
        postNominals: p.post_nominals,
        salutationOverride: p.salutation_override,
      }),
    });
  };

  if (source === "school_doors") {
    const schools = eventId
      ? await sql<{ id: string; name: string; main_email: string | null; preferred_door: string | null }>`
          select o.id, o.name, o.main_email, o.preferred_door from organizations o
          join participations p on p.organization_id = o.id and p.event_id = ${eventId} and p.party_type = 'organization' and p.chapter_id = ${m.chapterId}
          where o.chapter_id = ${m.chapterId} and o.type_key in ('high_school', 'university')
        `
      : await sql<{ id: string; name: string; main_email: string | null; preferred_door: string | null }>`
          select id, name, main_email, preferred_door from organizations
          where chapter_id = ${m.chapterId} and status = 'active' and type_key in ('high_school', 'university')
        `;
    for (const s of schools) {
      const doors = await sql<{
        id: string;
        display_name: string;
        honorific: string | null;
        given_name: string | null;
        family_name: string | null;
        religious_title: string | null;
        academic_title: string | null;
        post_nominals: string | null;
        salutation_override: string | null;
        email: string | null;
        email_unsubscribed: boolean;
        news_consent: string | null;
        status: string;
        role_key: string;
      }>`
        select p.id, p.display_name, p.honorific, p.given_name, p.family_name,
               p.religious_title, p.academic_title, p.post_nominals, p.salutation_override,
               p.email, p.email_unsubscribed, p.news_consent, p.status, a.role_key
        from affiliations a
        join persons p on p.id = a.person_id
        where a.organization_id = ${s.id} and a.is_current and p.forgotten_at is null
      `;
      const preferred = s.preferred_door || "science_chair";
      const order = [preferred, "science_chair", "campus_minister", "principal"];
      let found = doors.find((d) => d.role_key === order[0] && isContactable(d));
      if (!found) found = doors.find((d) => order.includes(d.role_key) && isContactable(d));
      if (found) {
        pushPerson({ ...found, orgName: s.name, roleAt: found.role_key.replaceAll("_", " "), organizationId: s.id });
      } else if (s.main_email) {
        recipients.push({
          kind: "org_main",
          organizationId: s.id,
          address: s.main_email,
          displayName: s.name,
          honorific: "",
          givenName: "",
          familyName: "",
          orgName: s.name,
          roleAt: "front office",
          salutation: "Dear Friends",
        });
      } else {
        skips.push({ partyType: "organization", id: s.id, name: s.name, reason: "no_door" });
      }
    }
  } else if (source === "parish_secretaries") {
    const parishes = await sql<{ id: string; name: string; main_email: string | null }>`
      select id, name, main_email from organizations where chapter_id = ${m.chapterId} and type_key = 'parish'
    `;
    for (const o of parishes) {
      const people = await sql<{
        id: string;
        display_name: string;
        honorific: string | null;
        given_name: string | null;
        family_name: string | null;
        religious_title: string | null;
        academic_title: string | null;
        post_nominals: string | null;
        salutation_override: string | null;
        email: string | null;
        email_unsubscribed: boolean;
        news_consent: string | null;
        status: string;
        role_key: string;
      }>`
        select p.id, p.display_name, p.honorific, p.given_name, p.family_name,
               p.religious_title, p.academic_title, p.post_nominals, p.salutation_override,
               p.email, p.email_unsubscribed, p.news_consent, p.status, a.role_key
        from affiliations a join persons p on p.id = a.person_id
        where a.organization_id = ${o.id} and a.is_current and p.forgotten_at is null
      `;
      const found =
        people.find((d) => d.role_key === "parish_secretary" && isContactable(d)) ||
        people.find((d) => d.role_key === "pastor" && isContactable(d));
      if (found) pushPerson({ ...found, orgName: o.name, roleAt: found.role_key.replaceAll("_", " "), organizationId: o.id });
      else if (o.main_email) {
        recipients.push({
          kind: "org_main",
          organizationId: o.id,
          address: o.main_email,
          displayName: o.name,
          honorific: "",
          givenName: "",
          familyName: "",
          orgName: o.name,
          roleAt: "front office",
          salutation: "Dear Friends",
        });
      } else {
        skips.push({ partyType: "organization", id: o.id, name: o.name, reason: "no_bulletin_contact" });
      }
    }
  } else if (source === "event_guests" && eventId) {
    const people = await sql<{
      id: string;
      display_name: string;
      honorific: string | null;
      given_name: string | null;
      family_name: string | null;
      religious_title: string | null;
      academic_title: string | null;
      post_nominals: string | null;
      salutation_override: string | null;
      email: string | null;
      email_unsubscribed: boolean;
      news_consent: string | null;
      status: string;
    }>`
      select pe.id, pe.display_name, pe.honorific, pe.given_name, pe.family_name,
             pe.religious_title, pe.academic_title, pe.post_nominals, pe.salutation_override,
             pe.email, pe.email_unsubscribed, pe.news_consent, pe.status
      from participations p join persons pe on pe.id = p.person_id
      where p.event_id = ${eventId} and p.party_type = 'person' and p.chapter_id = ${m.chapterId}
        and pe.forgotten_at is null
    `;
    for (const p of people) pushPerson(p);
  } else if (source === "members") {
    const people = await sql<{
      id: string;
      display_name: string;
      honorific: string | null;
      given_name: string | null;
      family_name: string | null;
      religious_title: string | null;
      academic_title: string | null;
      post_nominals: string | null;
      salutation_override: string | null;
      email: string | null;
      email_unsubscribed: boolean;
      news_consent: string | null;
      status: string;
    }>`
      select p.id, p.display_name, p.honorific, p.given_name, p.family_name,
             p.religious_title, p.academic_title, p.post_nominals, p.salutation_override,
             p.email, p.email_unsubscribed, p.news_consent, p.status
      from persons p
      join person_roles r on r.person_id = p.id and r.role_key = 'academic_member'
      where p.chapter_id = ${m.chapterId} and p.forgotten_at is null
    `;
    for (const p of people) pushPerson(p);
  } else if (source.startsWith("segment:")) {
    const segmentId = source.slice("segment:".length);
    const saved = await sql<{ filter: unknown }>`
      select filter from segments where id = ${segmentId} and chapter_id = ${m.chapterId}
    `;
    if (!saved[0]) throw new Error("Saved list not found.");
    const filter = parseSegmentFilter(saved[0].filter);
    const where = segmentWhere(filter, 1);
    const matched = await sql.query<{
      id: string;
      display_name: string;
      honorific: string | null;
      given_name: string | null;
      family_name: string | null;
      religious_title: string | null;
      academic_title: string | null;
      post_nominals: string | null;
      salutation_override: string | null;
      email: string | null;
      email_unsubscribed: boolean;
      news_consent: string | null;
      status: string;
    }>(
      `select p.id, p.display_name, p.honorific, p.given_name, p.family_name,
              p.religious_title, p.academic_title, p.post_nominals, p.salutation_override,
              p.email, p.email_unsubscribed, p.news_consent, p.status
       from persons p
       ${where.sql}`,
      [m.chapterId, ...where.params],
    );
    for (const person of matched) pushPerson(person);
  }
  return { recipients, skips };
}

function eventMetaFrom(
  ev:
    | {
        title: string;
        starts_at: string | null;
        timezone: string | null;
        venue_detail: string | null;
        venue_name: string | null;
      }
    | undefined,
  chapterTimezone: string,
) {
  const zone = ev?.timezone?.trim() || chapterTimezone;
  return {
    title: ev?.title ?? "",
    date: ev?.starts_at ? formatWhen(ev.starts_at, "dateLong", zone) : "",
    time: ev?.starts_at ? formatWhen(ev.starts_at, "time", zone) : "",
    venue: ev?.venue_name ?? "",
    detail: ev?.venue_detail ?? "",
  };
}

export const previewMail = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      templateId: z.string(),
      eventId: z.string().optional(),
      audienceSource: z.string(),
    }).parse,
  )
  .handler(async ({ context, data }) => {
    const m = await ctx(context.userId);
    assertEditor(m.role);
    if (!mayPreviewMail(m.role)) throw new Error("Viewers can look, not edit.");
    const sql = await getSql();
    const t = await sql<{ subject: string; body: string; name: string; key: string }>`
      select subject, body, name, key from mail_templates where id = ${data.templateId} and chapter_id = ${m.chapterId}
    `;
    if (!t[0]) throw new Error("Template not found");
    const ev = data.eventId
      ? await sql<{
          title: string;
          starts_at: string | null;
          timezone: string | null;
          venue_detail: string | null;
          venue_name: string | null;
        }>`
          select e.title, e.starts_at, e.timezone, e.venue_detail, o.name as venue_name
          from events e left join organizations o on o.id = e.venue_organization_id
          where e.id = ${data.eventId} and e.chapter_id = ${m.chapterId}
        `
      : [];
    if (data.eventId && !ev[0]) throw new Error("Event not found");
    const eventMeta = eventMetaFrom(ev[0], m.timezone);
    const { recipients, skips } = await resolveAudience(sql, m, data.audienceSource, data.eventId);
    const sample = recipients[0];
    const subject = sample ? mergeFields(t[0].subject, sample, eventMeta, m) : t[0].subject;
    const body = sample ? mergeFields(t[0].body, sample, eventMeta, m) : t[0].body;
    const frontOffice = recipients.filter((r) => r.kind !== "person").length;
    return {
      templateKey: t[0].key,
      templateName: t[0].name,
      subject,
      body,
      previewAs: sample?.displayName ?? null,
      audienceCount: recipients.length,
      frontOffice,
      skips,
      recipients: recipients.map((r) => ({
        kind: r.kind,
        name: r.displayName,
        address: r.address,
        orgName: r.orgName,
        salutation: r.salutation,
      })),
    };
  });

export const sendMail = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      templateId: z.string(),
      eventId: z.string().optional(),
      audienceSource: z.string(),
      typedCount: z.number(),
    }).parse,
  )
  .handler(async ({ context, data }) => {
    const m = await ctx(context.userId);
    assertEditor(m.role);
    return withTransaction(async (tx) => {
      const t = await tx<{ subject: string; body: string; key: string }>`
        select subject, body, key from mail_templates where id = ${data.templateId} and chapter_id = ${m.chapterId}
      `;
      if (!t[0]) throw new Error("Template not found");
      const ev = data.eventId
        ? await tx<{
            title: string;
            starts_at: string | null;
            timezone: string | null;
            venue_detail: string | null;
            venue_name: string | null;
          }>`
            select e.title, e.starts_at, e.timezone, e.venue_detail, o.name as venue_name
            from events e left join organizations o on o.id = e.venue_organization_id
            where e.id = ${data.eventId} and e.chapter_id = ${m.chapterId}
          `
        : [];
      if (data.eventId && !ev[0]) throw new Error("Event not found");
      const eventMeta = eventMetaFrom(ev[0], m.timezone);
      const { recipients, skips } = await resolveAudience(tx, m, data.audienceSource, data.eventId);
      if (recipients.length < 1) throw new Error("No one to send to. Check skipped partners and add a chair or front-office email.");
      if (data.typedCount !== recipients.length) {
        throw new Error(`Type ${recipients.length} to confirm. That is the exact recipient count.`);
      }
      const mailingId = nid();
      const subjectSnap = mergeFields(t[0].subject, recipients[0], eventMeta, m);
      const bodySnap = mergeFields(t[0].body, recipients[0], eventMeta, m);
      await tx`
        insert into mailings (id, chapter_id, template_id, event_id, subject_snapshot, body_snapshot, audience_source, audience_count, status, created_by, confirmed_by, confirm_typed_count)
        values (
          ${mailingId}, ${m.chapterId}, ${data.templateId}, ${data.eventId ?? null},
          ${subjectSnap}, ${bodySnap}, ${data.audienceSource}, ${recipients.length},
          ${"sent"}, ${m.userId}, ${m.userId}, ${data.typedCount}
        )
      `;
      for (const s of skips) {
        await tx`
          insert into mailing_skips (id, mailing_id, party_type, organization_id, person_id, reason)
          values (
            ${nid()}, ${mailingId}, ${s.partyType},
            ${s.partyType === "organization" ? s.id : null},
            ${s.partyType === "person" ? s.id : null},
            ${s.reason}
          )
        `;
        if (s.reason === "no_door") {
          await tx`
            insert into tasks (id, chapter_id, title, due_on, status, organization_id, hat)
            values (${nid()}, ${m.chapterId}, ${`Add science chair for ${s.name}`}, ${new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10)}, ${"open"}, ${s.id}, ${"secretary"})
          `;
        }
      }
      for (const r of recipients) {
        const touchId = nid();
        await tx`
          insert into touches (id, chapter_id, person_id, organization_id, kind, summary, event_id, mailing_id, author_id)
          values (
            ${touchId}, ${m.chapterId}, ${r.personId ?? null}, ${r.organizationId ?? null},
            ${"email"}, ${subjectSnap}, ${data.eventId ?? null}, ${mailingId}, ${m.userId}
          )
        `;
        await bumpTouch(tx, { personId: r.personId, orgId: r.organizationId });
        await tx`
          insert into mail_messages (id, mailing_id, recipient_kind, person_id, organization_id, address, status, sent_at, touch_id)
          values (
            ${nid()}, ${mailingId}, ${r.kind}, ${r.personId ?? null}, ${r.organizationId ?? null},
            ${r.address}, ${"sent"}, now(), ${touchId}
          )
        `;
      }
      await recordAudit(tx, {
        chapterId: m.chapterId,
        actor: m.userId,
        action: "mailing_sent",
        entity: "mailing",
        entityId: mailingId,
        detail: { recipients: recipients.length, skipped: skips.length, eventId: data.eventId ?? null },
      });
      let checklistPrompt = false;
      if (t[0].key === "school_faculty_invite" && data.eventId) {
        const open = await tx<{ id: string }>`
          select id from tasks where event_id = ${data.eventId} and checklist_key = 'notify_schools' and status = 'open' and chapter_id = ${m.chapterId}
        `;
        checklistPrompt = Boolean(open[0]);
      }
      return { mailingId, sent: recipients.length, skipped: skips.length, checklistPrompt };
    });
  });

export const getMailing = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((id: string) => id)
  .handler(async ({ context, data: id }) => {
    const m = await ctx(context.userId);
    try {
      assertEditor(m.role);
    } catch {
      throw new Error("Only editors can open a mailing.");
    }
    const sql = await getSql();
    const rows = await sql<Row>`
      select * from mailings where id = ${id} and chapter_id = ${m.chapterId}
    `;
    if (!rows[0]) throw new Error("Mailing not found");
    const messages = await sql<{
      recipient_kind: string;
      address: string;
      status: string;
      person_name: string | null;
      org_name: string | null;
    }>`
      select mm.recipient_kind, mm.address, mm.status, p.display_name as person_name, o.name as org_name
      from mail_messages mm
      left join persons p on p.id = mm.person_id
      left join organizations o on o.id = mm.organization_id
      where mm.mailing_id = ${id}
    `;
    const skips = await sql<{ reason: string; organization_id: string | null }>`
      select reason, organization_id from mailing_skips where mailing_id = ${id}
    `;
    return { mailing: rows[0], messages, skips };
  });

export const markNotifySchools = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((eventId: string) => eventId)
  .handler(async ({ context, data: eventId }) => {
    const m = await ctx(context.userId);
    assertEditor(m.role);
    const sql = await getSql();
    await sql`
      update tasks set status = 'done'
      where event_id = ${eventId} and checklist_key = 'notify_schools' and chapter_id = ${m.chapterId}
    `;
    return { ok: true };
  });

export const setTemplateGreeting = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      templateId: z.string(),
      use: z.enum(["salutation", "honorific"]),
    }).parse,
  )
  .handler(async ({ context, data }) => {
    const m = await ctx(context.userId);
    assertEditor(m.role);
    const sql = await getSql();
    const rows = await sql<{ body: string }>`
      select body from mail_templates where id = ${data.templateId} and chapter_id = ${m.chapterId}
    `;
    if (!rows[0]) throw new Error("Template not found");
    const body = data.use === "salutation" ? toSalutationGreeting(rows[0].body) : toHonorificGreeting(rows[0].body);
    await sql`
      update mail_templates set body = ${body}
      where id = ${data.templateId} and chapter_id = ${m.chapterId}
    `;
    return { ok: true };
  });

export const updateChapter = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      name: z.string().min(1),
      contactLine: z.string().optional(),
      fromName: z.string().optional(),
      fromAddress: z.string().optional(),
      replyTo: z.string().optional(),
      timezone: z.string().optional(),
    }).parse,
  )
  .handler(async ({ context, data }) => {
    const m = await ctx(context.userId);
    assertAdmin(m.role);
    const next = {
      name: data.name.trim(),
      contact_line: data.contactLine || null,
      from_name: data.fromName || data.name.trim(),
      from_address: lowerEmail(data.fromAddress),
      reply_to: lowerEmail(data.replyTo) ?? lowerEmail(data.fromAddress),
      timezone: data.timezone || m.timezone,
    };
    return withTransaction(async (tx) => {
      const beforeRows = await tx<{
        name: string;
        contact_line: string | null;
        from_name: string | null;
        from_address: string | null;
        reply_to: string | null;
        timezone: string;
      }>`
        select name, contact_line, from_name, from_address, reply_to, timezone
        from chapters where id = ${m.chapterId}
      `;
      const saved = await tx<{ id: string }>`
        update chapters set
          name = ${next.name},
          contact_line = ${next.contact_line},
          from_name = ${next.from_name},
          from_address = ${next.from_address},
          reply_to = ${next.reply_to},
          timezone = ${next.timezone}
        where id = ${m.chapterId}
        returning id
      `;
      const before = beforeRows[0];
      if (saved[0] && before) {
        const changed = changedFields(before, next, [
          "name",
          "contact_line",
          "from_name",
          "from_address",
          "reply_to",
          "timezone",
        ]);
        if (changed.length) {
          await recordAudit(tx, {
            chapterId: m.chapterId,
            actor: m.userId,
            action: "chapter_saved",
            entity: "chapter",
            entityId: m.chapterId,
            detail: { changed },
          });
        }
      }
      return { ok: true };
    });
  });

export const exportNametags = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((eventId: string) => eventId)
  .handler(async ({ context, data: eventId }) => {
    const m = await ctx(context.userId);
    assertEditor(m.role);
    if (!mayExportNametags(m.role)) throw new Error("Viewers can look, not edit.");
    const sql = await getSql();
    const rows = await sql<{
      honorific: string | null;
      display_name: string;
      party_size: number;
      kind_key: string;
      guest_status: string | null;
      dietary: string | null;
      person_dietary: string | null;
      org_name: string | null;
    }>`
      select pe.honorific, coalesce(pe.display_name, p.guest_name) as display_name, p.party_size, p.kind_key, p.guest_status,
             p.dietary_for_this_event as dietary, pe.dietary as person_dietary, o.name as org_name
      from participations p
      join events e on e.id = p.event_id and e.chapter_id = ${m.chapterId}
      left join persons pe on pe.id = p.person_id
      left join organizations o on o.id = p.organization_id
      where p.event_id = ${eventId} and p.party_type = 'person'
        and p.guest_status in ('attending', 'attended', 'no_response')
        and (pe.id is not null or btrim(coalesce(p.guest_name, '')) <> '')
      order by coalesce(pe.display_name, p.guest_name), p.id
    `;
    await recordAudit(sql, {
      chapterId: m.chapterId,
      actor: m.userId,
      action: "export",
      entity: "event",
      entityId: eventId,
      detail: { kind: "nametags", rows: rows.length },
    });
    const header = "honorific,display_name,nametag_line,org_or_school_name,party_size,kind,status,dietary";
    const lines = rows.map((r) => {
      const name = r.display_name;
      const dietary = r.dietary || r.person_dietary || "";
      return csvRow([
        r.honorific ?? "",
        r.display_name,
        name,
        r.org_name ?? "",
        r.party_size,
        r.kind_key,
        r.guest_status ?? "",
        dietary,
      ]);
    });
    return { csv: [header, ...lines].join("\n"), filename: "nametags.csv" };
  });

export const listClergy = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const m = await ctx(context.userId);
    const sql = await getSql();
    const rows = await sql<{ id: string; display_name: string; given_name: string | null; family_name: string | null; middle_name: string | null; suffix: string | null; honorific: string | null; religious_title: string | null; academic_title: string | null }>`
      select p.id, p.display_name, p.given_name, p.family_name, coalesce(p.middle_name, p.middle_initial) as middle_name, p.suffix,
             p.honorific, p.religious_title, p.academic_title
      from persons p
      join person_roles r on r.person_id = p.id and r.role_key = 'clergy'
      where p.chapter_id = ${m.chapterId}
      order by p.family_name, p.given_name, p.display_name
    `;
    return rows.map((p) => ({ id: p.id, display_name: listedName(p) }));
  });

export const exportAttendeeEmails = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      eventId: z.string().min(1),
      who: z.enum(["yes", "came", "open"]),
      format: z.enum(["csv", "bcc"]),
    }).parse,
  )
  .handler(async ({ context, data }) => {
    const m = await ctx(context.userId);
    assertEditor(m.role);
    if (!mayExportAttendeeEmails(m.role)) throw new Error("Viewers can look, not edit.");
    const sql = await getSql();
    const events = await sql<{ title: string }>`
      select title from events
      where id = ${data.eventId} and chapter_id = ${m.chapterId}
    `;
    const event = events[0];
    if (!event) throw new Error("Event not found");
    const rows = await sql<{
      person_id: string;
      display_name: string;
      given_name: string | null;
      family_name: string | null;
      email: string | null;
      guest_status: string | null;
      checked_in_at: string | null;
      email_unsubscribed: boolean;
      status: string | null;
      forgotten_at: string | null;
    }>`
      select p.person_id, pe.display_name, pe.given_name, pe.family_name, pe.email,
             p.guest_status, p.checked_in_at, pe.email_unsubscribed, pe.status, pe.forgotten_at
      from participations p
      join persons pe on pe.id = p.person_id and pe.chapter_id = ${m.chapterId}
      where p.chapter_id = ${m.chapterId}
        and p.event_id = ${data.eventId}
        and p.party_type = 'person'
      order by pe.display_name, p.id
    `;
    const list = attendeeEmailList(
      rows.map((row) => ({
        personId: row.person_id,
        displayName: row.display_name,
        givenName: row.given_name,
        familyName: row.family_name,
        email: row.email,
        guestStatus: row.guest_status,
        checkedIn: row.checked_in_at != null,
        unsubscribed: row.email_unsubscribed === true,
        status: row.status,
        forgotten: row.forgotten_at != null,
      })),
      data.who,
    );
    await recordAudit(sql, {
      chapterId: m.chapterId,
      actor: m.userId,
      action: "export",
      entity: "event",
      entityId: data.eventId,
      detail: { kind: "attendee_emails", who: data.who, format: data.format, rows: list.included },
    });
    const filename = attendeeEmailFilename(event.title, data.who);
    if (data.format === "csv") {
      return {
        filename,
        csv: attendeeEmailCsv(list.contacts),
        included: list.included,
        optedOut: list.optedOut,
        missing: list.missing,
      };
    }
    return {
      filename,
      bcc: list.bcc,
      included: list.included,
      optedOut: list.optedOut,
      missing: list.missing,
    };
  });

const listKeySchema = z.enum(["religious_title", "academic_title", "post_nominal", "state", "country"]);

export const listItems = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((key: ListKey) => listKeySchema.parse(key))
  .handler(async ({ context, data: key }) => {
    const m = await ctx(context.userId);
    const sql = await getSql();
    return sql<{ id: string; value: string; sort_order: number; active: boolean }>`
      select id, value, sort_order, active from list_items
      where chapter_id = ${m.chapterId} and list_key = ${key} and active
      order by sort_order, value
    `;
  });

export const listAllLists = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const m = await ctx(context.userId);
    const sql = await getSql();
    const items = await sql<{ id: string; list_key: string; value: string; sort_order: number }>`
      select id, list_key, value, sort_order from list_items
      where chapter_id = ${m.chapterId} and active
      order by list_key, sort_order, value
    `;
    return LIST_KEYS.map((meta) => ({
      key: meta.key,
      label: meta.label,
      items: items.filter((i) => i.list_key === meta.key),
    }));
  });

export const addListItem = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ listKey: listKeySchema, value: z.string().min(1) }).parse)
  .handler(async ({ context, data }) => {
    const m = await ctx(context.userId);
    assertAdmin(m.role);
    const value = data.value.trim();
    return withTransaction(async (tx) => {
      const dup = await tx<{ id: string; active: boolean }>`
        select id, active from list_items
        where chapter_id = ${m.chapterId} and list_key = ${data.listKey} and lower(value) = ${value.toLowerCase()}
      `;
      if (dup[0]) {
        if (dup[0].active) throw new Error(`“${value}” is already on this list.`);
        await tx`update list_items set active = true where id = ${dup[0].id}`;
        return { id: dup[0].id, restored: true };
      }
      const max = await tx<{ n: number }>`
        select coalesce(max(sort_order), -1)::int as n from list_items
        where chapter_id = ${m.chapterId} and list_key = ${data.listKey}
      `;
      const id = nid();
      await tx`
        insert into list_items (id, chapter_id, list_key, value, sort_order)
        values (${id}, ${m.chapterId}, ${data.listKey}, ${value}, ${(max[0]?.n ?? -1) + 1})
      `;
      return { id, restored: false };
    });
  });

export const addSuggestedListItems = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ listKey: listKeySchema }).parse)
  .handler(async ({ context, data }) => {
    const m = await ctx(context.userId);
    assertAdmin(m.role);
    return withTransaction(async (tx) => {
      let added = 0;
      for (const raw of LIST_SEEDS[data.listKey]) {
        const value = raw.trim();
        const dup = await tx<{ id: string; active: boolean }>`
          select id, active from list_items
          where chapter_id = ${m.chapterId} and list_key = ${data.listKey} and lower(value) = ${value.toLowerCase()}
        `;
        if (dup[0]) {
          if (dup[0].active) continue;
          await tx`update list_items set active = true where id = ${dup[0].id}`;
          added += 1;
          continue;
        }
        const max = await tx<{ n: number }>`
          select coalesce(max(sort_order), -1)::int as n from list_items
          where chapter_id = ${m.chapterId} and list_key = ${data.listKey}
        `;
        await tx`
          insert into list_items (id, chapter_id, list_key, value, sort_order)
          values (${nid()}, ${m.chapterId}, ${data.listKey}, ${value}, ${(max[0]?.n ?? -1) + 1})
        `;
        added += 1;
      }
      return { added };
    });
  });

export const deleteListItem = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.string() }).parse)
  .handler(async ({ context, data }) => {
    const m = await ctx(context.userId);
    assertAdmin(m.role);
    return withTransaction(async (tx) => {
      const removed = await tx<{ list_key: string; value: string }>`
        update list_items set active = false
        where id = ${data.id} and chapter_id = ${m.chapterId} and active
        returning list_key, value
      `;
      if (removed[0]) {
        await recordAudit(tx, {
          chapterId: m.chapterId,
          actor: m.userId,
          action: "list_item_removed",
          entity: "chapter",
          entityId: m.chapterId,
          detail: { list: removed[0].list_key, value: removed[0].value },
        });
      }
      return { ok: true };
    });
  });

export { OCCASIONS };
