import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { readSendResponse, sendWithResend } from "./resend.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("readSendResponse", () => {
  it("reads an accepted message", () => {
    assert.deepEqual(readSendResponse(200, { id: "m1" }, null), { kind: "sent", id: "m1" });
    assert.equal(readSendResponse(200, {}, null).kind, "retry");
  });

  it("treats a bad key or an unverified domain as setup, not as a bad message", () => {
    assert.deepEqual(readSendResponse(403, { name: "validation_error", message: "The domain is not verified." }, null), {
      kind: "setup",
      error: "The domain is not verified.",
    });
    assert.equal(readSendResponse(401, null, null).kind, "setup");
  });

  it("treats a bad key as setup under 400 too, but not every 400", () => {
    const bad = readSendResponse(400, { name: "validation_error", message: "API key is invalid" }, null);
    assert.deepEqual(bad, { kind: "setup", error: "API key is invalid" });
    assert.equal(readSendResponse(400, { name: "validation_error", message: "Invalid `to` field." }, null).kind, "failed");
  });

  it("marks an answer that never came as unsure", () => {
    const outage = readSendResponse(503, null, null);
    assert.equal(outage.kind === "retry" && outage.unsure, true);
  });

  it("pauses at a limit", () => {
    assert.deepEqual(readSendResponse(429, { name: "daily_quota_exceeded", message: "Quota." }, null), {
      kind: "paused",
      error: "Quota.",
      waitMinutes: 60,
    });
    const slow = readSendResponse(429, { name: "rate_limit_exceeded", message: "Slow down." }, "90");
    assert.equal(slow.kind === "paused" && slow.waitMinutes, 2);
  });

  it("retries an outage and gives up on a refused message", () => {
    assert.equal(readSendResponse(503, null, null).kind, "retry");
    assert.equal(readSendResponse(409, { name: "concurrent_idempotent_requests" }, null).kind, "retry");
    assert.deepEqual(readSendResponse(409, { name: "resource_locked", message: "Locked." }, null), {
      kind: "retry",
      error: "Locked.",
      unsure: false,
    });
    assert.equal(readSendResponse(422, { message: "Invalid to field." }, null).kind, "failed");
  });
});

describe("sendWithResend", () => {
  const mail = {
    from: "events@mail.example",
    to: "a@people.example",
    replyTo: "office@chapter.example",
    subject: "Hello",
    text: "Body",
    outboxId: "row-1",
    idempotencyKey: "row-1-abc",
  };

  it("sends one message with the reply address and the key", async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    globalThis.fetch = async (url, init) => {
      seen = { url: String(url), init: init ?? {} };
      return Response.json({ id: "m1" });
    };
    assert.deepEqual(await sendWithResend("secret", mail), { kind: "sent", id: "m1" });
    const call = seen as unknown as { url: string; init: RequestInit };
    assert.equal(call.url, "https://api.resend.com/emails");
    const headers = new Headers(call.init.headers);
    assert.equal(headers.get("authorization"), "Bearer secret");
    assert.equal(headers.get("idempotency-key"), "row-1-abc");
    assert.deepEqual(JSON.parse(String(call.init.body)), {
      from: "events@mail.example",
      to: ["a@people.example"],
      reply_to: "office@chapter.example",
      subject: "Hello",
      text: "Body",
      tags: [{ name: "outbox_id", value: "row-1" }],
    });
  });

  it("turns a dropped connection into a retry", async () => {
    globalThis.fetch = async () => {
      throw new Error("reset");
    };
    assert.equal((await sendWithResend("secret", mail)).kind, "retry");
  });
});
