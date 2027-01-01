import { createFileRoute, Link } from "@tanstack/react-router";
import { ConfirmRemove } from "@/components/confirm-remove";
import { Crumbs } from "@/components/crumbs";
import { TaskAssigneeSelect } from "@/components/task-assignee";
import { Gated } from "@/components/gate";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { EventDetailsEditor } from "@/components/event-details-editor";
import { ConferencePublicEditor } from "@/components/conference-public-editor";
import { checklistPlan, missingChecklistItems } from "@/lib/crm/checklist";
import { ADMISSIONS, hatLabel, OCCASIONS } from "@/lib/crm/constants";
import { downloadCsv } from "@/lib/crm/download-csv";
import { getEventWebPage, setEventWebPage } from "@/lib/crm/event-page";
import { DEFAULT_TZ, formatWhen, fromDatetimeLocal, toDatetimeLocal } from "@/lib/crm/format";
import {
  addMissingChecklistItems,
  addProgramPiece,
  cloneEvent,
  closeDoor,
  exportAttendeeEmails,
  exportNametags,
  getEvent,
  listClergy,
  listParishes,
  reopenDoor,
  setTaskDueOn,
  setTaskStatus,
  updateEvent,
} from "@/lib/crm/actions";
import { listAssignees, setTaskAssignee } from "@/lib/crm/task-assign";
import { rememberVisit, useListHref } from "@/lib/nav/nav-store";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/events/$eventId/")({ component: EventPage });

function EventPage() {
  return (
    <Gated>
      <EventInner />
    </Gated>
  );
}

function EventInner() {
  const { eventId } = Route.useParams();
  const eventsHref = useListHref("events", "/events");
  const [data, setData] = useState<Awaited<ReturnType<typeof getEvent>> | null>(null);
  const [clergy, setClergy] = useState<{ id: string; display_name: string }[]>([]);
  const [parishes, setParishes] = useState<{ id: string; name: string }[]>([]);
  const [pieceKind, setPieceKind] = useState("lecture");
  const [pieceTitle, setPieceTitle] = useState("");
  const [webPage, setWebPage] = useState<{ id: string; slug: string | null; published: boolean } | null>(null);
  const [assignees, setAssignees] = useState<{ userId: string; name: string }[]>([]);
  const [emailOpen, setEmailOpen] = useState(false);
  const [emailWho, setEmailWho] = useState<"yes" | "came" | "open">("yes");
  const [emailBusy, setEmailBusy] = useState(false);
  const [emailResult, setEmailResult] = useState<{
    included: number;
    optedOut: number;
    missing: { personId: string; displayName: string }[];
  } | null>(null);
  const latestId = useRef(eventId);
  if (latestId.current !== eventId) {
    latestId.current = eventId;
    setData(null);
    setWebPage(null);
    setAssignees([]);
    setEmailOpen(false);
    setEmailWho("yes");
    setEmailBusy(false);
    setEmailResult(null);
  }

  function load() {
    const id = eventId;
    setData(null);
    setWebPage(null);
    getEvent({ data: id }).then((d) => {
      if (latestId.current !== id) return;
      setData(d);
      if (d.role === "viewer") {
        setAssignees([]);
        return;
      }
      listAssignees()
        .then((rows) => {
          if (latestId.current !== id) return;
          setAssignees(rows);
        })
        .catch(() => {
          if (latestId.current === id) setAssignees([]);
        });
    });
    getEventWebPage({ data: id }).then((page) => {
      if (latestId.current !== id) return;
      setWebPage(page);
    });
    listClergy().then(setClergy);
    listParishes().then(setParishes);
  }
  useEffect(load, [eventId]);
  useEffect(() => {
    if (!data) return;
    const event = data.event as { id?: string; title?: string | null };
    if (event.id !== eventId) return;
    const label = String(event.title ?? "").trim();
    if (!label) return;
    rememberVisit({ kind: "event", id: eventId, label, href: `/events/${eventId}` });
  }, [data, eventId]);
  if (!data) return <p className="text-muted">Loading…</p>;
  const e = data.event as Record<string, string | null>;
  const isGold = e.type_key === "gold_mass";
  const slot = (k: string) => data.slots.find((s) => s.slot_key === k);
  const attending = data.counts.filter((c) => c.guest_status === "attending" || c.guest_status === "attended").reduce((a, c) => a + c.n, 0);
  const declined = data.counts.find((c) => c.guest_status === "declined")?.n ?? 0;
  const waiting = data.counts.filter((c) => c.guest_status === "no_response" || c.guest_status === "invited").reduce((a, c) => a + c.n, 0);
  const plan = data.checklistStart ? checklistPlan(e.type_key ?? "", data.checklistStart) : [];
  const missing = data.checklistStart
    ? missingChecklistItems(
        e.type_key ?? "",
        data.checklistStart,
        data.tasks.map((task) => task.checklist_key),
      )
    : [];

  return (
    <div className="space-y-8">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Crumbs trail={[{ label: "Events", to: eventsHref }, { label: String(e.title ?? "") }]} />
          <div className="flex flex-wrap gap-2">
            <Badge tone="bronze">{isGold ? "Gold Mass" : "Conference"}</Badge>
            <Badge>{e.status}</Badge>
            <Badge tone={e.admission === "private" ? "warn" : "ok"}>
              {e.admission === "private" ? "Private" : "Free"}
            </Badge>
          </div>
          <h1 className="mt-2 font-display text-3xl">{e.title}</h1>
          <p className="text-ink-soft">
            {e.starts_at ? formatWhen(e.starts_at, "full", e.timezone || DEFAULT_TZ) : "Date TBA"} · {e.venue_name} {e.venue_detail}
          </p>
          {e.celebrant_name && <p className="text-sm">Celebrant: {e.celebrant_name}</p>}
          {data.companion && (
            <p className="mt-1 text-sm">
              Also that weekend:{" "}
              <Link to="/events/$eventId" params={{ eventId: data.companion.id }} className="text-bronze hover:underline">
                {data.companion.title}
              </Link>
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Link to="/events/$eventId/invites" params={{ eventId }}>
            <Button>Invites</Button>
          </Link>
          <Link to="/events/$eventId/report" params={{ eventId }}>
            <Button variant="secondary">Report</Button>
          </Link>
          <Link to="/events/$eventId/check-in" params={{ eventId }}>
            <Button variant="secondary">Check in</Button>
          </Link>
          <Link to="/events/$eventId/registration" params={{ eventId }}>
            <Button variant="secondary">Registration setup</Button>
          </Link>
          <Link to="/events/$eventId/registrations" params={{ eventId }}>
            <Button variant="secondary">Registrations</Button>
          </Link>
          <Link to="/events/$eventId/app" params={{ eventId }}>
            <Button variant="secondary">Attendee app</Button>
          </Link>
        </div>
      </header>

      <div className="flex flex-wrap gap-2 text-sm">
        <Badge tone="ok">{attending} attending</Badge>
        <Badge>{waiting} no response</Badge>
        <Badge tone="warn">{declined} declined</Badge>
      </div>

      <section className="grid gap-6 lg:grid-cols-[1fr_18rem]">
        <div className="space-y-4 rounded-xl border border-line bg-surface p-4">
          <h2 className="font-display text-xl">Planning</h2>
          {data.role !== "viewer" ? (
            <TitleForm key={e.title ?? ""} eventId={eventId} title={e.title ?? ""} onSaved={load} />
          ) : null}
          <Field label="Status">
            <Select
              value={e.status ?? "planning"}
              onChange={async (ev) => {
                try {
                  await updateEvent({ data: { id: eventId, status: ev.target.value } });
                  load();
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : "Could not update");
                }
              }}
            >
              {["idea", "planning", "confirmed", "complete", "cancelled"].map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Admission">
            <Select
              value={e.admission ?? "free"}
              onChange={async (ev) => {
                try {
                  await updateEvent({ data: { id: eventId, admission: ev.target.value as "free" | "private" } });
                  load();
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : "Could not update");
                }
              }}
            >
              {ADMISSIONS.map((a) => (
                <option key={a.key} value={a.key}>
                  {a.label}
                </option>
              ))}
            </Select>
          </Field>
          {!isGold && data.role !== "viewer" ? (
            <TimesForm
              key={`${e.starts_at} ${e.ends_at}`}
              eventId={eventId}
              startsAt={e.starts_at}
              endsAt={e.ends_at}
              timeZone={e.timezone || DEFAULT_TZ}
              onSaved={load}
            />
          ) : null}
          {isGold && (
            <>
              <Field label="When">
                <Input
                  key={e.starts_at ?? "none"}
                  type="datetime-local"
                  defaultValue={e.starts_at ? toDatetimeLocal(e.starts_at, e.timezone || DEFAULT_TZ) : ""}
                  onBlur={(ev) => {
                    const v = ev.target.value;
                    if (v) {
                      updateEvent({
                        data: { id: eventId, startsAt: fromDatetimeLocal(v, e.timezone || DEFAULT_TZ) },
                      })
                        .then(() => {
                          toast.success("Saved");
                          load();
                        })
                        .catch((err) => {
                          toast.error(err instanceof Error ? err.message : "Could not save");
                        });
                    }
                  }}
                />
              </Field>
              <Field label="Occasion">
                <Select
                  defaultValue={slot("liturgical_occasion")?.text_value ?? "st_albert"}
                  onChange={(ev) => updateEvent({ data: { id: eventId, occasion: ev.target.value } }).then(load)}
                >
                  {OCCASIONS.map((o) => (
                    <option key={o.key} value={o.key}>
                      {o.label}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Host parish">
                <Select
                  defaultValue={slot("host_parish")?.organization_id ?? e.venue_organization_id ?? ""}
                  onChange={(ev) =>
                    updateEvent({
                      data: { id: eventId, hostParishId: ev.target.value || null, venueOrganizationId: ev.target.value || null },
                    }).then(load)
                  }
                >
                  <option value="">Choose…</option>
                  {parishes.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Celebrant">
                <Select
                  defaultValue={e.celebrant_id ?? ""}
                  onChange={(ev) => updateEvent({ data: { id: eventId, celebrantId: ev.target.value || null } }).then(load)}
                >
                  <option value="">Not yet</option>
                  {clergy.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.display_name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Homilist">
                <Select
                  key={slot("homilist")?.person_id ?? "none"}
                  defaultValue={slot("homilist")?.person_id ?? ""}
                  onChange={(ev) => updateEvent({ data: { id: eventId, homilistId: ev.target.value || null } }).then(load)}
                >
                  <option value="">Same as celebrant</option>
                  {clergy.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.display_name}
                    </option>
                  ))}
                </Select>
              </Field>
            </>
          )}
          <Field label="Internal notes">
            <Textarea
              defaultValue={e.internal_notes ?? ""}
              onBlur={(ev) => updateEvent({ data: { id: eventId, internalNotes: ev.target.value } })}
            />
          </Field>
        </div>
        <div className="rounded-xl border border-line bg-surface p-4">
          <h2 className="font-display text-xl">Checklist</h2>
          <ul className="mt-3 space-y-2">
            {data.tasks.map((t) => {
              const planned = t.checklist_key ? plan.find((item) => item.key === t.checklist_key) : undefined;
              const offerDate = Boolean(planned && t.status !== "done" && planned.dueOn !== t.due_on);
              return (
                <li key={t.id} className="flex min-h-11 items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="mt-2 size-5 shrink-0"
                    checked={t.status === "done"}
                    onChange={() =>
                      setTaskStatus({ data: { id: t.id, status: t.status === "done" ? "open" : "done" } }).then(load)
                    }
                  />
                  <span className={t.status === "done" ? "text-muted line-through" : ""}>
                    {t.title}
                    {(t.due_on || t.hat || t.assignee_name) && (
                      <span className="block text-xs text-muted tabular-nums">
                        {t.due_on}
                        {t.hat ? ` · ${hatLabel(t.hat)}` : ""}
                        {t.assignee_name ? ` · ${t.assignee_name}` : ""}
                      </span>
                    )}
                    {offerDate && planned && (
                      <span className="block text-xs text-bronze">
                        Checklist date: {planned.dueOn}{" "}
                        <button
                          type="button"
                          className="underline underline-offset-2"
                          onClick={() => setTaskDueOn({ data: { id: t.id, dueOn: planned.dueOn } }).then(load)}
                        >
                          Use this date
                        </button>
                      </span>
                    )}
                  </span>
                  {data.role !== "viewer" ? (
                    <TaskAssigneeSelect
                      assigneeId={t.assignee_user_id}
                      assigneeName={t.assignee_name}
                      assignees={assignees}
                      onChange={(userId) =>
                        setTaskAssignee({ data: { taskId: t.id, userId } })
                          .then(load)
                          .catch((error) => toast.error(error instanceof Error ? error.message : "Could not assign"))
                      }
                    />
                  ) : null}
                </li>
              );
            })}
          </ul>
          {missing.length > 0 && (
            <Button
              type="button"
              variant="secondary"
              className="mt-3"
              onClick={async () => {
                try {
                  const { added } = await addMissingChecklistItems({ data: { eventId } });
                  toast.success(`Added ${added} items`);
                  load();
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : "Could not add checklist items");
                }
              }}
            >
              Add missing checklist items ({missing.length})
            </Button>
          )}
        </div>
      </section>

      <section className="rounded-xl border border-line bg-surface p-4">
        <h2 className="font-display text-xl">Web page</h2>
        <label className="mt-3 flex min-h-11 items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-0.5 size-5"
            checked={Boolean(webPage?.published)}
            onChange={async (ev) => {
              try {
                await setEventWebPage({ data: { eventId, enabled: ev.target.checked } });
                load();
              } catch (err) {
                toast.error(err instanceof Error ? err.message : "Could not update the web page");
              }
            }}
          />
          <span>
            Web page
            <span className="mt-1 block text-ink-soft">
              Puts a page for this gathering on Website. Edit the page there.
            </span>
          </span>
        </label>
        {webPage?.published ? (
          <div className="mt-3 flex flex-wrap gap-4 text-sm">
            <Link to="/website" search={{ item: webPage.id, announce: "" }} className="text-bronze underline-offset-2 hover:underline">
              Edit on Website
            </Link>
            <Link to="/website" search={{ item: "", announce: eventId }} className="text-bronze underline-offset-2 hover:underline">
              New announcement
            </Link>
            {webPage.slug ? (
              <a href={`/p/${webPage.slug}`} className="text-bronze underline-offset-2 hover:underline">
                Open the public page
              </a>
            ) : null}
          </div>
        ) : null}
      </section>

      {!isGold ? <ConferencePublicEditor key={eventId} eventId={eventId} startsAt={e.starts_at} endsAt={e.ends_at} /> : null}

      {isGold ? (
      <section className="rounded-xl border border-line bg-surface p-4">
        <h2 className="font-display text-xl">Program</h2>
        <ul className="mt-2 space-y-1 text-sm">
          {data.pieces.map((p) => (
            <li key={p.id}>
              {p.kind_key}: {p.title} {p.location ? `· ${p.location}` : ""} {p.speaker_name ? `· ${p.speaker_name}` : ""}
            </li>
          ))}
          {data.sessions.map((s) => (
            <li key={s.id}>{s.title}{s.room ? ` · ${s.room}` : ""}</li>
          ))}
        </ul>
        <form
          className="mt-3 flex flex-col gap-2 sm:flex-row"
          onSubmit={async (ev) => {
            ev.preventDefault();
            await addProgramPiece({ data: { eventId, kindKey: pieceKind, title: pieceTitle } });
            setPieceTitle("");
            load();
          }}
        >
          <Select value={pieceKind} onChange={(e) => setPieceKind(e.target.value)}>
            <option value="lecture">Lecture</option>
            <option value="reception">Reception</option>
            <option value="dinner">Dinner</option>
          </Select>
          <Input value={pieceTitle} onChange={(e) => setPieceTitle(e.target.value)} placeholder="Title / notes" />
          <Button type="submit" variant="secondary">
            Add
          </Button>
        </form>
      </section>
      ) : null}

      <EventDetailsEditor
        key={`details-${eventId}`}
        eventId={eventId}
        canEdit={data.role !== "viewer"}
        pageSlug={webPage?.published ? webPage.slug : null}
      />

      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          onClick={async () => {
            const r = await cloneEvent({ data: { eventId } });
            toast.success(r.warnedCelebrant ? "Cloned. Confirm the celebrant is still in this diocese." : "Cloned for next year.");
            window.location.href = `/events/${r.id}`;
          }}
        >
          Clone for next year
        </Button>
        {data.role !== "viewer" ? (
          <>
            <DoorButtons eventId={eventId} startsAt={e.starts_at} door={data.door} onChanged={load} />
            <Button
              variant="ghost"
              onClick={async () => {
                try {
                  downloadCsv(await exportNametags({ data: eventId }));
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : "Could not export");
                }
              }}
            >
              Export nametags
            </Button>
          </>
        ) : null}
        {data.role !== "viewer" ? (
          <Button type="button" variant="ghost" onClick={() => setEmailOpen((open) => !open)}>
            Export attendee emails
          </Button>
        ) : null}
        <a href={`/mail/compose?eventId=${eventId}`}>
          <Button variant="ghost">Write a letter</Button>
        </a>
      </div>
      {emailOpen && data.role !== "viewer" ? (
        <div className="max-w-md space-y-3 rounded-md border border-line bg-surface p-3">
          <Field label="Who">
            <Select
              value={emailWho}
              onChange={(ev) => {
                setEmailWho(ev.target.value as "yes" | "came" | "open");
                setEmailResult(null);
              }}
            >
              <option value="yes">Said yes</option>
              <option value="came">Came</option>
              <option value="open">Everyone who hasn&apos;t declined</option>
            </Select>
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={emailBusy}
              onClick={async () => {
                setEmailBusy(true);
                try {
                  const result = await exportAttendeeEmails({ data: { eventId, who: emailWho, format: "csv" } });
                  setEmailResult(result);
                  if (result.included === 0 || result.csv == null) return;
                  const blob = new Blob(["\ufeff" + result.csv], { type: "text/csv;charset=utf-8" });
                  const a = document.createElement("a");
                  a.href = URL.createObjectURL(blob);
                  a.download = result.filename;
                  a.click();
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : "Could not export");
                } finally {
                  setEmailBusy(false);
                }
              }}
            >
              Download for Outlook (.csv)
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={emailBusy}
              onClick={async () => {
                setEmailBusy(true);
                try {
                  const result = await exportAttendeeEmails({ data: { eventId, who: emailWho, format: "bcc" } });
                  setEmailResult(result);
                  if (result.included === 0 || result.bcc == null) return;
                  await navigator.clipboard.writeText(result.bcc);
                  toast.success(`Copied ${result.included} addresses. Paste them into Bcc.`);
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : "Could not copy");
                } finally {
                  setEmailBusy(false);
                }
              }}
            >
              Copy addresses for Bcc
            </Button>
          </div>
          {emailResult ? (
            <div className="space-y-2 text-sm">
              {emailResult.included === 0 ? <p>No one to export.</p> : null}
              <p>
                {emailResult.included} included. Left out: {emailResult.missing.length} without an email,{" "}
                {emailResult.optedOut} unsubscribed or do not contact.
              </p>
              {emailResult.missing.length > 0 ? (
                <ul>
                  {emailResult.missing.map((person) => (
                    <li key={person.personId}>
                      <Link to="/people/$personId" params={{ personId: person.personId }} className="underline">
                        {person.displayName}
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function TitleForm({ eventId, title, onSaved }: { eventId: string; title: string; onSaved: () => void }) {
  const [value, setValue] = useState(title);
  const [busy, setBusy] = useState(false);
  const next = value.trim();
  return (
    <form
      onSubmit={async (ev) => {
        ev.preventDefault();
        setBusy(true);
        try {
          await updateEvent({ data: { id: eventId, title: next } });
          toast.success("Saved");
          onSaved();
        } catch (err) {
          toast.error(err instanceof Error ? err.message : "Could not save");
        } finally {
          setBusy(false);
        }
      }}
    >
      <Field label="Title">
        <Input value={value} maxLength={200} onChange={(ev) => setValue(ev.target.value)} />
      </Field>
      <p className="mt-1 text-xs text-muted">
        Used in the book, on the registration form and in confirmations. The public web page has its own title.
      </p>
      <Button type="submit" variant="secondary" className="mt-2" disabled={busy || !next || next === title}>
        Save title
      </Button>
    </form>
  );
}

function TimesForm({
  eventId,
  startsAt,
  endsAt,
  timeZone,
  onSaved,
}: {
  eventId: string;
  startsAt: string | null;
  endsAt: string | null;
  timeZone: string;
  onSaved: () => void;
}) {
  const savedStart = startsAt ? toDatetimeLocal(startsAt, timeZone) : "";
  const savedEnd = endsAt ? toDatetimeLocal(endsAt, timeZone) : "";
  const [start, setStart] = useState(savedStart);
  const [end, setEnd] = useState(savedEnd);
  const [busy, setBusy] = useState(false);
  return (
    <form
      onSubmit={async (ev) => {
        ev.preventDefault();
        setBusy(true);
        try {
          await updateEvent({
            data: {
              id: eventId,
              startsAt: fromDatetimeLocal(start, timeZone),
              endsAt: end ? fromDatetimeLocal(end, timeZone) : null,
            },
          });
          toast.success("Saved");
          onSaved();
        } catch (err) {
          toast.error(err instanceof Error ? err.message : "Could not save");
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Starts">
          <Input type="datetime-local" required value={start} onChange={(ev) => setStart(ev.target.value)} />
        </Field>
        <Field label="Ends">
          <Input type="datetime-local" value={end} onChange={(ev) => setEnd(ev.target.value)} />
        </Field>
      </div>
      <p className="mt-1 text-xs text-muted">
        Time zone: {timeZone}. Add to calendar uses these times when the public web page shows the same single day. The
        web page has its own dates.
      </p>
      <Button
        type="submit"
        variant="secondary"
        className="mt-2"
        disabled={busy || (start === savedStart && end === savedEnd)}
      >
        Save times
      </Button>
    </form>
  );
}

function DoorButtons({
  eventId,
  startsAt,
  door,
  onChanged,
}: {
  eventId: string;
  startsAt: string | null;
  door: { waiting: number; undo: number };
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const notStarted = !startsAt || new Date(startsAt).getTime() > Date.now();
  const guests =
    door.waiting === 1 ? "1 guest said yes and is not checked in." : `${door.waiting} guests said yes and are not checked in.`;

  async function run(action: () => Promise<string>, failed: string) {
    setBusy(true);
    try {
      toast.success(await action());
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : failed);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {door.waiting > 0 && !busy ? (
        <ConfirmRemove
          title=""
          triggerLabel="Close door"
          heading="Close the door?"
          description={`${notStarted ? "This gathering has not started yet. " : ""}${guests} They will be marked no-show. You can undo this.`}
          cancelLabel="Keep it open"
          confirmLabel="Mark no-shows"
          triggerClassName="inline-flex min-h-11 items-center justify-center rounded-md border border-line bg-surface px-4 text-sm font-medium text-ink hover:bg-paper-2"
          onConfirm={() =>
            run(async () => {
              const { count } = await closeDoor({ data: eventId });
              return `${count} marked no-show.`;
            }, "Could not close the door")
          }
        />
      ) : (
        <Button type="button" variant="secondary" disabled>
          Close door
        </Button>
      )}
      {door.undo > 0 ? (
        <Button
          type="button"
          variant="secondary"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              const { count } = await reopenDoor({ data: eventId });
              return `${count} set back to attending.`;
            }, "Could not undo")
          }
        >
          Undo close door ({door.undo})
        </Button>
      ) : null}
    </>
  );
}
