import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ATTENDEE_ANSWER_COLUMNS,
  DIETARY_TAGS,
  LODGING,
  REFUND_REQUIRED,
  TITLES,
  attendeeAnswerCells,
  attendeeView,
  purgedDetails,
  badgePrintName,
  blankDetails,
  detailsErrors,
  detailsSchema,
  dietaryTagCounts,
  lodgingLabel,
  nightOptions,
  normalizeDetails,
  personRoleKey,
  personTitles,
  readDetails,
  transferredDetails,
  roomShareAnswer,
  storedDietary,
} from "./registration-details.ts";

const NIGHTS = "Thursday, April 15\nFriday, April 16";

function filled(over: Record<string, unknown> = {}) {
  return {
    ...blankDetails(),
    title: "Dr.",
    badgeName: "Ann",
    position: "Professor",
    city: "Madison",
    state: "WI",
    dietaryTags: ["vegetarian"],
    lodging: "none",
    nights: [],
    roomShare: false,
    roommate: "",
    parking: false,
    notes: "",
    refundAcknowledged: false,
    ...over,
  };
}

describe("TITLES, dietary tags, and lodging", () => {
  it("lists the title choices, including a blank", () => {
    assert.deepEqual(TITLES, ["", "Dr.", "Prof.", "Fr.", "Rev.", "Msgr.", "Deacon", "Sr.", "Br.", "Mr.", "Mrs.", "Ms."]);
  });

  it("lists the dietary tags", () => {
    assert.equal(DIETARY_TAGS.vegetarian, "Vegetarian");
    assert.equal(DIETARY_TAGS.vegan, "Vegan");
    assert.equal(DIETARY_TAGS.gluten_free, "Gluten-free");
    assert.equal(DIETARY_TAGS.dairy_free, "Dairy-free");
    assert.equal(DIETARY_TAGS.nut_allergy, "Nut allergy");
    assert.equal(DIETARY_TAGS.shellfish_allergy, "Shellfish allergy");
    assert.equal(DIETARY_TAGS.other, "Other (describe below)");
  });

  it("lists the lodging choices", () => {
    assert.equal(LODGING.none, "I don't need lodging");
    assert.equal(LODGING.hotel_block, "I'll book the conference hotel block");
    assert.equal(LODGING.need_help, "Please help me find lodging");
    assert.equal(LODGING.friends, "Staying with family or friends");
    assert.equal(lodgingLabel("hotel_block"), LODGING.hotel_block);
    assert.equal(lodgingLabel("tent"), "");
  });
});

describe("detailsSchema", () => {
  it("accepts a complete answer, including a listed night", () => {
    const parsed = detailsSchema(NIGHTS).safeParse(
      filled({ lodging: "hotel_block", nights: ["Friday, April 16"], refundAcknowledged: true }),
    );
    assert.equal(parsed.success, true);
    if (parsed.success) assert.deepEqual(parsed.data.nights, ["Friday, April 16"]);
  });

  it("accepts a blank title and omits lodging", () => {
    const parsed = detailsSchema("").safeParse(filled({ title: "", lodging: undefined }));
    assert.equal(parsed.success, true);
  });

  it("rejects a title, a tag, a night, or a length that is not allowed", () => {
    assert.equal(detailsSchema(NIGHTS).safeParse(filled({ title: "Mx." })).success, false);
    assert.equal(detailsSchema(NIGHTS).safeParse(filled({ badgeName: "A".repeat(61) })).success, false);
    assert.equal(detailsSchema(NIGHTS).safeParse(filled({ notes: "n".repeat(501) })).success, false);
    assert.equal(detailsSchema(NIGHTS).safeParse(filled({ dietaryTags: ["vegan", "vegan"] })).success, false);
    assert.equal(detailsSchema(NIGHTS).safeParse(filled({ dietaryTags: Array(8).fill("vegan") })).success, false);
    assert.equal(detailsSchema(NIGHTS).safeParse(filled({ lodging: "tent" })).success, false);
    const wrongNight = detailsSchema(NIGHTS).safeParse(filled({ nights: ["Saturday, April 17"] }));
    assert.equal(wrongNight.success, false);
    if (!wrongNight.success) assert.equal(wrongNight.error.issues[0]?.message, "Choose a listed night.");
    assert.equal(detailsSchema(NIGHTS).safeParse(filled({ nights: Array(8).fill("Thursday, April 15") })).success, false);
  });
});

describe("nightOptions", () => {
  it("keeps trimmed non-blank lines, at most 7", () => {
    assert.deepEqual(nightOptions(" Thursday, April 15 \n\nFriday, April 16\n"), [
      "Thursday, April 15",
      "Friday, April 16",
    ]);
    assert.deepEqual(nightOptions("a\nb\nc\nd\ne\nf\ng\nh"), ["a", "b", "c", "d", "e", "f", "g"]);
    assert.deepEqual(nightOptions(null), []);
    assert.deepEqual(nightOptions(" \n \n"), []);
  });
});

describe("normalizeDetails", () => {
  it("trims text and drops a blank lodging choice", () => {
    const normalized = normalizeDetails({
      ...blankDetails(),
      badgeName: " Ann ",
      city: " Madison ",
      nights: [" Friday, April 16 ", ""],
      lodging: "  ",
    });
    assert.equal(normalized.badgeName, "Ann");
    assert.equal(normalized.city, "Madison");
    assert.deepEqual(normalized.nights, ["Friday, April 16"]);
    assert.equal(normalized.lodging, undefined);
  });
});

describe("detailsErrors", () => {
  const open = { refundPolicyShown: false, paid: false };

  it("asks for the refund acknowledgement only on a paid ticket when a policy is shown", () => {
    const paid = { ...open, paid: true, refundPolicyShown: true };
    assert.deepEqual(detailsErrors({ refundAcknowledged: false }, paid), [REFUND_REQUIRED]);
    assert.deepEqual(detailsErrors({ refundAcknowledged: true }, paid), []);
    assert.deepEqual(detailsErrors({ refundAcknowledged: false }, { ...open, paid: true }), []);
    assert.deepEqual(detailsErrors({ refundAcknowledged: false }, { ...open, refundPolicyShown: true }), []);
  });

  it("requires the affiliation when the ticket asks a question", () => {
    assert.deepEqual(
      detailsErrors({}, { ...open, affiliationPrompt: "Your school", affiliation: " " }),
      ["Your school is required."],
    );
    assert.deepEqual(
      detailsErrors({}, { ...open, affiliationPrompt: " Your school ", affiliation: "St. Example" }),
      [],
    );
    assert.deepEqual(detailsErrors({}, { ...open, affiliationPrompt: "  ", affiliation: "" }), []);
  });

  it("returns every problem together", () => {
    assert.deepEqual(
      detailsErrors(
        { refundAcknowledged: false },
        {
          refundPolicyShown: true,
          paid: true,
          affiliationPrompt: "Your religious community or diocese",
          affiliation: "",
        },
      ),
      [REFUND_REQUIRED, "Your religious community or diocese is required."],
    );
  });
});

describe("new person fields", () => {
  it("maps religious and academic titles and leaves the others blank", () => {
    assert.deepEqual(personTitles("Fr."), { religiousTitle: "Fr.", academicTitle: null });
    assert.deepEqual(personTitles("Rev."), { religiousTitle: "Rev.", academicTitle: null });
    assert.deepEqual(personTitles("Msgr."), { religiousTitle: "Msgr.", academicTitle: null });
    assert.deepEqual(personTitles("Deacon"), { religiousTitle: "Deacon", academicTitle: null });
    assert.deepEqual(personTitles("Sr."), { religiousTitle: "Sr.", academicTitle: null });
    assert.deepEqual(personTitles("Br."), { religiousTitle: "Br.", academicTitle: null });
    assert.deepEqual(personTitles("Dr."), { religiousTitle: null, academicTitle: "Dr." });
    assert.deepEqual(personTitles("Prof."), { religiousTitle: null, academicTitle: "Prof." });
    assert.deepEqual(personTitles("Ms."), { religiousTitle: null, academicTitle: null });
    assert.deepEqual(personTitles(""), { religiousTitle: null, academicTitle: null });
  });

  it("joins dietary tag labels with the typed note", () => {
    assert.equal(storedDietary(["nut_allergy", "vegan"], " peanuts "), "Vegan; Nut allergy; peanuts");
    assert.equal(storedDietary([], "  "), null);
    assert.equal(storedDietary(["other"], ""), "Other (describe below)");
  });

  it("keeps a People role key and drops anything else", () => {
    assert.equal(personRoleKey("student"), "student");
    assert.equal(personRoleKey(" friend "), "friend");
    assert.equal(personRoleKey(""), null);
    assert.equal(personRoleKey("pastor"), null);
  });
});

describe("desk details", () => {
  it("counts each dietary tag once per person", () => {
    assert.deepEqual(
      dietaryTagCounts([["vegan", "vegan", "gluten_free"], ["vegan"], ["unknown"]]),
      [
        { key: "vegan", label: "Vegan", count: 2 },
        { key: "gluten_free", label: "Gluten-free", count: 1 },
      ],
    );
  });

  it("prints the badge name when set, otherwise the first name", () => {
    assert.equal(badgePrintName(" Ann Lee ", "Ann"), "Ann Lee");
    assert.equal(badgePrintName("  ", "Ann"), "Ann");
    assert.equal(badgePrintName(null, "Ann"), "Ann");
  });

  it("reads stored details and ignores a value that is not details", () => {
    const details = filled({ lodging: "friends", notes: "Arriving late" });
    assert.deepEqual(readDetails(details)?.notes, "Arriving late");
    assert.deepEqual(readDetails(JSON.stringify(details))?.lodging, "friends");
    assert.equal(readDetails("not json"), null);
    assert.equal(readDetails({ title: "Mx." }), null);
  });

  it("answers room share only when the lodging questions were asked", () => {
    assert.equal(roomShareAnswer({ lodging: "friends", roomShare: false }), "No");
    assert.equal(roomShareAnswer({ lodging: "need_help", roomShare: true }), "Yes");
    assert.equal(roomShareAnswer({ roomShare: true }), "Yes");
    assert.equal(roomShareAnswer({ roomShare: false }), "");
    assert.equal(roomShareAnswer(null), "");
  });

  it("reads a housing information request, and answers stored before it was asked", () => {
    assert.equal(readDetails(filled({ housingInfo: true }))?.housingInfo, true);
    const before = readDetails(filled());
    assert.ok(before);
    assert.equal(before.housingInfo, undefined);
    assert.equal(detailsSchema("").safeParse(filled({ housingInfo: "yes" })).success, false);
  });

  it("clears notes, roommate, and dietary tags and keeps the rest", () => {
    const details = filled({
      notes: "Arriving late",
      roommate: "Pat Example",
      dietaryTags: ["vegan"],
      nights: ["Friday, April 16"],
      parking: true,
      lodging: "friends",
    });
    const purged = purgedDetails(details);
    assert.deepEqual(purged, {
      ...details,
      notes: "",
      roommate: "",
      dietaryTags: [],
    });
    assert.equal(details.notes, "Arriving late");
    assert.equal(details.roommate, "Pat Example");
    assert.deepEqual(details.dietaryTags, ["vegan"]);
    assert.equal(purgedDetails(null), null);
  });

  it("gives editors the attendee and everyone else only the desk line", () => {
    const attendee = {
      id: "a1",
      givenName: "Ann",
      familyName: "Lee",
      email: "ann.lee@example.com",
      tickets: ["General"],
      cancelled: false,
      dietary: null as string | null,
      accessibility: null as string | null,
      details: { notes: "", dietaryTags: [] as string[] },
      emergencyName: "Pat Example",
      emergencyPhone: "555-0100",
      isMinor: true,
      consentOnFile: false,
      review: true,
      changes: [{ field: "city", stored: "", typed: "Madison" }],
      changesWaiting: true,
    };
    assert.equal(attendeeView("editor", attendee), attendee);
    const adminView = attendeeView("admin", attendee);
    assert.equal("emergencyPhone" in adminView ? adminView.emergencyPhone : null, "555-0100");

    const roles = ["viewer", "guest"] as const;
    for (const role of roles) {
      const cared = attendeeView(role, { ...attendee, dietary: "peanuts" });
      assert.equal("needsCare" in cared, true);
      assert.deepEqual(cared, {
        id: "a1",
        givenName: "Ann",
        familyName: "Lee",
        tickets: ["General"],
        cancelled: false,
        needsCare: true,
      });
      const json = JSON.stringify(cared);
      for (const hidden of [
        "email",
        "emergency",
        "dietary",
        "accessibility",
        "details",
        "isMinor",
        "consent",
        "review",
        "peanuts",
        "Pat Example",
        "555-0100",
        "ann.lee@example.com",
        "Madison",
      ]) {
        assert.equal(json.includes(hidden), false, hidden);
      }
    }

    const ramp = attendeeView("viewer", { ...attendee, accessibility: "A ramp" });
    const late = attendeeView("viewer", { ...attendee, details: { notes: "Arriving late", dietaryTags: [] } });
    const tagged = attendeeView("viewer", { ...attendee, details: { notes: "", dietaryTags: ["vegan"] } });
    const blank = attendeeView("viewer", {
      ...attendee,
      dietary: "  ",
      accessibility: "",
      details: { notes: " ", dietaryTags: ["", "  "] },
    });
    const cancelled = attendeeView("viewer", { ...attendee, cancelled: true });
    assert.equal("needsCare" in ramp && ramp.needsCare, true);
    assert.equal("needsCare" in late && late.needsCare, true);
    assert.equal("needsCare" in tagged && tagged.needsCare, true);
    assert.equal("needsCare" in blank && blank.needsCare, false);
    assert.equal("cancelled" in cancelled && cancelled.cancelled, true);
  });
});

describe("attendeeAnswerCells", () => {
  const person = {
    details: null,
    isMinor: false,
    consentOnFile: false,
    emergencyName: null,
    emergencyPhone: null,
    heardFrom: null,
    newsOptIn: false,
  };
  const named = (cells: string[]) =>
    Object.fromEntries(ATTENDEE_ANSWER_COLUMNS.map((column, index) => [column, cells[index]]));

  it("fills one cell for each column, in order", () => {
    const details = readDetails({
      title: "Dr.",
      badgeName: "Bea",
      position: "Physicist",
      city: "Exampleville",
      state: "WI",
      dietaryTags: ["vegan", "nut_allergy"],
      lodging: "need_help",
      nights: ["Thursday", "Friday"],
      roomShare: true,
      roommate: "Ada Example",
      parking: false,
      notes: "Arrives late",
      refundAcknowledged: true,
      housingInfo: true,
    });
    assert.ok(details);
    const cells = attendeeAnswerCells({
      ...person,
      details,
      emergencyName: "Sam Example",
      emergencyPhone: "555-0100",
      heardFrom: "Bulletin",
      newsOptIn: true,
    });
    assert.deepEqual(cells, [
      "Dr.",
      "Bea",
      "Physicist",
      "Exampleville",
      "WI",
      "Vegan; Nut allergy",
      "Please help me find lodging",
      "Thursday; Friday",
      "Yes",
      "Ada Example",
      "No",
      "Arrives late",
      "Yes",
      "No",
      "",
      "Sam Example",
      "555-0100",
      "Bulletin",
      "Yes",
      "Yes",
    ]);
    assert.equal(cells.length, ATTENDEE_ANSWER_COLUMNS.length);
  });

  it("leaves form answers blank when none were stored", () => {
    const cells = attendeeAnswerCells(person);
    assert.equal(cells.length, ATTENDEE_ANSWER_COLUMNS.length);
    assert.deepEqual(cells.slice(0, 13), Array(13).fill(""));
    assert.equal(named(cells).under_18, "No");
    assert.equal(named(cells).news_opt_in, "No");
    assert.equal(named(cells).wants_housing_info, "");
  });

  it("answers consent only for someone under 18", () => {
    assert.equal(named(attendeeAnswerCells({ ...person, consentOnFile: true })).consent_on_file, "");
    const minor = { ...person, isMinor: true };
    assert.equal(named(attendeeAnswerCells(minor)).under_18, "Yes");
    assert.equal(named(attendeeAnswerCells(minor)).consent_on_file, "No");
    assert.equal(named(attendeeAnswerCells({ ...minor, consentOnFile: true })).consent_on_file, "Yes");
  });
});

describe("transferredDetails", () => {
  it("keeps only that the refund policy was accepted", () => {
    const kept = transferredDetails({
      ...blankDetails(),
      title: "Dr.",
      badgeName: "Bee",
      dietaryTags: ["vegan"],
      notes: "late",
      housingInfo: true,
      refundAcknowledged: true,
    });
    assert.deepEqual(kept, { ...blankDetails(), refundAcknowledged: true });
    assert.equal(transferredDetails(null), null);
  });
});
