import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  confirmationSubject,
  confirmationText,
  paymentReceivedSubject,
  paymentReceivedText,
} from "./confirmation-text.ts";

const shared = {
  purchaserName: "Alex Example",
  eventTitle: "Spring Gathering",
  code: "R27-TEST",
  names: ["Alex Example", "Blair Example"],
  whenLabel: "Friday, April 16, 2027",
  location: "Madison",
  pageUrl: "https://example.org/r/token",
  contactLine: "office@example.org",
  totalCents: 2500,
  payUrl: "https://buy.stripe.com/example",
  holdUntil: "Thursday, March 4, 2027 at 12:00 PM CST",
};

const registeredBefore = [
  "Hello Alex Example,",
  "",
  "You're registered for Spring Gathering.",
  "Code: R27-TEST",
  "",
  "Attendees:",
  "Alex Example",
  "Blair Example",
  "",
  "Friday, April 16, 2027",
  "Madison",
  "",
  "Your registration page: https://example.org/r/token",
  "",
  "office@example.org",
].join("\n");

describe("confirmationText", () => {
  it("keeps the registered text byte for byte when payment is not still due", () => {
    assert.equal(confirmationText({ ...shared, status: "free" }), registeredBefore);
    assert.equal(confirmationText({ ...shared, status: "paid" }), registeredBefore);
    assert.equal(confirmationSubject("paid", shared.eventTitle), "You're registered: Spring Gathering");
  });

  it("tells a pending registrant the amount, the pay link, and the deadline", () => {
    const pending = [
      "Hello Alex Example,",
      "",
      "We have your registration for Spring Gathering. It is not complete until payment is received.",
      "Code: R27-TEST",
      "",
      "Attendees:",
      "Alex Example",
      "Blair Example",
      "",
      "Amount due: $25.00",
      "Pay online: https://buy.stripe.com/example",
      "Pay by Thursday, March 4, 2027 at 12:00 PM CST to keep your place.",
      "",
      "Friday, April 16, 2027",
      "Madison",
      "",
      "Your registration page: https://example.org/r/token",
      "",
      "office@example.org",
    ].join("\n");
    assert.equal(confirmationText({ ...shared, status: "pending" }), pending);
    assert.equal(confirmationSubject("pending", shared.eventTitle), "Complete your registration: Spring Gathering");
    const withoutPay = confirmationText({ ...shared, status: "pending", payUrl: "", holdUntil: null });
    assert.equal(withoutPay.includes("Pay online:"), false);
    assert.equal(withoutPay.includes("Pay by "), false);
    assert.equal(withoutPay.includes("Amount due: $25.00"), true);
  });
});

describe("paymentReceivedText", () => {
  it("says the payment was received and leaves out the manage link", () => {
    const text = paymentReceivedText({
      purchaserName: shared.purchaserName,
      amountCents: 2500,
      eventTitle: shared.eventTitle,
      code: shared.code,
      names: ["Alex Example"],
      whenLabel: shared.whenLabel,
      location: shared.location,
      contactLine: shared.contactLine,
    });
    assert.equal(
      text,
      [
        "Hello Alex Example,",
        "",
        "We received your payment of $25.00 for Spring Gathering. You're registered.",
        "Code: R27-TEST",
        "",
        "Attendees:",
        "Alex Example",
        "",
        "Friday, April 16, 2027",
        "Madison",
        "",
        "Your registration page is the link in your first message.",
        "",
        "office@example.org",
      ].join("\n"),
    );
    assert.equal(text.includes("https://example.org/r/token"), false);
    assert.equal(paymentReceivedSubject(shared.eventTitle), "Payment received: Spring Gathering");
  });
});
