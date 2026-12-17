import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const authDir = dirname(fileURLToPath(import.meta.url));

function section(source: string, start: string, end: string): string {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0, "missing start marker: " + start);
  assert.ok(to > from, "missing end marker: " + end);
  return source.slice(from, to);
}

describe("hosted auth wiring", () => {
  const server = readFileSync(join(authDir, "server.ts"), "utf8");
  const verify = readFileSync(join(authDir, "verify.server.ts"), "utf8");

  it("loads bearer and gate identity only when the app is not hosted", () => {
    const plugins = section(server, "plugins: [", "tanstackStartCookies()");
    assert.equal(plugins.includes("bearer(),"), false);
    assert.equal(plugins.includes("gateIdentitySessions(),"), false);
    assert.equal(plugins.includes("...(hosted ? [] : [gateIdentitySessions()])"), true);
    assert.equal(plugins.includes("...(hosted ? [] : [bearer()])"), true);
  });

  it("trusts the gate provider only when the app is not hosted", () => {
    assert.equal(server.includes("...(hosted ? [] : [GATE_PROVIDER_ID])"), true);
  });

  it("refuses a hosted process with a blank auth secret", () => {
    assert.equal(server.includes('throw new Error("BETTER_AUTH_SECRET is not set on this deployment.")'), true);
    assert.equal(server.includes("authSecret ?? previewAuthSecret()"), true);
  });

  it("ignores a client bearer token when hosted and still fails closed", () => {
    const session = section(verify, "export async function getSessionUser", "export async function requireUserId");
    const hosted = session.indexOf("if (hosted)");
    const strip = session.indexOf('headers.delete("Authorization")', hosted);
    const bearer = session.indexOf("else if (bearerToken)", strip);
    assert.ok(hosted >= 0);
    assert.ok(strip > hosted);
    assert.ok(bearer > strip);
    assert.match(
      verify,
      /Auth is disabled \(VITE_AUTH_ENABLED=false\) but DATABASE_URL is set/,
    );
    assert.equal(verify.includes("return DEV_USER_ID"), true);
  });
});
