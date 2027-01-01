import { ArrowLeft } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, Textarea } from "@/components/ui/field";
import {
  MESSAGES_A_PAGE,
  MESSAGES_SHOWN_MAX,
  MESSAGE_MAX,
  type AppConversation,
} from "@/lib/crm/attendee-message-rules";
import {
  listConversations,
  readConversation,
  reportConversation,
  sendMessage,
  setBlocked,
  turnOnMessages,
  type Conversation,
} from "@/lib/crm/attendee-messages";
import { linkParts } from "@/lib/crm/event-detail-rules";
import { publicErrorText } from "@/lib/crm/public-error";

const LIST_REFRESH_MS = 30_000;
const CHAT_REFRESH_MS = 8_000;
/** Added to the new private link, so that the app opens where the attendee left off. */
export const MESSAGES_HASH = "#messages";

const card = "rounded-xl border border-line bg-surface p-4";

function whenText(at: string): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  if (date.toDateString() === new Date().toDateString()) return time;
  return `${date.toLocaleDateString("en-US", { month: "short", day: "numeric" })}, ${time}`;
}

/** Runs `look` now, every `ms` while the page is in view, and when the page comes back into view. */
function useLook(look: () => Promise<void>, ms: number, on: boolean) {
  useEffect(() => {
    if (!on) return;
    void look();
    const again = () => {
      if (document.visibilityState === "visible") void look();
    };
    const timer = window.setInterval(again, ms);
    document.addEventListener("visibilitychange", again);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", again);
    };
  }, [look, ms, on]);
}

/** Kept by the whole app, so that the People tab can show how many are unread. */
export function useConversations(token: string | null, on: boolean) {
  const [conversations, setConversations] = useState<AppConversation[] | null>(null);
  const [failed, setFailed] = useState(false);
  const refresh = useCallback(async () => {
    if (!token) return;
    try {
      setConversations(await listConversations({ data: { token } }));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [token]);
  useLook(refresh, LIST_REFRESH_MS, on && token !== null);
  const unread = (conversations ?? []).reduce((sum, item) => sum + item.unread, 0);
  return { conversations, failed, refresh, unread };
}

/** Asks before the link changes, because every earlier link stops working. */
export function TurnOnMessages({ token }: { token: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className={`${card} space-y-3`}>
      <h2 className="font-display text-xl">Turn on messages</h2>
      <p className="text-ink-soft">
        Write to one person at a time. Other attendees cannot read it, and neither can the person who registered you.
        Staff can read a conversation only if one of you reports it.
      </p>
      <p className="text-ink-soft">
        To keep it private, your app gets a new link. Every earlier link to your app stops working, including an icon on
        your home screen and the app on your other devices.
      </p>
      {error ? <p className="text-sm text-danger">{error}</p> : null}
      <Button
        type="button"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          setError(null);
          void turnOnMessages({ data: { token } })
            .then(({ path }) => {
              window.location.replace(`${path}${MESSAGES_HASH}`);
              // Already on, from another tab: the address is the same, so the page has to load again.
              if (path === window.location.pathname) window.location.reload();
            })
            .catch((err) => {
              setError(publicErrorText(err, "Could not turn on messages. Please try again."));
              setBusy(false);
            });
        }}
      >
        {busy ? "Turning on…" : "Turn on messages"}
      </Button>
    </div>
  );
}

export function NewLinkNote({ onClose }: { onClose: () => void }) {
  return (
    <div className={`${card} space-y-3`} role="status">
      <p className="font-medium">Messages are on, and your app has a new link.</p>
      <p className="text-ink-soft">
        Keep this page: bookmark it, or add it to your home screen. If an older icon is there, delete it first. Do not
        share this page's address, because anyone who has it can read your messages.
      </p>
      <Button type="button" variant="secondary" onClick={onClose}>
        Done
      </Button>
    </div>
  );
}

export function ConversationList({
  listed,
  conversations,
  failed,
  onOpen,
}: {
  /** In the people list, so others can write first. */
  listed: boolean;
  conversations: AppConversation[] | null;
  failed: boolean;
  onOpen: (person: { id: string; name: string }) => void;
}) {
  return (
    <section className="space-y-3" aria-label="Messages">
      {failed ? (
        <p role="status" className="text-sm text-danger">
          Your messages could not be loaded. The app keeps trying.
        </p>
      ) : null}
      {!conversations && !failed ? <p className="text-muted">Loading…</p> : null}
      {conversations && conversations.length === 0 ? (
        <p className="text-ink-soft">
          No messages yet. Find someone under "Who is coming" and choose "Message".
          {listed ? "" : " Join the list first, so that people can see who you are and write to you."}
        </p>
      ) : null}
      <ul className="space-y-3">
        {(conversations ?? []).map((item) => (
          <li key={item.id}>
            <button
              type="button"
              onClick={() => onOpen({ id: item.id, name: item.name })}
              className={`${card} block w-full space-y-1 text-left`}
            >
              <span className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 break-words font-medium">{item.name}</span>
                <time dateTime={item.at} className="shrink-0 text-sm text-muted">
                  {whenText(item.at)}
                </time>
              </span>
              <span className="flex items-center justify-between gap-3">
                <span className={`min-w-0 truncate ${item.unread ? "font-medium" : "text-ink-soft"}`}>
                  {item.blocked ? "Blocked" : `${item.lastMine ? "You: " : ""}${item.last}`}
                </span>
                {item.unread ? (
                  <span className="shrink-0 rounded-full bg-bronze px-2 text-sm font-medium text-bronze-fg">
                    {item.unread} new
                  </span>
                ) : null}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Chat({
  token,
  person,
  draft,
  onDraft,
  onBack,
  onRead,
}: {
  token: string;
  person: { id: string; name: string };
  draft: string;
  onDraft: (text: string) => void;
  onBack: () => void;
  /** After messages were read or sent, so that the list and the count are right. */
  onRead: () => Promise<void>;
}) {
  const [chat, setChat] = useState<Conversation | null>(null);
  const [limit, setLimit] = useState(MESSAGES_A_PAGE);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const turn = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++turn.current;
    try {
      const next = await readConversation({ data: { token, personId: person.id, limit } });
      // A slower, older answer must not replace a newer one.
      if (mine !== turn.current) return;
      setChat(next);
      setFailed(false);
    } catch {
      if (mine === turn.current) setFailed(true);
    }
  }, [token, person.id, limit]);
  useLook(refresh, CHAT_REFRESH_MS, true);

  const newest = chat?.messages[chat.messages.length - 1]?.id ?? null;
  useEffect(() => {
    if (!newest) return;
    end.current?.scrollIntoView({ block: "end" });
    void onRead();
  }, [newest, onRead]);

  async function run(work: () => Promise<unknown>, problem: string) {
    setBusy(true);
    setError(null);
    try {
      await work();
      await refresh();
    } catch (err) {
      setError(publicErrorText(err, problem));
    } finally {
      setBusy(false);
    }
  }

  const name = chat?.name ?? person.name;
  const theyWrote = chat?.messages.some((message) => !message.mine) ?? false;
  return (
    <>
      <div className="space-y-2">
        <button type="button" onClick={onBack} className="inline-flex min-h-11 items-center gap-2 text-sm text-bronze">
          <ArrowLeft aria-hidden className="size-4" />
          All messages
        </button>
        <h1 className="break-words font-display text-3xl">{name}</h1>
        <div className="flex flex-wrap gap-x-4">
          <button
            type="button"
            disabled={busy || !chat}
            className="min-h-11 text-sm text-muted"
            onClick={() => {
              const block = !chat?.blocked;
              if (block && !window.confirm(`Block ${name}? They can no longer write to you. They are not told.`))
                return;
              void run(
                () => setBlocked({ data: { token, personId: person.id, blocked: block } }),
                "Could not save. Please try again.",
              );
            }}
          >
            {chat?.blocked ? "Unblock" : "Block"}
          </button>
          {chat?.reported ? (
            <p className="py-3 text-sm text-muted">Reported to staff</p>
          ) : theyWrote ? (
            <button
              type="button"
              disabled={busy}
              className="min-h-11 text-sm text-muted"
              onClick={() => {
                if (
                  !window.confirm(
                    `Report ${name} to the conference staff? Staff can then read what you two have written so far, and see that you reported it.`,
                  )
                ) {
                  return;
                }
                void run(
                  () => reportConversation({ data: { token, personId: person.id } }),
                  "Could not report it. Please try again.",
                );
              }}
            >
              Report
            </button>
          ) : null}
        </div>
      </div>
      {failed ? (
        <p role="status" className="text-sm text-danger">
          New messages could not be loaded. The app keeps trying.
        </p>
      ) : null}
      {!chat && !failed ? <p className="text-muted">Loading…</p> : null}
      {chat?.more ? (
        <Button
          type="button"
          variant="secondary"
          className="w-full"
          onClick={() => setLimit((now) => Math.min(MESSAGES_SHOWN_MAX, now + MESSAGES_A_PAGE))}
        >
          Show older messages
        </Button>
      ) : null}
      <ul className="space-y-3">
        {(chat?.messages ?? []).map((message) => (
          <li key={message.id} className={`flex ${message.mine ? "justify-end" : "justify-start"}`}>
            <div
              className={`max-w-[85%] space-y-1 rounded-xl px-4 py-2 ${
                message.mine ? "bg-bronze text-bronze-fg" : "border border-line bg-surface"
              }`}
            >
              <p className="whitespace-pre-wrap break-words">
                <span className="sr-only">{message.mine ? "You: " : `${name}: `}</span>
                {linkParts(message.body).map((part, at) =>
                  part.href ? (
                    <a
                      key={at}
                      href={part.href}
                      target="_blank"
                      rel="noreferrer nofollow"
                      className="break-all underline underline-offset-2"
                    >
                      {part.text}
                    </a>
                  ) : (
                    part.text
                  ),
                )}
              </p>
              <time dateTime={message.at} className={`block text-xs ${message.mine ? "text-right" : "text-muted"}`}>
                {whenText(message.at)}
              </time>
            </div>
          </li>
        ))}
      </ul>
      {chat?.problem ? <p className="text-ink-soft">{chat.problem}</p> : null}
      {chat && !chat.problem ? (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              await sendMessage({ data: { token, personId: person.id, body: draft } });
              onDraft("");
            }, "Could not send. Your message is still here, so please try again.");
          }}
        >
          <Field label={`Message to ${name}`}>
            <Textarea
              value={draft}
              maxLength={MESSAGE_MAX}
              onChange={(e) => onDraft(e.target.value)}
              className="min-h-20"
            />
          </Field>
          <div className="flex justify-end">
            <Button type="submit" disabled={busy || !draft.trim()}>
              {busy ? "Sending…" : "Send"}
            </Button>
          </div>
        </form>
      ) : null}
      {error ? <p className="text-sm text-danger">{error}</p> : null}
      <div ref={end} className="scroll-mb-28" />
    </>
  );
}
