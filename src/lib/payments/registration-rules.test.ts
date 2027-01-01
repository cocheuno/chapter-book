import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AGREEMENT_TEXT_UPDATED,
  PURCHASER_LIMIT,
  PURCHASER_LIMIT_MESSAGE,
  SUCCESS_LIMIT,
  TOO_MANY_REGISTRATIONS,
  agreementsAccepted,
  countsAsFailure,
  duplicateAttendees,
  duplicateRegistrationMessage,
  holdDeadline,
  holdLapsed,
  holdUntilLabel,
  purchaserRefuses,
  successRefuses,
  paidAfterExpiryNote,
  payableStatus,
  restoredGuestStatus,
  matchAttendee,
  planRegistration,
  registrationCode,
  reviewChanges,
  shownTextMismatch,
  throttleRefuses,
  turnstileMode,
  type CatalogTicket,
  type RegistrationCatalog,
  closedTicket,
  closedTicketStops,
} from "./registration-rules.ts";

const now = new Date("2027-06-01T15:00:00.000Z");

function ticket(over: Partial<CatalogTicket> & Pick<CatalogTicket, "id">): CatalogTicket {
  return {
    kind: "admission",
    name: over.id,
    price_cents: 0,
    for_minors: false,
    needs_code: false,
    active: true,
    sales_start: null,
    sales_end: null,
    partIds: [],
    ...over,
  };
}

function person(over: Partial<{ givenName: string; familyName: string; admissionId: string; addOnIds: string[]; under18: boolean; adultConfirmed: boolean }> = {}) {
  return {
    givenName: "Ann",
    familyName: "Lee",
    under18: false,
    adultConfirmed: true,
    admissionId: "general",
    addOnIds: [] as string[],
    ...over,
  };
}

describe("planRegistration", () => {
  it("accepts one free admission and counts each part once", () => {
    const catalog: RegistrationCatalog = {
      tickets: [
        ticket({ id: "general", name: "General", partIds: ["friday", "saturday"] }),
        ticket({ id: "lunch", kind: "add_on", name: "Lunch", partIds: ["friday"] }),
      ],
      parts: [
        { id: "friday", title: "Friday", capacity: 10, held: 0, taken: 0 },
        { id: "saturday", title: "Saturday", capacity: null, held: 0, taken: 0 },
      ],
    };
    const plan = planRegistration(
      { attendees: [person({ addOnIds: ["lunch"] })] },
      catalog,
      now,
    );
    assert.equal(plan.ok, true);
    if (!plan.ok) return;
    assert.equal(plan.totalCents, 0);
    assert.deepEqual(plan.partNeeds, { friday: 1, saturday: 1 });
    assert.deepEqual(
      plan.lines.map((line) => line.ticketId),
      ["general", "lunch"],
    );
  });

  it("counts a part once for each attendee", () => {
    const catalog: RegistrationCatalog = {
      tickets: [ticket({ id: "general", partIds: ["friday"] })],
      parts: [{ id: "friday", title: "Friday", capacity: 10, held: 0, taken: 0 }],
    };
    const plan = planRegistration(
      { attendees: [person(), person({ givenName: "Ben" })] },
      catalog,
      now,
    );
    assert.equal(plan.ok, true);
    if (!plan.ok) return;
    assert.equal(plan.partNeeds.friday, 2);
  });

  it("accepts a paid ticket that has a Stripe payment link", () => {
    const plan = planRegistration(
      { attendees: [person()] },
      {
        tickets: [ticket({ id: "general", price_cents: 2500, payment_link: "https://buy.stripe.com/test_example" })],
        parts: [],
      },
      now,
    );
    assert.equal(plan.ok, true);
    if (!plan.ok) return;
    assert.equal(plan.totalCents, 2500);
  });

  it("refuses a paid ticket", () => {
    const plan = planRegistration(
      { attendees: [person()] },
      {
        tickets: [ticket({ id: "general", price_cents: 2500 })],
        parts: [],
      },
      now,
    );
    assert.deepEqual(plan, {
      ok: false,
      error: "Online payment opens soon. Choose a free ticket for now.",
    });
  });

  it("refuses a student under 18 when the event has no guardian consent text", () => {
    const plan = planRegistration(
      { attendees: [person({ under18: true })] },
      { tickets: [ticket({ id: "general" })], parts: [] },
      now,
    );
    assert.deepEqual(plan, {
      ok: false,
      error: "Registration for students under 18 is not open yet.",
    });
  });

  it("asks for the 18 or older confirmation for every person when the event has no guardian consent text", () => {
    const catalog = { tickets: [ticket({ id: "general" })], parts: [] };
    const refused = {
      ok: false,
      error: "Registration is for adults only. Confirm that each person is 18 or older.",
    };
    const without = { givenName: "Ben", familyName: "Lee", under18: false, admissionId: "general", addOnIds: [] };
    assert.deepEqual(planRegistration({ attendees: [without] }, catalog, now), refused);
    assert.deepEqual(
      planRegistration({ attendees: [person(), person({ givenName: "Ben", adultConfirmed: false })] }, catalog, now),
      refused,
    );
    assert.equal(planRegistration({ attendees: [person(), { ...without, adultConfirmed: true }] }, catalog, now).ok, true);
  });

  it("does not let the confirmation admit someone marked under 18", () => {
    const plan = planRegistration(
      { attendees: [person({ under18: true, adultConfirmed: true })] },
      { tickets: [ticket({ id: "general" })], parts: [] },
      now,
    );
    assert.equal(plan.ok, false);
  });

  it("does not ask for the confirmation when the event has guardian consent text", () => {
    const plan = planRegistration(
      { attendees: [person({ adultConfirmed: false })] },
      { tickets: [ticket({ id: "general" })], parts: [] },
      now,
      { guardianConsent: true },
    );
    assert.equal(plan.ok, true);
  });

  it("accepts a student under 18 when guardian consent is on file for the event", () => {
    const plan = planRegistration(
      { attendees: [person({ under18: true, admissionId: "youth" })] },
      {
        tickets: [ticket({ id: "general" }), ticket({ id: "youth", for_minors: true })],
        parts: [],
      },
      now,
      { guardianConsent: true },
    );
    assert.equal(plan.ok, true);
  });

  it("lets a student under 18 take an ordinary free ticket", () => {
    const plan = planRegistration(
      { attendees: [person({ under18: true })] },
      { tickets: [ticket({ id: "general" })], parts: [] },
      now,
      { guardianConsent: true },
    );
    assert.equal(plan.ok, true);
  });

  it("requires under 18 for a minor ticket, including an add-on", () => {
    const admission = planRegistration(
      { attendees: [person({ admissionId: "youth" })] },
      { tickets: [ticket({ id: "youth", for_minors: true })], parts: [] },
      now,
      { guardianConsent: true },
    );
    assert.deepEqual(admission, { ok: false, error: "That ticket is for students under 18." });
    const addOn = planRegistration(
      { attendees: [person({ addOnIds: ["youth-lunch"] })] },
      {
        tickets: [ticket({ id: "general" }), ticket({ id: "youth-lunch", kind: "add_on", for_minors: true })],
        parts: [],
      },
      now,
      { guardianConsent: true },
    );
    assert.deepEqual(addOn, { ok: false, error: "That ticket is for students under 18." });
  });

  it("still refuses a paid ticket and a code ticket for a student under 18", () => {
    const paid = planRegistration(
      { attendees: [person({ under18: true })] },
      { tickets: [ticket({ id: "general", price_cents: 2500 })], parts: [] },
      now,
      { guardianConsent: true },
    );
    assert.deepEqual(paid, {
      ok: false,
      error: "Online payment opens soon. Choose a free ticket for now.",
    });
    const coded = planRegistration(
      { attendees: [person({ under18: true, admissionId: "youth" })] },
      { tickets: [ticket({ id: "youth", for_minors: true, needs_code: true })], parts: [] },
      now,
      { guardianConsent: true },
    );
    assert.deepEqual(coded, { ok: false, error: "That ticket is not available." });
  });

  it("refuses more than 10 people", () => {
    const plan = planRegistration(
      { attendees: Array.from({ length: 11 }, () => person()) },
      { tickets: [ticket({ id: "general" })], parts: [] },
      now,
    );
    assert.deepEqual(plan, { ok: false, error: "Add between 1 and 10 people." });
  });

  it("refuses a ticket that needs a code", () => {
    const plan = planRegistration(
      { attendees: [person()] },
      { tickets: [ticket({ id: "general", needs_code: true })], parts: [] },
      now,
    );
    assert.deepEqual(plan, { ok: false, error: "That ticket is not available." });
  });

  it("refuses a repeated add-on", () => {
    const plan = planRegistration(
      { attendees: [person({ addOnIds: ["lunch", "lunch"] })] },
      {
        tickets: [ticket({ id: "general" }), ticket({ id: "lunch", kind: "add_on" })],
        parts: [],
      },
      now,
    );
    assert.deepEqual(plan, { ok: false, error: "That ticket is not available." });
  });

  it("refuses a part that is already full", () => {
    const plan = planRegistration(
      { attendees: [person()] },
      {
        tickets: [ticket({ id: "general", partIds: ["friday"] })],
        parts: [{ id: "friday", title: "Friday", capacity: 1, held: 0, taken: 1 }],
      },
      now,
    );
    assert.deepEqual(plan, { ok: false, error: "Friday is full." });
  });
});

describe("registrationCode", () => {
  it("builds Ryy-XXXX from the Crockford alphabet", () => {
    assert.equal(registrationCode(2027, new Uint8Array([0, 31, 10, 255])), "R27-0ZAZ");
  });
});

describe("matchAttendee", () => {
  const typed = { email: "ann@example.com", givenName: "Ann", familyName: "Lee" };

  it("links an email match", () => {
    assert.deepEqual(matchAttendee(typed, { id: "p1" }, [{ id: "p2", email: null }]), {
      action: "link",
      personId: "p1",
      reason: "email",
    });
  });

  it("creates and notes a same-name person when email does not match", () => {
    assert.deepEqual(matchAttendee({ ...typed, email: null }, null, [{ id: "p2", email: "other@example.com" }]), {
      action: "create",
      possibleDuplicateOf: "p2",
    });
  });

  it("creates with no duplicate when nothing matches", () => {
    assert.deepEqual(matchAttendee({ ...typed, email: null }, null, []), {
      action: "create",
      possibleDuplicateOf: null,
    });
  });
});

describe("reviewChanges", () => {
  const person = { given_name: "Ann", family_name: "Lee", dietary: "none" };

  it("is null when nothing differs", () => {
    assert.equal(
      reviewChanges(person, { givenName: "ann", familyName: "LEE", dietary: "None" }),
      null,
    );
  });

  it("reports a changed dietary need", () => {
    assert.deepEqual(reviewChanges(person, { givenName: "Ann", familyName: "Lee", dietary: "gluten" }), {
      dietary: { book: "none", typed: "gluten" },
    });
  });

  it("ignores a blank typed field", () => {
    assert.equal(reviewChanges(person, { givenName: "Ann", familyName: "Lee", dietary: "  " }), null);
  });
});

describe("turnstileMode", () => {
  it("skips, verifies, or reports a half configuration", () => {
    assert.equal(turnstileMode({}), "skip");
    assert.equal(turnstileMode({ siteKey: " ", secretKey: "" }), "skip");
    assert.equal(turnstileMode({ siteKey: "site", secretKey: "secret" }), "verify");
    assert.equal(turnstileMode({ siteKey: "site" }), "misconfigured");
    assert.equal(turnstileMode({ secretKey: "secret" }), "misconfigured");
  });

  it("follows the deployment: both keys verify, one key is broken, no keys close Production", () => {
    for (const vercelEnv of ["production", "preview", "development", "", undefined]) {
      assert.equal(turnstileMode({ siteKey: "site", secretKey: "secret" }, vercelEnv), "verify");
      assert.equal(turnstileMode({ siteKey: "site" }, vercelEnv), "misconfigured");
      assert.equal(turnstileMode({ secretKey: "secret" }, vercelEnv), "misconfigured");
    }
    assert.equal(turnstileMode({}, "production"), "misconfigured");
    assert.equal(turnstileMode({ siteKey: " ", secretKey: "" }, "production"), "misconfigured");
    assert.equal(turnstileMode({}, "preview"), "skip");
    assert.equal(turnstileMode({}, "development"), "skip");
    assert.equal(turnstileMode({}, ""), "skip");
    assert.equal(turnstileMode({}, undefined), "skip");
    assert.equal(turnstileMode({ siteKey: " ", secretKey: " " }, "preview"), "skip");
  });
});

describe("throttleRefuses", () => {
  it("refuses only once the hour's attempts are used up", () => {
    assert.equal(throttleRefuses(0), false);
    assert.equal(throttleRefuses(9), false);
    assert.equal(throttleRefuses(10), true);
    assert.equal(throttleRefuses(11), true);
    assert.equal(throttleRefuses(Number.NaN), false);
    assert.equal(throttleRefuses(-1), false);
  });
});

describe("agreementsAccepted", () => {
  it("is true only when every latest id was accepted", () => {
    assert.equal(agreementsAccepted(["a", "b"], ["b", "a", "c"]), true);
    assert.equal(agreementsAccepted(["a", "b"], ["a"]), false);
    assert.equal(agreementsAccepted([], ["a"]), true);
  });
});

describe("successRefuses", () => {
  it("refuses once this address has five successful registrations in the hour", () => {
    assert.equal(SUCCESS_LIMIT, 5);
    assert.equal(successRefuses(0), false);
    assert.equal(successRefuses(4), false);
    assert.equal(successRefuses(5), true);
    assert.equal(successRefuses(6), true);
    assert.equal(successRefuses(Number.NaN), false);
    assert.equal(successRefuses(-1), false);
  });
});

describe("purchaserRefuses", () => {
  it("refuses a fourth live registration for the same purchaser email", () => {
    assert.equal(PURCHASER_LIMIT, 3);
    assert.equal(purchaserRefuses(0), false);
    assert.equal(purchaserRefuses(2), false);
    assert.equal(purchaserRefuses(3), true);
    assert.equal(purchaserRefuses(4), true);
    assert.equal(purchaserRefuses(Number.NaN), false);
    assert.equal(purchaserRefuses(-1), false);
  });
});

describe("countsAsFailure", () => {
  it("counts only the honeypot, the spam check, and an address that is already registered", () => {
    assert.equal(countsAsFailure("Please try again."), true);
    assert.equal(countsAsFailure("Please complete the check and try again."), true);
    assert.equal(countsAsFailure(duplicateRegistrationMessage()), true);
    assert.equal(countsAsFailure("Friday is full."), false);
    assert.equal(countsAsFailure("The book is busy. Please try again in a moment."), false);
    assert.equal(countsAsFailure("Too many attempts. Please try again in an hour."), false);
    assert.equal(countsAsFailure(AGREEMENT_TEXT_UPDATED), false);
    assert.equal(
      countsAsFailure("The terms changed while you were registering. Please review them and agree again."),
      false,
    );
    assert.equal(
      countsAsFailure("Paid tickets are for one person at a time. For a group, please contact the chapter."),
      false,
    );
    assert.equal(countsAsFailure("Enter the purchaser's name."), false);
    assert.equal(countsAsFailure("Check the form and try again."), false);
    assert.equal(countsAsFailure(TOO_MANY_REGISTRATIONS), false);
    assert.equal(countsAsFailure(PURCHASER_LIMIT_MESSAGE), false);
    assert.equal(countsAsFailure("The same person is listed twice."), false);
    assert.equal(
      countsAsFailure("Two people have the same email. Leave the email blank for the second person."),
      false,
    );
    assert.equal(countsAsFailure("Registration could not be completed. Please try again."), false);
    assert.equal(countsAsFailure(""), false);
  });
});

describe("duplicateAttendees", () => {
  it("allows distinct people, including blank emails", () => {
    assert.equal(
      duplicateAttendees([
        { givenName: "Ada", familyName: "Example", email: "ada@example.com" },
        { givenName: "Ben", familyName: "Example", email: "" },
        { givenName: "Cam", familyName: "Example" },
      ]),
      null,
    );
  });

  it("refuses the same email regardless of case", () => {
    assert.equal(
      duplicateAttendees([
        { givenName: "Ada", familyName: "Example", email: "Ada@example.com" },
        { givenName: "Ann", familyName: "Other", email: " ada@example.com " },
      ]),
      "Two people have the same email. Leave the email blank for the second person.",
    );
  });

  it("refuses the same given and family name regardless of case", () => {
    assert.equal(
      duplicateAttendees([
        { givenName: " Ada ", familyName: "Example", email: "ada@example.com" },
        { givenName: "ada", familyName: " EXAMPLE ", email: "other@example.com" },
      ]),
      "The same person is listed twice.",
    );
  });

  it("allows one person and an empty list", () => {
    assert.equal(duplicateAttendees([]), null);
    assert.equal(
      duplicateAttendees([{ givenName: "Ada", familyName: "Example", email: "ada@example.com" }]),
      null,
    );
  });
});

describe("holdLapsed", () => {
  const now = new Date("2026-10-13T12:00:00.000Z");
  const hour = 60 * 60 * 1000;

  it("lapses a pending registration only after the hold, and a blank hold means 72 hours", () => {
    assert.equal(holdLapsed(new Date(now.getTime() - 72 * hour), now, null), false);
    assert.equal(holdLapsed(new Date(now.getTime() - 72 * hour - 1), now, null), true);
    assert.equal(holdLapsed(new Date(now.getTime() - 71 * hour), now, undefined), false);
    assert.equal(holdLapsed(new Date(now.getTime() - 2 * hour), now, 1), true);
    assert.equal(holdLapsed(new Date(now.getTime() - 30 * 60 * 1000), now, 1), false);
    assert.equal(holdLapsed("2026-10-13T09:00:00.000Z", now, 3), false);
    assert.equal(holdLapsed("not-a-date", now, 72), false);
    assert.equal(holdLapsed(null, now, null), false);
  });
});

describe("holdDeadline", () => {
  it("adds the hold, and a blank hold means 72 hours", () => {
    const created = "2027-03-01T18:00:00Z";
    const deadline = holdDeadline(created, 72);
    assert.equal(deadline?.toISOString(), "2027-03-04T18:00:00.000Z");
    assert.equal(holdDeadline(created, null)?.toISOString(), "2027-03-04T18:00:00.000Z");
    assert.equal(holdDeadline(null, 72), null);
    assert.equal(holdDeadline("not-a-date", 72), null);
    assert.equal(holdDeadline(created, -1), null);
  });

  it("labels 72 hours after 2027-03-01 18:00 UTC as March 4 at noon in Chicago", () => {
    const deadline = holdDeadline("2027-03-01T18:00:00Z", 72);
    assert.ok(deadline);
    const label = holdUntilLabel(deadline, "America/Chicago");
    assert.equal(label.includes("March 4, 2027"), true);
    assert.equal(label.includes("12:00 PM"), true);
  });
});

describe("payableStatus", () => {
  it("accepts only a pending or expired registration", () => {
    assert.equal(payableStatus("pending"), true);
    assert.equal(payableStatus("expired"), true);
    assert.equal(payableStatus("paid"), false);
    assert.equal(payableStatus("free"), false);
    assert.equal(payableStatus("cancelled"), false);
    assert.equal(payableStatus("refunded"), false);
    assert.equal(payableStatus("partly_refunded"), false);
    assert.equal(payableStatus(""), false);
  });
});

describe("paidAfterExpiryNote", () => {
  it("names the expired hold, and over capacity when the event filled", () => {
    assert.equal(paidAfterExpiryNote(false), "Paid after hold expired.");
    assert.equal(paidAfterExpiryNote(true), "Paid after hold expired. Over capacity.");
  });
});

describe("restoredGuestStatus", () => {
  it("declines a participation this registration created, and puts the others back", () => {
    assert.equal(restoredGuestStatus("no_response", true), "declined");
    assert.equal(restoredGuestStatus("attended", true), "declined");
    assert.equal(restoredGuestStatus("no_response", false), "no_response");
    assert.equal(restoredGuestStatus("waitlisted", false), "waitlisted");
    assert.equal(restoredGuestStatus(null, false), "declined");
    assert.equal(restoredGuestStatus("  ", false), "declined");
  });
});

describe("duplicateRegistrationMessage", () => {
  it("does not name the address", () => {
    assert.equal(
      duplicateRegistrationMessage(),
      "This person may already be registered for this event. Use the link on your confirmation page, or contact the chapter.",
    );
    assert.equal(duplicateRegistrationMessage().includes("@"), false);
  });
});

describe("shownTextMismatch", () => {
  const current = {
    currentAgreementIds: ["privacy-1", "refund-1", "conduct-1"],
    currentConsentId: "guardian-1",
  };

  it("accepts the current agreement ids when no minor is included", () => {
    assert.equal(
      shownTextMismatch({
        ...current,
        sentAgreementIds: ["privacy-1", "refund-1", "conduct-1"],
        consentRequired: false,
      }),
      null,
    );
  });

  it("refuses an agreement id that is not the current one for that kind", () => {
    assert.equal(
      shownTextMismatch({
        ...current,
        sentAgreementIds: ["privacy-0", "refund-1", "conduct-1"],
        consentRequired: false,
      }),
      AGREEMENT_TEXT_UPDATED,
    );
  });

  it("requires the current consent id when a minor is included", () => {
    assert.equal(
      shownTextMismatch({
        ...current,
        sentAgreementIds: ["privacy-1", "refund-1", "conduct-1"],
        sentConsentId: "guardian-1",
        consentRequired: true,
      }),
      null,
    );
    assert.equal(
      shownTextMismatch({
        ...current,
        sentAgreementIds: ["privacy-1", "refund-1", "conduct-1"],
        sentConsentId: "guardian-0",
        consentRequired: true,
      }),
      AGREEMENT_TEXT_UPDATED,
    );
    assert.equal(
      shownTextMismatch({
        ...current,
        sentAgreementIds: ["privacy-1", "refund-1", "conduct-1"],
        consentRequired: true,
      }),
      AGREEMENT_TEXT_UPDATED,
    );
  });

  it("refuses a consent id that is not current even when consent is optional", () => {
    assert.equal(
      shownTextMismatch({
        ...current,
        sentAgreementIds: ["privacy-1"],
        sentConsentId: "guardian-0",
        consentRequired: false,
      }),
      AGREEMENT_TEXT_UPDATED,
    );
  });
});

describe("closedTicket", () => {
  it("says why a ticket no longer admits anyone", () => {
    assert.equal(closedTicket({ status: "refunded", cancelled: true }), "refunded");
    assert.equal(closedTicket({ status: "expired", cancelled: true }), "not paid in time");
    assert.equal(closedTicket({ status: "cancelled", cancelled: true }), "cancelled");
    assert.equal(closedTicket({ status: "free", cancelled: true }), "cancelled");
  });

  it("leaves a good ticket open", () => {
    for (const status of ["paid", "free", "pending"]) assert.equal(closedTicket({ status, cancelled: false }), null);
  });

  it("stops check-in unless staff have the person as attending, or they are already in", () => {
    for (const guest of ["declined", "no_show", "no_response", null]) {
      assert.equal(closedTicketStops("refunded", guest), true);
      assert.equal(closedTicketStops(null, guest), false);
    }
    assert.equal(closedTicketStops("refunded", "attending"), false);
    assert.equal(closedTicketStops("refunded", "attended"), false);
  });
});
