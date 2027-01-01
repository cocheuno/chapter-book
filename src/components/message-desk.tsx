import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  closeMessageReport,
  listMessageReports,
  readReportedMessages,
  setAppMessages,
  setMessagesStopped,
} from "@/lib/crm/attendee-messages";

type Desk = Awaited<ReturnType<typeof listMessageReports>>;
type Messages = Awaited<ReturnType<typeof readReportedMessages>>;

const when = (at: string) => new Date(at).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });

/** Turning private messages on and off, and the conversations attendees reported, for one event. */
export function MessageDesk({
  eventId,
  on,
  role,
  onChanged,
}: {
  eventId: string;
  on: boolean;
  role: string;
  onChanged: () => Promise<void>;
}) {
  const canEdit = role !== "viewer";
  const [desk, setDesk] = useState<Desk | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [read, setRead] = useState<Record<string, Messages>>({});

  const load = useCallback(async () => {
    if (!canEdit) return;
    try {
      setDesk(await listMessageReports({ data: eventId }));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [canEdit, eventId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function run(work: () => Promise<unknown>, done: string | null) {
    setBusy(true);
    try {
      await work();
      if (done) toast.success(done);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }

  const stop = (attendeeId: string, stopped: boolean) =>
    run(
      async () => {
        await setMessagesStopped({ data: { eventId, attendeeId, stopped } });
        await load();
      },
      stopped ? "They can no longer send messages" : "They can send messages again",
    );
  const isStopped = (id: string) => desk?.stopped.some((person) => person.id === id) ?? false;

  return (
    <section className="space-y-4">
      <div className="space-y-3 rounded-xl border border-line bg-surface p-4">
        <h2 className="font-display text-xl">{on ? "Private messages are on" : "Private messages are off"}</h2>
        <p className="text-ink-soft">
          Attendees in the people list can write to each other. Each one turns messages on first, which gives them a new
          private link. You can read a conversation only when one of the two reports it.
        </p>
        {role === "admin" ? (
          <Button
            variant={on ? "secondary" : "primary"}
            disabled={busy}
            onClick={() => {
              if (on && !window.confirm("Turn private messages off? Attendees stop seeing them. Nothing is deleted.")) {
                return;
              }
              void run(
                async () => {
                  await setAppMessages({ data: { eventId, on: !on } });
                  await onChanged();
                },
                on ? "Private messages turned off" : "Private messages turned on",
              );
            }}
          >
            {on ? "Turn messages off" : "Turn messages on"}
          </Button>
        ) : (
          <p className="text-sm text-muted">An admin turns private messages on and off.</p>
        )}
      </div>
      {canEdit ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted">
              {desk
                ? desk.reports.length
                  ? `Reported conversations: ${desk.reports.length}`
                  : "No reported conversations."
                : failed
                  ? "Could not load the reports."
                  : "Loading…"}
            </p>
            <Button type="button" variant="secondary" disabled={busy} onClick={() => void load()}>
              Refresh reports
            </Button>
          </div>
          <ul className="space-y-3">
            {(desk?.reports ?? []).map((report) => (
              <li key={report.id} className="space-y-3 break-words rounded-xl border border-line bg-surface p-4">
                <p>
                  <span className="font-medium">{report.by}</span> reported{" "}
                  <span className="font-medium">{report.about}</span>
                  <span className="block text-sm text-muted">{when(report.at)}</span>
                </p>
                {read[report.id] ? (
                  <ul className="space-y-2 border-l-2 border-line pl-3">
                    {read[report.id].map((message) => (
                      <li key={message.id}>
                        <p className="text-sm text-muted">
                          <span className="font-medium text-ink">{message.name}</span> · {when(message.at)}
                        </p>
                        <p className="whitespace-pre-wrap">{message.body}</p>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-ink-soft">The activity log records that you read the messages.</p>
                )}
                <div className="flex flex-wrap gap-2">
                  {read[report.id] ? null : (
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          const messages = await readReportedMessages({ data: { eventId, reportId: report.id } });
                          setRead((now) => ({ ...now, [report.id]: messages }));
                        }, null)
                      }
                    >
                      Read the messages
                    </Button>
                  )}
                  {isStopped(report.aboutId) ? null : (
                    <Button
                      type="button"
                      variant="danger"
                      disabled={busy}
                      onClick={() => {
                        if (window.confirm(`Stop ${report.about} from sending messages to anyone?`)) {
                          void stop(report.aboutId, true);
                        }
                      }}
                    >
                      Stop their messages
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      if (!window.confirm("Close this report? You can no longer read these messages after that."))
                        return;
                      void run(async () => {
                        await closeMessageReport({ data: { eventId, reportId: report.id } });
                        await load();
                      }, "Report closed");
                    }}
                  >
                    Close report
                  </Button>
                </div>
              </li>
            ))}
          </ul>
          {desk?.stopped.length ? (
            <div className="space-y-2">
              <h3 className="font-sans font-medium tracking-normal">Cannot send messages</h3>
              <ul className="space-y-2">
                {desk.stopped.map((person) => (
                  <li key={person.id} className="flex flex-wrap items-center justify-between gap-3">
                    <span>{person.name}</span>
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={busy}
                      onClick={() => void stop(person.id, false)}
                    >
                      Allow again
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
