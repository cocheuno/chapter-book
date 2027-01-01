import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  confirmationSubject,
  confirmationText,
  pageUrlFromConfirmation,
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
      "We will email you a receipt when we receive your payment. If you have already paid, please do not pay again.",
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
      paymentReceivedText(paid),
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
    assert.equal(paymentReceivedSubject(shared.eventTitle), "You're registered, and your receipt: Spring Gathering");
  });

  it("keeps when and where if the public page could not be read", () => {
    const text = paymentReceivedText({ ...paid, conference: [], pageUrl: null, paymentId: null });
    assert.equal(text.includes("Friday, April 16, 2027\nMadison"), true);
    assert.equal(text.includes("Your registration page is the link in your first message."), true);
    assert.equal(text.includes("Payment ID"), false);
  });

  it("names a check and cash", () => {
    const check = paymentReceivedText({ ...paid, method: "check", checkNumber: "1042", paymentId: null });
    assert.equal(check.includes("Paid by: Check, number 1042"), true);
    assert.equal(paymentReceivedText({ ...paid, method: "cash", paymentId: null }).includes("Paid by: Cash"), true);
  });

  it("finds the registration page in a stored confirmation", () => {
    assert.equal(pageUrlFromConfirmation(confirmationText({ ...shared, status: "pending" })), shared.pageUrl);
    assert.equal(pageUrlFromConfirmation(confirmationText({ ...shared, status: "free", pageUrl: "/r/token" })), null);
    assert.equal(pageUrlFromConfirmation("[removed in preview copy]"), null);
    assert.equal(pageUrlFromConfirmation(null), null);
  });
});
