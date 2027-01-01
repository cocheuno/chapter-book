import { CalendarDays, House, Mail, MapPin, MessageCircle, Star, Ticket, Users } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { AttendeeComments, EMPTY_DRAFT, type CommentDraft } from "@/components/attendee-comments";
import {
  Chat,
  ConversationList,
  MESSAGES_HASH,
  NewLinkNote,
  TurnOnMessages,
  useConversations,
} from "@/components/attendee-messages";
import { PublicCopy } from "@/components/public-copy";
import { Button } from "@/components/ui/button";
import { Field, Input, Textarea } from "@/components/ui/field";
import { listAppPeople, saveAppProfile, type AppGuide, type AppMe } from "@/lib/crm/attendee-app";
import {
  ABOUT_MAX,
  ASK_MAX,
  readSaved,
  searchPeople,
  toggleSaved,
  type AppPerson,
  type AppProfile,
  type AppSession,
} from "@/lib/crm/attendee-app-rules";
import { publicErrorText } from "@/lib/crm/public-error";

const TABS = [
  { id: "home", label: "Home", icon: House },
  { id: "schedule", label: "Schedule", icon: CalendarDays },
  { id: "people", label: "People", icon: Users },
  { id: "comments", label: "Comments", icon: MessageCircle },
  { id: "ticket", label: "Ticket", icon: Ticket },
] as const;
type Tab = (typeof TABS)[number]["id"];

const card = "rounded-xl border border-line bg-surface p-4";
const link = "text-bronze underline underline-offset-2";

/** One event on a phone. Without a private link, People and Ticket say how to get one. */
export function AttendeeApp({ guide, me, token }: { guide: AppGuide; me: AppMe | null; token: string | null }) {
  const [tab, setTab] = useState<Tab>("home");
  const [about, setAbout] = useState<string | null>(null);
  const [draft, setDraft] = useState<CommentDraft>(EMPTY_DRAFT);
  const [profile, setProfile] = useState<AppProfile | null>(me?.profile ?? null);
  const [inbox, setInbox] = useState(false);
  const [newLink, setNewLink] = useState(false);
  const [chatWith, setChatWith] = useState<{ id: string; name: string } | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const { conversations, failed, refresh, unread } = useConversations(token, me?.messages ?? false);

  // Turning on messages moves the app to a new link, and back to this place.
  useEffect(() => {
    if (window.location.hash !== MESSAGES_HASH) return;
    window.history.replaceState(window.history.state, "", window.location.pathname);
    setTab("people");
    setInbox(true);
    setNewLink(true);
  }, []);

  return (
    <div className="min-h-dvh bg-paper text-ink">
      <main className="mx-auto max-w-lg space-y-6 px-4 pb-28 pt-6">
        {tab === "home" ? <Home guide={guide} me={me} onTicket={() => setTab("ticket")} /> : null}
        {tab === "schedule" ? (
          <Schedule
            guide={guide}
            onDiscuss={
              guide.commentsOn
                ? (id) => {
                    setAbout(id);
                    setTab("comments");
                    window.scrollTo(0, 0);
                  }
                : null
            }
          />
        ) : null}
        {tab === "people" ? (
          me && token && profile ? (
            chatWith && me.messages ? (
              <Chat
                key={chatWith.id}
                token={token}
                person={chatWith}
                draft={drafts[chatWith.id] ?? ""}
                onDraft={(text) => setDrafts((now) => ({ ...now, [chatWith.id]: text }))}
                onBack={() => {
                  setChatWith(null);
                  setInbox(true);
                  window.scrollTo(0, 0);
                }}
                onRead={refresh}
              />
            ) : (
              <People
                me={me}
                token={token}
                profile={profile}
                onProfile={setProfile}
                onMessage={(person) => {
                  if (me.messages) setChatWith(person);
                  else setInbox(true);
                  window.scrollTo(0, 0);
                }}
                views={
                  guide.messagesOn ? (
                    <div className="flex gap-2" role="group" aria-label="What to show">
                      <Button
                        type="button"
                        variant={inbox ? "secondary" : "primary"}
                        aria-pressed={!inbox}
                        onClick={() => setInbox(false)}
                      >
                        Who is coming
                      </Button>
                      <Button
                        type="button"
                        variant={inbox ? "primary" : "secondary"}
                        aria-pressed={inbox}
                        onClick={() => setInbox(true)}
                      >
                        Messages{unread ? ` (${unread})` : ""}
                      </Button>
                    </div>
                  ) : null
                }
                inbox={
                  guide.messagesOn && inbox ? (
                    me.messages ? (
                      <>
                        {newLink ? <NewLinkNote onClose={() => setNewLink(false)} /> : null}
                        <ConversationList
                          listed={profile.listed}
                          conversations={conversations}
                          failed={failed}
                          onOpen={(person) => {
                            setChatWith(person);
                            window.scrollTo(0, 0);
                          }}
                        />
                      </>
                    ) : (
                      <TurnOnMessages token={token} />
                    )
                  ) : null
                }
              />
            )
          ) : (
            <NeedsLink title="People" what="see who is coming" />
          )
        ) : null}
        {tab === "comments" ? (
          me && token ? (
            <AttendeeComments
              guide={guide}
              me={me}
              token={token}
              sessionId={about}
              onSession={setAbout}
              draft={draft}
              onDraft={setDraft}
            />
          ) : (
            <NeedsLink title="Comments" what="read and write comments" />
          )
        ) : null}
        {tab === "ticket" ? me ? <MyTicket guide={guide} me={me} /> : <NeedsLink title="My ticket" what="see your ticket" /> : null}
      </main>
      <nav
        aria-label="App sections"
        className="fixed inset-x-0 bottom-0 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)]"
      >
        <ul className="mx-auto flex max-w-lg">
          {TABS.filter((item) => item.id !== "comments" || guide.commentsOn).map(({ id, label, icon: Icon }) => (
            <li key={id} className="flex-1">
              <button
                type="button"
                aria-current={tab === id ? "page" : undefined}
                onClick={() => {
                  setTab(id);
                  // Tapping People again leaves an open conversation.
                  if (id === "people" && tab === "people") setChatWith(null);
                  window.scrollTo(0, 0);
                }}
                className={`flex min-h-14 w-full flex-col items-center justify-center gap-0.5 text-xs font-medium ${
                  tab === id ? "text-bronze" : "text-muted"
                }`}
              >
                <span className="relative">
                  <Icon aria-hidden className="size-5" />
                  {id === "people" && unread ? (
                    <span className="absolute -right-3 -top-1 min-w-4 rounded-full bg-bronze px-1 text-center text-[10px] leading-4 text-bronze-fg">
                      {unread > 9 ? "9+" : unread}
                      <span className="sr-only"> new messages</span>
                    </span>
                  ) : null}
                </span>
                {label}
              </button>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}

function NeedsLink({ title, what }: { title: string; what: string }) {
  return (
    <>
      <h1 className="font-display text-3xl">{title}</h1>
      <div className={`${card} space-y-2`}>
        <p className="font-medium">You need your own app link to {what}.</p>
        <p className="text-ink-soft">
          Open your registration page. The link to it is the one you were given when you registered. Then choose "Get the
          conference app" next to your name.
        </p>
      </div>
    </>
  );
}

function Home({ guide, me, onTicket }: { guide: AppGuide; me: AppMe | null; onTicket: () => void }) {
  return (
    <>
      <header className="space-y-1">
        {me ? <p className="text-ink-soft">Hello, {me.name}</p> : null}
        <h1 className="font-display text-3xl">{guide.title}</h1>
        {guide.whenLabel ? <p className="text-ink-soft">{guide.whenLabel}</p> : null}
      </header>
      {me?.access.ticket === "valid" ? (
        <Button type="button" className="w-full" onClick={onTicket}>
          Show my ticket
        </Button>
      ) : null}
      {guide.notices.length ? (
        <section className="space-y-3">
          <h2 className="font-display text-xl">News</h2>
          {guide.notices.map((notice) => (
            <div key={notice.id} className={`${card} space-y-1`}>
              <h3 className="font-sans font-medium tracking-normal">{notice.title}</h3>
              <PublicCopy text={notice.summary} className="text-ink-soft" />
            </div>
          ))}
        </section>
      ) : null}
      <section className="space-y-3">
        <h2 className="font-display text-xl">Getting there</h2>
        <div className={`${card} space-y-4`}>
          <p className="font-medium">{guide.location || "The place will be posted here."}</p>
          {guide.mapHref ? (
            <a
              href={guide.mapHref}
              target="_blank"
              rel="noreferrer"
              className="inline-flex min-h-11 items-center gap-2 rounded-md border border-line px-4 text-sm font-medium"
            >
              <MapPin aria-hidden className="size-4 text-bronze" />
              Open the map
            </a>
          ) : null}
          {guide.directions ? <PublicCopy text={guide.directions} className="break-words" /> : null}
          {guide.parking ? (
            <div className="space-y-1">
              <h3 className="font-sans font-medium tracking-normal">Parking</h3>
              <PublicCopy text={guide.parking} className="break-words" />
            </div>
          ) : null}
        </div>
      </section>
      {guide.speakers.length ? (
        <section className="space-y-3">
          <h2 className="font-display text-xl">Speakers</h2>
          <ul className="space-y-3">
            {guide.speakers.map((speaker) => (
              <li key={speaker.slug} className={`${card} flex gap-4`}>
                {speaker.headshot ? (
                  <img src={speaker.headshot} alt="" className="size-16 shrink-0 rounded-md object-cover" />
                ) : null}
                <div className="min-w-0">
                  <h3 className="font-sans font-medium tracking-normal">{speaker.name}</h3>
                  {speaker.line ? <p className="text-sm text-ink-soft">{speaker.line}</p> : null}
                  {speaker.bio ? (
                    <details className="mt-1">
                      <summary className="cursor-pointer py-2 text-sm text-bronze">About {speaker.name}</summary>
                      <PublicCopy text={speaker.bio} className="mt-1 text-sm text-ink-soft" />
                    </details>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {guide.contactEmail ? (
        <p className="text-sm text-ink-soft">
          Questions:{" "}
          <a href={`mailto:${guide.contactEmail}`} className={link}>
            {guide.contactEmail}
          </a>
        </p>
      ) : null}
    </>
  );
}

function Schedule({ guide, onDiscuss }: { guide: AppGuide; onDiscuss: ((id: string) => void) | null }) {
  const storeKey = `attendee-app-saved:${guide.eventId}`;
  const [saved, setSaved] = useState<string[]>([]);
  const [mine, setMine] = useState(false);

  useEffect(() => {
    try {
      setSaved(readSaved(window.localStorage.getItem(storeKey)));
    } catch {
      // Storage is blocked. Stars still work until the page closes.
    }
  }, [storeKey]);

  function toggle(id: string) {
    const next = toggleSaved(saved, id);
    setSaved(next);
    try {
      window.localStorage.setItem(storeKey, JSON.stringify(next));
    } catch {
      // As above.
    }
  }

  const days = guide.days
    .map((day) => ({ ...day, sessions: mine ? day.sessions.filter((session) => saved.includes(session.id)) : day.sessions }))
    .filter((day) => day.sessions.length > 0);

  return (
    <>
      <h1 className="font-display text-3xl">Schedule</h1>
      {guide.days.length ? (
        <div className="flex gap-2" role="group" aria-label="Which sessions to show">
          <Button type="button" variant={mine ? "secondary" : "primary"} aria-pressed={!mine} onClick={() => setMine(false)}>
            Everything
          </Button>
          <Button type="button" variant={mine ? "primary" : "secondary"} aria-pressed={mine} onClick={() => setMine(true)}>
            My schedule
          </Button>
        </div>
      ) : (
        <p className="text-ink-soft">The schedule will be posted here.</p>
      )}
      {mine && days.length === 0 ? (
        <p className="text-ink-soft">Tap the star next to a session to keep it here. Your stars stay on this phone.</p>
      ) : null}
      {days.map((day) => (
        <section key={day.key} className="space-y-3">
          {day.heading ? <h2 className="font-display text-xl">{day.heading}</h2> : null}
          <ul className="space-y-3">
            {day.sessions.map((session) => (
              <SessionCard
                key={session.id}
                session={session}
                saved={saved.includes(session.id)}
                onToggle={() => toggle(session.id)}
                onDiscuss={onDiscuss && session.canSave ? () => onDiscuss(session.id) : null}
              />
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

function SessionCard({
  session,
  saved,
  onToggle,
  onDiscuss,
}: {
  session: AppSession;
  saved: boolean;
  onToggle: () => void;
  onDiscuss: (() => void) | null;
}) {
  return (
    <li className={`${card} flex items-start gap-2`}>
      <div className="min-w-0 flex-1 space-y-1">
        {session.time ? <p className="text-sm font-medium tabular-nums text-bronze">{session.time}</p> : null}
        <h3 className="font-sans text-lg font-medium leading-snug tracking-normal">{session.title}</h3>
        {session.speaker ? <p className="text-ink-soft">{session.speaker}</p> : null}
        {session.room || session.kind ? (
          <p className="text-sm text-muted">{[session.room, session.kind].filter(Boolean).join(" · ")}</p>
        ) : null}
        {session.summary ? (
          <details>
            <summary className="cursor-pointer py-2 text-sm text-bronze">About this session</summary>
            <PublicCopy text={session.summary} className="mt-1 text-sm text-ink-soft" />
          </details>
        ) : null}
        {onDiscuss ? (
          <button type="button" onClick={onDiscuss} className="inline-flex min-h-11 items-center gap-2 text-sm text-bronze">
            <MessageCircle aria-hidden className="size-4" />
            Comments
          </button>
        ) : null}
      </div>
      {session.canSave ? (
        <button
          type="button"
          aria-pressed={saved}
          aria-label={`Keep ${session.title} in my schedule`}
          onClick={onToggle}
          className="grid size-11 shrink-0 place-items-center text-bronze"
        >
          <Star aria-hidden className="size-5" fill={saved ? "currentColor" : "none"} />
        </button>
      ) : null}
    </li>
  );
}

function MyTicket({ guide, me }: { guide: AppGuide; me: AppMe }) {
  return (
    <>
      <h1 className="font-display text-3xl">My ticket</h1>
      <div className={`${card} space-y-4 text-center`}>
        <div>
          <p className="font-display text-2xl">{me.name}</p>
          {me.tickets.length ? <p className="text-ink-soft">{me.tickets.join(", ")}</p> : null}
        </div>
        {me.qr ? (
          <>
            <svg
              role="img"
              aria-label="Check-in code"
              viewBox={`-4 -4 ${me.qr.size + 8} ${me.qr.size + 8}`}
              shapeRendering="crispEdges"
              className="mx-auto w-full max-w-72 rounded-md"
            >
              <rect x="-4" y="-4" width={me.qr.size + 8} height={me.qr.size + 8} fill="#fff" />
              <path d={me.qr.path} fill="#000" />
            </svg>
            <p>Show this code at the check-in table.</p>
          </>
        ) : (
          <p role="status">
            Your registration is awaiting payment. Your check-in code will appear here once we receive your payment.
            Your registration page shows how to pay.
          </p>
        )}
        <div className="border-t border-line pt-4">
          <p className="text-sm text-muted">Registration code · {me.status}</p>
          <p className="font-display text-2xl tracking-wide">{me.code}</p>
        </div>
      </div>
      <p className="text-sm text-ink-soft">
        {[guide.title, guide.whenLabel, guide.location].filter(Boolean).join(" · ")}
      </p>
      <p className="text-sm text-ink-soft">
        This app opens with your private link, so do not share its address. To keep it handy, open your browser's share or
        menu button and choose "Add to Home Screen".
      </p>
    </>
  );
}

function People({
  me,
  token,
  profile,
  onProfile,
  onMessage,
  views,
  inbox,
}: {
  me: AppMe;
  token: string;
  profile: AppProfile;
  onProfile: (profile: AppProfile) => void;
  onMessage: (person: { id: string; name: string }) => void;
  /** Buttons for the list and the messages, when the event has messages. */
  views: ReactNode;
  /** Shown in place of the list. */
  inbox: ReactNode;
}) {
  const [people, setPeople] = useState<AppPerson[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  const allowed = me.access.people;
  const listShown = !inbox;

  // Read again on each return to the list: people join it and turn on messages all day.
  useEffect(() => {
    if (!allowed || !listShown) return;
    let alive = true;
    listAppPeople({ data: { token } })
      .then((rows) => {
        if (!alive) return;
        setPeople(rows);
        setFailed(false);
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [allowed, listShown, token, profile]);

  const shown = useMemo(() => searchPeople(people ?? [], query), [people, query]);

  if (!allowed) {
    return (
      <>
        <h1 className="font-display text-3xl">People</h1>
        <p className="text-ink-soft">
          {me.access.ticket === "valid"
            ? "The people list is for adult attendees."
            : "The people list opens once we receive your payment."}
        </p>
      </>
    );
  }
  if (inbox) {
    return (
      <>
        <h1 className="font-display text-3xl">People</h1>
        {views}
        {inbox}
      </>
    );
  }
  return (
    <>
      <h1 className="font-display text-3xl">People</h1>
      {views}
      <ProfileForm me={me} token={token} profile={profile} onProfile={onProfile} />
      <section className="space-y-3">
        <h2 className="font-display text-xl">Who is coming</h2>
        {failed ? <p className="text-danger">The list could not be loaded. Please try again in a few minutes.</p> : null}
        {!people && !failed ? <p className="text-muted">Loading…</p> : null}
        {people && people.length === 0 ? <p className="text-ink-soft">No one has joined the list yet.</p> : null}
        {people && people.length > 0 ? (
          <Input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search names and topics"
            aria-label="Search names and topics"
          />
        ) : null}
        {people && people.length > 0 && shown.length === 0 ? <p className="text-ink-soft">No one matches.</p> : null}
        <ul className="space-y-3">
          {shown.map((person) => (
            <li key={person.id} className={`${card} space-y-1 break-words`}>
              <h3 className="font-sans text-lg font-medium tracking-normal">
                {person.name}
                {person.me ? <span className="text-sm font-normal text-muted"> (you)</span> : null}
              </h3>
              {person.about ? <p className="text-ink-soft">{person.about}</p> : null}
              {person.askAbout ? (
                <p>
                  <span className="text-muted">Ask me about </span>
                  {person.askAbout}
                </p>
              ) : null}
              {person.email ? (
                <a href={`mailto:${person.email}`} className={`block break-all py-2 ${link}`}>
                  {person.email}
                </a>
              ) : null}
              {person.messages ? (
                <button
                  type="button"
                  onClick={() => onMessage({ id: person.id, name: person.name })}
                  aria-label={`Message ${person.name}`}
                  className="inline-flex min-h-11 items-center gap-2 text-sm text-bronze"
                >
                  <Mail aria-hidden className="size-4" />
                  Message
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

function ProfileForm({
  me,
  token,
  profile,
  onProfile,
}: {
  me: AppMe;
  token: string;
  profile: AppProfile;
  onProfile: (profile: AppProfile) => void;
}) {
  const [draft, setDraft] = useState(profile);
  const [open, setOpen] = useState(!profile.listed);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(next: AppProfile) {
    setBusy(true);
    setError(null);
    try {
      const saved = await saveAppProfile({ data: { token, ...next } });
      setDraft(saved);
      onProfile(saved);
      setOpen(!saved.listed);
    } catch (err) {
      setError(publicErrorText(err, "Could not save. Please try again."));
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <div className={`${card} flex flex-wrap items-center justify-between gap-3`}>
        <p className="font-medium">You are in the list.</p>
        <Button type="button" variant="secondary" onClick={() => setOpen(true)}>
          Edit my entry
        </Button>
      </div>
    );
  }
  return (
    <form
      className={`${card} space-y-4`}
      onSubmit={(e) => {
        e.preventDefault();
        void save({ ...draft, listed: true });
      }}
    >
      <div className="space-y-1">
        <h2 className="font-display text-xl">{profile.listed ? "My entry" : "Join the list"}</h2>
        <p className="text-ink-soft">
          Other attendees who open the app will see your name, {me.name}, and what you write here. You can leave the list at
          any time.
        </p>
      </div>
      <Field label="What you do, and where you are from">
        <Input
          value={draft.about}
          maxLength={ABOUT_MAX}
          onChange={(e) => setDraft({ ...draft, about: e.target.value })}
          placeholder="Physics teacher, Green Bay"
        />
      </Field>
      <Field label="Ask me about">
        <Textarea
          value={draft.askAbout}
          maxLength={ASK_MAX}
          onChange={(e) => setDraft({ ...draft, askAbout: e.target.value })}
          placeholder="Teaching with AI, telescopes, choir"
          className="min-h-20"
        />
      </Field>
      {me.email ? (
        <label className="flex min-h-11 items-center gap-3">
          <input
            type="checkbox"
            checked={draft.showEmail}
            onChange={(e) => setDraft({ ...draft, showEmail: e.target.checked })}
            className="size-5 shrink-0 accent-bronze"
          />
          <span className="min-w-0 break-words">Show my email, {me.email}</span>
        </label>
      ) : null}
      {error ? <p className="text-sm text-danger">{error}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy}>
          {profile.listed ? "Save" : "Join the list"}
        </Button>
        {profile.listed ? (
          <>
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={() => void save({ ...draft, listed: false })}
            >
              Leave the list
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setDraft(profile);
                setOpen(false);
              }}
            >
              Cancel
            </Button>
          </>
        ) : null}
      </div>
    </form>
  );
}
