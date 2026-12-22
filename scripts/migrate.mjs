#!/usr/bin/env node
/**
 * Deploy-time database migrator (node-postgres, `pg`).
 *
 * Runs during `npm run build` — on every Vercel deploy — applying pending files
 * in ../migrations to DATABASE_URL. Each file is applied in one transaction and
 * recorded in a `_migrations` table, so it runs once and is safe to re-run.
 *
 * The read is non-recursive, so the opt-in auth schema under migrations/auth/
 * is not applied to an app that never asked for sign-in.
 *
 * No DATABASE_URL -> skip; the PGLite fallback applies the same files at
 * startup instead (see src/lib/db.ts). A Vercel preview also skips, even when
 * DATABASE_URL is set, unless ALLOW_PREVIEW_MIGRATIONS=on and its database is
 * a Neon endpoint other than PRODUCTION_DB_ENDPOINT (see migrateSkipReason).
 * Local builds (VERCEL_ENV unset) still migrate when DATABASE_URL is set.
 *
 * After a successful run, a Preview database this check has already proved is
 * not production has its session and verification rows deleted, and its
 * two-step sign-in rows and sign-in limit rows deleted, with every user's
 * two-step sign-in turned off. Stored mail text is replaced and HTML bodies
 * cleared. Password hashes stay so operators can sign in. The "no migrations —
 * nothing to do" return still does that. No other value of VERCEL_ENV deletes
 * those rows.
 */
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import pg from "pg";
import {
  migrateSkipReason,
  migrateTargetLine,
  pendingMigrations,
  shouldScrubPreviewSessions,
} from "./migration-plan.mjs";

const databaseUrl = process.env.DATABASE_URL;
const vercelEnv = process.env.VERCEL_ENV;

const skipReason = migrateSkipReason({
  vercelEnv,
  allowPreviewMigrations: process.env.ALLOW_PREVIEW_MIGRATIONS,
  databaseUrl,
  productionEndpoint: process.env.PRODUCTION_DB_ENDPOINT,
});
const scrubPreviewSessions = shouldScrubPreviewSessions({ vercelEnv, skipReason });
if (skipReason !== null) {
  console.log(`[migrate] ${skipReason}`);
  process.exit(0);
}

console.log(migrateTargetLine({ databaseUrl, vercelEnv }));

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");

async function clearPreviewSignIns(client) {
  await client.query("BEGIN");
  try {
    const sessions = await client.query('DELETE FROM "session"');
    const verifications = await client.query("DELETE FROM verification");
    const factors = await client.query('DELETE FROM "twoFactor"');
    const limits = await client.query('DELETE FROM "rateLimit"');
    const users = await client.query('UPDATE "user" SET "twoFactorEnabled" = false');
    const mail = await client.query(
      "UPDATE mail_outbox SET text_body = '[removed in preview copy]', html_body = NULL WHERE text_body <> '[removed in preview copy]' OR html_body IS NOT NULL",
    );
    await client.query("COMMIT");
    console.log(
      `[migrate] preview sign-in rows cleared: session ${sessions.rowCount ?? 0}, verification ${verifications.rowCount ?? 0}, twoFactor ${factors.rowCount ?? 0}, rateLimit ${limits.rowCount ?? 0}, twoFactorEnabled ${users.rowCount ?? 0}, mail_outbox ${mail.rowCount ?? 0}`,
    );
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // ROLLBACK fails when the connection died — keep the original error.
    }
    throw err;
  }
}

/** Preview copies only, and only after migrateSkipReason has allowed this database. */
async function scrubPreviewIfNeeded(client) {
  if (!scrubPreviewSessions) return;
  if (client) {
    await clearPreviewSignIns(client);
    return;
  }
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 1 });
  const owned = await pool.connect();
  try {
    await clearPreviewSignIns(owned);
  } finally {
    owned.release();
    await pool.end();
  }
}

async function main() {
  let entries;
  try {
    entries = await readdir(migrationsDir);
  } catch {
    console.log("[migrate] no migrations/ directory — nothing to do.");
    await scrubPreviewIfNeeded();
    return;
  }
  // An app with no schema of its own must not pay for a database connection,
  // except a preview that still has to clear its copied sign-in rows.
  if (pendingMigrations(entries, []).length === 0) {
    console.log("[migrate] no migrations — nothing to do.");
    await scrubPreviewIfNeeded();
    return;
  }

  const pool = new pg.Pool({ connectionString: databaseUrl, max: 1 });
  const client = await pool.connect();
  try {
    await client.query(
      "CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())",
    );
    const applied = (await client.query("SELECT name FROM _migrations")).rows.map(
      (r) => r.name,
    );

    let count = 0;
    for (const { name } of pendingMigrations(entries, applied)) {
      const text = await readFile(join(migrationsDir, name), "utf8");
      try {
        await client.query("BEGIN");
        // pg's simple-query protocol runs a whole multi-statement file at once.
        await client.query(text);
        await client.query("INSERT INTO _migrations (name) VALUES ($1)", [name]);
        await client.query("COMMIT");
      } catch (err) {
        console.error(`[migrate] error applying ${name}`);
        try {
          await client.query("ROLLBACK");
        } catch {
          // ROLLBACK fails when the connection died — keep the original error.
        }
        throw err;
      }
      console.log(`[migrate] applied ${name}`);
      count += 1;
    }
    console.log(count ? `[migrate] done — ${count} migration(s) applied.` : "[migrate] up to date.");
    await scrubPreviewIfNeeded(client);
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error("[migrate] failed:", err?.message || err);
  // pg errors carry the context needed to debug a bad SQL file.
  for (const key of ["code", "detail", "hint", "position", "where"]) {
    if (err?.[key] != null) console.error(`[migrate]   ${key}: ${err[key]}`);
  }
  process.exit(1);
});
