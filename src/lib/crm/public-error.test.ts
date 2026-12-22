import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { publicErrorText } from "./public-error.ts";

const fallback = "Please try again.";

describe("publicErrorText", () => {
  it("keeps a short sentence and hides anything else", () => {
    assert.equal(publicErrorText(new Error("Seat is full."), fallback), "Seat is full.");
    assert.equal(
      publicErrorText(new Error("Please complete the check and try again."), fallback),
      "Please complete the check and try again.",
    );
    assert.equal(
      publicErrorText(new Error("Cannot read properties of undefined (reading 'trim')"), fallback),
      fallback,
    );
    assert.equal(publicErrorText(new Error('[{"code":"invalid_type"}]'), fallback), fallback);
    assert.equal(publicErrorText(new Error("Failed to fetch"), fallback), fallback);
    assert.equal(publicErrorText("Seat is full.", fallback), fallback);
  });
});
