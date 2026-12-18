import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { isGuardedMigration } from "./migration-guard.mjs";
import { pendingMigrations } from "./migration-plan.mjs";
import { projectRoot } from "./with-app-env.mjs";

const TABLES = [
  "chapters",
  "persons",
  "events",
  "registrations",
  "payments",
  "audit_log",
  "public_throttle",
  "user",
  "session",
  "twoFactor",
  "rateLimit",
];

/**
 * `.sql` files directly in migrations/, in name order. The auth/ folder is not read.
 * @returns {{ dir: string, names: string[] }}
 */
function migrationFiles() {
  const dir = join(projectRoot(), "migrations");
  const names = readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .sort((a, b) => a.localeCompare(b));
  return { dir, names };
}

test("migrations apply on an in-memory database, and guarded files apply again", async () => {
  const { dir, names } = migrationFiles();
  const db = new PGlite();
  try {
    await db.waitReady;
    const applyFile = async (name) => {
      try {
        await db.exec(readFileSync(join(dir, name), "utf8"));
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        throw new Error(`${name}: ${message}`);
      }
    };
    for (const name of names) {
      await applyFile(name);
      if (isGuardedMigration(name)) await applyFile(name);
    }
    const found = await db.query(
      "select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r'",
    );
    const have = new Set(found.rows.map((row) => row.name));
    for (const name of TABLES) assert.equal(have.has(name), true, name);
  } finally {
    await db.close();
  }
});

test("a second run of the applier has nothing left", () => {
  const { names } = migrationFiles();
  assert.deepEqual(pendingMigrations(names, names), []);
});
