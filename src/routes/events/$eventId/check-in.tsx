import { createFileRoute } from "@tanstack/react-router";
import { Crumbs } from "@/components/crumbs";
import { Gated } from "@/components/gate";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { listInvites, updateParticipation, walkUpCheckIn } from "@/lib/crm/actions";
import { closedTicketStops } from "@/lib/payments/registration-rules";
import { rememberVisit, useListHref } from "@/lib/nav/nav-store";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/events/$eventId/check-in")({
  // A scanned ticket opens this page at one attendee.
  validateSearch: (search: Record<string, unknown>): { ticket?: string } =>
    typeof search.ticket === "string" && search.ticket ? { ticket: search.ticket.slice(0, 64) } : {},
  component: CheckInPage,
});

function CheckInPage() {
  return (
    <Gated>
      <CheckInInner />
    </Gated>
  );
}

function CheckInInner() {
  const { eventId } = Route.useParams();
  const { ticket } = Route.useSearch();
  const navigate = Route.useNavigate();
  const eventsHref = useListHref("events", "/events");
  const [data, setData] = useState<Awaited<ReturnType<typeof listInvites>> | null>(null);
  const [q, setQ] = useState("");
  const [walk, setWalk] = useState({ name: "", email: "" });
  const [showWalk, setShowWalk] = useState(false);

  function load() {
    listInvites({ data: eventId }).then(setData);
  }
  useEffect(load, [eventId]);
  const eventTitle = data?.title?.trim() ?? "";
  useEffect(() => {
    if (!eventTitle) return;
    rememberVisit({ kind: "event", id: eventId, label: eventTitle, href: `/events/${eventId}` });
  }, [eventTitle, eventId]);
  const people = useMemo(() => {
    const all = data?.people ?? [];
    const list = ticket ? all.filter((p) => p.attendeeId === ticket) : all;
    const qq = q.trim().toLowerCase();
    if (!qq) return list;
    return list.filter((p) => (p.display_name ?? "").toLowerCase().includes(qq));
  }, [data, q, ticket]);
  const scanned = ticket ? data?.people.find((p) => p.attendeeId === ticket) : undefined;
  const attended = data?.people.filter((p) => p.guest_status === "attended").reduce((a, p) => a + p.party_size, 0) ?? 0;

  return (
    <div className="mx-auto max-w-lg space-y-4">
      <Crumbs
        trail={[
          { label: "Events", to: eventsHref },
          ...(eventTitle ? [{ label: eventTitle, to: `/events/${eventId}` }] : []),
          { label: "Check in" },
        ]}
      />
      <h1 className="font-display text-3xl">Check in</h1>
      <p className="text-lg tabular-nums text-bronze">{attended} attended</p>
      {ticket ? (
        <div className="space-y-3 rounded-xl border border-line bg-surface p-4">
          <p className={scanned?.closedTicket ? "font-medium text-danger" : "font-medium"}>
            {!data
              ? "Looking up this ticket…"
              : scanned
                ? scanned.closedTicket
                  ? `Do not admit on this ticket: ${scanned.closedTicket}`
                  : "Scanned ticket"
                : "This ticket is not on the check-in list. It may have been cancelled, or not paid in time."}
          </p>
          <Button variant="secondary" onClick={() => void navigate({ search: {} })}>
            Show everyone
          </Button>
        </div>
      ) : (
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name" autoFocus />
      )}
      <Button variant="secondary" className="w-full" onClick={() => setShowWalk((v) => !v)}>
        Walk-up
      </Button>
      {showWalk && (
        <form
          className="space-y-2 rounded-xl border border-line bg-surface p-4"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              const guest = { eventId, displayName: walk.name, email: walk.email };
              let r = await walkUpCheckIn({ data: guest });
              if (r.stopped) {
                if (!window.confirm(`${walk.name} had a ticket: ${r.stopped}. Check them in anyway?`)) return;
                r = await walkUpCheckIn({ data: { ...guest, admitAnyway: true } });
              }
              toast.success(r.alreadyInvited ? "Checked in — they were already on the list." : "Checked in");
              setWalk({ name: "", email: "" });
              setShowWalk(false);
              load();
            } catch (err) {
              toast.error(err instanceof Error ? err.message : "Could not check in");
            }
          }}
        >
          <Input value={walk.name} onChange={(e) => setWalk({ ...walk, name: e.target.value })} placeholder="Name" required />
          <Input value={walk.email} onChange={(e) => setWalk({ ...walk, email: e.target.value })} placeholder="Email (optional)" />
          <Button type="submit" className="w-full">
            Add and mark attended
          </Button>
        </form>
      )}
      <ul className="space-y-2">
        {people.map((p) => (
          <li key={p.id} className="flex items-center justify-between gap-3 rounded-xl border border-line bg-surface px-4 py-3">
            <div>
              <p className="font-medium">
                {p.display_name}
                {p.registrationPayment ? ` · ${p.registrationPayment}` : ""}
              </p>
              <p className="text-sm text-muted">
                {[p.coming_to_mass ? "Mass" : null, p.coming_to_dinner ? "Dinner" : null, p.coming_to_lecture ? "Lecture" : null]
                  .filter(Boolean)
                  .join(" · ") || p.kind_key}
                {p.party_size > 1 ? ` · group of ${p.party_size}` : ""}
              </p>
              {p.closedTicket && !ticket && !closedTicketStops(p.closedTicket, p.guest_status) ? (
                <p className="text-sm text-danger">Ticket {p.closedTicket}</p>
              ) : null}
            </div>
            {p.consentMissing ? (
              <span className="text-sm font-medium text-danger">Do not admit: consent missing</span>
            ) : p.guest_status === "attended" ? (
              <span className="text-sm font-medium text-ok">Attended</span>
            ) : p.closedTicket && (ticket || closedTicketStops(p.closedTicket, p.guest_status)) ? (
              <span className="text-sm font-medium text-danger">Do not admit: ticket {p.closedTicket}</span>
            ) : (
              <Button
                onClick={async () => {
                  try {
                    await updateParticipation({ data: { id: p.id, guestStatus: "attended" } });
                  } catch (err) {
                    toast.error(err instanceof Error ? err.message : "Could not check in");
                  }
                  load();
                }}
              >
                {p.party_size > 1 ? `Mark ${p.party_size}` : "Attended"}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
