/** The public page's facts as plain text, for the email a person gets after paying. Pure rules; no database. */

import { announcementPlainText, publicCopyHtml } from "../crm/announcement-html.ts";
import { programDays, undatedKicker, type ConferenceItem, type SessionFacts } from "../crm/conference-page.ts";
import type { PublicDetail } from "../crm/event-detail-rules.ts";

export type ConferenceInfo = {
  title: string;
  isConference: boolean;
  subtitle: string | null;
  summary: string | null;
  whenLabel: string | null;
  location: string | null;
  pageUrl: string | null;
  program: ConferenceItem[];
  sessionFacts: Record<string, SessionFacts>;
  timeZone: string;
  speakers: { name: string; role: string | null }[];
  details: PublicDetail[];
};

/** Plain words of public copy. Paragraphs, list items and web addresses in HTML are kept. */
export function copyText(raw: string | null | undefined): string {
  const html = publicCopyHtml(raw);
  if (!html) return (raw ?? "").trim();
  return html
    .replace(/<a\b[^>]*\bhref="(https?:[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_all, href: string, label: string) =>
      announcementPlainText(label) === announcementPlainText(href) ? href : `${label} (${href})`,
    )
    .split(/<br\s*\/?>|<\/(?:p|li|h[1-6]|div|tr|ul|ol|blockquote)>/i)
    .map((part) => announcementPlainText(part))
    .filter(Boolean)
    .join("\n");
}

function programLines(info: ConferenceInfo): string[] {
  const line = (kicker: string | undefined, item: ConferenceItem) =>
    [kicker, [item.title, item.subtitle?.trim()].filter(Boolean).join(", ")].filter(Boolean).join(": ");
  const days = programDays(info.program, info.sessionFacts, info.timeZone);
  if (days) {
    return days.flatMap((day, index) => [
      ...(index > 0 ? [""] : []),
      ...(days.length > 1 ? [day.heading] : []),
      ...day.talks.map(({ talk, time }) => line(talk.featured ? `${time}, keynote` : time, talk)),
    ]);
  }
  return info.program
    .filter((item) => item.kind === "article")
    .map((talk) => line(undatedKicker(talk, info.sessionFacts[talk.id], info.timeZone), talk));
}

/** A heading and its lines, with a blank line before each part. */
export function conferenceLines(info: ConferenceInfo): string[] {
  const lines = [info.isConference ? "ABOUT THE CONFERENCE" : "ABOUT THE EVENT", "", info.title];
  const part = (title: string, body: string[]) => {
    if (body.length) lines.push("", ...(title ? [title] : []), ...body);
  };
  part("", [copyText(info.subtitle)].filter(Boolean));
  part("", [copyText(info.summary)].filter(Boolean));
  part(
    "",
    [
      info.whenLabel?.trim() ? `When: ${info.whenLabel.trim()}` : "",
      info.location?.trim() ? `Where: ${info.location.trim()}` : "",
    ].filter(Boolean),
  );
  part("Program", programLines(info));
  part("Speakers", info.speakers.map((person) => [person.name, person.role?.trim()].filter(Boolean).join(", ")));
  // Ticket prices stay out: the receipt says what this person paid.
  for (const detail of info.details) part(detail.title, [copyText(detail.body)].filter(Boolean));
  part("", info.pageUrl ? [`Latest details: ${info.pageUrl}`] : []);
  return lines;
}
