import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isHosted, trustedOriginsFor } from "./hosted-rules.ts";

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
