import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));

function source(name: string): string {
  return readFileSync(join(dir, name), "utf8");
}

const files = {
  actions: source("actions.ts"),
  setup: source("registration-setup.ts"),
  operators: source("operators.ts"),
};

/** Each of these handlers writes more than once, so the whole sequence is one transaction. */
const covered: { name: string; file: keyof typeof files }[] = [
  { name: "createPerson", file: "actions" },
  { name: "updatePerson", file: "actions" },
  { name: "createOrganization", file: "actions" },
  { name: "createEvent", file: "actions" },
  { name: "updateEvent", file: "actions" },
  { name: "cloneEvent", file: "actions" },
  { name: "walkUpCheckIn", file: "actions" },
  { name: "sendMail", file: "actions" },
  { name: "savePart", file: "setup" },
  { name: "saveTicketType", file: "setup" },
  { name: "acceptInvite", file: "operators" },
  { name: "inviteOperator", file: "operators" },
  { name: "setOperatorDisabled", file: "operators" },
];

function handlerSlice(text: string, name: string): string {
  const startMark = `export const ${name} = createServerFn`;
  const start = text.indexOf(startMark);
  assert.ok(start >= 0, `missing ${name}`);
  const from = text.slice(start);
  const next = from.indexOf("\nexport const ", startMark.length);
  return next === -1 ? from : from.slice(0, next);
}

describe("transaction coverage", () => {
  for (const { name, file } of covered) {
    it(`${name} keeps every write on the transaction`, () => {
      const slice = handlerSlice(files[file], name);
      const at = slice.indexOf("withTransaction(");
      assert.ok(at >= 0, `${name} calls withTransaction`);
      const inside = slice.slice(at);
      assert.equal(/\bsql\s*[`<]/.test(inside), false, `${name} uses the outer sql handle`);
      assert.equal(inside.includes("getSql("), false, `${name} calls getSql`);
    });
  }
});
