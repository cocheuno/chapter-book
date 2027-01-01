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
    const text = section("async function issueAppLink", "export const makeAppLink");
    assert.equal(text.includes("${hashInviteToken(token)}"), true);
    assert.equal(text.includes("${token}, "), false);
  });

  it("is cleared by Forget and by the after-event purge", () => {
    assert.equal(read("forget.ts").includes("await removeAppData(tx, chapterId, { personId });"), true);
    assert.equal(
      read("registration-desk.ts").includes("await removeAppData(tx, member.chapterId, { eventId: data.eventId });"),
      true,
    );
  });
});
