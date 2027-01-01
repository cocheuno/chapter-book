import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const read = (name: string) => readFileSync(join(dir, name), "utf8");
const source = read("attendee-app.ts");

function section(start: string, end: string): string {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `${start} … ${end}`);
  return source.slice(from, to);
}

describe("attendee app privacy", () => {
  it("lists only adults who joined, of the same event, with a complete registration", () => {
    const text = section("export const listAppPeople", "export const saveAppProfile");
    for (const rule of [
      "p.listed",
      "not a.is_minor",
      "a.cancelled_at is null",
      "r.status in ('paid', 'free')",
      "p.event_id = ${holder.event_id}",
      "case when p.show_email then a.email end",
      "holder.access.people",
    ]) {
      assert.equal(text.includes(rule), true, rule);
    }
    assert.equal(/phone|dietary|persons/.test(text), false);
  });

  it("shows the public app only for a published page with the app on", () => {
    const text = section("export const getPublicApp", "function originNow");
    assert.equal(text.includes("ap.enabled"), true);
    assert.equal(text.includes("i.published"), true);
    assert.equal(/registration_attendees|attendee_profiles/.test(text), false);
  });

  it("stores only the hash of a link", () => {
    const link = read("attendee-app-link.ts");
    const text = link.slice(link.indexOf("export async function issueAppLink"), link.indexOf("export async function requireEvent"));
    assert.equal(text.includes("${hashInviteToken(token)}"), true);
    assert.equal(text.includes("${token}, "), false);
  });

  it("makes no link after the event's app has been turned off for good", () => {
    assert.equal(section("export const makeAppLink", "export const getAppDesk").includes("for share of ap"), true);
    assert.equal(section("export const replaceAppLink", "return { path };").includes("for share"), true);
    assert.equal(
      section("export const setAttendeeApp", "export const replaceAppLink").includes("data.enabled && (await appTimeOver("),
      true,
    );
  });

  it("is cleared when a ticket goes to a different person, and kept when a name is corrected", () => {
    const desk = read("registration-desk.ts");
    const rename = desk.slice(desk.indexOf("export const renameAttendee"), desk.indexOf("export const markRegistrationPaid"));
    assert.equal(rename.slice(rename.indexOf("if (data.newHolder) {\n        if (personId)"), rename.indexOf("} else {")).includes("moveTicket(tx, {"), true);
    assert.equal(rename.includes("removeAppData("), false);
    const move = read("registration-transfer.ts");
    assert.equal(move.includes("await removeAppData(tx, chapterId, { attendeeId });"), true);
    for (const field of ["dietary", "accessibility", "emergency_name", "emergency_phone", "badge_affiliation"]) {
      assert.equal(move.includes(`${field} = null`), true, field);
    }
  });

  it("is cleared by Forget and by the after-event purge", () => {
    assert.equal(read("registration-desk.ts").includes("await turnAppOff(tx, member.chapterId, data.eventId"), true);
    assert.equal(read("forget.ts").includes("await removeAppData(tx, chapterId, { personId });"), true);
    assert.equal(
      read("registration-desk.ts").includes("await removeAppData(tx, member.chapterId, { eventId: data.eventId });"),
      true,
    );
  });
});
