import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { rolesToSave } from "./person-role-rules.ts";

describe("rolesToSave", () => {
  it("trims, drops blanks and repeats, and keeps the order", () => {
    assert.deepEqual(rolesToSave([" speaker ", "", "clergy", "speaker"], []), ["speaker", "clergy"]);
  });

  it("keeps an older role the person already has", () => {
    assert.deepEqual(rolesToSave(["patron", "donor"], ["patron"]), ["patron", "donor"]);
  });

  it("refuses a role that is neither listed nor already theirs", () => {
    assert.throws(() => rolesToSave(["donor", "patron"], ["donor"]), /Choose a role from the list\./);
  });

  it("refuses an empty choice", () => {
    assert.throws(() => rolesToSave([], ["friend"]), /Choose at least one role\./);
    assert.throws(() => rolesToSave([" "], ["friend"]), /Choose at least one role\./);
  });
});
