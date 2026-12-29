import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { conferenceDays, SESSION_KINDS, sessionKind, sessionKindLabel, sessionTimesProblem } from "./session-rules.ts";

describe("session types", () => {
  it("offers the five types in the order of the day", () => {
    assert.deepEqual(
      SESSION_KINDS.map((kind) => kind.label),
      ["Check-in", "Conference", "Mass", "Dinner", "Talk"],
    );
  });

  it("treats a session with no type, or an unknown one, as a talk", () => {
    assert.equal(sessionKind(null), "talk");
    assert.equal(sessionKind("picnic"), "talk");
    assert.equal(sessionKindLabel(undefined), "Talk");
    assert.equal(sessionKindLabel("mass"), "Mass");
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
