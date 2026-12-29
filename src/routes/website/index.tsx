import { createFileRoute } from "@tanstack/react-router";
import { ConfirmRemove } from "@/components/confirm-remove";
import { Gated } from "@/components/gate";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CopyPreview } from "@/components/copy-preview";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { publicCopyHtml } from "@/lib/crm/announcement-html";
import { CHAPTER_TIME_ZONE, isPastItem, orderEvents, todayIn, whenLabelFor } from "@/lib/crm/dates";
import { fileToBase64, PictureField } from "@/components/picture-field";
import {
  homeBadges,
  homeSectionLabel,
  moveItem,
  moveKey,
  parseHomeSections,
  pickTopItem,
  serializeHomeSections,
  type HomeSectionKey,
} from "@/lib/crm/homepage-rules";
import {
  PARCHMENT_LABEL,
  PRESETS,
  readThemeDraft,
  themeProblem,
  writeThemeDraft,
  type ThemeDraft,
} from "@/lib/crm/page-theme";
import { moveSection, parseSectionOrder, sectionLabel, serializeSectionOrder } from "@/lib/crm/section-order";
import {
  listSite,
  removeSiteItem,
  saveHomepage,
  saveSiteItem,
  saveSiteOrder,
  saveSiteSettings,
  uploadSiteImage,
} from "@/lib/crm/site";
import type { SiteKind } from "@/lib/crm/site-seed";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/website/")({
  validateSearch: (search: Record<string, unknown>) => ({
    item: typeof search.item === "string" ? search.item : "",
    announce: typeof search.announce === "string" ? search.announce : "",
  }),
  component: WebsitePage,
});

type SiteData = Awaited<ReturnType<typeof listSite>>;
type SiteItem = SiteData["items"][number];

function publishedChoices(items: SiteItem[]) {
  const rank = (kind: string) => (kind === "event" ? 0 : kind === "announcement" ? 1 : 2);
  return items
    .filter((item) => item.published)
    .slice()
    .sort((a, b) => rank(a.kind) - rank(b.kind) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
}

function themeState(value: string | null | undefined) {
  const draft = readThemeDraft(value);
  return {
    themeChoice: draft.choice,
    themeBackground: draft.background,
    themeText: draft.text,
    themeAccent: draft.accent,
    themeHighlight: draft.highlight,
  };
}

function themeDraftOf(form: ReturnType<typeof themeState>): ThemeDraft {
  return {
    choice: form.themeChoice,
    background: form.themeBackground,
    text: form.themeText,
    accent: form.themeAccent,
    highlight: form.themeHighlight,
  };
}

const emptyItem = (kind: SiteKind) => ({
  id: "",
  kind,
  title: "",
  subtitle: "",
  summary: "",
  url: "",
  location: "",
  whenLabel: "",
  audience: "",
  featured: false,
  published: false,
  onShelf: true,
  slug: "",
  body: "",
  layout: "page" as "page" | "conference",
  conferenceId: "",
  imageId: "",
  gatheringId: "",
  startsOn: "",
  endsOn: "",
  sections: parseSectionOrder(null),
  ...themeState(null),
});

function WebsitePage() {
  return (
    <Gated>
      <WebsiteInner />
    </Gated>
  );
}

function WebsiteInner() {
  const search = Route.useSearch();
  const opened = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const [data, setData] = useState<SiteData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState<SiteKind>("announcement");
  const [copied, setCopied] = useState(false);
  const [form, setForm] = useState(emptyItem("event"));
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [settings, setSettings] = useState({
    publicTitle: "",
    publicTagline: "",
    about: "",
    contactEmail: "",
  });
  const [home, setHome] = useState<{
    topMode: "none" | "auto" | "item";
    topItemId: string;
    sections: HomeSectionKey[];
  }>({
    topMode: "none",
    topItemId: "",
    sections: parseHomeSections(null),
  });

  function load() {
    setErr(null);
    listSite()
      .then((d) => {
        setData(d);
        setSettings({
          publicTitle: d.settings.public_title,
          publicTagline: d.settings.public_tagline ?? "",
          about: d.settings.about ?? "",
          contactEmail: d.settings.contact_email ?? "",
        });
        setHome({
          topMode: d.topAuto ? "auto" : d.topItemId ? "item" : "none",
          topItemId: d.topItemId ?? "",
          sections: parseHomeSections(d.homeSections),
        });
      })
      .catch((e) => setErr(e instanceof Error ? e.message : "Could not open the shelf"));
  }
  useEffect(load, []);

  const rows = useMemo(() => {
    const list = (data?.items ?? []).filter((i) => i.kind === tab);
    return tab === "event" ? orderEvents(list) : list;
  }, [data, tab]);
  const conferences = useMemo(
    () => (data?.items ?? []).filter((i) => i.kind === "event" && i.layout === "conference" && i.id !== form.id),
    [data, form.id],
  );
  const onConference = form.layout === "conference";
  const themeIssue = form.kind === "event" && onConference ? themeProblem(writeThemeDraft(themeDraftOf(form))) : null;
  const themeSwatch =
    form.themeChoice === "custom"
      ? {
          background: form.themeBackground,
          text: form.themeText,
          accent: form.themeAccent,
          highlight: form.themeHighlight,
        }
      : readThemeDraft(form.themeChoice || null);
  const onProgram = Boolean(form.conferenceId);
  const isTalk = form.kind === "article" && Boolean(form.conferenceId);

  function startEdit(item: SiteItem) {
    setForm({
      id: item.id,
      kind: item.kind,
      title: item.title,
      subtitle: item.subtitle ?? "",
      summary: item.summary ?? "",
      url: item.url ?? "",
      location: item.location ?? "",
      whenLabel: item.when_label ?? "",
      audience: item.audience ?? "",
      featured: Boolean(item.featured),
      published: Boolean(item.published),
      onShelf: item.on_shelf !== false,
      slug: item.slug ?? "",
      body: item.body ?? "",
      layout: item.layout === "conference" ? "conference" : "page",
      conferenceId: item.conference_id ?? "",
      imageId: item.image_id ?? "",
      gatheringId: item.gathering_id ?? "",
      startsOn: item.starts_on ?? "",
      endsOn: item.ends_on ?? "",
      sections: parseSectionOrder(item.section_order),
      ...themeState(item.theme),
    });
    setPendingFile(null);
    requestAnimationFrame(() => {
      formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      titleRef.current?.focus();
    });
  }

  useEffect(() => {
    if (!data || opened.current) return;
    if (search.item) {
      const item = data.items.find((row) => row.id === search.item);
      if (!item) return;
      setTab(item.kind);
      startEdit(item);
      opened.current = true;
    } else if (search.announce) {
      setTab("announcement");
      setPendingFile(null);
      setForm({ ...emptyItem("announcement"), gatheringId: search.announce });
      opened.current = true;
    }
  }, [data, search.announce, search.item]);

  if (err) return <p className="text-danger">{err}</p>;
  if (!data) return <p className="text-muted">Opening the website shelf…</p>;
  const site = data;
  const canEdit = site.member.role !== "viewer";
  const gatheringDate =
    form.kind === "event"
      ? (data.gatherings ?? []).find(
          (gathering) =>
            gathering.public_item_id === form.id && Boolean(gathering.starts_on) && gathering.starts_on !== form.startsOn,
        )
      : undefined;
  const today = todayIn(CHAPTER_TIME_ZONE);
  const showing = pickTopItem(
    data.items.filter((item) => item.published && item.on_shelf !== false),
    {
      topAuto: home.topMode === "auto",
      topItemId: home.topMode === "item" ? home.topItemId : null,
    },
    today,
  );
  const chosen = home.topItemId ? data.items.find((item) => item.id === home.topItemId) : undefined;
  const chosenDropped =
    home.topMode === "item" && chosen != null && (!chosen.published || isPastItem(chosen, today));

  async function reorder(item: SiteItem, direction: "up" | "down") {
    const kindItems = site.items.filter((row) => row.kind === item.kind);
    let ids: string[];
    if (item.kind === "event") {
      // Dated events stay in their stored places. Only events without a date move.
      const undated = kindItems.filter((row) => !row.starts_on).map((row) => row.id);
      const moved = moveItem(undated, item.id, direction);
      if (moved.join("\0") === undated.join("\0")) return;
      let cursor = 0;
      ids = kindItems.map((row) => {
        if (row.starts_on) return row.id;
        const next = moved[cursor];
        cursor += 1;
        return next ?? row.id;
      });
    } else {
      const current = kindItems.map((row) => row.id);
      ids = moveItem(current, item.id, direction);
      if (ids.join("\0") === current.join("\0")) return;
    }
    try {
      await saveSiteOrder({ data: { kind: item.kind, ids } });
      load();
    } catch (ex) {
      toast.error(ex instanceof Error ? ex.message : "Could not save");
    }
  }

  return (
    <div className="space-y-8">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-3xl">Website</h1>
          <p className="text-ink-soft">
            Edit published copy here. Items marked published appear on scs-wisconsin-usa.org after you add the embed
            script (see docs/PUBLISH.md). CRM people never go on the public site.
          </p>
        </div>
        <a href="/site">
          <Button variant="secondary">Preview</Button>
        </a>
      </header>

      <section className="rounded-xl border border-line bg-surface p-4 text-sm text-ink-soft">
        <h2 className="font-display text-xl text-ink">Publish to the public site</h2>
        <p className="mt-2">
          Add this to the GoDaddy page (once). Then Save masthead / Save item here; the public site refreshes within a
          minute.
        </p>
        <pre className="mt-3 overflow-x-auto rounded-lg bg-paper p-3 text-xs text-ink">{`<script src="${typeof window !== "undefined" ? window.location.origin : ""}/embed/chapter-site.js" defer></script>
<div data-scs="top"></div>
<h1 data-scs="title"></h1>
<p data-scs="tagline"></p>
<p data-scs="about"></p>
<div data-scs-list="event"></div>
<div data-scs-list="announcement"></div>
<div data-scs-list="article"></div>
<div data-scs-list="document"></div>
<div data-scs-list="course"></div>
<div data-scs-list="past-event"></div>`}</pre>
        <p className="mt-2">The top and past-event lines are optional.</p>
        {canEdit && (
          <Button
            type="button"
            variant="secondary"
            className="mt-3"
            onClick={async () => {
              const origin = window.location.origin;
              const snippet = `<script src="${origin}/embed/chapter-site.js" defer></script>\n<div data-scs-list="event"></div>`;
              await navigator.clipboard.writeText(snippet);
              setCopied(true);
              toast.success("Snippet copied");
            }}
          >
            {copied ? "Copied" : "Copy short snippet"}
          </Button>
        )}
      </section>

      <form
        className="grid gap-3 rounded-xl border border-line bg-surface p-4 sm:grid-cols-2"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await saveSiteSettings({ data: settings });
            toast.success("Masthead saved");
            load();
          } catch (ex) {
            toast.error(ex instanceof Error ? ex.message : "Could not save");
          }
        }}
      >
        <h2 className="font-display text-xl sm:col-span-2">Masthead</h2>
        <Field label="Public title">
          <Input
            value={settings.publicTitle}
            onChange={(e) => setSettings({ ...settings, publicTitle: e.target.value })}
            disabled={!canEdit}
            required
          />
        </Field>
        <Field label="Tagline">
          <Input
            value={settings.publicTagline}
            onChange={(e) => setSettings({ ...settings, publicTagline: e.target.value })}
            disabled={!canEdit}
          />
        </Field>
        <Field label="Contact email">
          <Input
            type="email"
            value={settings.contactEmail}
            onChange={(e) => setSettings({ ...settings, contactEmail: e.target.value })}
            disabled={!canEdit}
          />
        </Field>
        <div className="sm:col-span-2">
          <Field label="About">
            <Textarea
              value={settings.about}
              onChange={(e) => setSettings({ ...settings, about: e.target.value })}
              disabled={!canEdit}
            />
            <p className="mt-1 text-xs text-muted">Start with <code>{"<section>"}</code> for HTML.</p>
            <CopyPreview value={settings.about} />
          </Field>
        </div>
        {canEdit && (
          <div>
            <Button type="submit">Save masthead</Button>
          </div>
        )}
      </form>

      {canEdit ? (
        <section className="rounded-xl border border-line bg-surface p-4">
          <h2 className="font-display text-xl text-ink">Homepage</h2>
          <h3 className="mt-4 font-display text-lg text-ink">Top of the page</h3>
          <div className="mt-2 grid gap-2">
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input
                type="radio"
                className="size-5"
                name="topMode"
                checked={home.topMode === "none"}
                onChange={() => setHome({ ...home, topMode: "none" })}
              />
              Nothing
            </label>
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input
                type="radio"
                className="size-5"
                name="topMode"
                checked={home.topMode === "auto"}
                onChange={() => setHome({ ...home, topMode: "auto" })}
              />
              The next featured event, automatically
            </label>
            <label className="flex min-h-11 flex-wrap items-center gap-2 text-sm">
              <input
                type="radio"
                className="size-5"
                name="topMode"
                checked={home.topMode === "item"}
                onChange={() => setHome({ ...home, topMode: "item" })}
              />
              This item:
              <Select
                className="w-auto max-w-md min-w-48 flex-1"
                value={home.topItemId}
                onChange={(e) => setHome({ ...home, topMode: "item", topItemId: e.target.value })}
              >
                <option value="">Choose an item</option>
                {publishedChoices(data.items).map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.title}
                  </option>
                ))}
              </Select>
            </label>
          </div>
          <p className="mt-3 text-sm text-ink-soft">
            {showing ? `Now showing: ${showing.title}` : "Nothing is at the top."}
          </p>
          {chosenDropped && chosen ? (
            <p className="mt-2 text-sm font-medium text-amber-800">
              {chosen.title} is no longer shown (past or unpublished). Choose another.
            </p>
          ) : null}
          <h3 className="mt-6 font-display text-lg text-ink">Homepage sections</h3>
          <ul className="mt-2 divide-y divide-line rounded-xl border border-line">
            {home.sections.map((key) => {
              const label = homeSectionLabel(key);
              return (
                <li key={key} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                  <span>{label}</span>
                  <span className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="secondary"
                      aria-label={`Move ${label} up`}
                      onClick={() => setHome({ ...home, sections: moveKey(home.sections, key, "up") })}
                    >
                      Move up
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      aria-label={`Move ${label} down`}
                      onClick={() => setHome({ ...home, sections: moveKey(home.sections, key, "down") })}
                    >
                      Move down
                    </Button>
                  </span>
                </li>
              );
            })}
          </ul>
          <Button
            type="button"
            className="mt-4"
            onClick={async () => {
              try {
                await saveHomepage({
                  data: {
                    topMode: home.topMode,
                    topItemId: home.topMode === "item" ? home.topItemId : undefined,
                    homeSections: serializeHomeSections(home.sections),
                  },
                });
                toast.success("Homepage saved");
                load();
              } catch (ex) {
                toast.error(ex instanceof Error ? ex.message : "Could not save");
              }
            }}
          >
            Save homepage
          </Button>
        </section>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {data.kinds.map((k) => (
          <button
            key={k.key}
            type="button"
            className={`min-h-11 rounded-full px-3 py-1 text-sm ${tab === k.key ? "bg-ink text-paper" : "bg-paper-2"}`}
            onClick={() => {
              setTab(k.key);
              setForm(emptyItem(k.key));
              setPendingFile(null);
            }}
          >
            {k.label}
            <span className="ml-2 text-xs opacity-70">{data.items.filter((i) => i.kind === k.key).length}</span>
          </button>
        ))}
      </div>

      {canEdit && (
        <form
          ref={formRef}
          className="grid gap-3 rounded-xl border border-line bg-surface p-4 sm:grid-cols-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (themeIssue) return;
            try {
              let imageId = form.imageId;
              if (pendingFile) {
                if (pendingFile.size > 1_500_000) throw new Error("That picture is larger than 1.5 MB.");
                const uploaded = await uploadSiteImage({ data: { data: await fileToBase64(pendingFile) } });
                imageId = uploaded.id;
              }
              const layout = form.kind === "event" && form.layout === "conference" ? "conference" : "page";
              const sectionOrder = form.sections.join(",");
              const saved = await saveSiteItem({
                data: {
                  id: form.id || undefined,
                  kind: form.kind,
                  title: form.title,
                  subtitle: form.subtitle,
                  summary: form.summary,
                  url: form.url,
                  location: form.location,
                  whenLabel: form.whenLabel,
                  audience: form.audience,
                  featured: form.featured,
                  published: form.published,
                  onShelf: form.onShelf,
                  slug: form.slug,
                  body: form.body,
                  layout,
                  conferenceId: form.kind === "event" ? "" : form.conferenceId,
                  imageId,
                  gatheringId: form.kind === "announcement" ? form.gatheringId : "",
                  startsOn: form.kind === "event" ? form.startsOn : undefined,
                  endsOn: ["event", "announcement", "course"].includes(form.kind) ? form.endsOn : undefined,
                  ...(layout === "conference"
                    ? { sectionOrder, theme: writeThemeDraft(themeDraftOf(form)) }
                    : {}),
                },
              });
              const row = {
                id: saved.id,
                kind: form.kind,
                title: form.title.trim(),
                subtitle: form.subtitle || null,
                summary: form.summary || null,
                url: form.url || null,
                location: form.location || null,
                when_label: form.whenLabel || null,
                audience: form.audience || null,
                featured: form.featured,
                published: form.published,
                on_shelf: form.onShelf,
                sort_order: 0,
                slug: saved.slug ?? (form.slug || null),
                body: form.body || null,
                layout,
                conference_id: form.kind === "event" ? null : form.conferenceId || null,
                image_id: imageId || null,
                gathering_id: form.kind === "announcement" ? form.gatheringId || null : null,
                starts_on: form.kind === "event" ? form.startsOn || null : null,
                ends_on: ["event", "announcement", "course"].includes(form.kind) ? form.endsOn || null : null,
                section_order:
                  layout === "conference"
                    ? serializeSectionOrder(parseSectionOrder(sectionOrder))
                    : (data.items.find((item) => item.id === form.id)?.section_order ?? null),
                theme: layout === "conference" ? writeThemeDraft(themeDraftOf(form)) : null,
              };
              setData((prev) =>
                prev
                  ? {
                      ...prev,
                      items: form.id
                        ? prev.items.map((i) => (i.id === form.id ? { ...i, ...row } : i))
                        : [...prev.items, row],
                    }
                  : prev,
              );
              toast.success(form.id ? "Updated" : "Added to the shelf");
              setPendingFile(null);
              setForm(emptyItem(tab));
              load();
            } catch (ex) {
              toast.error(ex instanceof Error ? ex.message : "Could not save");
            }
          }}
        >
          <h2 className="font-display text-xl sm:col-span-2">{form.id ? "Edit item" : `Add ${tab}`}</h2>
          <Field label="Title">
            <Input ref={titleRef} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} required />
          </Field>
          <Field label="Kind">
            <Select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as SiteKind })}>
              {data.kinds.map((k) => (
                <option key={k.key} value={k.key}>
                  {k.label}
                </option>
              ))}
            </Select>
          </Field>
          {form.kind === "announcement" ? (
            <Field label="Event">
              <Select value={form.gatheringId} onChange={(e) => setForm({ ...form, gatheringId: e.target.value })}>
                <option value="">Not for a specific event</option>
                {(data.gatherings ?? []).map((gathering) => (
                  <option key={gathering.id} value={gathering.id}>
                    {gathering.title}
                  </option>
                ))}
              </Select>
              <p className="text-sm text-ink-soft">
                The public announcement shows that event's web page, plus the title, summary, and page you write here.
              </p>
            </Field>
          ) : null}
          {form.kind === "event" ? (
            <label className="flex min-h-11 items-center gap-2 text-sm sm:col-span-2">
              <input
                type="checkbox"
                className="size-5"
                checked={onConference}
                onChange={(e) =>
                  setForm({
                    ...form,
                    layout: e.target.checked ? "conference" : "page",
                    conferenceId: e.target.checked ? "" : form.conferenceId,
                  })
                }
              />
              Conference page
            </label>
          ) : conferences.length > 0 ? (
            <Field label="Show on conference">
              <Select
                value={form.conferenceId}
                onChange={(e) => {
                  const conferenceId = e.target.value;
                  const nowTalk = form.kind === "article" && Boolean(conferenceId);
                  const wasTalk = form.kind === "article" && Boolean(form.conferenceId);
                  setForm({
                    ...form,
                    conferenceId,
                    layout: "page",
                    onShelf: nowTalk && !wasTalk && !form.id ? false : form.onShelf,
                  });
                }}
              >
                <option value="">Not on a conference page</option>
                {conferences.map((conference) => (
                  <option key={conference.id} value={conference.id}>
                    {conference.title}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          {onConference ? (
            <p className="text-sm text-ink-soft sm:col-span-2">
              Title, headline, summary, when, where, and the register link fill the top of the page. The Page field is
              the longer introduction. Add talks as Articles, workshops as Courses, and practical notes as Documents,
              then choose this conference under Show on conference. Type each speaker in the article subtitle, and
              choose a headshot file on that article. Choose a venue photo file on this event. People in the book are
              not copied onto the page.
            </p>
          ) : null}
          {form.kind === "event" && onConference ? (
            <div className="sm:col-span-2">
              <h3 className="font-display text-lg text-ink">Page sections</h3>
              <ul className="mt-2 divide-y divide-line rounded-xl border border-line">
                {form.sections.map((key) => {
                  const label = sectionLabel(key);
                  return (
                    <li key={key} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                      <span>{label}</span>
                      <span className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          variant="secondary"
                          aria-label={`Move ${label} up`}
                          onClick={() => setForm({ ...form, sections: moveSection(form.sections, key, "up") })}
                        >
                          Move up
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          aria-label={`Move ${label} down`}
                          onClick={() => setForm({ ...form, sections: moveSection(form.sections, key, "down") })}
                        >
                          Move down
                        </Button>
                      </span>
                    </li>
                  );
                })}
              </ul>
              <Button
                type="button"
                variant="secondary"
                className="mt-3"
                onClick={() => setForm({ ...form, sections: parseSectionOrder(null) })}
              >
                Use default order
              </Button>
              <p className="mt-2 text-sm text-ink-soft">
                Sections with nothing in them stay hidden on the public page.
              </p>
            </div>
          ) : null}
          {form.kind === "event" && onConference ? (
            <div className="sm:col-span-2">
              <Field label="Colour theme">
                <Select
                  value={form.themeChoice}
                  onChange={(e) => {
                    const choice = e.target.value;
                    if (choice === "custom" && form.themeChoice !== "custom") {
                      const seeded = readThemeDraft(form.themeChoice || null);
                      setForm({
                        ...form,
                        themeChoice: "custom",
                        themeBackground: seeded.background,
                        themeText: seeded.text,
                        themeAccent: seeded.accent,
                        themeHighlight: seeded.highlight,
                      });
                      return;
                    }
                    setForm({ ...form, themeChoice: choice });
                  }}
                >
                  <option value="">{PARCHMENT_LABEL}</option>
                  {PRESETS.map((preset) => (
                    <option key={preset.key} value={preset.key}>
                      {preset.label}
                    </option>
                  ))}
                  <option value="custom">Custom</option>
                </Select>
              </Field>
              <div className="mt-2 flex flex-wrap gap-3">
                {(
                  [
                    ["Background", themeSwatch.background],
                    ["Text", themeSwatch.text],
                    ["Accent", themeSwatch.accent],
                    ["Highlight", themeSwatch.highlight],
                  ] as const
                ).map(([label, colour]) => (
                  <span key={label} className="flex items-center gap-2 text-xs text-ink-soft">
                    <span
                      className="inline-block size-8 rounded-sm border border-line"
                      style={{ backgroundColor: colour }}
                      aria-label={label}
                    />
                    {label}
                  </span>
                ))}
              </div>
              {form.themeChoice === "custom" ? (
                <div className="mt-3 grid gap-3 sm:grid-cols-4">
                  <Field label="Background">
                    <Input type="color" value={form.themeBackground} onChange={(e) => setForm({ ...form, themeBackground: e.target.value })} />
                  </Field>
                  <Field label="Text">
                    <Input type="color" value={form.themeText} onChange={(e) => setForm({ ...form, themeText: e.target.value })} />
                  </Field>
                  <Field label="Accent">
                    <Input type="color" value={form.themeAccent} onChange={(e) => setForm({ ...form, themeAccent: e.target.value })} />
                  </Field>
                  <Field label="Highlight">
                    <Input type="color" value={form.themeHighlight} onChange={(e) => setForm({ ...form, themeHighlight: e.target.value })} />
                  </Field>
                  <p className="text-sm text-ink-soft sm:col-span-4">Highlight is used for stripes and borders only, never for text.</p>
                  <p className={`text-sm sm:col-span-4 ${themeIssue ? "text-danger" : "text-ink-soft"}`}>{themeIssue ?? "Readable"}</p>
                </div>
              ) : null}
            </div>
          ) : null}
          {(form.kind === "event" || (onProgram && (form.kind === "article" || form.kind === "course"))) && (
            <Field label="When">
              <Input
                value={form.whenLabel}
                onChange={(e) => setForm({ ...form, whenLabel: e.target.value })}
                placeholder="April 16, 2027 · 9:00 a.m."
              />
            </Field>
          )}
          {form.kind === "event" ? (
            <>
              <Field label="Starts on">
                <Input
                  type="date"
                  value={form.startsOn}
                  onChange={(e) => setForm({ ...form, startsOn: e.target.value })}
                />
              </Field>
              <Field label="Ends on">
                <Input type="date" value={form.endsOn} onChange={(e) => setForm({ ...form, endsOn: e.target.value })} />
                <p className="mt-1 text-xs text-muted">Leave empty for a one-day event.</p>
              </Field>
              {gatheringDate?.starts_on ? (
                <Button
                  type="button"
                  variant="secondary"
                  className="sm:col-span-2"
                  onClick={() => setForm({ ...form, startsOn: gatheringDate.starts_on ?? "" })}
                >
                  Use the gathering's date: {whenLabelFor(gatheringDate.starts_on)}
                </Button>
              ) : null}
            </>
          ) : null}
          {form.kind === "announcement" || form.kind === "course" ? (
            <Field label="Show until">
              <Input type="date" value={form.endsOn} onChange={(e) => setForm({ ...form, endsOn: e.target.value })} />
              <p className="mt-1 text-xs text-muted">Optional. After this date it leaves the homepage by itself.</p>
            </Field>
          ) : null}
          {form.kind === "event" && (
            <Field label="Where">
              <Input
                value={form.location}
                onChange={(e) => setForm({ ...form, location: e.target.value })}
                placeholder="Parish, city"
              />
            </Field>
          )}
          {onConference ? (
            <PictureField
              label="Venue photo"
              imageId={form.imageId}
              file={pendingFile}
              onFile={setPendingFile}
              onClear={() => {
                setPendingFile(null);
                setForm({ ...form, imageId: "" });
              }}
            />
          ) : null}
          {(form.kind === "course" || (onProgram && form.kind === "article")) && (
            <Field label={onProgram ? "Track" : "Audience"}>
              <Input
                value={form.audience}
                onChange={(e) => setForm({ ...form, audience: e.target.value })}
                placeholder={onProgram ? "How it works" : "Clergy & religious"}
              />
            </Field>
          )}
          <Field
            label={
              onConference
                ? "Headline"
                : onProgram && form.kind === "article"
                  ? "Speaker"
                  : form.kind === "article"
                    ? "Authors / journal"
                    : "Subtitle"
            }
          >
            {onProgram && form.kind === "article" ? (
              <p className="text-sm text-ink-soft">Type the speaker here. People in the book are not copied onto the page.</p>
            ) : null}
            <Input
              value={form.subtitle}
              onChange={(e) => setForm({ ...form, subtitle: e.target.value })}
              placeholder={onProgram && form.kind === "article" ? "Name, role, institution" : undefined}
            />
          </Field>
          {onProgram && form.kind === "article" ? (
            <PictureField
              label="Headshot"
              imageId={form.imageId}
              file={pendingFile}
              onFile={setPendingFile}
              onClear={() => {
                setPendingFile(null);
                setForm({ ...form, imageId: "" });
              }}
            />
          ) : null}
          <Field label={onConference ? "Register link" : "Link"}>
            <Input value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} placeholder="https://" />
          </Field>
          <div className="sm:col-span-2">
            <Field label="Summary">
              <p className="mb-1 text-sm text-ink-soft">
                {form.kind === "announcement" ? (
                  <>
                    Short text on the homepage list, or one <code>{"<section>…</section>"}</code> of HTML for rich
                    content.
                  </>
                ) : onConference ? (
                  "Short text under the headline."
                ) : onProgram && form.kind === "article" ? (
                  "Abstract for this talk."
                ) : (
                  "Short text on the homepage list."
                )}
              </p>
              <Textarea
                value={form.summary}
                onChange={(e) => setForm({ ...form, summary: e.target.value })}
                className={form.kind === "announcement" ? "min-h-32" : undefined}
              />
              <p className="mt-1 text-xs text-muted">Start with <code>{"<section>"}</code> for HTML.</p>
              <CopyPreview value={form.summary} />
            </Field>
          </div>
          <div className="sm:col-span-2">
            <Field label="Page">
              <p className="mb-1 text-sm text-ink-soft">
                {form.kind === "announcement" ? (
                  <>
                    Full public page at /p/… . Press Enter for a new paragraph, or use HTML
                    (<code>p</code>, headings, lists, links). Or one{" "}
                    <code>{"<section>…</section>"}</code> of HTML. No length limit.
                  </>
                ) : onConference ? (
                  "Longer introduction. Press Enter for a new paragraph, or use HTML (p, headings, lists, links). The public address is /p/… ."
                ) : onProgram && form.kind === "article" ? (
                  "Optional longer text. Press Enter for a new paragraph, or use HTML. The public address is /p/… ."
                ) : (
                  "Full public page. Press Enter for a new paragraph, or use HTML (p, headings, lists, links). Saved pages are at /p/… on Chapter Book."
                )}
              </p>
              <Textarea
                value={form.body}
                onChange={(e) => setForm({ ...form, body: e.target.value })}
                className="min-h-48"
              />
              <p className="mt-1 text-xs text-muted">Start with <code>{"<section>"}</code> for HTML.</p>
              <CopyPreview value={form.body} />
            </Field>
          </div>
          <Field label="Page address">
            <Input
              value={form.slug}
              onChange={(e) => setForm({ ...form, slug: e.target.value })}
              placeholder={onConference ? "ai-conference" : "gold-mass-milwaukee"}
            />
          </Field>
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-5"
              checked={form.published}
              onChange={(e) => setForm({ ...form, published: e.target.checked })}
            />
            Published
          </label>
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-5"
              checked={form.onShelf}
              onChange={(e) => setForm({ ...form, onShelf: e.target.checked })}
            />
            {isTalk ? "Also list on the Articles shelf" : "Show in the homepage lists"}
          </label>
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-5"
              checked={form.featured}
              onChange={(e) => setForm({ ...form, featured: e.target.checked })}
            />
            Featured{onProgram && form.kind === "article" ? " — keynote" : ""}
          </label>
          <div className="flex flex-wrap gap-2 sm:col-span-2">
            <Button type="submit" disabled={themeIssue != null}>{form.id ? "Save changes" : "Add to shelf"}</Button>
            {form.id ? (
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setPendingFile(null);
                  setForm(emptyItem(tab));
                }}
              >
                Cancel
              </Button>
            ) : null}
          </div>
        </form>
      )}

      {tab === "event" ? (
        <p className="text-sm text-ink-soft">
          Dated events are listed by date. Move up and Move down order events without a date.
        </p>
      ) : null}

      <ul className="divide-y divide-line rounded-xl border border-line bg-surface">
        {rows.map((item) => {
          const rich = publicCopyHtml(item.summary) ?? (item.summary?.trim() ? null : publicCopyHtml(item.body));
          const badges = homeBadges(item, today);
          return (
          <li key={item.id} className="px-4 py-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-medium">{item.title}</p>
                  {item.id === data.currentTopId ? <Badge tone="bronze">Top of page</Badge> : null}
                  {badges.includes("No date") ? (
                    <span title="Stays on the homepage until it has a date or is unpublished.">
                      <Badge>No date</Badge>
                    </span>
                  ) : null}
                  {badges.includes("Not on homepage") ? <Badge>Not on homepage</Badge> : null}
                  {item.layout === "conference" ? <Badge tone="bronze">Conference</Badge> : null}
                  {(data.gatherings ?? []).some((gathering) => gathering.public_item_id === item.id) ? (
                    <Badge tone="bronze">Event page</Badge>
                  ) : null}
                  {item.kind === "announcement" && item.gathering_id ? (
                    <Badge>
                      {(data.gatherings ?? []).find((gathering) => gathering.id === item.gathering_id)?.title ?? "Event"}
                    </Badge>
                  ) : null}
                  {item.kind === "article" && item.conference_id ? (
                    <Badge>
                      Session at {data.items.find((row) => row.id === item.conference_id)?.title ?? "the conference"}
                    </Badge>
                  ) : null}
                  {item.kind === "article" && item.conference_id && item.on_shelf === false ? (
                    <Badge>Conference page only</Badge>
                  ) : null}
                  {item.featured ? <Badge tone="bronze">Featured</Badge> : null}
                  {!item.published ? <Badge>Draft</Badge> : null}
                  {isPastItem(item, todayIn(CHAPTER_TIME_ZONE)) ? <Badge>Past</Badge> : null}
                </div>
                {item.subtitle ? <p className="text-sm text-ink-soft">{item.subtitle}</p> : null}
                {item.when_label || item.location ? (
                  <p className="text-sm text-muted">{[item.when_label, item.location].filter(Boolean).join(" · ")}</p>
                ) : null}
                {item.audience ? <p className="text-sm text-muted">{item.audience}</p> : null}
                {rich ? (
                  <div
                    className="announcement-html mt-2 text-sm text-ink-soft"
                    dangerouslySetInnerHTML={{ __html: rich }}
                  />
                ) : item.summary ? (
                  <p className="mt-1 text-sm text-ink-soft">{item.summary}</p>
                ) : null}
                {item.slug ? (
                  <a
                    href={item.published ? `/p/${item.slug}` : `/p/${item.slug}?preview=1`}
                    className="mt-1 inline-block text-sm text-bronze hover:underline"
                  >
                    {item.published ? "Open page" : "Preview draft"}
                  </a>
                ) : null}
              </div>
              {canEdit && (
                <div className="flex shrink-0 flex-wrap gap-2">
                  {item.kind !== "event" || !item.starts_on ? (
                    <>
                      <Button
                        type="button"
                        variant="secondary"
                        aria-label={`Move ${item.title} up`}
                        onClick={() => reorder(item, "up")}
                      >
                        Move up
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        aria-label={`Move ${item.title} down`}
                        onClick={() => reorder(item, "down")}
                      >
                        Move down
                      </Button>
                    </>
                  ) : null}
                  <Button type="button" variant="secondary" onClick={() => startEdit(item)}>
                    Edit
                  </Button>
                  <ConfirmRemove
                    title={item.title}
                    onConfirm={async () => {
                      try {
                        await removeSiteItem({ data: { id: item.id } });
                        if (form.id === item.id) {
                          setPendingFile(null);
                          setForm(emptyItem(tab));
                        }
                        toast.success("Removed");
                        load();
                      } catch (ex) {
                        toast.error(ex instanceof Error ? ex.message : "Could not remove");
                      }
                    }}
                  />
                </div>
              )}
            </div>
          </li>
          );
        })}
        {rows.length === 0 && <li className="px-4 py-8 text-muted">Nothing on this shelf yet.</li>}
      </ul>
    </div>
  );
}


