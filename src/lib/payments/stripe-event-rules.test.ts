import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { describe, it } from "node:test";
import { readStripeEvent, stripePaymentProblem, stripeSigned, stripeTaskTitle } from "./stripe-event-rules.ts";

const secret = "whsec_made_up_for_tests";
const now = new Date("2027-01-10T12:00:00Z");
const at = now.getTime() / 1000;
const body = '{"id":"evt_1"}';
const sign = (time: number, text = body, key = secret) =>
  createHmac("sha256", key).update(`${time}.${text}`).digest("hex");

describe("stripeSigned", () => {
  const good = { header: `t=${at},v1=${sign(at)}`, body, secret, now };

  it("accepts one matching v1 among other entries", () => {
    assert.equal(stripeSigned(good), true);
    const header = `v1=${sign(at, body, "old")},t=${at},v0=abc,v1=${sign(at)},secret=whsec_x,payload=a25a`;
    assert.equal(stripeSigned({ ...good, header }), true);
  });

  it("refuses anything else", () => {
    assert.equal(stripeSigned({ ...good, body: `${body} ` }), false);
    assert.equal(stripeSigned({ ...good, header: null }), false);
    assert.equal(stripeSigned({ ...good, header: `t=${at},v0=${sign(at)}` }), false);
    assert.equal(stripeSigned({ ...good, header: `v1=${sign(at)}` }), false);
    assert.equal(stripeSigned({ ...good, header: `t=${at - 600},v1=${sign(at - 600)}` }), false);
    assert.equal(stripeSigned({ ...good, secret: "" }), false);
    assert.equal(stripeSigned({ ...good, secret: undefined }), false);
  });
});

const session = {
  mode: "payment",
  payment_status: "paid",
  client_reference_id: "r27-test",
  payment_intent: "pi_0000000000example",
  amount_total: 10000,
  currency: "usd",
};
const event = (over: object = {}, top: object = {}) => ({
  id: "evt_1",
  object: "event",
  type: "checkout.session.completed",
  livemode: true,
  data: { object: { ...session, ...over } },
  ...top,
});
const payment = {
  eventId: "evt_1",
  eventType: "checkout.session.completed",
  code: "R27-TEST",
  paymentId: "pi_0000000000example",
  amountCents: 10000,
  currency: "usd",
};

describe("readStripeEvent", () => {
  it("reads a finished payment", () => {
    assert.deepEqual(readStripeEvent(event(), true), { kind: "paid", payment });
    const expanded = readStripeEvent(event({ payment_intent: { id: payment.paymentId } }), true);
    assert.deepEqual(expanded, { kind: "paid", payment });
  });

  it("ignores what is not a finished live payment", () => {
    const ignored = { kind: "ignored" };
    assert.deepEqual(readStripeEvent(event({ payment_status: "unpaid" }), true), ignored);
    assert.deepEqual(readStripeEvent(event({ mode: "subscription" }), true), ignored);
    assert.deepEqual(readStripeEvent(event({}, { type: "charge.refunded" }), true), ignored);
    assert.deepEqual(readStripeEvent(event({}, { livemode: false }), true), ignored);
    assert.equal(readStripeEvent(event({}, { livemode: false }), false).kind, "paid");
    assert.deepEqual(readStripeEvent(null, true), ignored);
  });

  it("refuses the thin form", () => {
    assert.equal(readStripeEvent({ id: "evt_1", object: "v2.core.event" }, true).kind, "wrong_format");
  });
});

describe("stripePaymentProblem", () => {
  const due = { status: "pending", totalCents: 10000, currency: "usd" };

  it("passes a full payment for a pending or expired registration", () => {
    assert.equal(stripePaymentProblem(payment, due), null);
    assert.equal(stripePaymentProblem(payment, { ...due, status: "expired" }), null);
  });

  it("stops everything else", () => {
    assert.match(stripePaymentProblem({ ...payment, code: null }, null) ?? "", /no registration code/);
    assert.match(stripePaymentProblem(payment, null) ?? "", /No registration/);
    for (const status of ["paid", "free", "cancelled", "refunded", "partly_refunded"]) {
      assert.ok(stripePaymentProblem(payment, { ...due, status }), status);
    }
    assert.match(stripePaymentProblem({ ...payment, amountCents: 5000 }, due) ?? "", /total is \$100\.00/);
    assert.ok(stripePaymentProblem({ ...payment, currency: "eur" }, due));
    assert.ok(stripePaymentProblem({ ...payment, paymentId: null }, due));
  });

  it("names the payment in the task", () => {
    assert.equal(
      stripeTaskTitle(payment, "The registration is free."),
      "Check a Stripe payment of $100.00 (R27-TEST, pi_0000000000example). The registration is free.",
    );
    assert.equal(
      stripeTaskTitle({ ...payment, code: null, paymentId: null }, "It has no registration code."),
      "Check a Stripe payment of $100.00. It has no registration code.",
    );
  });
});
