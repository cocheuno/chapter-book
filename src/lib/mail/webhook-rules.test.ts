import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { describe, it } from "node:test";
import { cronAllowed, readMailEvent, webhookSigned } from "./webhook-rules.ts";

const key = Buffer.from("made-up signing key for tests");
const secret = `whsec_${key.toString("base64")}`;
const now = new Date("2027-01-10T12:00:00Z");
const timestamp = String(now.getTime() / 1000);
const body = '{"type":"email.bounced"}';

function sign(id: string, at: string, text: string): string {
  return `v1,${createHmac("sha256", key).update(`${id}.${at}.${text}`).digest("base64")}`;
}

describe("webhookSigned", () => {
  const good = { id: "e1", timestamp, signature: sign("e1", timestamp, body), body, secret, now };

  it("accepts a signed event, also beside another signature", () => {
    assert.equal(webhookSigned(good), true);
    assert.equal(webhookSigned({ ...good, signature: `v1,b3RoZXI= ${good.signature}` }), true);
  });

  it("refuses a changed body, an old event, a missing header, and an unset secret", () => {
    assert.equal(webhookSigned({ ...good, body: `${body} ` }), false);
    const old = String(Number(timestamp) - 600);
    assert.equal(webhookSigned({ ...good, timestamp: old, signature: sign("e1", old, body) }), false);
    assert.equal(webhookSigned({ ...good, id: null }), false);
    assert.equal(webhookSigned({ ...good, signature: "v1," }), false);
    assert.equal(webhookSigned({ ...good, secret: undefined }), false);
    assert.equal(webhookSigned({ ...good, secret: "whsec_" }), false);
  });
});

describe("cronAllowed", () => {
  it("needs the exact secret, and refuses everyone when it is unset or short", () => {
    const value = "a-long-enough-secret";
    assert.equal(cronAllowed(`Bearer ${value}`, value), true);
    assert.equal(cronAllowed("Bearer other", value), false);
    assert.equal(cronAllowed(null, value), false);
    assert.equal(cronAllowed("Bearer ", ""), false);
    assert.equal(cronAllowed("Bearer undefined", undefined), false);
    assert.equal(cronAllowed("Bearer short", "short"), false);
  });
});

describe("readMailEvent", () => {
  it("reads a bounce with either shape of tags", () => {
    const data = { email_id: "m1", bounce: { message: "No such mailbox." }, tags: { outbox_id: "row-1" } };
    const expected = { kind: "bounced", messageId: "m1", outboxId: "row-1", reason: "No such mailbox." };
    assert.deepEqual(readMailEvent({ type: "email.bounced", data }), expected);
    assert.deepEqual(
      readMailEvent({ type: "email.bounced", data: { ...data, tags: [{ name: "outbox_id", value: "row-1" }] } }),
      expected,
    );
  });

  it("ignores events the book does not use", () => {
    assert.equal(readMailEvent({ type: "email.delivered", data: { email_id: "m1" } }), null);
    assert.equal(readMailEvent({ type: "email.bounced", data: {} }), null);
    assert.equal(readMailEvent(null), null);
  });
});
