/** What a conference session is, and when it starts and ends. Pure rules, shared by the desk and the server. */

import { toDatetimeLocal } from "./format.ts";

/** In the order the desk lists them. The keys are stored, so a key is never renamed or removed. */
export const SESSION_KIND_KEYS = [
  "check_in",
  "breakfast",
  "welcome",
  "conference",
  "talk",
  "panel",
  "workshop",
  "poster_session",
  "break",
  "lunch",
  "tour",
  "prayer",
  "confession",
  "mass",
  "reception",
  "dinner",
  "closing",
  "other",
] as const;
export type SessionKind = (typeof SESSION_KIND_KEYS)[number];

const LABELS: Record<SessionKind, string> = {
  check_in: "Check-in",
  breakfast: "Breakfast",
  welcome: "Welcome",
  conference: "Conference",
  talk: "Talk",
  panel: "Panel discussion",
  workshop: "Workshop",
  poster_session: "Poster session",
  break: "Break",
  lunch: "Lunch",
  tour: "Tour",
  prayer: "Prayer",
  confession: "Confession",
  mass: "Mass",
  reception: "Reception",
  dinner: "Dinner",
  closing: "Closing remarks",
  other: "Other",
};

export const SESSION_KINDS = SESSION_KIND_KEYS.map((key) => ({ key, label: LABELS[key] }));

/** A session saved without a type is a talk. */
export function sessionKind(key: string | null | undefined): SessionKind {
  return SESSION_KIND_KEYS.find((kind) => kind === key) ?? "talk";
}

export function sessionKindLabel(key: string | null | undefined): string {
  return LABELS[sessionKind(key)];
}

/** The type as the public program names it. Blank for a talk, and for "Other", whose title says what it is. */
export function publicKindLabel(key: string | null | undefined): string {
  const kind = sessionKind(key);
  return kind === "talk" || kind === "other" ? "" : LABELS[kind];
}

/** A talk or an "Other" has to be given a title. Any other type is its own title when none is typed. */
export function kindNeedsTitle(kind: SessionKind): boolean {
  return kind === "talk" || kind === "other";
}

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(Z|[+-]\d{2}:\d{2})$/;

/** The message to show, or null when the times can be saved. A blank value means no time. */
export function sessionTimesProblem(startsAt: string, endsAt: string): string | null {
  const valid = (value: string) => INSTANT.test(value) && !Number.isNaN(new Date(value).getTime());
  if (startsAt && !valid(startsAt)) return "That start time is not valid.";
  if (endsAt && !valid(endsAt)) return "That end time is not valid.";
  if (endsAt && !startsAt) return "Give the session a start time as well as an end time.";
  if (endsAt && new Date(endsAt).getTime() <= new Date(startsAt).getTime()) return "The end must be after the start.";
  return null;
}

/**
 * The days a conference runs, as YYYY-MM-DD in its own time zone. Empty when it has no start.
 * A session is on one of these days, so a one-day conference never asks for a date.
 */
export function conferenceDays(
  startsAt: string | null | undefined,
  endsAt: string | null | undefined,
  timeZone: string,
): string[] {
  if (!startsAt) return [];
  const first = toDatetimeLocal(startsAt, timeZone).slice(0, 10);
  // An end at exactly midnight belongs to the day before.
  const last = endsAt
    ? toDatetimeLocal(new Date(new Date(endsAt).getTime() - 1).toISOString(), timeZone).slice(0, 10)
    : first;
  const days = [first];
  const next = new Date(`${first}T00:00:00Z`);
  while (days.length < 31) {
    next.setUTCDate(next.getUTCDate() + 1);
    const day = next.toISOString().slice(0, 10);
    if (day > last) break;
    days.push(day);
  }
  return days;
}
