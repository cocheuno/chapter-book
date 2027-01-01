import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  pageUrlFromConfirmation,
  paymentDueSubject,
  paymentDueText,
  registeredSubject,
  registeredText,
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

describe("paymentDueText", () => {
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
      "We will email you a receipt when we receive your payment. If you have already paid, please do not pay again.",
      "",
      "Friday, April 16, 2027",
      "Madison",
      "",
      "Your registration page: https://example.org/r/token",
      "",
      "office@example.org",
    ].join("\n");
    assert.equal(paymentDueText({ ...shared }), pending);
    assert.equal(paymentDueSubject(shared.eventTitle), "Complete your registration: Spring Gathering");
    const withoutPay = paymentDueText({ ...shared, payUrl: "", holdUntil: null });
    assert.equal(withoutPay.includes("Pay online:"), false);
    assert.equal(withoutPay.includes("Pay by "), false);
    assert.equal(withoutPay.includes("Amount due: $25.00"), true);
  });
});

describe("registeredText", () => {
  const paid = {
    purchaserName: shared.purchaserName,
    amountCents: 2500,
    method: "stripe" as const,
    checkNumber: null,
    paymentId: "pi_0000000000example",
    paidOn: "Monday, March 1, 2027",
    chapterName: "Example Chapter",
    eventTitle: shared.eventTitle,
    code: shared.code,
    attendees: [{ name: "Alex Example", tickets: ["General"] }],
    whenLabel: shared.whenLabel,
    location: shared.location,
    contactLine: shared.contactLine,
    pageUrl: shared.pageUrl,
    conference: ["ABOUT THE EVENT", "", "Spring Gathering"],
  };

  it("thanks, gives the receipt, and repeats the registration and the event", () => {
    assert.equal(
      registeredText(paid),
      [
        "Hello Alex Example,",
        "",
        "Thank you for registering for Spring Gathering. We received your payment of $25.00, and you're registered. We look forward to seeing you.",
        "",
        "PAYMENT RECEIPT",
        "",
        "Received from: Alex Example",
        "Amount paid: $25.00",
        "Date: Monday, March 1, 2027",
        "Paid by: Card, through Stripe",
        "Payment ID: pi_0000000000example",
        "For: Spring Gathering, registration R27-TEST",
        "Received by: Example Chapter",
        "",
        "YOUR REGISTRATION",
        "",
        "Code: R27-TEST",
        "Alex Example: General",
        "Your registration page: https://example.org/r/token",
        "",
        "ABOUT THE EVENT",
        "",
        "Spring Gathering",
        "",
        "Questions: office@example.org",
      ].join("\n"),
    );
    assert.equal(registeredSubject(shared.eventTitle), "You're registered, and your receipt: Spring Gathering");
  });

  it("keeps when and where if the public page could not be read", () => {
    const text = registeredText({ ...paid, conference: [], pageUrl: null, paymentId: null });
    assert.equal(text.includes("Friday, April 16, 2027\nMadison"), true);
    assert.equal(text.includes("Your registration page is the link in your first message."), true);
    assert.equal(text.includes("Payment ID"), false);
  });

  it("gives a free registration the same email, with $0.00 as the amount", () => {
    const free = registeredText({ ...paid, amountCents: 0, method: null, paymentId: null });
    const swapped = registeredText(paid)
      .replace("We received your payment of $25.00", "Your registration fee is $0.00")
      .replace("Amount paid: $25.00", "Amount paid: $0.00")
      .replace("Paid by: Card, through Stripe\nPayment ID: pi_0000000000example", "Paid by: No payment needed");
    assert.equal(free, swapped);
  });

  it("names a check and cash", () => {
    const check = registeredText({ ...paid, method: "check", checkNumber: "1042", paymentId: null });
    assert.equal(check.includes("Paid by: Check, number 1042"), true);
    assert.equal(registeredText({ ...paid, method: "cash", paymentId: null }).includes("Paid by: Cash"), true);
  });

  it("finds the registration page in a stored confirmation", () => {
    assert.equal(pageUrlFromConfirmation(paymentDueText({ ...shared })), shared.pageUrl);
    assert.equal(pageUrlFromConfirmation(paymentDueText({ ...shared, pageUrl: "/r/token" })), null);
    assert.equal(pageUrlFromConfirmation("[removed in preview copy]"), null);
    assert.equal(pageUrlFromConfirmation(null), null);
  });
});
