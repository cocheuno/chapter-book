import { createFileRoute, Link } from "@tanstack/react-router";
import { Crumbs } from "@/components/crumbs";
import { Gated } from "@/components/gate";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/field";
import {
  applyRegistrationChanges,
  cancelAttendee,
  cancelRegistration,
  clearRegistrationReview,
  dismissRegistrationChanges,
  markRegistrationPaid,
  refundRegistration,
  exportBadges,
  exportCatererCounts,
  exportHousingList,
  exportRegistrationAttendees,
  getConfirmationEmail,
  getConsentDetail,
  getRegistrationDesk,
  markPaperConsent,
  mintConsentLink,
  purgeConsentDetails,
  releaseLapsedHolds,
  renameAttendee,
} from "@/lib/crm/registration-desk";
import { downloadCsv } from "@/lib/crm/download-csv";
import { formatWhen } from "@/lib/crm/format";
import { confirmationLabel } from "@/lib/mail/mail-rules";
import { paymentStateLabel } from "@/lib/payments/payment-link-rules";
import {
  DIETARY_TAGS,
  LODGING,
  roomShareAnswer,
  type DietaryKey,
  type LodgingKey,
} from "@/lib/payments/registration-details";
import { formatCents } from "@/lib/payments/pricing";
import {
  deskFilter,
  deskSearch,
  housingInfoEmails,
  isActiveRegistration,
  uniqueEmails,
  type DeskFilter,
} from "@/lib/payments/registration-desk";
import { replaceAppLink } from "@/lib/crm/attendee-app";
import { rememberVisit, useListHref } from "@/lib/nav/nav-store";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/events/$eventId/registrations")({ component: RegistrationsPage });

type Desk = Awaited<ReturnType<typeof getRegistrationDesk>>;
type Registration = Desk["registrations"][number];
type Attendee = Registration["attendees"][number];

const FILTERS: { id: DeskFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "active", label: "Active" },
  { id: "awaiting_payment", label: "Awaiting payment" },
  { id: "cancelled", label: "Cancelled" },
  { id: "needs_look", label: "Needs a look" },
  { id: "consent_missing", label: "Consent missing" },
];

type ConsentDetail = NonNullable<Awaited<ReturnType<typeof getConsentDetail>>>;

function statusTone(status: string): "ok" | "warn" | "muted" {
  if (isActiveRegistration(status)) return "ok";
  if (status === "cancelled" || status === "expired" || status === "refunded") return "warn";
  return "muted";
}

function RegistrationsPage() {
  return (
    <Gated>
      <RegistrationsInner />
    </Gated>
  );
}

function RegistrationsInner() {
  const { eventId } = Route.useParams();
  const eventsHref = useListHref("events", "/events");
  const [data, setData] = useState<Desk | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState<DeskFilter>("active");
  const [search, setSearch] = useState("");
  const [renameId, setRenameId] = useState<string | null>(null);
  const [givenName, setGivenName] = useState("");
  const [familyName, setFamilyName] = useState("");
  const [newHolder, setNewHolder] = useState<boolean | null>(null);
  const [holderEmail, setHolderEmail] = useState("");

  const load = useCallback(() => {
    return getRegistrationDesk({ data: eventId }).then(setData);
  }, [eventId]);

  useEffect(() => {
    let gone = false;
    setFailed(false);
    load().catch((err) => {
      if (gone) return;
      setFailed(true);
      toast.error(err instanceof Error ? err.message : "Could not load");
    });
    return () => {
      gone = true;
    };
  }, [load]);

  useEffect(() => {
    const label = data?.event.title?.trim();
    if (!label) return;
    rememberVisit({ kind: "event", id: eventId, label, href: `/events/${eventId}` });
  }, [data, eventId]);

  async function run(work: () => Promise<unknown>, success: string) {
    setBusy(true);
    try {
      await work();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save");
      setBusy(false);
      return;
    }
    toast.success(success);
    try {
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not load");
    } finally {
      setBusy(false);
      setRenameId(null);
    }
  }

  if (!data) return <p className="text-muted">{failed ? "Could not load registrations." : "Loading…"}</p>;

  const canEdit = data.role !== "viewer";
  const pendingChangeIds = data.registrations.flatMap((registration) =>
    registration.attendees.flatMap((attendee) =>
      "changes" in attendee && attendee.changes.length > 0 ? [attendee.id] : [],
    ),
  );
  const housingEmails = housingInfoEmails(
    data.registrations.map((registration) => ({
      status: registration.status,
      holdLapsed: registration.holdLapsed,
      purchaserEmail: "purchaserEmail" in registration ? registration.purchaserEmail : "",
      attendees: registration.attendees.map((attendee) => ({
        cancelled: attendee.cancelled,
        email: "email" in attendee ? attendee.email : null,
        wantsHousingInfo: "details" in attendee && attendee.details?.housingInfo === true,
      })),
    })),
  );
  const visible = data.registrations.filter((registration) => {
    const attendees = registration.attendees.map((attendee) =>
      "review" in attendee
        ? attendee
        : { review: false, cancelled: attendee.cancelled },
    );
    return (
      deskFilter(
        {
          status: registration.status,
          needsReview: "needsReview" in registration ? registration.needsReview : null,
          attendees,
        },
        filter,
      ) &&
      deskSearch(
        {
          code: registration.code,
          purchaserName: registration.purchaserName,
          purchaserEmail: "purchaserEmail" in registration ? registration.purchaserEmail : "",
          attendees: registration.attendees,
        },
        search,
      )
    );
  });

  return (
    <div className="mx-auto max-w-3xl space-y-8">
      <header className="space-y-3">
        <Crumbs
          trail={[
            { label: "Events", to: eventsHref },
            { label: data.event.title, to: `/events/${eventId}` },
            { label: "Registrations" },
          ]}
        />
        <div className="flex flex-wrap gap-4">
          <Link to="/events/$eventId/registration" params={{ eventId }} className="text-sm text-bronze hover:underline">
            Registration setup
          </Link>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="font-display text-3xl">{data.event.title}</h1>
          <Badge tone={data.event.switchOn ? "ok" : "muted"}>
            {data.event.switchOn ? "Registration is on" : "Registration is off"}
          </Badge>
        </div>
      </header>

      <dl className="grid gap-3 sm:grid-cols-3">
        <Count label="Active registrations" value={data.totals.activeRegistrations} />
        <Count label="Active attendees" value={data.totals.activeAttendees} />
        <Count label="Since yesterday" value={data.totals.sinceYesterday} />
      </dl>

      <section className="space-y-3">
        <h2 className="font-display text-xl">Parts</h2>
        <CountTable
          headers={["Part", "Capacity", "Taken", "Held", "Left"]}
          rows={data.parts.map((part) => [
            part.title,
            part.capacity == null ? "No limit" : part.capacity,
            part.taken,
            part.held,
            part.left == null ? "No limit" : part.left,
          ])}
          empty="No parts yet."
        />
      </section>

      <section className="space-y-3">
        <h2 className="font-display text-xl">Tickets</h2>
        <CountTable
          headers={["Ticket", "Kind", "Active attendees"]}
          rows={data.tickets.map((ticket) => [ticket.name, ticket.kind.replaceAll("_", " "), ticket.count])}
          empty="No tickets yet."
        />
      </section>

      <section className="space-y-3">
        <h2 className="font-display text-xl">Meals</h2>
        <CountTable
          headers={["Meal", "Dietary", "Count"]}
          rows={data.meals.map((meal) => [meal.partTitle, meal.dietary, meal.count])}
          empty="No meals yet."
        />
      </section>

      {data.drift.length > 0 ? (
        <div className="space-y-2">
          {data.drift.map((part) => (
            <p key={part.id} className="rounded-xl border border-danger/40 bg-danger/10 p-4 text-sm">
              {part.title} shows {part.taken} taken; active attendees add up to {part.counted}.
            </p>
          ))}
        </div>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {FILTERS.map((item) => (
          <Button
            key={item.id}
            type="button"
            variant={filter === item.id ? "primary" : "secondary"}
            onClick={() => setFilter(item.id)}
          >
            {item.label}
          </Button>
        ))}
      </div>
      <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search code, name, or email" />

      {canEdit ? (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="secondary"
            disabled={busy}
            onClick={() => {
              void run(() => releaseLapsedHolds({ data: eventId }), "Lapsed holds released");
            }}
          >
            Release lapsed holds
          </Button>
          {pendingChangeIds.length ? (
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={() => {
                if (!window.confirm("Apply all changes for this event?")) return;
                void run(
                  () => applyRegistrationChanges({ data: { eventId, attendeeIds: pendingChangeIds } }),
                  "Changes applied",
                );
              }}
            >
              Apply all changes
            </Button>
          ) : null}
          <Button
            type="button"
            variant="secondary"
            disabled={busy}
            onClick={() => {
              const emails = uniqueEmails(
                data.registrations
                  .filter((registration) => isActiveRegistration(registration.status) && !registration.holdLapsed)
                  .map((registration) => ("purchaserEmail" in registration ? registration.purchaserEmail : null)),
              );
              void run(async () => {
                await navigator.clipboard.writeText(emails.join(", "));
              }, `Copied ${emails.length}`);
            }}
          >
            Copy emails
          </Button>
          <Button
            type="button"
            variant="secondary"
            disabled={busy || housingEmails.length === 0}
            onClick={() => {
              void run(async () => {
                await navigator.clipboard.writeText(housingEmails.join(", "));
              }, `Copied ${housingEmails.length}`);
            }}
          >
            Copy housing emails ({housingEmails.length})
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              void run(async () => {
                downloadCsv(await exportRegistrationAttendees({ data: eventId }));
              }, "Exported");
            }}
          >
            Export attendees
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              void run(async () => {
                downloadCsv(await exportCatererCounts({ data: eventId }));
              }, "Exported");
            }}
          >
            Export caterer counts
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              void run(async () => {
                downloadCsv(await exportBadges({ data: eventId }));
              }, "Exported");
            }}
          >
            Export badges
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              void run(async () => {
                downloadCsv(await exportHousingList({ data: eventId }));
              }, "Exported");
            }}
          >
            Housing list (CSV)
          </Button>
        </div>
      ) : null}

      {data.role === "admin" ? (
        <div className="space-y-2">
          <Button
            type="button"
            variant="secondary"
            disabled={!data.event.purgeReady || busy}
            onClick={() => {
              if (
                !window.confirm(
                  "Delete, for every attendee of this event: emergency contacts, medical notes, dietary needs and allergies, accessibility needs, notes, roommate names, guardians' phone and email, and attendee app links, people-list entries, comments, photos and private messages? The attendee app is turned off for good. Names, tickets, payments, housing nights, and signed consent names and dates stay.",
                )
              ) {
                return;
              }
              void (async () => {
                setBusy(true);
                try {
                  const cleared = await purgeConsentDetails({ data: { eventId } });
                  toast.success(
                    `Deleted for ${cleared.attendees} attendees and ${cleared.consents} consents`,
                  );
                  await load();
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : "Could not save");
                } finally {
                  setBusy(false);
                  setRenameId(null);
                }
              })();
            }}
          >
            Delete health and emergency details
          </Button>
          {!data.event.purgeReady ? (
            <p className="text-sm text-muted">Available 30 days after the event's last day.</p>
          ) : null}
        </div>
      ) : null}

      {visible.length === 0 ? <p className="text-muted">No registrations match.</p> : null}
      <div className="space-y-4">
        {visible.map((registration) => (
          <RegistrationCard
            key={registration.id}
            eventId={eventId}
            registration={registration}
            canEdit={canEdit}
            appOn={data.event.appOn}
            busy={busy}
            renameId={renameId}
            givenName={givenName}
            familyName={familyName}
            onGivenName={setGivenName}
            onFamilyName={setFamilyName}
            onStartRename={(attendee) => {
              setRenameId(attendee.id);
              setGivenName(attendee.givenName);
              setFamilyName(attendee.familyName);
              setNewHolder(null);
              setHolderEmail("");
            }}
            newHolder={newHolder}
            holderEmail={holderEmail}
            onNewHolder={setNewHolder}
            onHolderEmail={setHolderEmail}
            onStopRename={() => setRenameId(null)}
            onSaveRename={(attendeeId) => {
              if (newHolder === null) return;
              void run(
                () =>
                  renameAttendee({
                    data: {
                      eventId,
                      attendeeId,
                      givenName,
                      familyName,
                      newHolder,
                      ...(newHolder ? { email: holderEmail.trim() } : {}),
                    },
                  }),
                newHolder ? "Ticket given to the new person" : "Name saved",
              );
            }}
            onCancelAttendee={(attendee) => {
              const name = `${attendee.givenName} ${attendee.familyName}`.trim();
              if (!window.confirm(`Cancel ${name}?`)) return;
              void run(() => cancelAttendee({ data: { eventId, attendeeId: attendee.id } }), "Attendee cancelled");
            }}
            onCancelRegistration={() => {
              const message =
                registration.status === "pending"
                  ? "Check Stripe first: was this paid? Cancel anyway?"
                  : `Cancel registration ${registration.code}? It has ${registration.attendees.length} attendees.`;
              if (!window.confirm(message)) {
                return;
              }
              void run(
                () => cancelRegistration({ data: { eventId, registrationId: registration.id } }),
                "Registration cancelled",
              );
            }}
            onClearReview={() => {
              void run(
                () => clearRegistrationReview({ data: { eventId, registrationId: registration.id } }),
                "Review cleared",
              );
            }}
            onMarkPaid={(fields) => {
              void (async () => {
                setBusy(true);
                try {
                  const payload = {
                    eventId,
                    registrationId: registration.id,
                    amount: fields.amount,
                    method: fields.method,
                    ...(fields.method === "stripe" ? { stripePaymentId: fields.stripePaymentId } : {}),
                    ...(fields.method === "check" ? { checkNumber: fields.checkNumber } : {}),
                    ...(fields.note.trim() ? { note: fields.note.trim() } : {}),
                  };
                  try {
                    await markRegistrationPaid({ data: payload });
                  } catch (err) {
                    const message = err instanceof Error ? err.message : "Could not save";
                    if (message.startsWith("The total is ") && window.confirm(`${message} Record anyway?`)) {
                      await markRegistrationPaid({ data: { ...payload, amountConfirmed: true } });
                    } else {
                      toast.error(message);
                      return;
                    }
                  }
                  toast.success("Marked paid");
                  await load();
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : "Could not save");
                } finally {
                  setBusy(false);
                }
              })();
            }}
            onRefund={(fields) => {
              const offline = registration.paidMethod === "check" || registration.paidMethod === "cash";
              const question = offline
                ? "Refunded by check or cash — cancel this registration?"
                : "Refunded in Stripe — cancel this registration?";
              if (!window.confirm(question)) return;
              void run(
                () =>
                  refundRegistration({
                    data: {
                      eventId,
                      registrationId: registration.id,
                      ...(offline
                        ? fields.checkNumber.trim()
                          ? { checkNumber: fields.checkNumber.trim() }
                          : {}
                        : fields.stripeRefundId.trim()
                          ? { stripeRefundId: fields.stripeRefundId.trim() }
                          : {}),
                    },
                  }),
                "Registration refunded",
              );
            }}
            onApplyChanges={(attendeeId) => {
              void run(
                () => applyRegistrationChanges({ data: { eventId, attendeeIds: [attendeeId] } }),
                "Changes applied",
              );
            }}
            onDismissChanges={(attendeeId) => {
              void run(
                () => dismissRegistrationChanges({ data: { eventId, attendeeId } }),
                "Changes dismissed",
              );
            }}
            onRefresh={() => {
              void load();
            }}
            onCopyEmail={() => {
              void run(async () => {
                const email = await getConfirmationEmail({ data: { eventId, registrationId: registration.id } });
                if (!email) throw new Error("No confirmation email.");
                await navigator.clipboard.writeText(`To: ${email.to}\nSubject: ${email.subject}\n\n${email.body}`);
              }, "Copied");
            }}
          />
        ))}
      </div>
    </div>
  );
}

function Count({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-xl border border-line bg-surface p-4">
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="font-display text-2xl tabular-nums">{value}</dd>
    </div>
  );
}

function CountTable({ headers, rows, empty }: { headers: string[]; rows: (string | number)[][]; empty: string }) {
  if (!rows.length) return <p className="text-muted">{empty}</p>;
  return (
    <table className="w-full border-collapse text-sm">
      <thead>
        <tr className="border-b border-line text-left text-ink-soft">
          {headers.map((header) => (
            <th key={header} className="py-2 pr-2 font-medium">
              {header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, index) => (
          <tr key={index} className="border-b border-line">
            {row.map((cell, cellIndex) => (
              <td key={cellIndex} className="py-2 pr-2">
                {cell}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function isViewerAttendee(attendee: Attendee): attendee is Extract<Attendee, { needsCare: boolean }> {
  return "needsCare" in attendee;
}

function AttendeeDetails({ attendee }: { attendee: Exclude<Attendee, { needsCare: boolean }> }) {
  const details = attendee.details;
  const lines: string[] = [];
  if (details?.badgeName) lines.push(`Badge: ${details.badgeName}`);
  if (details?.position) lines.push(details.position);
  const place = [details?.city, details?.state].filter(Boolean).join(", ");
  if (place) lines.push(place);
  const tags = (details?.dietaryTags ?? [])
    .map((key) => DIETARY_TAGS[key as DietaryKey])
    .filter(Boolean);
  if (tags.length) lines.push(tags.join(", "));
  if (details?.lodging && details.lodging in LODGING) {
    const nights = details.nights.length ? ` (${details.nights.join(", ")})` : "";
    lines.push(`${LODGING[details.lodging as LodgingKey]}${nights}`);
  }
  if (details) {
    const roomShare = roomShareAnswer(details);
    if (roomShare) lines.push(`Room share: ${roomShare}`);
    if (details.roommate) lines.push(`Roommate: ${details.roommate}`);
    lines.push(`Parking: ${details.parking ? "Yes" : "No"}`);
  }
  if (details?.housingInfo) lines.push("Wants housing information");
  if (details?.notes) lines.push(details.notes);
  const emergency = [attendee.emergencyName, attendee.emergencyPhone].filter(Boolean).join(" · ");
  if (!lines.length && !emergency) return null;
  return (
    <div className="text-sm text-muted">
      {lines.map((line, index) => (
        <p key={`${index}-${line}`}>{line}</p>
      ))}
      {emergency ? <p>Emergency: {emergency}</p> : null}
    </div>
  );
}

function RegistrationCard({
  eventId,
  registration,
  canEdit,
  appOn,
  busy,
  renameId,
  givenName,
  familyName,
  onGivenName,
  onFamilyName,
  newHolder,
  holderEmail,
  onNewHolder,
  onHolderEmail,
  onStartRename,
  onStopRename,
  onSaveRename,
  onCancelAttendee,
  onCancelRegistration,
  onClearReview,
  onMarkPaid,
  onRefund,
  onApplyChanges,
  onDismissChanges,
  onCopyEmail,
  onRefresh,
}: {
  registration: Registration;
  canEdit: boolean;
  appOn: boolean;
  busy: boolean;
  renameId: string | null;
  givenName: string;
  familyName: string;
  onGivenName: (value: string) => void;
  onFamilyName: (value: string) => void;
  newHolder: boolean | null;
  holderEmail: string;
  onNewHolder: (value: boolean) => void;
  onHolderEmail: (value: string) => void;
  onStartRename: (attendee: Attendee) => void;
  onStopRename: () => void;
  onSaveRename: (attendeeId: string) => void;
  onCancelAttendee: (attendee: Attendee) => void;
  onCancelRegistration: () => void;
  onClearReview: () => void;
  onMarkPaid: (fields: {
    amount: string;
    method: "stripe" | "check" | "cash";
    stripePaymentId: string;
    checkNumber: string;
    note: string;
  }) => void;
  onRefund: (fields: { stripeRefundId: string; checkNumber: string }) => void;
  onApplyChanges: (attendeeId: string) => void;
  onDismissChanges: (attendeeId: string) => void;
  onCopyEmail: () => void;
  onRefresh: () => void;
  eventId: string;
}) {
  const [linkFor, setLinkFor] = useState<string | null>(null);
  const [linkUrl, setLinkUrl] = useState("");
  const [paperFor, setPaperFor] = useState<string | null>(null);
  const [paperName, setPaperName] = useState("");
  const [paperPhone, setPaperPhone] = useState("");
  const [detailFor, setDetailFor] = useState<string | null>(null);
  const [appLink, setAppLink] = useState<{ attendeeId: string; url: string } | null>(null);
  const [detail, setDetail] = useState<ConsentDetail | null>(null);
  const [payOpen, setPayOpen] = useState(false);
  const [payAmount, setPayAmount] = useState(() => formatCents(registration.totalCents));
  const [payMethod, setPayMethod] = useState<"stripe" | "check" | "cash">("stripe");
  const [stripePaymentId, setStripePaymentId] = useState("");
  const [checkNumber, setCheckNumber] = useState("");
  const [receiptNote, setReceiptNote] = useState("");
  const [refundId, setRefundId] = useState("");
  const [refundCheck, setRefundCheck] = useState("");
  const offlinePaid = registration.paidMethod === "check" || registration.paidMethod === "cash";
  const noteLabel = payMethod === "cash" ? "Who received it (required)" : "Note";
  const unpaid = registration.status === "free" || registration.status === "pending";

  return (
    <article className="space-y-3 rounded-xl border border-line bg-surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-display text-xl">{registration.code}</p>
            <Badge tone={registration.holdLapsed ? "warn" : statusTone(registration.status)}>
              {registration.holdLapsed ? "Hold lapsed" : paymentStateLabel(registration.status)}
            </Badge>
            {registration.status === "paid" && registration.paidMethod === "check" ? (
              <span className="text-sm text-muted">
                Paid by check{registration.paidCheckNumber ? ` ${registration.paidCheckNumber}` : ""}
              </span>
            ) : null}
            {registration.status === "paid" && registration.paidMethod === "cash" ? (
              <span className="text-sm text-muted">Paid in cash</span>
            ) : null}
          </div>
          <p className="text-sm text-muted">{formatCents(registration.totalCents)}</p>
          {registration.status === "paid" && registration.netPaidCents !== registration.totalCents ? (
            <p className="text-sm font-medium text-amber-800">
              Paid {formatCents(registration.netPaidCents)} of {formatCents(registration.totalCents)}
            </p>
          ) : null}
          <p className="text-sm text-muted">{formatWhen(registration.createdAt, "date")}</p>
          <p>
            {"purchaserEmail" in registration
              ? `${registration.purchaserName} · ${registration.purchaserEmail}`
              : registration.purchaserName}
          </p>
          {"needsReview" in registration && registration.needsReview ? (
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm text-danger">{registration.needsReview}</p>
              {canEdit ? (
                <Button type="button" variant="ghost" className="min-h-8 px-2" disabled={busy} onClick={onClearReview}>
                  Reviewed
                </Button>
              ) : null}
            </div>
          ) : null}
          {confirmationLabel(registration.confirmationStatus) ? (
            <p className="text-sm text-muted">{confirmationLabel(registration.confirmationStatus)}</p>
          ) : null}
        </div>
        {canEdit ? (
          <div className="flex flex-wrap gap-2">
            {unpaid ? (
              <Button type="button" variant="secondary" disabled={busy} onClick={onCancelRegistration}>
                Cancel registration
              </Button>
            ) : null}
            {registration.status === "pending" || registration.status === "expired" ? (
              payOpen ? (
                <div className="space-y-2">
                  {registration.status === "expired" ? (
                    <p className="text-sm text-ink-soft">
                      The hold expired and the seat was released. Marking paid puts this person back, even if the event is now full.
                    </p>
                  ) : null}
                  <label className="block text-sm text-ink-soft">
                    Amount
                    <Input
                      value={payAmount}
                      inputMode="decimal"
                      aria-label="Amount"
                      onChange={(event) => setPayAmount(event.target.value)}
                    />
                  </label>
                  <label className="block text-sm text-ink-soft">
                    How was it paid?
                    <Select
                      value={payMethod}
                      aria-label="How was it paid?"
                      onChange={(event) => setPayMethod(event.target.value as "stripe" | "check" | "cash")}
                    >
                      <option value="stripe">Stripe</option>
                      <option value="check">Check</option>
                      <option value="cash">Cash</option>
                    </Select>
                  </label>
                  {payMethod === "stripe" ? (
                    <label className="block text-sm text-ink-soft">
                      Stripe payment ID
                      <Input
                        value={stripePaymentId}
                        aria-label="Stripe payment ID"
                        placeholder="pi_"
                        onChange={(event) => setStripePaymentId(event.target.value)}
                      />
                    </label>
                  ) : null}
                  {payMethod === "check" ? (
                    <label className="block text-sm text-ink-soft">
                      Check number
                      <Input
                        value={checkNumber}
                        aria-label="Check number"
                        maxLength={40}
                        onChange={(event) => setCheckNumber(event.target.value)}
                      />
                    </label>
                  ) : null}
                  <label className="block text-sm text-ink-soft">
                    {noteLabel}
                    <Input
                      value={receiptNote}
                      maxLength={200}
                      aria-label={noteLabel}
                      onChange={(event) => setReceiptNote(event.target.value)}
                    />
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={busy}
                      onClick={() =>
                        onMarkPaid({ amount: payAmount, method: payMethod, stripePaymentId, checkNumber, note: receiptNote })
                      }
                    >
                      Mark paid
                    </Button>
                    <Button type="button" variant="ghost" disabled={busy} onClick={() => setPayOpen(false)}>
                      Cancel
                    </Button>
                  </div>
                </div>
              ) : (
                <Button type="button" variant="secondary" disabled={busy} onClick={() => setPayOpen(true)}>
                  {registration.status === "expired" ? "Mark paid (hold expired)" : "Mark paid"}
                </Button>
              )
            ) : null}
            {registration.status === "paid" ? (
              offlinePaid ? (
                <div className="space-y-2">
                  <label className="block text-sm text-ink-soft">
                    Refund check number
                    <Input
                      value={refundCheck}
                      aria-label="Refund check number"
                      maxLength={40}
                      onChange={(event) => setRefundCheck(event.target.value)}
                    />
                  </label>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => onRefund({ stripeRefundId: "", checkNumber: refundCheck })}
                  >
                    Refunded by check or cash — cancel
                  </Button>
                </div>
              ) : (
                <div className="space-y-2">
                  <label className="block text-sm text-ink-soft">
                    Stripe refund ID
                    <Input
                      value={refundId}
                      aria-label="Stripe refund ID"
                      placeholder="re_"
                      onChange={(event) => setRefundId(event.target.value)}
                    />
                  </label>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => onRefund({ stripeRefundId: refundId, checkNumber: "" })}
                  >
                    Refunded in Stripe — cancel
                  </Button>
                </div>
              )
            ) : null}
            <Button type="button" variant="ghost" disabled={busy} onClick={onCopyEmail}>
              Copy confirmation email
            </Button>
          </div>
        ) : null}
      </div>
      <ul className="space-y-3">
        {registration.attendees.map((attendee) => (
          <li key={attendee.id} className={attendee.cancelled ? "text-muted line-through" : ""}>
            {renameId === attendee.id ? (
              <form
                className="flex flex-wrap items-center gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  onSaveRename(attendee.id);
                }}
              >
                <Input value={givenName} onChange={(event) => onGivenName(event.target.value)} aria-label="Given name" />
                <Input value={familyName} onChange={(event) => onFamilyName(event.target.value)} aria-label="Family name" />
                <fieldset className="w-full space-y-1 text-sm">
                  <label className="flex items-center gap-2">
                    <input
                      type="radio"
                      name={`holder-${attendee.id}`}
                      checked={newHolder === false}
                      onChange={() => onNewHolder(false)}
                    />
                    Same person, fix the name
                  </label>
                  <label className="flex items-center gap-2">
                    <input
                      type="radio"
                      name={`holder-${attendee.id}`}
                      checked={newHolder === true}
                      onChange={() => onNewHolder(true)}
                    />
                    The ticket now belongs to a different person
                  </label>
                </fieldset>
                {newHolder ? (
                  <div className="w-full space-y-1">
                    <Input
                      type="email"
                      value={holderEmail}
                      onChange={(event) => onHolderEmail(event.target.value)}
                      placeholder="New person's email (optional)"
                      aria-label="New person's email"
                    />
                    <p className="text-sm text-muted">
                      The new person gets their own contact record: the one with this email, or a new one. The earlier
                      person's email, badge name, affiliation, dietary and accessibility needs, emergency contact and
                      other answers are removed from this ticket, so ask the new person for theirs. The earlier
                      attendee app link stops opening, and what was written and shared in the app is deleted,
                      comments, photos and private messages included.
                    </p>
                  </div>
                ) : null}
                <Button type="submit" disabled={busy || newHolder === null}>
                  Save
                </Button>
                <Button type="button" variant="ghost" disabled={busy} onClick={onStopRename}>
                  Cancel
                </Button>
              </form>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p>
                    {attendee.givenName} {attendee.familyName}
                    {isViewerAttendee(attendee) ? (
                      attendee.needsCare ? (
                        <span className="ml-2">
                          <Badge tone="warn">Needs care</Badge>
                        </span>
                      ) : null
                    ) : attendee.review ? (
                      <span className="ml-2">
                        <Badge tone="warn">check</Badge>
                      </span>
                    ) : null}
                  </p>
                  <p className="text-sm text-muted">{attendee.tickets.join(", ") || "No ticket"}</p>
                  {isViewerAttendee(attendee) ? null : (
                    <>
                      {attendee.dietary ? <p className="text-sm text-muted">{attendee.dietary}</p> : null}
                      <AttendeeDetails attendee={attendee} />
                    </>
                  )}
                </div>
                {canEdit && isActiveRegistration(registration.status) && !attendee.cancelled ? (
                  <div className="flex gap-2">
                    <Button type="button" variant="ghost" disabled={busy} onClick={() => onStartRename(attendee)}>
                      Rename
                    </Button>
                    {unpaid ? (
                      <Button type="button" variant="ghost" disabled={busy} onClick={() => onCancelAttendee(attendee)}>
                        Cancel
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            )}
            {isViewerAttendee(attendee) || !attendee.changesWaiting ? null : (
              <p className="text-sm">Changes waiting for an editor</p>
            )}
            {isViewerAttendee(attendee) || attendee.changes.length === 0 ? null : (
              <div className="space-y-2">
                <p className="text-sm font-medium">Changes to review</p>
                <ul className="space-y-1">
                  {attendee.changes.map((line) => (
                    <li key={line.field} className="text-sm">
                      {line.label}: {line.stored} → {line.typed}
                    </li>
                  ))}
                </ul>
                {canEdit ? (
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={busy}
                      onClick={() => onApplyChanges(attendee.id)}
                    >
                      Apply
                    </Button>
                    <Button type="button" variant="ghost" disabled={busy} onClick={() => onDismissChanges(attendee.id)}>
                      Dismiss
                    </Button>
                  </div>
                ) : null}
              </div>
            )}
            {isViewerAttendee(attendee) || !attendee.isMinor ? null : (
              <p className={attendee.consentOnFile ? "text-sm font-medium text-ok" : "text-sm font-medium text-danger"}>
                {attendee.consentOnFile ? "Consent on file" : "Consent missing"}
              </p>
            )}
            {!isViewerAttendee(attendee) && canEdit && attendee.isMinor && !attendee.cancelled ? (
              <div className="flex flex-wrap gap-2">
                {attendee.consentOnFile ? (
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      void getConsentDetail({ data: { eventId, attendeeId: attendee.id } })
                        .then((row) => {
                          if (!row) {
                            toast.error("No consent on file.");
                            return;
                          }
                          setDetail(row);
                          setDetailFor(attendee.id);
                        })
                        .catch((err) => toast.error(err instanceof Error ? err.message : "Could not load consent"));
                    }}
                  >
                    View consent
                  </Button>
                ) : (
                  <>
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => {
                        void mintConsentLink({ data: { eventId, attendeeId: attendee.id } })
                          .then(async (result) => {
                            const url = `${window.location.origin}${result.path}`;
                            setLinkFor(attendee.id);
                            setLinkUrl(url);
                            try {
                              await navigator.clipboard.writeText(url);
                            } catch {
                              // The field below still shows the link.
                            }
                            toast.success("Consent link copied");
                          })
                          .catch((err) => toast.error(err instanceof Error ? err.message : "Could not make a consent link"));
                      }}
                    >
                      Copy consent link
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => {
                        setPaperFor(attendee.id);
                        setPaperName("");
                        setPaperPhone("");
                      }}
                    >
                      Mark paper consent received
                    </Button>
                  </>
                )}
              </div>
            ) : null}
            {linkFor === attendee.id ? <Input readOnly value={linkUrl} aria-label="Consent link" /> : null}
            {appOn && canEdit && !attendee.cancelled ? (
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  if (!window.confirm("Make a new app link for this attendee? Links they already have will stop working. If they use messages, they turn them on again and start with an empty list.")) {
                    return;
                  }
                  void replaceAppLink({ data: { eventId, attendeeId: attendee.id } })
                    .then(async (result) => {
                      const url = `${window.location.origin}${result.path}`;
                      setAppLink({ attendeeId: attendee.id, url });
                      try {
                        await navigator.clipboard.writeText(url);
                        toast.success("App link copied. Send it only to this attendee.");
                      } catch {
                        toast.success("App link made. Copy it from the box below.");
                      }
                    })
                    .catch((err) => toast.error(err instanceof Error ? err.message : "Could not make an app link"));
                }}
              >
                New app link
              </Button>
            ) : null}
            {appLink?.attendeeId === attendee.id ? <Input readOnly value={appLink.url} aria-label="App link" /> : null}
            {paperFor === attendee.id ? (
              <form
                className="flex flex-wrap items-center gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  void markPaperConsent({
                    data: {
                      eventId,
                      attendeeId: attendee.id,
                      guardianName: paperName,
                      guardianPhone: paperPhone,
                    },
                  })
                    .then(() => {
                      setPaperFor(null);
                      toast.success("Paper consent received");
                      onRefresh();
                    })
                    .catch((err) => toast.error(err instanceof Error ? err.message : "Could not save consent"));
                }}
              >
                <Input
                  value={paperName}
                  onChange={(event) => setPaperName(event.target.value)}
                  aria-label="Guardian name"
                  placeholder="Guardian name"
                  required
                />
                <Input
                  value={paperPhone}
                  onChange={(event) => setPaperPhone(event.target.value)}
                  aria-label="Guardian phone"
                  placeholder="Guardian phone"
                  required
                />
                <Button type="submit" disabled={busy}>
                  Save paper consent
                </Button>
              </form>
            ) : null}
            {detailFor === attendee.id && detail ? (
              <dl className="space-y-1 text-sm">
                <div>Guardian: {detail.guardianName}</div>
                <div>Phone: {detail.guardianPhone}</div>
                {detail.guardianEmail ? <div>Email: {detail.guardianEmail}</div> : null}
                {detail.relationship ? <div>Relationship: {detail.relationship}</div> : null}
                {detail.emergencyName || detail.emergencyPhone ? (
                  <div>
                    Emergency: {[detail.emergencyName, detail.emergencyPhone].filter(Boolean).join(" · ")}
                  </div>
                ) : null}
                {detail.medicalNotes ? <div>Medical notes: {detail.medicalNotes}</div> : null}
                <div>Photo release: {detail.photoRelease ? "Yes" : "No"}</div>
                <div>Method: {detail.method}</div>
              </dl>
            ) : null}
          </li>
        ))}
      </ul>
    </article>
  );
}
