import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { projectRoot } from "./with-app-env.mjs";

test("the pinned Node major is the same everywhere", () => {
  const root = projectRoot();
  const major = readFileSync(join(root, ".nvmrc"), "utf8").trim();
  assert.match(major, /^\d+$/);

  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  assert.equal(pkg.engines.node, `${major}.x`);

  const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
  assert.equal(lock.packages[""].engines.node, pkg.engines.node);

  const workflowDir = join(root, ".github", "workflows");
  for (const name of readdirSync(workflowDir)) {
    if (!name.endsWith(".yml")) continue;
    const text = readFileSync(join(workflowDir, name), "utf8");
    for (const match of text.matchAll(/node-version:\s*(\S+)/g)) {
      assert.equal(match[1], major, name);
    }
  }
});
