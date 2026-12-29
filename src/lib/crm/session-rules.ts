/** What a conference session is, and when it starts and ends. Pure rules, shared by the desk and the server. */

export const SESSION_KIND_KEYS = ["check_in", "conference", "mass", "dinner", "talk"] as const;
export type SessionKind = (typeof SESSION_KIND_KEYS)[number];

const LABELS: Record<SessionKind, string> = {
  check_in: "Check-in",
  conference: "Conference",
  mass: "Mass",
  dinner: "Dinner",
  talk: "Talk",
};

export const SESSION_KINDS = SESSION_KIND_KEYS.map((key) => ({ key, label: LABELS[key] }));

/** A session saved without a type is a talk. */
export function sessionKind(key: string | null | undefined): SessionKind {
  return SESSION_KIND_KEYS.find((kind) => kind === key) ?? "talk";
}

export function sessionKindLabel(key: string | null | undefined): string {
  return LABELS[sessionKind(key)];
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
