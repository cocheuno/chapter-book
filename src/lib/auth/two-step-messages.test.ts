import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SIGN_IN_LOCKED_CODE, SIGN_IN_LOCKED_MESSAGE } from "./sign-in-lock-rules.ts";
import {
  LOCKED_CODE_MESSAGE,
  SIGN_IN_LIMIT_MESSAGE,
  WRONG_CODE_MESSAGE,
  signInErrorMessage,
  twoStepCodeMessage,
} from "./two-step-messages.ts";

describe("signInErrorMessage", () => {
  it("uses the account-lock sentence before the per-minute limit", () => {
    assert.equal(
      signInErrorMessage({ status: 429, code: SIGN_IN_LOCKED_CODE, message: "Too many requests." }),
      SIGN_IN_LOCKED_MESSAGE,
    );
  });

  it("uses the fixed sentence for a 429", () => {
    assert.equal(signInErrorMessage({ status: 429, message: "Too many requests. Please try again later." }), SIGN_IN_LIMIT_MESSAGE);
    assert.equal(signInErrorMessage({ statusCode: 429 }), SIGN_IN_LIMIT_MESSAGE);
  });

  it("keeps other sign-in failures", () => {
    assert.equal(signInErrorMessage({ status: 401, message: "Invalid email or password" }), "Invalid email or password");
    assert.equal(signInErrorMessage(null), "Could not sign in");
  });
});

describe("twoStepCodeMessage", () => {
  it("uses the lock sentence only when the plugin reports a lock", () => {
    assert.equal(twoStepCodeMessage({ code: "ACCOUNT_TEMPORARILY_LOCKED", status: 429 }), LOCKED_CODE_MESSAGE);
    assert.equal(
      twoStepCodeMessage({
        message: "Too many failed verification attempts. Your account is temporarily locked. Please try again later.",
      }),
      LOCKED_CODE_MESSAGE,
    );
  });

  it("uses the wrong-code sentence for any other refusal", () => {
    assert.equal(twoStepCodeMessage({ code: "INVALID_CODE", message: "Invalid code" }), WRONG_CODE_MESSAGE);
    assert.equal(twoStepCodeMessage({ code: "INVALID_BACKUP_CODE" }), WRONG_CODE_MESSAGE);
    assert.equal(twoStepCodeMessage({ status: 429, message: "Too many requests. Please try again later." }), WRONG_CODE_MESSAGE);
  });
});
