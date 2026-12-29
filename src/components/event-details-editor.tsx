import { ConfirmRemove } from "@/components/confirm-remove";
import { CopyPreview } from "@/components/copy-preview";
import { TicketPriceList } from "@/components/event-details";
import { Button } from "@/components/ui/button";
import { Field, Input, Textarea } from "@/components/ui/field";
import { DETAIL_HEADINGS } from "@/lib/crm/event-detail-rules";
import {
  addEventDetail,
  getEventDetails,
  moveEventDetail,
  removeEventDetail,
  saveEventDetail,
} from "@/lib/crm/event-details";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";

type Desk = Awaited<ReturnType<typeof getEventDetails>>;
type Detail = Desk["details"][number];

export function EventDetailsEditor({
  eventId,
  canEdit,
  pageSlug,
}: {
  eventId: string;
  canEdit: boolean;
  pageSlug: string | null;
}) {
  const [desk, setDesk] = useState<Desk | null>(null);
  const [heading, setHeading] = useState("");
  const [openId, setOpenId] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    try {
      setDesk(await getEventDetails({ data: eventId }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not open cost and logistics");
    }
  }
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eventId]);

  async function run(action: () => Promise<unknown>, failed: string): Promise<boolean> {
    setBusy(true);
    try {
      await action();
      await load();
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : failed);
      return false;
    } finally {
      setBusy(false);
    }
  }

  const details = desk?.details ?? [];
  const hasTickets = details.some((detail) => detail.kind === "tickets");

  return (
    <section className="rounded-xl border border-line bg-surface p-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 className="font-display text-xl">Cost and logistics</h2>
        {pageSlug ? (
          <a
            href={`/p/${pageSlug}#logistics`}
            className="text-sm text-bronze underline-offset-2 hover:underline"
          >
            Open the public page
          </a>
        ) : null}
      </div>
      <p className="mt-1 text-sm text-ink-soft">
        What people need to know before they come: cost, parking, meals, hotels, and anything else. Each entry shows on
        the public page once it has details.
      </p>
      {!pageSlug ? (
        <p className="mt-1 text-sm text-ink-soft">
          This event has no public web page now. Tick Web page above to show these.
        </p>
      ) : null}
      {!desk ? <p className="mt-3 text-muted">Opening…</p> : null}
      {desk && details.length === 0 ? <p className="mt-3 text-sm text-muted">Nothing here yet.</p> : null}
      <ul className="mt-4 space-y-3">
        {details.map((detail, index) => (
          <li key={detail.id} className="rounded-lg border border-line p-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="font-medium">{detail.title}</p>
                <p className="line-clamp-2 text-sm text-ink-soft">{describe(detail, desk?.prices ?? [])}</p>
              </div>
              {canEdit ? (
                <div className="flex flex-wrap gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    aria-label={`Move ${detail.title} up`}
                    disabled={busy || index === 0}
                    onClick={() =>
                      void run(
                        () => moveEventDetail({ data: { eventId, detailId: detail.id, direction: "up" } }),
                        "Could not move the entry",
                      )
                    }
                  >
                    Up
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    aria-label={`Move ${detail.title} down`}
                    disabled={busy || index === details.length - 1}
                    onClick={() =>
                      void run(
                        () => moveEventDetail({ data: { eventId, detailId: detail.id, direction: "down" } }),
                        "Could not move the entry",
                      )
                    }
                  >
                    Down
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    aria-label={`${openId === detail.id ? "Close" : "Edit"} ${detail.title}`}
                    onClick={() => setOpenId(openId === detail.id ? "" : detail.id)}
                  >
                    {openId === detail.id ? "Close" : "Edit"}
                  </Button>
                </div>
              ) : null}
            </div>
            {canEdit && openId === detail.id ? (
              <DetailForm
                eventId={eventId}
                detail={detail}
                prices={desk?.prices ?? []}
                busy={busy}
                onSave={async (title, body) => {
                  const saved = await run(
                    () => saveEventDetail({ data: { eventId, detailId: detail.id, title, body } }),
                    "Could not save the entry",
                  );
                  if (!saved) return;
                  toast.success("Saved");
                  setOpenId("");
                }}
                onRemove={async () => {
                  await run(
                    () => removeEventDetail({ data: { eventId, detailId: detail.id } }),
                    "Could not remove the entry",
                  );
                }}
              />
            ) : null}
          </li>
        ))}
      </ul>
      {canEdit && desk ? (
        <>
          <form
            className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-end"
            onSubmit={async (ev) => {
              ev.preventDefault();
              await run(async () => {
                const added = await addEventDetail({ data: { eventId, kind: "text", title: heading } });
                setHeading("");
                setOpenId(added.id);
              }, "Could not add the entry");
            }}
          >
            <div className="flex-1">
              <Field label="New heading">
                <Input
                  value={heading}
                  onChange={(ev) => setHeading(ev.target.value)}
                  list={`detail-headings-${eventId}`}
                  placeholder="Parking"
                  maxLength={120}
                  required
                />
              </Field>
              <datalist id={`detail-headings-${eventId}`}>
                {DETAIL_HEADINGS.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
            </div>
            <Button type="submit" variant="secondary" disabled={busy || !heading.trim()}>
              Add entry
            </Button>
          </form>
          {!hasTickets ? (
            <div className="mt-4">
              <Button
                type="button"
                variant="secondary"
                disabled={busy}
                onClick={() =>
                  void run(
                    () => addEventDetail({ data: { eventId, kind: "tickets" } }),
                    "Could not add the ticket prices",
                  )
                }
              >
                Add ticket prices
              </Button>
              <p className="mt-1 text-xs text-muted">
                Shows the tickets on sale and their prices from Registration setup, on the public page right away. A
                price changed there changes here too.
              </p>
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

function describe(detail: Detail, prices: Desk["prices"]): string {
  const shown =
    detail.kind === "tickets" ? prices.map((ticket) => `${ticket.name} ${ticket.price}`).join(" · ") : "";
  if (shown) return shown;
  if (detail.body?.trim()) return detail.body;
  return detail.kind === "tickets"
    ? "Not shown: no tickets are on sale in Registration setup."
    : "Not shown yet: no details.";
}

function DetailForm({
  eventId,
  detail,
  prices,
  busy,
  onSave,
  onRemove,
}: {
  eventId: string;
  detail: Detail;
  prices: Desk["prices"];
  busy: boolean;
  onSave: (title: string, body: string) => Promise<void>;
  onRemove: () => Promise<void>;
}) {
  const [title, setTitle] = useState(detail.title);
  const [body, setBody] = useState(detail.body ?? "");
  return (
    <form
      className="mt-3 space-y-3"
      onSubmit={(ev) => {
        ev.preventDefault();
        void onSave(title, body);
      }}
    >
      <Field label="Heading">
        <Input value={title} onChange={(ev) => setTitle(ev.target.value)} maxLength={120} required />
      </Field>
      {detail.kind === "tickets" ? (
        <div className="text-sm">
          <TicketPriceList prices={prices} />
          <p className="mt-1 text-xs text-muted">
            These come from{" "}
            <Link
              to="/events/$eventId/registration"
              params={{ eventId }}
              className="text-bronze underline-offset-2 hover:underline"
            >
              Registration setup
            </Link>
            . Change a price there.
          </p>
        </div>
      ) : null}
      <Field label={detail.kind === "tickets" ? "Note under the prices (optional)" : "Details"}>
        <Textarea value={body} onChange={(ev) => setBody(ev.target.value)} maxLength={20000} />
        <p className="mt-1 text-xs text-muted">
          Press Enter for a new paragraph. A web address that starts with https:// becomes a link. Start with{" "}
          <code>{"<section>"}</code> for HTML.
        </p>
        <CopyPreview value={body} />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy || !title.trim()}>
          Save entry
        </Button>
        <ConfirmRemove
          title={detail.title}
          triggerLabel="Remove entry"
          heading={`Remove ${detail.title}?`}
          description="It comes off the public page. Its text is not kept."
          onConfirm={onRemove}
        />
      </div>
    </form>
  );
}
