import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { signInLocked } from "./sign-in-lock-rules.ts";

describe("signInLocked", () => {
  const now = new Date("2027-03-04T18:00:00.000Z");
  const minute = 60 * 1000;

  it("locks only at 10 failures inside the 15 minute window", () => {
    assert.equal(signInLocked({ count: 9, windowStart: new Date(now.getTime() - minute), now }), false);
    assert.equal(signInLocked({ count: 10, windowStart: new Date(now.getTime() - 14 * minute), now }), true);
    assert.equal(signInLocked({ count: 10, windowStart: new Date(now.getTime() - 16 * minute), now }), false);
    assert.equal(signInLocked({ count: 10, windowStart: null, now }), false);
    assert.equal(signInLocked({ count: 10, windowStart: "not-a-date", now }), false);
  });
});
