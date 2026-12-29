import {
  buildConferenceProgram,
  dayKicker,
  lineupFromSpeakers,
  pieceHref,
  programDays,
  undatedKicker,
  type ConferenceItem,
  type SessionFacts,
  type SpeakerRecord,
} from "@/lib/crm/conference-page";
import { themeFrameStyle } from "@/lib/crm/page-theme";
import { parseSectionOrder } from "@/lib/crm/section-order";
import type { CSSProperties } from "react";
import { CHAPTER_TIME_ZONE } from "@/lib/crm/dates";
import { siteImageSrc } from "@/lib/crm/site-image";
import { EventDetails } from "@/components/event-details";
import { PublicCopy, PublicText } from "@/components/public-copy";
import type { PublicDetail } from "@/lib/crm/event-detail-rules";
import { excerptText } from "@/lib/crm/announcement-html";

export type ConferencePageData = ConferenceItem & {
  location: string | null;
  body: string | null;
  public_title: string | null;
  contact_email: string | null;
  program: ConferenceItem[];
  speakerLineup?: SpeakerRecord[];
  calendar_href?: string | null;
  sessionFacts?: Record<string, SessionFacts>;
  programTimeZone?: string | null;
  register_href?: string | null;
  section_order?: string | null;
  theme?: string | null;
  details?: PublicDetail[];
};

function initial(name: string) {
  const ch = name.trim().charAt(0).toUpperCase();
  return /[A-Z0-9]/.test(ch) ? ch : "•";
}

function TextLink({ href, children }: { href: string; children: string }) {
  const external = /^https?:\/\//i.test(href);
  return (
    <a
      href={href}
      className="text-sm text-bronze underline-offset-2 hover:underline"
      {...(external ? { target: "_blank", rel: "noreferrer" } : {})}
    >
      {children}
    </a>
  );
}

function RegisterLink({ href, className }: { href: string; className: string }) {
  const external = /^https?:\/\//i.test(href);
  return (
    <a href={href} className={className} {...(external ? { target: "_blank", rel: "noreferrer" } : {})}>
      Register
    </a>
  );
}

export function ConferencePage({ page }: { page: ConferencePageData }) {
  const program = buildConferenceProgram(page.program);
  const speakers = page.speakerLineup?.length ? lineupFromSpeakers(page.speakerLineup, page.program) : program.speakers;
  const register = page.register_href ?? pieceHref({ url: page.url });
  const details = page.details ?? [];
  const venuePhoto = siteImageSrc(page.image_id);
  const hasProgram = program.keynotes.length + program.tracks.length + program.workshops.length > 0;
  const facts = page.sessionFacts ?? {};
  const timeZone = page.programTimeZone || CHAPTER_TIME_ZONE;
  const days = programDays(page.program, facts, timeZone);
  const isTalk = (talk: ConferenceItem) => (facts[talk.id]?.kind ?? "talk") === "talk";
  const topics = days
    ? [
        ...days.map((day) => ({ name: day.name, anchor: day.anchor })),
        ...program.topics.filter((topic) => topic.anchor === "workshops"),
      ]
    : program.topics;
  const chapter = page.public_title || "Society of Catholic Scientists";
  const frame = themeFrameStyle(page.theme);
  const headingStyle = frame ? { borderBottom: "3px solid var(--color-highlight)" } : undefined;
  const photoStyle = frame ? { outline: "3px solid var(--color-highlight)" } : undefined;

  const body = (
    <div className="min-h-dvh bg-paper text-ink">
      <header className="sticky top-0 z-20 border-b border-line bg-surface/95 backdrop-blur">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-4 py-3">
          <a href="https://scs-wisconsin-usa.org/" className="font-display text-base leading-tight sm:text-lg">
            {chapter}
          </a>
          {register ? (
            <RegisterLink
              href={register}
              className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-full bg-ink px-4 text-sm font-medium text-paper"
            />
          ) : null}
        </div>
      </header>

      <section className="bg-ink text-paper">
        <div className="mx-auto max-w-5xl px-4 py-14 sm:py-20">
          <p className="text-xs tracking-[0.16em] text-paper-2 uppercase">Conference</p>
          <h1 className="mt-3 max-w-4xl font-display text-4xl leading-[1.05] sm:text-5xl">{page.title}</h1>
          {page.subtitle ? (
            <p className="mt-6 max-w-3xl font-display text-2xl leading-snug text-paper-2 sm:text-3xl">{page.subtitle}</p>
          ) : null}
          <PublicText text={page.summary} className="mt-5 max-w-2xl text-lg leading-relaxed text-paper/80" />
          <dl className="mt-8 flex max-w-2xl flex-col gap-2 text-sm text-paper/80 sm:flex-row sm:flex-wrap sm:gap-x-8">
            {page.when_label ? (
              <div>
                <dt className="text-xs tracking-wide text-paper-2 uppercase">When</dt>
                <dd className="mt-1">{page.when_label}</dd>
                {page.calendar_href ? (
                  <dd className="mt-1">
                    <a href={page.calendar_href} className="text-paper underline underline-offset-2">
                      Add to calendar
                    </a>
                  </dd>
                ) : null}
              </div>
            ) : null}
            {page.location ? (
              <div>
                <dt className="text-xs tracking-wide text-paper-2 uppercase">Where</dt>
                <dd className="mt-1">{page.location}</dd>
              </div>
            ) : null}
            {page.audience ? (
              <div>
                <dt className="text-xs tracking-wide text-paper-2 uppercase">Who</dt>
                <dd className="mt-1">{page.audience}</dd>
              </div>
            ) : null}
          </dl>
          {register ? (
            <RegisterLink
              href={register}
              className="mt-8 inline-flex min-h-11 w-full items-center justify-center rounded-full bg-paper px-5 text-sm font-medium text-ink sm:w-auto"
            />
          ) : null}
        </div>
      </section>

      {program.notices.length > 0 ? (
        <section className="border-b border-line bg-paper-2">
          <ul className="mx-auto max-w-5xl space-y-3 px-4 py-5">
            {program.notices.map((notice) => (
              <li key={notice.id}>
                <p className="font-medium">{notice.title}</p>
                <PublicText text={notice.summary} className="mt-1 text-sm text-ink-soft" />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {topics.length > 0 ? (
        <nav aria-label="Topics" className="border-b border-line">
          <ul className="mx-auto flex max-w-5xl flex-wrap gap-2 px-4 py-4">
            {topics.map((topic) => (
              <li key={topic.name}>
                <a
                  href={`#${topic.anchor}`}
                  className="inline-flex min-h-11 items-center rounded-full border border-line bg-surface px-4 text-sm"
                >
                  {topic.name}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      ) : null}

      <main className="mx-auto max-w-5xl space-y-16 px-4 py-12 sm:py-16">
        {parseSectionOrder(page.section_order).map((key) => {
          if (key === "program")
            return (
        <section key={key} id="program">
          <h2 className="font-display text-3xl" style={headingStyle}>Program</h2>
          {days ? (
            days.map((day) => (
              <div key={day.anchor} id={day.anchor} className="mt-10 scroll-mt-20">
                <h3 className="font-display text-2xl">{day.heading}</h3>
                <ul className="mt-4 grid gap-4 sm:grid-cols-2">
                  {day.talks.map(({ talk, time }) => (
                    <TalkCard
                      key={talk.id}
                      talk={talk}
                      kicker={dayKicker(talk, time, facts[talk.id])}
                      isTalk={isTalk(talk)}
                      showWhen={false}
                    />
                  ))}
                </ul>
              </div>
            ))
          ) : (
            <>
              {program.keynotes.length > 0 ? (
                <div id="keynotes" className="mt-8 scroll-mt-20">
                  <h3 className="font-display text-2xl">Keynotes</h3>
                  <ul className="mt-4 grid gap-4 sm:grid-cols-2">
                    {program.keynotes.map((talk) => (
                      <TalkCard key={talk.id} talk={talk} kicker="Keynote" />
                    ))}
                  </ul>
                </div>
              ) : null}
              {program.tracks.map((track) => (
                <div key={track.anchor} id={track.anchor} className="mt-10 scroll-mt-20">
                  <h3 className="font-display text-2xl">{track.name}</h3>
                  <ul className="mt-4 grid gap-4 sm:grid-cols-2">
                    {track.talks.map((talk) => (
                      <TalkCard
                        key={talk.id}
                        talk={talk}
                        kicker={undatedKicker(talk, facts[talk.id], timeZone)}
                        showWhen={false}
                        isTalk={isTalk(talk)}
                      />
                    ))}
                  </ul>
                </div>
              ))}
            </>
          )}
          {!hasProgram ? (
            <p className="mt-4 text-lg text-ink-soft">The program will appear here as talks and workshops are published.</p>
          ) : null}
        </section>
            );
          if (key === "speakers" && speakers.length > 0)
            return (
          <section key={key} id="speakers" className="scroll-mt-20">
            <h2 className="font-display text-3xl" style={headingStyle}>Speakers</h2>
            <ul className="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-3 sm:gap-6 lg:grid-cols-4">
              {speakers.map((speaker) => {
                const href = page.slug ? `/p/${page.slug}/speakers/${speaker.slug}` : null;
                const card = (
                  <>
                    <div className="aspect-square overflow-hidden bg-paper-2" style={speaker.headshot ? photoStyle : undefined}>
                      {speaker.headshot ? (
                        <img src={speaker.headshot} alt="" className="size-full object-cover" />
                      ) : (
                        <span className="grid size-full place-items-center font-display text-4xl text-bronze" aria-hidden>
                          {initial(speaker.title)}
                        </span>
                      )}
                    </div>
                    <div className="p-4">
                      <h3 className="font-display text-xl leading-snug">{speaker.title}</h3>
                      {speaker.line ? (
                        <p className="mt-2 line-clamp-3 text-sm leading-relaxed text-ink-soft">{speaker.line}</p>
                      ) : speaker.bio ? (
                        <p className="mt-2 line-clamp-3 text-sm leading-relaxed text-ink-soft">{excerptText(speaker.bio)}</p>
                      ) : null}
                    </div>
                  </>
                );
                return (
                  <li key={speaker.slug}>
                    {href ? (
                      <a
                        href={href}
                        className="block bg-surface shadow-sm transition duration-200 hover:-translate-y-1 hover:shadow-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-bronze"
                      >
                        {card}
                      </a>
                    ) : (
                      <div className="bg-surface shadow-sm">{card}</div>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
            );
          if (key === "workshops" && program.workshops.length > 0)
            return (
          <section key={key} id="workshops" className="scroll-mt-20">
            <h2 className="font-display text-3xl" style={headingStyle}>Workshops</h2>
            <ul className="mt-6 grid gap-4 sm:grid-cols-2">
              {program.workshops.map((workshop) => {
                const href = pieceHref(workshop);
                return (
                  <li key={workshop.id} className="rounded-xl border border-line bg-surface p-5">
                    {workshop.audience ? (
                      <p className="text-xs tracking-wide text-bronze uppercase">{workshop.audience}</p>
                    ) : null}
                    <h3 className="mt-1 font-display text-xl">{workshop.title}</h3>
                    {workshop.subtitle ? <p className="mt-1 text-sm text-ink-soft">{workshop.subtitle}</p> : null}
                    {workshop.when_label ? <p className="mt-1 text-sm text-muted">{workshop.when_label}</p> : null}
                    <PublicText text={workshop.summary} className="mt-3 leading-relaxed text-ink-soft" />
                    {href ? (
                      <p className="mt-3">
                        <TextLink href={href}>{workshop.slug ? "Workshop details" : "Related link"}</TextLink>
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>
            );
          if (key === "notes" && program.notes.length > 0)
            return (
          <section key={key} id="notes" className="scroll-mt-20">
            <h2 className="font-display text-3xl" style={headingStyle}>Practical Notes</h2>
            <ul className="mt-6 divide-y divide-line rounded-xl border border-line bg-surface">
              {program.notes.map((note) => {
                const href = pieceHref(note);
                return (
                  <li key={note.id} className="px-5 py-4">
                    <h3 className="font-display text-xl">{note.title}</h3>
                    {note.subtitle ? <p className="mt-1 text-sm text-muted">{note.subtitle}</p> : null}
                    <PublicText text={note.summary} className="mt-2 text-ink-soft" />
                    {href ? (
                      <p className="mt-2">
                        <TextLink href={href}>{note.slug ? "Read the note" : "Open"}</TextLink>
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>
            );
          if (key === "about" && page.body?.trim())
            return (
          <section key={key} id="about" className="scroll-mt-20">
            <h2 className="font-display text-3xl" style={headingStyle}>The Gathering</h2>
            <PublicCopy text={page.body} className="mt-4 max-w-3xl text-lg leading-relaxed text-ink-soft" />
          </section>
            );
          if (key === "visit" && (page.when_label || page.location || venuePhoto))
            return (
          <section key={key} id="visit" className="scroll-mt-20 rounded-xl border border-line bg-surface p-5 sm:p-8">
            <h2 className="font-display text-3xl" style={headingStyle}>When and Where</h2>
            {venuePhoto ? (
              <img
                src={venuePhoto}
                alt={page.location ? `Venue, ${page.location}` : "Conference venue"}
                className="mt-6 aspect-video w-full rounded-lg object-cover"
              />
            ) : null}
            <div className="mt-4 grid gap-6 sm:grid-cols-2">
              {page.when_label ? (
                <p>
                  <span className="block text-xs tracking-wide text-bronze uppercase">When</span>
                  <span className="mt-1 block text-lg">{page.when_label}</span>
                </p>
              ) : null}
              {page.location ? (
                <p>
                  <span className="block text-xs tracking-wide text-bronze uppercase">Where</span>
                  <span className="mt-1 block text-lg">{page.location}</span>
                </p>
              ) : null}
            </div>
            {register ? (
              <RegisterLink
                href={register}
                className="mt-6 inline-flex min-h-11 w-full items-center justify-center rounded-full bg-ink px-5 text-sm font-medium text-paper sm:w-auto"
              />
            ) : null}
          </section>
            );
          if (key === "logistics" && details.length > 0)
            return (
          <section key={key} id="logistics" className="scroll-mt-20">
            <h2 className="font-display text-3xl" style={headingStyle}>Cost and Logistics</h2>
            <EventDetails details={details} />
          </section>
            );
          return null;
        })}
      </main>

      <footer className="border-t border-line">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-6 text-sm text-muted">
          {page.contact_email ? (
            <a className="text-bronze underline-offset-2 hover:underline" href={`mailto:${page.contact_email}`}>
              {page.contact_email}
            </a>
          ) : (
            <p>{chapter}</p>
          )}
          <a href="https://scs-wisconsin-usa.org/" className="text-bronze underline-offset-2 hover:underline">
            Chapter home
          </a>
        </div>
      </footer>
    </div>
  );
  if (!frame) return body;
  return (
    <div style={frame as CSSProperties}>
      <div aria-hidden="true" style={{ height: "6px", width: "100%", backgroundColor: "var(--color-highlight)" }} />
      {body}
    </div>
  );
}

function TalkCard({
  talk,
  kicker,
  showWhen = true,
  isTalk = true,
}: {
  talk: ConferenceItem;
  kicker?: string;
  showWhen?: boolean;
  isTalk?: boolean;
}) {
  // Only a talk has an abstract to read.
  const href = isTalk ? pieceHref(talk) : null;
  const line = kicker || talk.when_label || (isTalk ? "Talk" : "");
  return (
    <li className="flex flex-col rounded-xl border border-line bg-surface p-5">
      {line ? <p className="text-xs tracking-wide text-bronze uppercase">{line}</p> : null}
      <h4 className="mt-1 font-display text-xl">{talk.title}</h4>
      {showWhen && kicker && talk.when_label ? <p className="mt-1 text-sm text-muted">{talk.when_label}</p> : null}
      {talk.subtitle ? <p className="mt-2 text-sm text-ink-soft">{talk.subtitle}</p> : null}
      {talk.summary ? <PublicCopy text={talk.summary} className="mt-3 leading-relaxed text-ink-soft" /> : null}
      {href ? (
        <p className="mt-3">
          <TextLink href={href}>{talk.slug ? "Read the abstract" : "Related link"}</TextLink>
        </p>
      ) : null}
      {talk.url && /^https?:\/\//i.test(talk.url) ? (
        <p className="mt-2">
          <TextLink href={talk.url}>Article</TextLink>
        </p>
      ) : null}
    </li>
  );
}
