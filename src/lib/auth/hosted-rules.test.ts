import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isHosted, sessionCookieCacheEnabled, trustedOriginsFor, twoFactorRequired } from "./hosted-rules.ts";

const localDevOrigins = ["http://localhost:8080", "http://127.0.0.1:8080", "http://[::1]:8080"];
const previewAllowedHosts = ["*.preview.example"];

describe("isHosted", () => {
  it("is false when both values are blank", () => {
    assert.equal(isHosted({}), false);
    assert.equal(isHosted({ vercelEnv: "", betterAuthUrl: "" }), false);
    assert.equal(isHosted({ vercelEnv: "  ", betterAuthUrl: " \t " }), false);
  });

  it("is true when either value is set", () => {
    assert.equal(isHosted({ vercelEnv: "preview" }), true);
    assert.equal(isHosted({ vercelEnv: "production" }), true);
    assert.equal(isHosted({ betterAuthUrl: "https://chapter.example" }), true);
    assert.equal(isHosted({ vercelEnv: "preview", betterAuthUrl: "https://chapter.example" }), true);
  });
});

describe("sessionCookieCacheEnabled", () => {
  it("is off on a hosted deployment and on everywhere else", () => {
    assert.equal(sessionCookieCacheEnabled(true), false);
    assert.equal(sessionCookieCacheEnabled(false), true);
  });
});

describe("twoFactorRequired", () => {
  it("treats on as required in any environment", () => {
    assert.equal(twoFactorRequired({ flag: "on" }), true);
    assert.equal(twoFactorRequired({ flag: "ON", vercelEnv: "preview" }), true);
    assert.equal(twoFactorRequired({ flag: "  On  ", vercelEnv: "production" }), true);
    assert.equal(twoFactorRequired({ flag: "on", vercelEnv: "" }), true);
  });

  it("treats off as not required in any environment", () => {
    assert.equal(twoFactorRequired({ flag: "off", vercelEnv: "production" }), false);
    assert.equal(twoFactorRequired({ flag: "OFF", vercelEnv: "preview" }), false);
    assert.equal(twoFactorRequired({ flag: "  off  " }), false);
  });

  it("requires two-step sign-in only on production when the flag is blank or something else", () => {
    assert.equal(twoFactorRequired({ vercelEnv: "production" }), true);
    assert.equal(twoFactorRequired({ flag: "", vercelEnv: "production" }), true);
    assert.equal(twoFactorRequired({ flag: "   ", vercelEnv: "production" }), true);
    assert.equal(twoFactorRequired({ flag: "yes", vercelEnv: "production" }), true);
    assert.equal(twoFactorRequired({ vercelEnv: "preview" }), false);
    assert.equal(twoFactorRequired({ flag: "", vercelEnv: "preview" }), false);
    assert.equal(twoFactorRequired({ vercelEnv: "development" }), false);
    assert.equal(twoFactorRequired({ vercelEnv: "Production" }), false);
    assert.equal(twoFactorRequired({}), false);
    assert.equal(twoFactorRequired({ vercelEnv: undefined, flag: undefined }), false);
  });
});

describe("trustedOriginsFor", () => {
  const shared = { localDevOrigins, previewAllowedHosts };

  it("trusts only the public origin on hosted production", () => {
    const origins = trustedOriginsFor({
      ...shared,
      hosted: true,
      vercelEnv: "production",
      explicitBaseURL: "https://chapter.example",
    });
    assert.deepEqual(origins, ["https://chapter.example"]);
    assert.equal(origins.some((origin) => origin.includes("*")), false);
    assert.equal(origins.some((origin) => origin.includes("localhost")), false);
  });

  it("skips a blank origin on hosted production", () => {
    const origins = trustedOriginsFor({
      ...shared,
      hosted: true,
      vercelEnv: "production",
      explicitBaseURL: "  ",
    });
    assert.equal(origins.some((origin) => origin.includes("*")), false);
    assert.equal(origins.some((origin) => origin.includes("localhost")), false);
    assert.deepEqual(origins, []);
  });

  it("trusts the public origin and Vercel preview hosts on any other hosted app", () => {
    assert.deepEqual(
      trustedOriginsFor({
        ...shared,
        hosted: true,
        vercelEnv: "preview",
        explicitBaseURL: "https://chapter.example",
      }),
      ["https://chapter.example", "https://*.vercel.app"],
    );
    assert.deepEqual(
      trustedOriginsFor({
        ...shared,
        hosted: true,
        vercelEnv: "preview",
        explicitBaseURL: "",
      }),
      ["https://*.vercel.app"],
    );
  });

  it("keeps today's list when the app is not hosted", () => {
    assert.deepEqual(
      trustedOriginsFor({
        ...shared,
        hosted: false,
        explicitBaseURL: "https://chapter.example",
      }),
      ["https://chapter.example", "https://*.vercel.app", ...localDevOrigins],
    );
    assert.deepEqual(trustedOriginsFor({ ...shared, hosted: false }), [
      "*.preview.example",
      "https://*.preview.example",
      "http://*.preview.example",
      "https://*.vercel.app",
      ...localDevOrigins,
    ]);
  });
});
