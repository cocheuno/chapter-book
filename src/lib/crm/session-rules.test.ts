import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  conferenceDays,
  kindNeedsTitle,
  publicKindLabel,
  SESSION_KINDS,
  sessionKind,
  sessionKindLabel,
  sessionTimesProblem,
} from "./session-rules.ts";

describe("session types", () => {
  it("offers each type once, starting with check-in and ending with Other", () => {
    assert.deepEqual(
      SESSION_KINDS.map((kind) => kind.label),
      [
        "Check-in",
        "Breakfast",
        "Welcome",
        "Conference",
        "Talk",
        "Panel discussion",
        "Workshop",
        "Poster session",
        "Break",
        "Lunch",
        "Tour",
        "Prayer",
        "Confession",
        "Mass",
        "Reception",
        "Dinner",
        "Closing remarks",
        "Other",
      ],
    );
  });

  it("keeps the types already stored", () => {
    for (const key of ["check_in", "conference", "mass", "dinner", "talk"]) assert.equal(sessionKind(key), key);
  });

  it("asks for a title only for a talk and for Other, which the public page does not name", () => {
    const keys = SESSION_KINDS.map((kind) => kind.key);
    assert.deepEqual(keys.filter(kindNeedsTitle), ["talk", "other"]);
    assert.deepEqual(keys.filter((key) => !publicKindLabel(key)), ["talk", "other"]);
    assert.equal(publicKindLabel("lunch"), "Lunch");
    assert.equal(publicKindLabel(null), "");
  });

  it("treats a session with no type, or an unknown one, as a talk", () => {
    assert.equal(sessionKind(null), "talk");
    assert.equal(sessionKind("picnic"), "talk");
    assert.equal(sessionKindLabel(undefined), "Talk");
    assert.equal(sessionKindLabel("mass"), "Mass");
    assert.equal(sessionKindLabel("lunch"), "Lunch");
  });
});

describe("session times", () => {
  const nine = "2027-04-16T09:00:00-05:00";
  const ten = "2027-04-16T10:00:00-05:00";

  it("accepts both times, a start alone, or neither", () => {
    assert.equal(sessionTimesProblem(nine, ten), null);
    assert.equal(sessionTimesProblem(nine, ""), null);
    assert.equal(sessionTimesProblem("", ""), null);
  });

  it("refuses an end that is not after the start, or has no start", () => {
    assert.match(sessionTimesProblem(ten, nine) ?? "", /after the start/);
    assert.match(sessionTimesProblem(nine, nine) ?? "", /after the start/);
    assert.match(sessionTimesProblem("", ten) ?? "", /start time as well/);
  });

  it("compares moments, not text, across time zones", () => {
    assert.equal(sessionTimesProblem("2027-04-16T14:00:00Z", "2027-04-16T10:00:00-05:00"), null);
  });

  it("refuses text that is not a time", () => {
    assert.match(sessionTimesProblem("tomorrow", "") ?? "", /start time is not valid/);
    assert.match(sessionTimesProblem(nine, "2027-99-16T09:00:00Z") ?? "", /end time is not valid/);
  });
});

describe("conference days", () => {
  const zone = "America/Chicago";

  it("is one day for 8 AM to 8 PM, though the end is the next day in UTC", () => {
    assert.deepEqual(conferenceDays("2027-04-16T13:00:00Z", "2027-04-17T01:00:00Z", zone), ["2027-04-16"]);
  });

  it("is one day with no end, or an end at midnight", () => {
    assert.deepEqual(conferenceDays("2027-04-16T13:00:00Z", null, zone), ["2027-04-16"]);
    assert.deepEqual(conferenceDays("2027-04-16T13:00:00Z", "2027-04-17T05:00:00Z", zone), ["2027-04-16"]);
  });

  it("lists each day of a longer conference, across a month's end", () => {
    assert.deepEqual(conferenceDays("2027-04-30T13:00:00Z", "2027-05-02T20:00:00Z", zone), [
      "2027-04-30",
      "2027-05-01",
      "2027-05-02",
    ]);
  });

  it("is empty when the conference has no start", () => {
    assert.deepEqual(conferenceDays(null, null, zone), []);
  });
});
