import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(dir, "attendee-comments.ts"), "utf8");

function section(name: string): string {
  const from = source.indexOf(`export const ${name} = `);
  assert.ok(from >= 0, name);
  const next = source.indexOf("\nexport ", from + 1);
  return source.slice(from, next === -1 ? undefined : next);
}

describe("attendee comments", () => {
  it("checks the private link, the switch and the registration before anything else", () => {
    for (const name of ["listComments", "postComment", "deleteMyComment", "reportComment"]) {
      assert.equal(section(name).includes("await openComments(data.token)"), true, name);
    }
    assert.match(source, /if \(!opened\.holder\.comments_on\)/);
    assert.match(source, /if \(!opened\.holder\.access\.people\)/);
  });

  it("lets an attendee delete only their own comment", () => {
    assert.equal(section("deleteMyComment").includes("attendee_id = ${holder.attendee_id}"), true);
  });

  it("stores only cleaned photos", () => {
    assert.equal(section("postComment").includes("cleanJpeg("), true);
    assert.equal(section("postComment").includes("${photo.bytes}"), true);
  });

  it("holds the attendee's row and checks the link again before it saves", () => {
    assert.equal(section("postComment").includes("await holdLink(tx, chapterId, holder.attendee_id, data.token)"), true);
    const app = readFileSync(join(dir, "attendee-app.ts"), "utf8");
    assert.equal(app.includes("await holdLink(tx, chapterId, holder.attendee_id, data.token)"), true);
    assert.equal(readFileSync(join(dir, "attendee-app-data.ts"), "utf8").includes("for update of a"), true);
  });

  it("keeps the desk to editors, and the switch to admins", () => {
    for (const name of ["listDeskComments", "getDeskPhoto", "removeComment"]) {
      assert.equal(section(name).includes("assertEditor(m.role)"), true, name);
    }
    assert.equal(section("setAppComments").includes("assertAdmin(m.role)"), true);
  });

  it("is cleared by Forget and by the after-event purge", () => {
    const data = readFileSync(join(dir, "attendee-app-data.ts"), "utf8");
    assert.equal(data.includes("delete from attendee_comments where"), true);
  });
});
