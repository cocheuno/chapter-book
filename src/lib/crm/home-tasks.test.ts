import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { lastDayOfWeek, splitHomeTasks } from "./home-tasks.ts";

const task = (id: string, due_on: string | null) => ({ id, due_on });
const ids = (rows: { id: string }[]) => rows.map((row) => row.id);

describe("splitHomeTasks", () => {
  it("puts each task on one list, and leaves later tasks out", () => {
    const split = splitHomeTasks(
      [
        task("long ago", "2025-11-15"),
        task("yesterday", "2026-12-28"),
        task("today", "2026-12-29"),
        task("in 6 days", "2027-01-04"),
        task("in 7 days", "2027-01-05"),
        task("no date", null),
      ],
      "2026-12-29",
    );
    assert.deepEqual(ids(split.overdue), ["long ago", "yesterday"]);
    assert.deepEqual(ids(split.week), ["today", "in 6 days"]);
    assert.deepEqual(ids(split.undated), ["no date"]);
  });

  it("keeps the order it was given", () => {
    const split = splitHomeTasks([task("b", "2026-12-30"), task("a", "2026-12-29")], "2026-12-29");
    assert.deepEqual(ids(split.week), ["b", "a"]);
  });
});

describe("lastDayOfWeek", () => {
  it("is six days on, across a year end", () => {
    assert.equal(lastDayOfWeek("2026-12-29"), "2027-01-04");
  });
});
