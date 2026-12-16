import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  PAY_RETURN_MAX_AGE_MS,
  manageTokenFromUrl,
  paidSearch,
  payReturnToken,
  payReturnValue,
} from "./pay-return.ts";

const token = "0123456789abcdef".repeat(3);
const now = 1_800_000_000_000;
const fiveMinutes = 5 * 60 * 1000;

describe("payReturnValue and payReturnToken", () => {
  it("returns the token when it is read at the same time it was stored", () => {
    const raw = payReturnValue(token, now);
    assert.equal(payReturnToken(raw, now), token);
  });

  it("keeps a value that is exactly 24 hours old and drops one that is 1 ms older", () => {
    const fresh = payReturnValue(token, now - PAY_RETURN_MAX_AGE_MS);
    const stale = payReturnValue(token, now - PAY_RETURN_MAX_AGE_MS - 1);
    assert.equal(payReturnToken(fresh, now), token);
    assert.equal(payReturnToken(stale, now), null);
  });

  it("drops a value dated more than 5 minutes after now", () => {
    const ahead = payReturnValue(token, now + fiveMinutes + 1);
    assert.equal(payReturnToken(ahead, now), null);
  });

  it("drops missing, malformed, and invalid tokens", () => {
    assert.equal(payReturnToken(null, now), null);
    assert.equal(payReturnToken("", now), null);
    assert.equal(payReturnToken("not json", now), null);
    assert.equal(payReturnToken("[]", now), null);
    assert.equal(payReturnToken(JSON.stringify({ at: 1 }), now), null);
    assert.equal(payReturnToken(JSON.stringify({ token: `${"a".repeat(20)}!`, at: now }), now), null);
    assert.equal(payReturnToken(JSON.stringify({ token: "a".repeat(10), at: now }), now), null);
    assert.equal(payReturnValue("abcdefghij", now), null);
    assert.equal(payReturnValue("not a token", now), null);
  });
});

describe("manageTokenFromUrl", () => {
  it("reads a manage token and ignores other addresses", () => {
    assert.equal(manageTokenFromUrl(`/r/${token}`), token);
    assert.equal(manageTokenFromUrl(`https://example.org/r/${token}`), token);
    assert.equal(manageTokenFromUrl(`/r/${token}?x=1`), token);
    assert.equal(manageTokenFromUrl(`/r/${token}#top`), token);
    assert.equal(manageTokenFromUrl("/p/x/register"), null);
    assert.equal(manageTokenFromUrl("/r/short"), null);
    assert.equal(manageTokenFromUrl(""), null);
  });
});

describe("paidSearch", () => {
  it("keeps paid=1 from a string or a number and drops anything else", () => {
    assert.deepEqual(paidSearch({ paid: "1" }), { paid: "1" });
    assert.deepEqual(paidSearch({ paid: 1 }), { paid: "1" });
    assert.deepEqual(paidSearch({ paid: "yes" }), {});
    assert.deepEqual(paidSearch({ paid: 2 }), {});
    assert.deepEqual(paidSearch({}), {});
  });
});
