import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { doorUndoIds } from "./door-rules.ts";

const closed = (...participationIds: string[]) => ({
  action: "door_closed",
  detail: { count: participationIds.length, participationIds },
});
const reopened = { action: "door_reopened", detail: { count: 1 } };

describe("doorUndoIds", () => {
  it("is empty when the door was never closed", () => {
    assert.deepEqual(doorUndoIds([]), []);
  });

  it("collects every close since the last undo, once each", () => {
    assert.deepEqual(doorUndoIds([closed("c"), closed("a", "b", "c")]), ["c", "a", "b"]);
  });

  it("stops at an undo", () => {
    assert.deepEqual(doorUndoIds([reopened, closed("a")]), []);
    assert.deepEqual(doorUndoIds([closed("b"), reopened, closed("a")]), ["b"]);
  });

  it("reads detail stored as text and ignores anything that is not an id", () => {
    assert.deepEqual(
      doorUndoIds([
        { action: "door_closed", detail: '{"participationIds":["a"]}' },
        { action: "door_closed", detail: "not json" },
        { action: "door_closed", detail: null },
        { action: "door_closed", detail: { participationIds: ["b", 4, null] } },
        { action: "export", detail: { participationIds: ["x"] } },
      ]),
      ["a", "b"],
    );
  });
});
