import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { CommentDesk } from "@/components/comment-desk";
import { Crumbs } from "@/components/crumbs";
import { Gated } from "@/components/gate";
import { MessageDesk } from "@/components/message-desk";
import { Button } from "@/components/ui/button";
import { Field, Input, Textarea } from "@/components/ui/field";
import { getAppDesk, saveAppDirections, setAttendeeApp } from "@/lib/crm/attendee-app";
import { rememberVisit, useListHref } from "@/lib/nav/nav-store";

export const Route = createFileRoute("/events/$eventId/app")({ component: AppDeskPage });

type Desk = Awaited<ReturnType<typeof getAppDesk>>;

function AppDeskPage() {
  const { eventId } = Route.useParams();
  return (
    <Gated>
      <AppDesk key={eventId} eventId={eventId} />
    </Gated>
  );
}

function AppDesk({ eventId }: { eventId: string }) {
  const eventsHref = useListHref("events", "/events");
  const [desk, setDesk] = useState<Desk | null>(null);
  const [draft, setDraft] = useState({ directions: "", parking: "", mapUrl: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    getAppDesk({ data: eventId })
      .then((row) => {
        if (!alive) return;
        setDesk(row);
        setDraft({ directions: row.directions, parking: row.parking, mapUrl: row.mapUrl });
        rememberVisit({ kind: "event", id: eventId, label: row.title, href: `/events/${eventId}` });
      })
      .catch((err) => {
        if (alive) setError(err instanceof Error ? err.message : "Could not load the attendee app");
      });
    return () => {
      alive = false;
    };
  }, [eventId]);

  if (error) return <p className="text-danger">{error}</p>;
  if (!desk) return <p className="text-muted">Loading…</p>;
  const canEdit = desk.role !== "viewer";

  async function run(work: () => Promise<unknown>, done: string) {
    setBusy(true);
    try {
      await work();
      setDesk(await getAppDesk({ data: eventId }));
      toast.success(done);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="max-w-2xl space-y-8">
      <header className="space-y-2">
        <Crumbs
          trail={[
            { label: "Events", to: eventsHref },
            { label: desk.title, to: `/events/${eventId}` },
            { label: "Attendee app" },
          ]}
        />
        <h1 className="font-display text-3xl">Attendee app</h1>
        <p className="text-ink-soft">
          A phone page for the people coming to this event. It shows the schedule and speakers from the published web page,
          and the directions below. Attendees with their own link also see their ticket and the people list.
        </p>
      </header>

      <section className="space-y-3 rounded-xl border border-line bg-surface p-4">
        <h2 className="font-display text-xl">{desk.enabled ? "The app is on" : "The app is off"}</h2>
        {desk.enabled && desk.publicPath ? (
          <p>
            Anyone can open the schedule at{" "}
            <a href={desk.publicPath} target="_blank" rel="noreferrer" className="break-all text-bronze underline">
              {desk.publicPath}
            </a>
            . Attendees get their own link from their registration page.
          </p>
        ) : null}
        {desk.enabled && !desk.publicPath ? (
          <p className="text-danger">This event's web page is not published, so the app shows nothing.</p>
        ) : null}
        {desk.enabled || desk.withLink > 0 ? (
          <p className="text-sm text-muted">
            {desk.withLink} attendees have an app link. {desk.listed} are in the people list.
          </p>
        ) : null}
        {desk.role === "admin" ? (
          <Button
            variant={desk.enabled ? "secondary" : "primary"}
            disabled={busy}
            onClick={() => {
              const enabled = !desk.enabled;
              if (!enabled && !window.confirm("Turn the app off? Every attendee's link stops opening until you turn it on again.")) {
                return;
              }
              void run(() => setAttendeeApp({ data: { eventId, enabled } }), enabled ? "App turned on" : "App turned off");
            }}
          >
            {desk.enabled ? "Turn the app off" : "Turn the app on"}
          </Button>
        ) : (
          <p className="text-sm text-muted">An admin turns the app on and off.</p>
        )}
      </section>

      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void run(() => saveAppDirections({ data: { eventId, ...draft } }), "Directions saved");
        }}
      >
        <h2 className="font-display text-xl">Getting there</h2>
        <fieldset disabled={!canEdit} className="space-y-4">
          <Field label="Directions">
            <Textarea
              value={draft.directions}
              maxLength={4000}
              onChange={(e) => setDraft({ ...draft, directions: e.target.value })}
              placeholder="Which door to use, and where the check-in table is"
            />
          </Field>
          <Field label="Parking">
            <Textarea
              value={draft.parking}
              maxLength={4000}
              onChange={(e) => setDraft({ ...draft, parking: e.target.value })}
            />
          </Field>
          <Field label="Map link (optional)">
            <Input
              type="url"
              value={draft.mapUrl}
              maxLength={1000}
              onChange={(e) => setDraft({ ...draft, mapUrl: e.target.value })}
              placeholder="https://"
            />
          </Field>
          <p className="text-sm text-muted">With no map link, the app searches a map for the place on the web page.</p>
          {canEdit ? (
            <Button type="submit" disabled={busy}>
              Save directions
            </Button>
          ) : null}
        </fieldset>
      </form>

      <CommentDesk
        eventId={eventId}
        on={desk.commentsOn}
        role={desk.role}
        onChanged={async () => setDesk(await getAppDesk({ data: eventId }))}
      />

      <MessageDesk
        eventId={eventId}
        on={desk.messagesOn}
        role={desk.role}
        onChanged={async () => setDesk(await getAppDesk({ data: eventId }))}
      />
    </div>
  );
}
