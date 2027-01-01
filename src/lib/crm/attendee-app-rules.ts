/** Rules for the attendee app. Pure, shared by the server and the page. */

import {
  programDays,
  undatedKicker,
  type ConferenceItem,
  type SessionFacts,
} from "./conference-page.ts";
import { publicKindLabel, sessionKind, type SessionKind } from "./session-rules.ts";

/** An attendee keeps this many links, so a phone and a computer can both stay open. */
export const APP_LINKS_KEPT = 5;
export const ABOUT_MAX = 120;
export const ASK_MAX = 160;

export type AppAccess = {
  /** "valid" shows the check-in code. "awaiting_payment" shows why there is none yet. */
  ticket: "valid" | "awaiting_payment";
  /** May see the people list, and join it. */
  people: boolean;
};

/** What an attendee's link opens. Null when the link should open nothing. */
export function appAccess(attendee: {
  cancelled: boolean;
  status: string;
  holdLapsed: boolean;
  isMinor: boolean;
}): AppAccess | null {
  if (attendee.cancelled) return null;
  if (attendee.status === "paid" || attendee.status === "free") return { ticket: "valid", people: !attendee.isMinor };
  if (attendee.status === "pending" && !attendee.holdLapsed) return { ticket: "awaiting_payment", people: false };
  return null;
}

export type AppProfile = { listed: boolean; about: string; askAbout: string; showEmail: boolean };

function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/** An email can only be shown when the registration has one for this attendee. */
export function cleanProfile(input: AppProfile, hasEmail: boolean): AppProfile {
  return {
    listed: input.listed,
    about: oneLine(input.about).slice(0, ABOUT_MAX),
    askAbout: oneLine(input.askAbout).slice(0, ASK_MAX),
    showEmail: input.showEmail && hasEmail,
  };
}

export type AppPerson = {
  id: string;
  name: string;
  about: string;
  askAbout: string;
  email: string | null;
  me: boolean;
  /** Has turned messages on. */
  messages: boolean;
};

function fold(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

/** Every typed word has to appear somewhere in the person's entry. */
export function searchPeople<T extends Pick<AppPerson, "name" | "about" | "askAbout">>(people: T[], query: string): T[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return people;
  return people.filter((person) => {
    const text = fold(`${person.name} ${person.about} ${person.askAbout}`);
    return words.every((word) => text.includes(word));
  });
}

/** The message to show, or null when the map link can be saved. Blank means no link. */
export function mapUrlProblem(value: string): string | null {
  const text = value.trim();
  if (!text) return null;
  try {
    if (new URL(text).protocol === "https:") return null;
  } catch {
    // Not a web address. Fall through to the message.
  }
  return "Enter a map link that starts with https://";
}

/** The editor's own link, or a map search for the venue. */
export function mapHref(mapUrl: string | null | undefined, location: string | null | undefined): string | null {
  const own = mapUrl?.trim() ?? "";
  if (own && mapUrlProblem(own) === null) return own;
  const place = oneLine(location ?? "");
  return place ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}` : null;
}

/**
 * What the check-in code opens: the staff check-in desk, at this attendee.
 * It is not the attendee's private link, so a photo of the code gives no one their app.
 */
export function ticketUrl(origin: string, eventId: string, attendeeId: string): string {
  const url = new URL(`/events/${encodeURIComponent(eventId)}/check-in`, origin);
  url.searchParams.set("ticket", attendeeId);
  return url.toString();
}

export type AppSession = {
  id: string;
  time: string;
  title: string;
  /** "Lunch" or "Panel discussion". Blank for a talk, and when the title already says it. */
  kind: string;
  speaker: string;
  room: string;
  summary: string | null;
  /** May be added to "My schedule". Meals, breaks and check-in may not. */
  canSave: boolean;
};
export type AppDay = { key: string; heading: string; sessions: AppSession[] };

const NOT_SAVED: readonly SessionKind[] = ["check_in", "breakfast", "break", "lunch", "dinner"];

/** The program as a list for a phone. One untitled day when some session has no start time yet. */
export function appDays(
  items: ConferenceItem[],
  facts: Record<string, SessionFacts>,
  rooms: Record<string, string>,
  timeZone: string,
): AppDay[] {
  const session = (talk: ConferenceItem, time: string): AppSession => {
    const label = publicKindLabel(facts[talk.id]?.kind);
    return {
      id: talk.id,
      time,
      title: talk.title,
      kind: label.toLowerCase() === oneLine(talk.title).toLowerCase() ? "" : label,
      speaker: oneLine(talk.subtitle ?? ""),
      room: oneLine(rooms[talk.id] ?? ""),
      summary: talk.summary?.trim() ? talk.summary : null,
      canSave: !NOT_SAVED.includes(sessionKind(facts[talk.id]?.kind)),
    };
  };
  const days = programDays(items, facts, timeZone);
  if (days) {
    return days.map((day) => ({
      key: day.key,
      heading: day.heading,
      sessions: day.talks.map(({ talk, time }) => session(talk, time)),
    }));
  }
  const talks = items.filter((item) => item.kind === "article");
  if (talks.length === 0) return [];
  return [
    {
      key: "all",
      heading: "",
      sessions: talks.map((talk) =>
        session(talk, talk.when_label?.trim() || undatedKicker(talk, facts[talk.id], timeZone) || ""),
      ),
    },
  ];
}

/** Sessions saved on this phone. Anything unreadable counts as none saved. */
export function readSaved(stored: string | null): string[] {
  if (!stored) return [];
  try {
    const value: unknown = JSON.parse(stored);
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string").slice(0, 500) : [];
  } catch {
    return [];
  }
}

export function toggleSaved(saved: string[], id: string): string[] {
  return saved.includes(id) ? saved.filter((other) => other !== id) : [...saved, id];
}

/** The home-screen entry for one link, so the icon opens that attendee's app. */
export function appManifest(title: string, startPath: string) {
  return {
    name: title,
    short_name: "Conference",
    start_url: startPath,
    scope: startPath,
    display: "standalone",
    background_color: "#f4efe6",
    theme_color: "#1A1612",
    icons: [
      { src: "/app/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/app/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
  };
}
