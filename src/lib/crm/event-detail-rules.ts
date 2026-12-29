/** Cost and logistics on an event's public page. Pure rules; no database. */

import { formatCents, ticketOnSale } from "../payments/pricing.ts";

export type EventDetailKind = "text" | "tickets";

export type EventDetailRow = {
  id: string;
  kind: EventDetailKind;
  title: string;
  body: string | null;
};

export type DetailTicket = {
  id: string;
  name: string;
  price_cents: number | string;
  active: boolean;
  needs_code: boolean;
  sales_start: Date | string | null;
  sales_end: Date | string | null;
};

export type TicketPrice = { id: string; name: string; price: string };

export type PublicDetail = {
  id: string;
  title: string;
  body: string | null;
  prices: TicketPrice[];
};

export const TICKETS_TITLE = "Cost";

/** Offered while an editor types a heading. Any other heading works too. */
export const DETAIL_HEADINGS: readonly string[] = [
  "What the ticket includes",
  "Refunds and transfers",
  "Check-in",
  "Directions",
  "Parking",
  "Public transportation",
  "Meals",
  "Hotels",
  "Accessibility",
  "Mass and confession",
  "What to bring",
  "Questions",
];

function iso(value: Date | string | null): string | null {
  return value instanceof Date ? value.toISOString() : value;
}

/** Tickets on sale now that need no code, with the price the register form charges. */
export function ticketPrices(tickets: readonly DetailTicket[], now: Date): TicketPrice[] {
  return tickets
    .filter(
      (ticket) =>
        !ticket.needs_code &&
        ticketOnSale(
          { active: ticket.active, sales_start: iso(ticket.sales_start), sales_end: iso(ticket.sales_end) },
          now,
        ),
    )
    .map((ticket) => {
      const cents = Number(ticket.price_cents);
      return { id: ticket.id, name: ticket.name, price: cents > 0 ? formatCents(cents) : "Free" };
    });
}

/** What visitors see. An entry with nothing under its heading stays off the page. */
export function publicDetails(
  rows: readonly EventDetailRow[],
  tickets: readonly DetailTicket[],
  now: Date,
): PublicDetail[] {
  return rows
    .map((row) => ({
      id: row.id,
      title: row.title,
      body: row.body?.trim() || null,
      prices: row.kind === "tickets" ? ticketPrices(tickets, now) : [],
    }))
    .filter((detail) => detail.body !== null || detail.prices.length > 0);
}

/** The ids with one entry moved a step. The first cannot go up, nor the last down. */
export function moveDetail(ids: readonly string[], id: string, direction: "up" | "down"): string[] {
  const next = [...ids];
  const index = next.indexOf(id);
  const target = direction === "up" ? index - 1 : index + 1;
  const neighbor = next[target];
  if (index < 0 || neighbor === undefined) return next;
  next[index] = neighbor;
  next[target] = id;
  return next;
}

/** Plain text cut at web addresses, so the page can link them. A closing period or bracket is not part of one. */
export function linkParts(text: string): { text: string; href: string | null }[] {
  const parts: { text: string; href: string | null }[] = [];
  let at = 0;
  for (const match of text.matchAll(/https?:\/\/[^\s<>"]+/gi)) {
    const url = match[0].replace(/[.,;:!?)\]'’”]+$/, "");
    if (!/^https?:\/\/./i.test(url)) continue;
    if (match.index > at) parts.push({ text: text.slice(at, match.index), href: null });
    parts.push({ text: url, href: url });
    at = match.index + url.length;
  }
  if (at < text.length) parts.push({ text: text.slice(at), href: null });
  return parts;
}
