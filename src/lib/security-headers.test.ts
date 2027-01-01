import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applySecurityHeaders, cspHeaderName, noStorePath, SECURITY_CSP } from "./security-headers.ts";

const ALWAYS = [
  ["x-content-type-options", "nosniff"],
  ["referrer-policy", "strict-origin-when-cross-origin"],
  ["permissions-policy", "camera=(), microphone=(), geolocation=()"],
] as const;

function applied(hosted: boolean, existing?: Headers, cspMode?: string): Headers {
  const headers = existing ?? new Headers();
  applySecurityHeaders(headers, hosted, cspMode);
  return headers;
}

describe("security headers", () => {
  it("sends the always headers when the app is not hosted", () => {
    const headers = applied(false);
    for (const [name, value] of ALWAYS) assert.equal(headers.get(name), value);
    assert.equal(headers.get("strict-transport-security"), null);
    assert.equal(headers.get("x-frame-options"), null);
    assert.equal(headers.get("content-security-policy"), null);
    assert.equal(headers.get("content-security-policy-report-only"), null);
  });

  it("adds HSTS, framing denial, and an enforcing policy when the app is hosted", () => {
    const headers = applied(true);
    for (const [name, value] of ALWAYS) assert.equal(headers.get(name), value);
    assert.equal(headers.get("strict-transport-security"), "max-age=31536000");
    assert.equal(headers.get("x-frame-options"), "DENY");
    assert.equal(headers.get("content-security-policy"), SECURITY_CSP);
    assert.equal(headers.get("content-security-policy-report-only"), null);
    assert.match(SECURITY_CSP, /object-src 'none'/);
    assert.match(SECURITY_CSP, /frame-ancestors 'none'/);
  });

  it("allows blob previews in the image rule", () => {
    assert.match(SECURITY_CSP, /img-src 'self' data: blob: https:/);
  });

  it("sends only the report-only policy when CSP_MODE is report", () => {
    const headers = applied(true, undefined, "report");
    assert.equal(headers.get("content-security-policy-report-only"), SECURITY_CSP);
    assert.equal(headers.get("content-security-policy"), null);
    assert.equal(cspHeaderName(" report "), "Content-Security-Policy-Report-Only");
    assert.equal(cspHeaderName("REPORT"), "Content-Security-Policy-Report-Only");
    assert.equal(cspHeaderName("enforce"), "Content-Security-Policy");
    assert.equal(cspHeaderName(undefined), "Content-Security-Policy");
  });

  it("does not overwrite a header that is already present", () => {
    const headers = applied(
      true,
      new Headers({
        "Access-Control-Allow-Origin": "https://scs-wisconsin-usa.org",
        "X-Frame-Options": "SAMEORIGIN",
      }),
    );
    assert.equal(headers.get("access-control-allow-origin"), "https://scs-wisconsin-usa.org");
    assert.equal(headers.get("x-frame-options"), "SAMEORIGIN");
    assert.equal(headers.get("x-content-type-options"), "nosniff");
  });
});

describe("noStorePath", () => {
  it("is true only for registration, consent and attendee app link paths", () => {
    assert.equal(noStorePath("/r/abc"), true);
    assert.equal(noStorePath("/c/abc"), true);
    assert.equal(noStorePath("/a/abc"), true);
    assert.equal(noStorePath("/account"), false);
    assert.equal(noStorePath("/p/x"), false);
    assert.equal(noStorePath("/register"), false);
    assert.equal(noStorePath("/r"), false);
  });
});
