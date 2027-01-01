import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const read = (name: string) => readFileSync(join(dir, name), "utf8");
const source = read("attendee-messages.ts");

function section(name: string): string {
  const from = source.indexOf(`export const ${name} = `);
  assert.ok(from >= 0, name);
  const next = source.indexOf("\nexport ", from + 1);
  return source.slice(from, next === -1 ? undefined : next);
}

describe("private messages", () => {
  it("open only for someone whose link is their own", () => {
    for (const name of ["listConversations", "readConversation", "sendMessage", "setBlocked", "reportConversation"]) {
      assert.equal(section(name).includes("await openMessages(data.token)"), true, name);
    }
    assert.match(source, /if \(!opened\.holder\.messages_on\)/);
    assert.match(source, /if \(!opened\.holder\.access\.people\)/);
  });

  it("end every earlier link when they are turned on, and the registration page can make no more", () => {
    assert.equal(section("turnOnMessages").includes("issueAppLink(tx, chapterId, holder.attendee_id, true)"), true);
    const link = read("attendee-app-link.ts");
    const issue = link.slice(link.indexOf("export async function issueAppLink"));
    assert.equal(issue.includes("if (own[0]) throw new Error(APP_IS_PRIVATE);"), true);
    assert.equal(issue.includes("set opened_at = null"), true);
  });

  it("from before the current link are not shown to its holder", () => {
    for (const name of ["listConversations", "readConversation", "reportConversation"]) {
      assert.equal(section(name).includes("m.created_at >= b.opened_at"), true, name);
    }
  });

  it("are read by staff only through an open report, and that is logged", () => {
    const text = section("readReportedMessages");
    assert.equal(text.includes("r.closed_at is null"), true);
    assert.equal(text.includes("x.created_at between r.from_at and r.created_at"), true);
    assert.equal(text.includes('action: "attendee_messages_read"'), true);
    assert.equal(/body/.test(section("listMessageReports")), false);
  });

  it("keep the desk to editors, and the switch to admins", () => {
    for (const name of ["listMessageReports", "readReportedMessages", "closeMessageReport", "setMessagesStopped"]) {
      assert.equal(section(name).includes("assertEditor(m.role)"), true, name);
    }
    assert.equal(section("setAppMessages").includes("assertAdmin(m.role)"), true);
  });

  it("are deleted by Forget, a transfer and the after-event purge", () => {
    const data = read("attendee-app-data.ts");
    for (const table of [
      "attendee_messages",
      "attendee_message_reports",
      "attendee_message_blocks",
      "attendee_inboxes",
    ]) {
      assert.match(data, new RegExp(`delete from ${table}\\s+where`), table);
    }
  });

  it("are not in the full export", () => {
    assert.match(read("export-plan.ts"), /"attendee_messages",/);
  });
});
