import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { getSql, withSavepoint, withTransaction } from "@/lib/db";
import { authMiddleware } from "@/lib/auth/middleware";
import { recordAudit } from "./audit";
import { changedFields } from "./audit-rules";
import { nid, slugify } from "./ids";
import { canWrite } from "./access";
import { registrationOpen } from "./book-registration";
import { spamModeNow } from "./registration-gate";
import { assertEditor, loadMember } from "./member";
import { foldName } from "./names";
import { publicAboutFields, publicSummaryFields } from "./announcement-html";
import { CHAPTER_TIME_ZONE, isPastItem, orderEvents, todayIn, withWhenText } from "./dates";
import { parseHomeSections, pickTopItem, serializeHomeSections } from "./homepage-rules";
import { onPublicShelf } from "./shelf";
import { type SessionFacts, type SpeakerRecord } from "./conference-page";
import { canonicalTheme, themeProblem } from "./page-theme";
import { parseSectionOrder, serializeSectionOrder } from "./section-order";
import { canonicalDetailPaths, eventPageLink } from "./event-link";
import type { PublicDetail } from "./event-detail-rules";
import { readPublicDetails } from "./event-details";
import { sessionKind } from "./session-rules";
import { siteImageSrc, sniffSiteImage } from "./site-image";
import { releaseUnusedImage } from "./site-image-release";
import { AI_CONFERENCE_SLUG, AI_CONFERENCE_TITLE, DEFAULT_SITE, SITE_KINDS, type SiteKind } from "./site-seed";

function isUniqueViolation(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /duplicate key|unique constraint|unique index/i.test(msg);
}

type MastheadRow = {
  public_title: string;
  public_tagline: string | null;
  about: string | null;
  contact_email: string | null;
};

type SettingsRow = MastheadRow & {
  top_item_id: string | null;
  top_auto: boolean;
  home_sections: string | null;
};

export type SiteItemRow = {
  id: string;
  kind: SiteKind;
  title: string;
  subtitle: string | null;
  summary: string | null;
  url: string | null;
  location: string | null;
  when_label: string | null;
  audience: string | null;
  featured: boolean;
  published: boolean;
  sort_order: number;
  slug: string | null;
  body: string | null;
  layout: string | null;
  conference_id: string | null;
  image_id: string | null;
  gathering_id: string | null;
  on_shelf: boolean;
  starts_on: string | null;
  ends_on: string | null;
  section_order: string | null;
  theme?: string | null;
  eventPage?: { href: string; title: string } | null;
  detailsHref?: string | null;
};

const SITE_ITEM_FIELDS = [
  "title",
  "subtitle",
  "summary",
  "url",
  "location",
  "when_label",
  "audience",
  "featured",
  "published",
  "sort_order",
  "slug",
  "body",
  "layout",
  "conference_id",
  "image_id",
  "gathering_id",
  "on_shelf",
  "starts_on",
  "ends_on",
  "section_order",
  "theme",
] as const;

type SiteAuditRow = Record<(typeof SITE_ITEM_FIELDS)[number] | "kind", string | number | boolean | null>;

async function readSiteAudit(
  sql: Awaited<ReturnType<typeof getSql>>,
  chapterId: string,
  id: string,
): Promise<SiteAuditRow | null> {
  const rows = await sql<SiteAuditRow>`
    select kind, title, subtitle, summary, url, location, when_label, audience, featured, published,
      sort_order, slug, body, layout, conference_id, image_id, gathering_id, on_shelf, starts_on, ends_on, section_order, theme
    from site_items
    where id = ${id} and chapter_id = ${chapterId}
  `;
  return rows[0] ?? null;
}

const emptySettings: SettingsRow = {
  public_title: DEFAULT_SITE.publicTitle,
  public_tagline: DEFAULT_SITE.publicTagline,
  about: DEFAULT_SITE.about,
  contact_email: DEFAULT_SITE.contactEmail,
  top_item_id: null,
  top_auto: false,
  home_sections: null,
};

async function readSettings(sql: Awaited<ReturnType<typeof getSql>>, chapterId: string): Promise<SettingsRow> {
  const rows = await sql<SettingsRow>`
    select public_title, public_tagline, about, contact_email, top_item_id, top_auto, home_sections
    from site_settings where chapter_id = ${chapterId}
  `;
  return rows[0] ?? emptySettings;
}

async function readItems(
  sql: Awaited<ReturnType<typeof getSql>>,
  chapterId: string,
  publishedOnly: boolean,
): Promise<SiteItemRow[]> {
  if (publishedOnly) {
    return sql<SiteItemRow>`
      select id, kind, title, subtitle, summary, url, location, when_label, audience, featured, published, sort_order, slug, body, layout, conference_id, image_id, gathering_id, on_shelf, starts_on, ends_on, section_order, theme
      from site_items
      where chapter_id = ${chapterId} and published
      order by kind, sort_order, title
    `;
  }
  return sql<SiteItemRow>`
    select id, kind, title, subtitle, summary, url, location, when_label, audience, featured, published, sort_order, slug, body, layout, conference_id, image_id, gathering_id, on_shelf, starts_on, ends_on, section_order, theme
    from site_items
    where chapter_id = ${chapterId}
    order by kind, sort_order, title
  `;
}

async function listGatherings(sql: Awaited<ReturnType<typeof getSql>>, chapterId: string) {
  return sql<{ id: string; title: string; public_item_id: string | null; starts_on: string | null }>`
    select id, title, public_item_id,
      to_char(starts_at at time zone ${CHAPTER_TIME_ZONE}, 'YYYY-MM-DD') as starts_on
    from events
    where chapter_id = ${chapterId} and status <> 'cancelled'
    order by starts_at desc nulls last, title
  `;
}

function withEventPages(
  items: SiteItemRow[],
  gatherings: { id: string; public_item_id: string | null }[],
): SiteItemRow[] {
  const pages = items.map((item) => ({
    id: item.id,
    slug: item.slug,
    title: item.title,
    published: item.published,
  }));
  return items.map((item) => ({
    ...item,
    eventPage: eventPageLink(
      pages,
      gatherings.find((gathering) => gathering.id === item.gathering_id)?.public_item_id ?? null,
    ),
  }));
}

export const listSite = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const m = await loadMember(context.userId);
    const sql = await getSql();
    if (canWrite(m.role)) {
      await backfillSlugs(sql, m.chapterId);
      await backfillConference(sql, m.chapterId);
    }
    const settings = await readSettings(sql, m.chapterId);
    const items = await readItems(sql, m.chapterId, false);
    const gatherings = await listGatherings(sql, m.chapterId);
    const today = todayIn(CHAPTER_TIME_ZONE);
    const shelf = items.filter((item) => item.published && onPublicShelf(item));
    const currentTop = pickTopItem(shelf, { topItemId: settings.top_item_id, topAuto: settings.top_auto }, today);
    return {
      settings,
      items: withEventPages(items, gatherings),
      gatherings,
      kinds: SITE_KINDS,
      member: m,
      topItemId: settings.top_item_id,
      topAuto: settings.top_auto,
      homeSections: settings.home_sections,
      currentTopId: currentTop?.id ?? null,
    };
  });

type PublishedSite = {
  settings: SettingsRow;
  items: SiteItemRow[];
  pastEvents: SiteItemRow[];
  top: SiteItemRow | null;
  homeSections?: string;
};

/** Public chapter page. No sign-in — do not attach authMiddleware. */
export async function loadPublishedSite(): Promise<PublishedSite> {
  const empty: PublishedSite = { settings: emptySettings, items: [], pastEvents: [], top: null };
  const sql = await getSql();
  const chapters = await sql<{ id: string }>`select id from chapters order by created_at limit 1`;
  if (!chapters[0]) return empty;
  const chapterId = chapters[0].id;
  const settings = await readSettings(sql, chapterId);
  const today = todayIn(CHAPTER_TIME_ZONE);
  const shelf = orderEvents((await readItems(sql, chapterId, true)).filter(onPublicShelf)).map(withWhenText);
  const gatherings = await listGatherings(sql, chapterId);
  const paths = canonicalDetailPaths(shelf);
  const upcoming = shelf.filter((item) => !isPastItem(item, today));
  const pastEvents = shelf.filter((item) => item.kind === "event" && isPastItem(item, today));
  const decorate = (items: SiteItemRow[]) =>
    withEventPages(items, gatherings).map((item) => ({
      ...item,
      detailsHref: paths.get(item.id) ?? (item.slug ? `/p/${item.slug}` : null),
    }));
  const picked = pickTopItem(shelf, { topItemId: settings.top_item_id, topAuto: settings.top_auto }, today);
  const homeSections = settings.home_sections?.trim() ?? "";
  return {
    settings,
    items: decorate(upcoming),
    pastEvents: decorate(pastEvents),
    top: picked ? (decorate([picked])[0] ?? null) : null,
    ...(homeSections ? { homeSections } : {}),
  };
}

function toPublicItem(i: SiteItemRow, paths: Map<string, string>) {
  return {
    id: i.id,
    kind: i.kind,
    title: i.title,
    subtitle: i.subtitle,
    ...publicSummaryFields(i.kind, i.summary, i.body),
    url: i.url,
    location: i.location,
    whenLabel: i.when_label,
    ...(i.starts_on ? { startsOn: i.starts_on } : {}),
    ...(i.ends_on ? { endsOn: i.ends_on } : {}),
    audience: i.audience,
    featured: i.featured,
    slug: i.slug,
    layout: i.layout === "conference" ? "conference" : "page",
    imageSrc: siteImageSrc(i.image_id),
    eventPage: i.eventPage ?? null,
    href: paths.get(i.id) ?? (i.slug ? `/p/${i.slug}` : i.url),
  };
}

function pastRecency(item: SiteItemRow): string {
  return item.ends_on || item.starts_on || "";
}

export function publicSiteDto(data: {
  settings: SettingsRow;
  items: SiteItemRow[];
  pastEvents?: SiteItemRow[];
  top?: SiteItemRow | null;
}) {
  const paths = canonicalDetailPaths(data.items);
  const settings: {
    publicTitle: string;
    publicTagline: string | null;
    contactEmail: string | null;
    homeSections?: string;
  } & ReturnType<typeof publicAboutFields> = {
    publicTitle: data.settings.public_title,
    publicTagline: data.settings.public_tagline,
    ...publicAboutFields(data.settings.about),
    contactEmail: data.settings.contact_email,
  };
  const homeSections = data.settings.home_sections?.trim();
  if (homeSections) settings.homeSections = homeSections;
  const dto: {
    settings: typeof settings;
    items: ReturnType<typeof toPublicItem>[];
    top?: ReturnType<typeof toPublicItem>;
    pastEvents?: ReturnType<typeof toPublicItem>[];
  } = {
    settings,
    items: data.items.map((i) => toPublicItem(i, paths)),
  };
  if (data.top) dto.top = toPublicItem(data.top, paths);
  const past = data.pastEvents ?? [];
  if (past.length > 0) {
    const recent = past.slice().sort((a, b) => {
      const left = pastRecency(a);
      const right = pastRecency(b);
      if (left !== right) return left < right ? 1 : -1;
      if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
      if (a.title < b.title) return -1;
      if (a.title > b.title) return 1;
      return 0;
    }).slice(0, 6);
    const pastPaths = canonicalDetailPaths([...data.items, ...recent]);
    dto.pastEvents = recent.map((item) => toPublicItem(item, pastPaths));
  }
  return dto;
}

export const getPublicSite = createServerFn({ method: "POST" }).handler(async () => loadPublishedSite());

async function homepageTopLabel(
  sql: Awaited<ReturnType<typeof getSql>>,
  chapterId: string,
  settings: { top_auto: boolean; top_item_id: string | null },
): Promise<string> {
  if (settings.top_auto) return "auto";
  if (!settings.top_item_id) return "none";
  const rows = await sql<{ title: string }>`
    select title from site_items where id = ${settings.top_item_id} and chapter_id = ${chapterId}
  `;
  return rows[0]?.title ?? "none";
}

export const saveSiteSettings = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      publicTitle: z.string().min(1),
      publicTagline: z.string().optional(),
      about: z.string().optional(),
      contactEmail: z.string().optional(),
    }).parse,
  )
  .handler(async ({ context, data }) => {
    const m = await loadMember(context.userId);
    assertEditor(m.role);
    return withTransaction(async (tx) => {
      const beforeRows = await tx<MastheadRow>`
        select public_title, public_tagline, about, contact_email
        from site_settings where chapter_id = ${m.chapterId}
      `;
      const before = beforeRows[0] ?? {
        public_title: null,
        public_tagline: null,
        about: null,
        contact_email: null,
      };
      await tx`
        insert into site_settings (chapter_id, public_title, public_tagline, about, contact_email)
        values (
          ${m.chapterId}, ${data.publicTitle.trim()}, ${data.publicTagline || null},
          ${data.about || null}, ${data.contactEmail || null}
        )
        on conflict (chapter_id) do update set
          public_title = excluded.public_title,
          public_tagline = excluded.public_tagline,
          about = excluded.about,
          contact_email = excluded.contact_email,
          updated_at = now()
      `;
      const afterRows = await tx<MastheadRow>`
        select public_title, public_tagline, about, contact_email
        from site_settings where chapter_id = ${m.chapterId}
      `;
      const changed = changedFields(before, afterRows[0] ?? {}, ["public_title", "public_tagline", "about", "contact_email"]);
      if (changed.length) {
        await recordAudit(tx, {
          chapterId: m.chapterId,
          actor: m.userId,
          action: "site_settings_saved",
          entity: "chapter",
          entityId: m.chapterId,
          detail: { changed },
        });
      }
      return { ok: true };
    });
  });

export const saveHomepage = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      topMode: z.enum(["none", "auto", "item"]),
      topItemId: z.string().optional(),
      homeSections: z.string().max(200),
    }).parse,
  )
  .handler(async ({ context, data }) => {
    const m = await loadMember(context.userId);
    assertEditor(m.role);
    const normalized = serializeHomeSections(parseHomeSections(data.homeSections));
    const storedSections = normalized === serializeHomeSections(parseHomeSections(null)) ? null : normalized;
    return withTransaction(async (tx) => {
      const existing = await tx<{ chapter_id: string }>`
        select chapter_id from site_settings where chapter_id = ${m.chapterId}
      `;
      if (!existing[0]) throw new Error("Save the masthead first.");
      let topItemId: string | null = null;
      let topAuto = false;
      let toTop = "none";
      if (data.topMode === "auto") {
        topAuto = true;
        toTop = "auto";
      } else if (data.topMode === "item") {
        const id = data.topItemId?.trim() ?? "";
        if (!id) throw new Error("Choose a published item.");
        const rows = await tx<{ id: string; title: string }>`
          select id, title from site_items
          where id = ${id} and chapter_id = ${m.chapterId} and published
        `;
        if (!rows[0]) throw new Error("Choose a published item.");
        topItemId = rows[0].id;
        toTop = rows[0].title;
      }
      const before = await readSettings(tx, m.chapterId);
      const fromTop = await homepageTopLabel(tx, m.chapterId, before);
      await tx`
        update site_settings
        set top_item_id = ${topItemId},
          top_auto = ${topAuto},
          home_sections = ${storedSections}
        where chapter_id = ${m.chapterId}
      `;
      await recordAudit(tx, {
        chapterId: m.chapterId,
        actor: m.userId,
        action: "homepage_saved",
        entity: "chapter",
        entityId: m.chapterId,
        detail: {
          from: { top: fromTop, sections: before.home_sections },
          to: { top: toTop, sections: storedSections },
        },
      });
      return { ok: true };
    });
  });

export const saveSiteOrder = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      kind: z.enum(["announcement", "event", "article", "document", "course"]),
      ids: z.array(z.string()),
    }).parse,
  )
  .handler(async ({ context, data }) => {
    const m = await loadMember(context.userId);
    assertEditor(m.role);
    await withTransaction(async (tx) => {
      const rows = await tx<{ id: string }>`
        select id from site_items
        where chapter_id = ${m.chapterId} and kind = ${data.kind}
      `;
      const current = new Set(rows.map((row) => row.id));
      const incoming = data.ids;
      const same =
        incoming.length === current.size &&
        new Set(incoming).size === incoming.length &&
        incoming.every((id) => current.has(id));
      if (!same) throw new Error("The list changed. Reload and try again.");
      for (let position = 0; position < incoming.length; position++) {
        await tx`
          update site_items set sort_order = ${position}
          where id = ${incoming[position]} and chapter_id = ${m.chapterId} and kind = ${data.kind}
        `;
      }
      await recordAudit(tx, {
        chapterId: m.chapterId,
        actor: m.userId,
        action: "site_items_reordered",
        entity: "chapter",
        entityId: m.chapterId,
        detail: { kind: data.kind, count: incoming.length },
      });
    });
    return { ok: true };
  });

async function backfillSlugs(sql: Awaited<ReturnType<typeof getSql>>, chapterId: string) {
  try {
    const missing = await sql<{ id: string; title: string }>`
      select id, title from site_items
      where chapter_id = ${chapterId} and (slug is null or slug = '')
    `;
    for (const row of missing) {
      const slug = await uniqueSlug(sql, chapterId, row.title, undefined, row.id);
      await sql`update site_items set slug = ${slug} where id = ${row.id} and chapter_id = ${chapterId}`;
    }
  } catch {
    // 0012 may not have applied yet.
  }
}

async function backfillConference(sql: Awaited<ReturnType<typeof getSql>>, chapterId: string) {
  try {
    const rows = await sql<{ id: string; slug: string | null; title: string }>`
      select id, slug, title from site_items
      where chapter_id = ${chapterId}
        and kind = 'event'
        and layout is null
        and title = ${AI_CONFERENCE_TITLE}
    `;
    for (const row of rows) {
      const auto = slugify(row.title);
      let slug = row.slug || auto;
      if (!row.slug || row.slug === auto) {
        const taken = await sql<{ id: string }>`
          select id from site_items
          where chapter_id = ${chapterId} and slug = ${AI_CONFERENCE_SLUG} and id <> ${row.id}
        `;
        if (!taken[0]) slug = AI_CONFERENCE_SLUG;
      }
      await sql`
        update site_items
        set layout = 'conference', slug = ${slug}
        where id = ${row.id} and chapter_id = ${chapterId} and layout is null
      `;
    }
  } catch {
    // 0013 may not have applied yet.
  }
}

async function uniqueSlug(
  sql: Awaited<ReturnType<typeof getSql>>,
  chapterId: string,
  title: string,
  requested: string | undefined,
  exceptId: string | undefined,
): Promise<string> {
  const base = slugify(requested?.trim() || title);
  for (let i = 0; i < 50; i++) {
    const candidate = i === 0 ? base : `${base}-${i + 1}`;
    const rows = await sql<{ id: string }>`
      select id from site_items
      where chapter_id = ${chapterId} and slug = ${candidate}
        and id <> ${exceptId ?? ""}
    `;
    if (!rows[0]) return candidate;
  }
  return `${base}-${nid().slice(0, 8)}`;
}

async function itemImageId(
  sql: Awaited<ReturnType<typeof getSql>>,
  chapterId: string,
  id: string,
): Promise<string | null> {
  const rows = await sql<{ image_id: string | null }>`
    select image_id from site_items where id = ${id} and chapter_id = ${chapterId}
  `;
  return rows[0]?.image_id ?? null;
}

async function ownedImageId(
  sql: Awaited<ReturnType<typeof getSql>>,
  chapterId: string,
  requested: string | undefined,
): Promise<string | null> {
  const id = requested?.trim() ?? "";
  if (!id) return null;
  if (!siteImageSrc(id)) throw new Error("That picture is not in this book.");
  const rows = await sql<{ id: string }>`
    select id from site_images where id = ${id} and chapter_id = ${chapterId}
  `;
  if (!rows[0]) throw new Error("That picture is not in this book.");
  return rows[0].id;
}

async function releaseSiteImage(
  sql: Awaited<ReturnType<typeof getSql>>,
  chapterId: string,
  imageId: string,
) {
  await releaseUnusedImage(sql, chapterId, imageId);
}

export const uploadSiteImage = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ data: z.string().min(16).max(2_100_000) }).parse)
  .handler(async ({ context, data }) => {
    const m = await loadMember(context.userId);
    assertEditor(m.role);
    const bytes = new Uint8Array(Buffer.from(data.data, "base64"));
    const mime = sniffSiteImage(bytes);
    if (!mime) throw new Error("Choose a JPEG, PNG, GIF, or WebP picture, up to 1.5 MB.");
    const sql = await getSql();
    const id = nid();
    await sql`
      insert into site_images (id, chapter_id, mime, bytes)
      values (${id}, ${m.chapterId}, ${mime}, ${bytes})
    `;
    return { id };
  });

const itemInput = z.object({
  id: z.string().optional(),
  kind: z.enum(["announcement", "event", "article", "document", "course"]),
  title: z.string().min(1),
  subtitle: z.string().optional(),
  summary: z.string().optional(),
  url: z.string().optional(),
  location: z.string().optional(),
  whenLabel: z.string().optional(),
  audience: z.string().optional(),
  featured: z.boolean().optional(),
  published: z.boolean().optional(),
  onShelf: z.boolean().optional(),
  slug: z.string().optional(),
  body: z.string().optional(),
  layout: z.enum(["page", "conference"]).optional(),
  conferenceId: z.string().optional(),
  imageId: z.string().optional(),
  gatheringId: z.string().optional(),
  startsOn: z.string().optional(),
  endsOn: z.string().optional(),
  sectionOrder: z.string().max(200).optional(),
  theme: z.string().max(80).nullable().optional(),
});

/** undefined is not sent, "" clears the date, and YYYY-MM-DD is kept. */
function sentDate(value: string | undefined): { sent: boolean; date: string | null } {
  if (value === undefined) return { sent: false, date: null };
  if (value === "") return { sent: true, date: null };
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return { sent: true, date: value };
  throw new Error("Enter dates as YYYY-MM-DD.");
}

/** Reads only. */
export async function readPublicPage(
  sql: Awaited<ReturnType<typeof getSql>>,
  chapterId: string,
  slug: string,
  includeDrafts: boolean,
) {
  const rows = await sql<SiteItemRow & { public_title: string | null; contact_email: string | null }>`
    select i.id, i.kind, i.title, i.subtitle, i.summary, i.url, i.location, i.when_label, i.audience,
           i.featured, i.published, i.sort_order, i.slug, i.body, i.layout, i.conference_id,
           case when exists (
             select 1 from site_images x where x.id = i.image_id and x.chapter_id = i.chapter_id
           ) then i.image_id end as image_id,
           i.gathering_id,
           i.starts_on, i.ends_on, i.section_order, i.theme,
           s.public_title, s.contact_email
    from site_items i
    left join site_settings s on s.chapter_id = i.chapter_id
    where i.chapter_id = ${chapterId} and i.slug = ${slug} and (i.published or ${includeDrafts})
  `;
  const found = rows[0];
  if (!found) return null;
  const page = withWhenText(found);
  const noTimes: { sessionFacts: Record<string, SessionFacts>; programTimeZone: string | null } = {
    sessionFacts: {},
    programTimeZone: null,
  };
  const siblings = await sql<{
      id: string;
      kind: string;
      title: string;
      slug: string | null;
      summary: string | null;
      body: string | null;
    }>`
      select id, kind, title, slug, summary, body from site_items
      where chapter_id = ${chapterId} and published and kind in ('event', 'announcement')
    `;
    const canonicalPath = canonicalDetailPaths(siblings).get(page.id);
    const canonicalSlug = canonicalPath?.startsWith("/p/") ? canonicalPath.slice(3) : null;
    if (canonicalSlug && canonicalSlug !== page.slug) {
      return { ...page, canonicalSlug, program: [] as SiteItemRow[], eventPage: null, speakerLineup: [] as SpeakerRecord[], ...noTimes, bookRegistration: false, details: [] as PublicDetail[] };
    }
    const bookRows = await sql<{ use_book_registration: boolean }>`
      select rp.use_book_registration
      from events e
      join registration_pages rp on rp.event_id = e.id and rp.chapter_id = e.chapter_id
      where e.chapter_id = ${chapterId} and e.public_item_id = ${page.id} and rp.use_book_registration
      limit 1
    `;
    const bookRegistration = registrationOpen({
      flag: typeof process === "undefined" ? undefined : process.env.BOOK_REGISTRATION,
      spamMode: spamModeNow(),
      eventSwitch: Boolean(bookRows[0]),
    });
    const gatherings = await listGatherings(sql, chapterId);
    const shelf = await sql<{ id: string; slug: string | null; title: string; published: boolean }>`
      select id, slug, title, published from site_items where chapter_id = ${chapterId}
    `;
    const eventPage = eventPageLink(
      shelf,
      gatherings.find((gathering) => gathering.id === page.gathering_id)?.public_item_id ?? null,
    );
    const details = await readPublicDetails(sql, chapterId, page.id);
    if (page.layout !== "conference") {
      return { ...page, canonicalSlug: null, program: [] as SiteItemRow[], eventPage, speakerLineup: [] as SpeakerRecord[], ...noTimes, bookRegistration, details };
    }
    const program = await sql<SiteItemRow>`
      select id, kind, title, subtitle, summary, url, location, when_label, audience, featured, published, sort_order, slug, body, layout, conference_id,
        case when exists (
          select 1 from site_images x where x.id = site_items.image_id and x.chapter_id = ${chapterId}
        ) then image_id end as image_id,
        gathering_id
      from site_items
      where chapter_id = ${chapterId} and conference_id = ${page.id} and published
      order by kind, sort_order, title
    `;
    const people = await sql<{
      id: string;
      name: string;
      role: string | null;
      body: string | null;
      image_id: string | null;
    }>`
      select sp.id, sp.name, sp.role, sp.body,
        case when exists (
          select 1 from site_images x where x.id = sp.image_id and x.chapter_id = ${chapterId}
        ) then sp.image_id end as image_id
      from event_speakers sp
      join events e on e.id = sp.event_id
      where e.public_item_id = ${page.id} and e.chapter_id = ${chapterId}
      order by sp.sort_order, sp.name
    `;
    const links = await sql<{
      speaker_id: string | null;
      site_item_id: string | null;
      starts_at: string | null;
      ends_at: string | null;
      kind_key: string | null;
      timezone: string | null;
    }>`
      select s.speaker_id, s.site_item_id,
        to_char(s.starts_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as starts_at,
        to_char(s.ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as ends_at,
        s.kind_key, e.timezone
      from event_sessions s
      join events e on e.id = s.event_id
      where e.public_item_id = ${page.id} and e.chapter_id = ${chapterId}
    `;
    const sessionFacts: Record<string, SessionFacts> = {};
    for (const link of links) {
      if (!link.site_item_id) continue;
      const previous = sessionFacts[link.site_item_id];
      if (previous?.startsAt && (!link.starts_at || link.starts_at >= previous.startsAt)) continue;
      sessionFacts[link.site_item_id] = { startsAt: link.starts_at, endsAt: link.ends_at, kind: sessionKind(link.kind_key) };
    }
    const programTimeZone = links[0]?.timezone ?? null;
    const speakerLineup: SpeakerRecord[] = people.map((person) => ({
      name: person.name,
      role: person.role,
      body: person.body,
      imageId: person.image_id,
      talkIds: links
        .filter((link) => link.speaker_id === person.id && link.site_item_id)
        .map((link) => link.site_item_id as string),
    }));
  return { ...page, canonicalSlug: null, program, eventPage, speakerLineup, sessionFacts, programTimeZone, bookRegistration, details };
}

/** Dated published event for the calendar file. No sign-in. Reads only. */
export async function readCalendarEvent(slug: string) {
  const sql = await getSql();
  const chapters = await sql<{ id: string }>`select id from chapters order by created_at limit 1`;
  if (!chapters[0]) return null;
  const chapterId = chapters[0].id;
  const rows = await sql<{
    id: string;
    title: string;
    summary: string | null;
    location: string | null;
    slug: string;
    starts_on: string;
    ends_on: string | null;
    gathering_id: string | null;
  }>`
    select id, title, summary, location, slug, starts_on, ends_on, gathering_id
    from site_items
    where chapter_id = ${chapterId} and slug = ${slug} and published and kind = ${"event"} and starts_on is not null
  `;
  const item = rows[0];
  if (!item) return null;
  let timed: { startsAt: string; endsAt: string | null } | null = null;
  if (item.ends_on == null || item.ends_on === item.starts_on) {
    const times = await sql<{ starts_at: string; ends_at: string | null }>`
      select to_char(e.starts_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as starts_at,
             to_char(e.ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as ends_at
      from events e
      where e.chapter_id = ${chapterId}
        and (e.id = ${item.gathering_id ?? ""} or e.public_item_id = ${item.id})
        and e.starts_at is not null
        and to_char(e.starts_at at time zone ${CHAPTER_TIME_ZONE}, 'YYYY-MM-DD') = ${item.starts_on}
      order by (e.id = ${item.gathering_id ?? ""}) desc
      limit 1
    `;
    const row = times[0];
    if (row) timed = { startsAt: row.starts_at, endsAt: row.ends_at };
  }
  return { item, timed };
}

/** Public detail page. No sign-in. */
export const getPublicPage = createServerFn({ method: "POST" })
  .validator((slug: unknown) => (typeof slug === "string" ? slug.trim().slice(0, 200) : ""))
  .handler(async ({ data: slug }) => {
    if (!slug) return null;
    const sql = await getSql();
    const chapters = await sql<{ id: string }>`select id from chapters order by created_at limit 1`;
    if (!chapters[0]) return null;
    return readPublicPage(sql, chapters[0].id, slug, false);
  });

export const getPreviewPage = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((slug: string) => slug.trim())
  .handler(async ({ context, data: slug }) => {
    const m = await loadMember(context.userId);
    if (!slug) return null;
    const sql = await getSql();
    return readPublicPage(sql, m.chapterId, slug, true);
  });

export const removeSiteItem = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.string() }).parse)
  .handler(async ({ context, data }) => {
    const m = await loadMember(context.userId);
    assertEditor(m.role);
    return withTransaction(async (tx) => {
      const existing = await tx<{ kind: string; title: string; slug: string | null }>`
        select kind, title, slug from site_items
        where id = ${data.id} and chapter_id = ${m.chapterId}
      `;
      const imageId = await itemImageId(tx, m.chapterId, data.id);
      try {
        await withSavepoint(tx, async () => {
          await tx`
            update site_items set conference_id = null
            where conference_id = ${data.id} and chapter_id = ${m.chapterId}
          `;
        });
      } catch {
        // 0013 may not have applied yet.
      }
      await tx`delete from site_items where id = ${data.id} and chapter_id = ${m.chapterId}`;
      if (imageId) await releaseSiteImage(tx, m.chapterId, imageId);
      if (existing[0]) {
        await recordAudit(tx, {
          chapterId: m.chapterId,
          actor: m.userId,
          action: "site_item_removed",
          entity: "site_item",
          entityId: data.id,
          detail: { kind: existing[0].kind, title: existing[0].title, slug: existing[0].slug },
        });
      }
      return { ok: true };
    });
  });

export const saveSiteItem = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(itemInput.parse)
  .handler(async ({ context, data }) => {
    const m = await loadMember(context.userId);
    assertEditor(m.role);
    return withTransaction(async (tx) => {
      const title = data.title.trim();
      const clash = await tx<{ id: string; title: string }>`
        select id, title from site_items
        where chapter_id = ${m.chapterId} and kind = ${data.kind}
          and lower(title) = ${foldName(title)}
          and id <> ${data.id ?? ""}
      `;
      if (clash[0]) throw new Error(`${clash[0].title} is already on the site shelf.`);
      const featured = data.featured ?? false;
      const slug = await uniqueSlug(tx, m.chapterId, title, data.slug, data.id);
      const body = data.body?.trim() || null;
      const imageId = await ownedImageId(tx, m.chapterId, data.imageId);
      let gatheringId: string | null = null;
      if (data.kind === "announcement" && data.gatheringId?.trim()) {
        const gatherings = await tx<{ id: string }>`
          select id from events where id = ${data.gatheringId.trim()} and chapter_id = ${m.chapterId}
        `;
        if (gatherings[0]) gatheringId = gatherings[0].id;
      }
      const previousImageId = data.id ? await itemImageId(tx, m.chapterId, data.id) : null;
      const layout = data.kind === "event" && data.layout === "conference" ? "conference" : "page";
      const touchOrder = layout === "conference" && data.sectionOrder !== undefined;
      const storedOrder = touchOrder ? serializeSectionOrder(parseSectionOrder(data.sectionOrder)) : null;
      const conference = layout === "conference";
      let storedTheme: string | null = null;
      let touchTheme = false;
      if (!conference) {
        touchTheme = true;
      } else if (data.theme !== undefined) {
        touchTheme = true;
        const raw = (data.theme ?? "").trim();
        if (raw !== "" && raw.toLowerCase() !== "parchment (current)") {
          const problem = themeProblem(raw);
          if (problem) throw new Error(problem);
          storedTheme = canonicalTheme(raw);
        }
      }
      let conferenceId: string | null = null;
      if (layout !== "conference" && data.conferenceId?.trim()) {
        const parent = await tx<{ id: string }>`
          select id from site_items
          where id = ${data.conferenceId.trim()}
            and chapter_id = ${m.chapterId}
            and kind = 'event'
            and layout = 'conference'
            and id <> ${data.id ?? ""}
        `;
        if (parent[0]) conferenceId = parent[0].id;
      }
      const starts = sentDate(data.startsOn);
      const ends = sentDate(data.endsOn);
      if (starts.sent && ends.sent && starts.date && ends.date && ends.date < starts.date) {
        throw new Error("The end date is before the start date.");
      }
      if (data.id) {
        const before = await readSiteAudit(tx, m.chapterId, data.id);
        await tx`
          update site_items set
            kind = ${data.kind},
            title = ${title},
            subtitle = ${data.subtitle || null},
            summary = ${data.summary || null},
            url = ${data.url || null},
            location = ${data.location || null},
            when_label = ${data.whenLabel || null},
            audience = ${data.audience || null},
            featured = ${featured},
            published = coalesce(${data.published ?? null}, published),
            on_shelf = coalesce(${data.onShelf ?? null}, on_shelf),
            slug = ${slug},
            body = ${body},
            layout = ${layout},
            conference_id = ${conferenceId},
            image_id = ${imageId},
            gathering_id = ${gatheringId},
            starts_on = case when ${starts.sent} then ${starts.date}::date else starts_on end,
            ends_on = case when ${ends.sent} then ${ends.date}::date else ends_on end,
            section_order = case when ${touchOrder} then ${storedOrder} else section_order end,
            theme = case when ${touchTheme} then ${storedTheme} else theme end
          where id = ${data.id} and chapter_id = ${m.chapterId}
        `;
        if (previousImageId && previousImageId !== imageId) {
          await releaseSiteImage(tx, m.chapterId, previousImageId);
        }
        const after = await readSiteAudit(tx, m.chapterId, data.id);
        if (before && after) {
          const changed = changedFields(before, after, SITE_ITEM_FIELDS);
          const detail = { kind: after.kind, title: after.title, slug: after.slug, changed };
          let action = "";
          if (before.published === false && after.published === true) action = "site_item_published";
          else if (before.published === true && after.published === false) action = "site_item_unpublished";
          else if (changed.length) action = "site_item_saved";
          if (action) {
            await recordAudit(tx, {
              chapterId: m.chapterId,
              actor: m.userId,
              action,
              entity: "site_item",
              entityId: data.id,
              detail,
            });
          }
        }
        return { id: data.id, slug };
      }
      const id = nid();
      const max = await tx<{ n: number }>`
        select coalesce(max(sort_order), -1)::int as n
        from site_items where chapter_id = ${m.chapterId} and kind = ${data.kind}
      `;
      try {
        await tx`
          insert into site_items (
            id, chapter_id, kind, title, subtitle, summary, url, location, when_label, audience, featured, published, sort_order, slug, body, layout, conference_id, image_id, gathering_id, on_shelf, starts_on, ends_on, section_order, theme
          )
          values (
            ${id}, ${m.chapterId}, ${data.kind}, ${title}, ${data.subtitle || null}, ${data.summary || null},
            ${data.url || null}, ${data.location || null}, ${data.whenLabel || null}, ${data.audience || null},
            ${featured}, ${data.published ?? false}, ${(max[0]?.n ?? -1) + 1}, ${slug}, ${body}, ${layout}, ${conferenceId}, ${imageId}, ${gatheringId}, ${data.onShelf ?? true},
            ${starts.sent ? starts.date : null}::date, ${ends.sent ? ends.date : null}::date, ${storedOrder}, ${storedTheme}
          )
        `;
      } catch (err) {
        if (isUniqueViolation(err)) throw new Error(`${title} is already on the site shelf.`);
        throw err;
      }
      await recordAudit(tx, {
        chapterId: m.chapterId,
        actor: m.userId,
        action: "site_item_created",
        entity: "site_item",
        entityId: id,
        detail: { kind: data.kind, title, slug, published: data.published ?? false },
      });
      return { id, slug };
    });
  });

