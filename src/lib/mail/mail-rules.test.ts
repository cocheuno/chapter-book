import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  confirmationLabel,
  fromHeader,
  mailAddress,
  mailSwitch,
  mightSendTwice,
  retryMinutes,
  staleMailReason,
  type MailFacts,
} from "./mail-rules.ts";

const ready = { MAIL_PROVIDER: "resend", RESEND_API_KEY: "key" };

describe("mailSwitch", () => {
  it("is on only on Production with the provider and its key", () => {
    assert.deepEqual(mailSwitch({ ...ready, VERCEL_ENV: "production" }), { on: true, apiKey: "key" });
  });

  it("never sends from a Preview or a local copy, whatever keys are set", () => {
    for (const env of ["preview", "development", "", undefined]) {
      assert.deepEqual(mailSwitch({ ...ready, VERCEL_ENV: env }), { on: false, reason: "preview", missing: [] });
    }
  });

  it("names what is missing on Production", () => {
    assert.deepEqual(mailSwitch({ VERCEL_ENV: "production", RESEND_API_KEY: " " }), {
      on: false,
      reason: "setup",
      missing: ["MAIL_PROVIDER", "RESEND_API_KEY"],
    });
    assert.equal(mailSwitch({ ...ready, MAIL_PROVIDER: "other", VERCEL_ENV: "production" }).on, false);
  });
});

describe("fromHeader", () => {
  it("quotes the name and cannot be broken out of", () => {
    assert.equal(fromHeader("Chapter, Example", "events@mail.example"), '"Chapter, Example" <events@mail.example>');
    assert.equal(fromHeader('A" <x@y.example>\r\nBcc: z', "events@mail.example"), '"A x@y.example Bcc: z" <events@mail.example>');
    assert.equal(fromHeader(" ", "events@mail.example"), "events@mail.example");
  });

  it("refuses an address that is not one", () => {
    assert.equal(fromHeader("Chapter", null), null);
    assert.equal(fromHeader("Chapter", "not an address"), null);
    assert.equal(mailAddress("a@b.example, c@d.example"), null);
  });
});

describe("staleMailReason", () => {
  const now = new Date("2027-01-10T12:00:00Z");
  const facts: MailFacts = {
    templateKey: "registration_confirmation",
    registrationId: "r1",
    registrationStatus: "free",
    registeredAt: "2027-01-10T11:00:00Z",
    holdHours: null,
    eventEndsAt: "2027-04-17T20:00:00Z",
  };

  it("keeps a message that is still true", () => {
    assert.equal(staleMailReason(facts, now), null);
    assert.equal(staleMailReason({ ...facts, registrationStatus: "pending" }, now), null);
    assert.equal(staleMailReason({ ...facts, templateKey: "registration_paid", registrationStatus: "paid" }, now), null);
    assert.equal(staleMailReason({ ...facts, templateKey: "operator_test", registrationId: null }, now), null);
  });

  it("stops the unpaid text once the registration is paid", () => {
    assert.match(staleMailReason({ ...facts, registrationStatus: "paid" }, now) ?? "", /payment that has been made/);
  });

  it("stops the payment text after a refund, and any text after a cancellation", () => {
    assert.match(
      staleMailReason({ ...facts, templateKey: "registration_paid", registrationStatus: "refunded" }, now) ?? "",
      /refunded/,
    );
    for (const status of ["cancelled", "expired", null]) {
      assert.notEqual(staleMailReason({ ...facts, registrationStatus: status }, now), null);
    }
  });

  it("stops a payment request after its deadline, and everything after the event", () => {
    const old = { ...facts, registrationStatus: "pending", registeredAt: "2027-01-01T00:00:00Z" };
    assert.match(staleMailReason(old, now) ?? "", /deadline/);
    assert.equal(staleMailReason({ ...old, holdHours: 1000 }, now), null);
    assert.match(staleMailReason({ ...facts, eventEndsAt: "2027-01-01T00:00:00Z" }, now) ?? "", /over/);
    assert.equal(staleMailReason({ ...facts, eventEndsAt: "2027-01-10T00:00:00Z" }, now), null);
  });
});

describe("retryMinutes", () => {
  it("waits longer each time and stops after five attempts", () => {
    assert.deepEqual([1, 2, 3, 4, 5].map(retryMinutes), [5, 30, 120, 720, null]);
  });
});

describe("mightSendTwice", () => {
  const now = new Date("2027-01-10T12:00:00Z");

  it("allows a first send, and a retry with the same recent key", () => {
    assert.equal(mightSendTwice({ key: null, at: null }, "k1", now), false);
    assert.equal(mightSendTwice({ key: "k1", at: "2027-01-10T00:00:00Z" }, "k1", now), false);
  });

  it("stops a retry whose key changed or has expired", () => {
    assert.equal(mightSendTwice({ key: "k1", at: "2027-01-10T11:59:00Z" }, "k2", now), true);
    assert.equal(mightSendTwice({ key: "k1", at: "2027-01-09T12:30:00Z" }, "k1", now), true);
    assert.equal(mightSendTwice({ key: "k1", at: null }, "k1", now), true);
  });
});

describe("confirmationLabel", () => {
  it("keeps the held wording and says nothing for a cancelled message", () => {
    assert.equal(confirmationLabel("held"), "Held — not sent");
    assert.equal(confirmationLabel("sent"), "Emailed");
    assert.equal(confirmationLabel("cancelled"), null);
    assert.equal(confirmationLabel(null), null);
  });
});
