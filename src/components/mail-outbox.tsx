import { Link } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { formatWhen } from "@/lib/crm/format";
import {
  discardMail,
  getMailDesk,
  releaseHeldMail,
  retryMail,
  sendTestMail,
  sendWaitingMail,
} from "@/lib/crm/mail-desk";

type Desk = Awaited<ReturnType<typeof getMailDesk>>;
type Message = Desk["messages"][number];

function plural(count: number): string {
  return `${count} ${count === 1 ? "message" : "messages"}`;
}

function SwitchLine({ desk }: { desk: Desk }) {
  if (desk.state === "preview") {
    return <p>Email is off here. Only the Production book sends email; this copy never does.</p>;
  }
  if (desk.state === "setup") {
    return (
      <p>
        Email is off. New messages are held here until it is set up.
        {desk.canEdit ? ` Still to set on Production: ${desk.missing.join(", ")}.` : ""}
      </p>
    );
  }
  if (!desk.fromReady) {
    return <p className="text-danger">Email is on, but the From address on the Chapter page is empty or not an address.</p>;
  }
  return <p>Email is on. Registration confirmations and payment messages go out by themselves.</p>;
}

function MessageRow({ message, children }: { message: Message; children?: React.ReactNode }) {
  return (
    <div className="min-w-0 flex-1">
      <p className="font-medium break-words">{message.subject}</p>
      <p className="text-sm break-words text-muted">
        {message.kind} · {message.to} · {formatWhen(message.createdAt)}
      </p>
      {message.eventId ? (
        <Link
          to="/events/$eventId/registrations"
          params={{ eventId: message.eventId }}
          className="text-sm text-bronze underline-offset-2 hover:underline"
        >
          {message.eventTitle}
        </Link>
      ) : null}
      {message.error ? <p className="text-sm break-words text-danger">{message.error}</p> : null}
      {children}
    </div>
  );
}

export function MailOutbox() {
  const [desk, setDesk] = useState<Desk | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setDesk(await getMailDesk());
    setChosen([]);
  }, []);

  useEffect(() => {
    load().catch((err: unknown) => setError(err instanceof Error ? err.message : "Could not load email."));
  }, [load]);

  if (error) return <p className="text-danger">{error}</p>;
  if (!desk) return <p className="text-muted">Loading email…</p>;

  const held = desk.messages.filter((message) => message.status === "held");
  const ready = held.filter((message) => !message.stale);
  const outdated = held.filter((message) => message.stale);
  const waiting = desk.messages.filter((message) => message.status === "queued" || message.status === "sending");
  const problems = desk.messages.filter((message) => message.status === "failed" || message.status === "bounced");
  const on = desk.state === "on";

  async function run(action: () => Promise<void>) {
    setBusy(true);
    try {
      await action();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      await load().catch(() => undefined);
      setBusy(false);
    }
  }

  async function sendAll() {
    let sent = 0;
    let failed = 0;
    for (let start = true; ; start = false) {
      const result = await sendWaitingMail({ data: { start } });
      sent += result.sent;
      failed += result.failed;
      if (result.stopped) throw new Error(`Sending stopped after ${plural(sent)}. ${result.stopped}`);
      if (result.left === 0 || result.sent + result.failed === 0) break;
    }
    if (failed) toast.error(`${plural(sent)} sent. ${failed} could not be sent.`);
    else toast.success(sent ? `${plural(sent)} sent.` : "Nothing was sent.");
  }

  return (
    <section className="space-y-4">
      <div className="space-y-1">
        <h2 className="font-display text-xl">Email</h2>
        <div className="text-sm text-ink-soft">
          <SwitchLine desk={desk} />
          {desk.canEdit && desk.sent > 0 ? <p>{plural(desk.sent)} sent so far.</p> : null}
        </div>
      </div>
      {desk.canEdit && on ? (
        <Button
          type="button"
          variant="secondary"
          disabled={busy}
          onClick={() =>
            run(async () => {
              const result = await sendTestMail();
              toast.success(`Test sent to ${result.to}.`);
            })
          }
        >
          Send me a test
        </Button>
      ) : null}

      {problems.length > 0 ? (
        <div>
          <h3 className="mb-2 font-medium">Needs a look ({problems.length})</h3>
          <ul className="divide-y divide-line rounded-xl border border-line bg-surface">
            {problems.map((message) => (
              <li key={message.id} className="flex flex-wrap items-start gap-3 px-4 py-3">
                <MessageRow message={message} />
                <div className="flex flex-wrap gap-2">
                  {on && !message.stale ? (
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={busy}
                      onClick={() => {
                        const twice = "This message may have been delivered. Send it again? The person could get it twice.";
                        if (message.unsure && !window.confirm(twice)) return;
                        void run(async () => {
                          await retryMail({ data: message.id });
                          await sendAll();
                        });
                      }}
                    >
                      Try again
                    </Button>
                  ) : null}
                  {message.status === "failed" ? (
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={busy}
                      onClick={() =>
                        run(async () => {
                          await discardMail({ data: { ids: [message.id] } });
                        })
                      }
                    >
                      Dismiss
                    </Button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {waiting.length > 0 ? (
        <div>
          <h3 className="mb-2 font-medium">Waiting to send ({waiting.length})</h3>
          <ul className="divide-y divide-line rounded-xl border border-line bg-surface">
            {waiting.map((message) => (
              <li key={message.id} className="px-4 py-3">
                <MessageRow message={message} />
              </li>
            ))}
          </ul>
          {on ? (
            <Button type="button" className="mt-3" disabled={busy} onClick={() => run(sendAll)}>
              Send waiting email now
            </Button>
          ) : null}
        </div>
      ) : null}

      {held.length > 0 ? (
        <div>
          <h3 className="mb-1 font-medium">Held ({held.length})</h3>
          <p className="mb-2 text-sm text-muted">
            Written while email was off. Held messages never send by themselves.
            {on ? " Tick the ones to send." : ""}
          </p>
          <ul className="divide-y divide-line rounded-xl border border-line bg-surface">
            {[...ready, ...outdated].map((message) => (
              <li key={message.id} className="flex items-start gap-3 px-4 py-3">
                <input
                  type="checkbox"
                  className="mt-1 size-5"
                  aria-label={`Choose: ${message.subject}, ${message.to}`}
                  checked={chosen.includes(message.id)}
                  onChange={(event) =>
                    setChosen((ids) =>
                      event.target.checked ? [...ids, message.id] : ids.filter((id) => id !== message.id),
                    )
                  }
                />
                <MessageRow message={message}>
                  {message.stale ? <p className="text-sm text-ink-soft">Out of date: {message.stale}</p> : null}
                </MessageRow>
              </li>
            ))}
          </ul>
          <div className="mt-3 flex flex-wrap gap-2">
            {on ? (
              <Button
                type="button"
                disabled={busy || !ready.some((message) => chosen.includes(message.id))}
                onClick={() => {
                  const ids = ready.filter((message) => chosen.includes(message.id)).map((message) => message.id);
                  if (!window.confirm(`Email ${plural(ids.length)} now? This cannot be undone.`)) return;
                  void run(async () => {
                    await releaseHeldMail({ data: { ids: ids.slice(0, 200) } });
                    await sendAll();
                  });
                }}
              >
                Send chosen
              </Button>
            ) : null}
            <Button
              type="button"
              variant="secondary"
              disabled={busy || chosen.length === 0}
              onClick={() => {
                if (!window.confirm(`Never send ${plural(chosen.length)}? The registrations are not changed.`)) return;
                void run(async () => {
                  const result = await discardMail({ data: { ids: chosen.slice(0, 200) } });
                  toast.success(`${plural(result.discarded)} will not be sent.`);
                });
              }}
            >
              Don't send chosen
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
