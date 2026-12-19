import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { shouldPurgeStaleSignIns } from "./sign-in-purge-rules.ts";

const started = 1_700_000_000_000;

describe("shouldPurgeStaleSignIns", () => {
  it("runs on the first call", () => {
    assert.equal(shouldPurgeStaleSignIns(0, started), true);
  });

  it("does not run 59 minutes later", () => {
    assert.equal(shouldPurgeStaleSignIns(started, started + 59 * 60 * 1000), false);
  });

  it("runs 61 minutes later", () => {
    assert.equal(shouldPurgeStaleSignIns(started, started + 61 * 60 * 1000), true);
  });
});
