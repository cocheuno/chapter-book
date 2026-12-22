import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return walk(full);
    return /\.tsx?$/.test(name) && !name.endsWith(".test.ts") ? [full] : [];
  });
}

const sources = walk(join(root, "src")).map((file) => ({
  file: file.slice(root.length + 1).replaceAll("\\", "/"),
  text: readFileSync(file, "utf8"),
}));

describe("the mail seam", () => {
  it("has one place that calls the provider, and one that calls that", () => {
    assert.deepEqual(
      sources.filter((source) => source.text.includes("api.resend.com")).map((source) => source.file),
      ["src/lib/mail/resend.ts"],
    );
    assert.deepEqual(
      sources.filter((source) => /\bsendWithResend\(/.test(source.text)).map((source) => source.file).sort(),
      ["src/lib/mail/outbox.ts", "src/lib/mail/resend.ts"],
    );
  });

  it("the sender claims only queued rows or a lapsed lease, never held ones", () => {
    const outbox = sources.find((source) => source.file === "src/lib/mail/outbox.ts")?.text ?? "";
    const claim = outbox.slice(outbox.indexOf("const claimed"), outbox.indexOf("const row = claimed[0]"));
    assert.equal(claim.includes("status = 'queued'"), true);
    assert.equal(claim.includes("for update skip locked"), true);
    assert.equal(claim.includes("held"), false);
  });

  it("held mail reaches the queue only through the release button", () => {
    const releasing = sources.filter((source) => /set status = 'queued'[^`]*status = 'held'/.test(source.text));
    assert.deepEqual(
      releasing.map((source) => source.file),
      ["src/lib/crm/mail-desk.ts"],
    );
  });

  it("sends after the transaction, not inside it", () => {
    for (const file of ["src/lib/crm/registration-public.ts", "src/lib/crm/registration-desk.ts"]) {
      const text = sources.find((source) => source.file === file)?.text ?? "";
      const at = text.indexOf("await sendSoon(");
      assert.ok(at > 0, file);
      const before = text.slice(text.lastIndexOf("withTransaction(", at), at);
      assert.equal(/^ {4,6}\}\);$/m.test(before), true, `${file}: the transaction ends first`);
    }
  });
});
