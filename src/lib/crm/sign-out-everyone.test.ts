import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

describe("sign out everyone", () => {
  const operators = readFileSync(join(root, "lib", "crm", "operators.ts"), "utf8");
  const page = readFileSync(join(root, "routes", "chapter", "index.tsx"), "utf8");

  it("is an admin action that deletes sessions inside a transaction", () => {
    const text = operators.slice(operators.indexOf("export const signOutEveryone"));
    assert.equal(text.includes("assertAdmin(m.role)"), true);
    assert.equal(text.includes("withTransaction"), true);
    assert.equal(text.includes('delete from "session"'), true);
    assert.equal(text.includes('action: "sessions_revoked"'), true);
    assert.equal(text.includes("detail: { count }"), true);
    assert.equal(text.includes("verification"), false);
  });

  it("shows the button only for an admin", () => {
    const at = page.indexOf('triggerLabel="Sign out everyone"');
    assert.ok(at > 0);
    const before = page.slice(0, at);
    assert.ok(before.lastIndexOf("{isAdmin ? (") > before.lastIndexOf(") : null}"));
    assert.equal(page.includes('description="Everyone, including you, will have to sign in again. Signed-in browsers may keep working for up to 5 minutes."'), true);
    assert.equal(page.includes('window.location.assign("/login")'), true);
  });
});
