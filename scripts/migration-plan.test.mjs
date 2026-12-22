import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  isMigrationFile,
  migrateSkipReason,
  migrateTargetLine,
  migrationName,
  neonEndpointId,
  pendingMigrations,
  sameNeonEndpoint,
  shouldMigrate,
  shouldScrubPreviewSessions,
} from "./migration-plan.mjs";
import { projectRoot } from "./with-app-env.mjs";

const AUTH_MIGRATION = "0001_auth.sql";

/**
 * The auth-on copy of the Better Auth schema and its source, or null when the
 * app has not turned sign-in on (the shipped state).
 */
function authSchemaCopy(root) {
  const copy = join(root, "migrations", AUTH_MIGRATION);
  const source = join(root, "migrations/auth", AUTH_MIGRATION);
  if (!existsSync(copy) || !existsSync(source)) return null;
  return { copy: readFileSync(copy, "utf8"), source: readFileSync(source, "utf8") };
}

test("_migrations keys on basename, not path", () => {
  assert.equal(migrationName("/migrations/0002_todos.sql"), "0002_todos.sql");
  assert.equal(migrationName("migrations/auth/0001_auth.sql"), "0001_auth.sql");
  assert.equal(migrationName("0001_auth.sql"), "0001_auth.sql");
});

test("a file already applied from another directory does not re-apply", () => {
  // The auth-on path copies migrations/auth/0001_auth.sql into the globbed
  // directory; a database that already has it must not run it twice.
  assert.deepEqual(pendingMigrations(["/migrations/0001_auth.sql"], ["0001_auth.sql"]), []);
});

test("pending migrations are returned in name order", () => {
  assert.deepEqual(
    pendingMigrations(
      ["/migrations/0003_c.sql", "/migrations/0001_a.sql", "/migrations/0002_b.sql"],
      ["0001_a.sql"],
    ),
    [
      { name: "0002_b.sql", path: "/migrations/0002_b.sql" },
      { name: "0003_c.sql", path: "/migrations/0003_c.sql" },
    ],
  );
});

test("non-.sql entries are dropped (readdir also yields the auth/ directory)", () => {
  assert.equal(isMigrationFile("auth"), false);
  assert.deepEqual(pendingMigrations(["auth", "README.md"], []), []);
});

test("a top-level readdir does not descend into migrations/auth", () => {
  // The chapter migrations live in migrations/*.sql. The auth source stays in
  // migrations/auth/ and is not a second pending file.
  const migrationsDir = join(projectRoot(), "migrations");
  const pending = pendingMigrations(readdirSync(migrationsDir), []);
  assert.ok(pending.some((row) => row.name === "0002_chapter_book.sql"));
  assert.equal(
    pending.some((row) => row.path.includes("auth/") || row.path.includes("auth\\")),
    false,
  );
  assert.ok(readdirSync(join(migrationsDir, "auth")).includes("0001_auth.sql"));
});

const sampleUrl = "postgres://db.example/book";

// Made-up endpoint ids. Never put the chapter's real ones in git.
const PRODUCTION = "ep-example-main-a1b2c3d4";
const productionUrl = `postgresql://${PRODUCTION}-pooler.c-0.us-east-2.aws.neon.tech/neondb?sslmode=require`;
const copyUrl = "postgresql://ep-example-copy-e5f6a7b8-pooler.c-0.us-east-2.aws.neon.tech/neondb";

/** A preview build with the flag on and the production endpoint configured. */
function preview(overrides) {
  return {
    vercelEnv: "preview",
    allowPreviewMigrations: "on",
    productionEndpoint: PRODUCTION,
    databaseUrl: copyUrl,
    ...overrides,
  };
}

test("shouldMigrate allows production", () => {
  assert.equal(
    shouldMigrate({ vercelEnv: "production", allowPreviewMigrations: undefined, databaseUrl: sampleUrl }),
    true,
  );
});

test("shouldMigrate skips a preview without the flag", () => {
  assert.equal(
    shouldMigrate({ vercelEnv: "preview", allowPreviewMigrations: undefined, databaseUrl: sampleUrl }),
    false,
  );
  for (const flag of ["On", "ON", "true", "1", " on", '"on"', "off"]) {
    assert.equal(shouldMigrate(preview({ allowPreviewMigrations: flag })), false, flag);
  }
});

test("shouldMigrate allows a preview whose database is a copy, not production", () => {
  assert.equal(migrateSkipReason(preview({})), null);
  assert.equal(shouldMigrate(preview({})), true);
});

test("a preview build holding production's DATABASE_URL is refused, even with the flag on", () => {
  // 2026-10-03: a preview built from main gets no Neon branch, so its build
  // migrated with production's URL.
  assert.equal(shouldMigrate(preview({ databaseUrl: productionUrl })), false);
  assert.match(migrateSkipReason(preview({ databaseUrl: productionUrl })), /production's/);
  // Direct host, compute-specific host, and a full hostname as the setting.
  const direct = `postgresql://${PRODUCTION}.c-0.us-east-2.aws.neon.tech/neondb`;
  const compute = `postgresql://${PRODUCTION}-vh8-pooler.c-0.us-east-2.aws.neon.tech/neondb`;
  assert.equal(shouldMigrate(preview({ databaseUrl: direct })), false);
  assert.equal(shouldMigrate(preview({ databaseUrl: compute })), false);
  assert.equal(
    shouldMigrate(
      preview({
        databaseUrl: productionUrl,
        productionEndpoint: ` ${PRODUCTION.toUpperCase()}-pooler.c-0.us-east-2.aws.neon.tech `,
      }),
    ),
    false,
  );
});

test("a preview build is refused when production's endpoint is unset or malformed", () => {
  for (const productionEndpoint of [undefined, "", "   ", "main", "br-example-1234", "not a host"]) {
    assert.equal(shouldMigrate(preview({ productionEndpoint })), false, String(productionEndpoint));
  }
});

test("a preview build is refused when DATABASE_URL is not a Neon endpoint", () => {
  assert.equal(shouldMigrate(preview({ databaseUrl: sampleUrl })), false);
  assert.equal(shouldMigrate(preview({ databaseUrl: "not a url ://" })), false);
});

test("production and local builds ignore the preview checks", () => {
  assert.equal(shouldMigrate({ vercelEnv: "production", databaseUrl: productionUrl }), true);
  assert.equal(shouldMigrate({ vercelEnv: undefined, databaseUrl: productionUrl }), true);
});

test("neonEndpointId reads a URL, a hostname, or a bare id", () => {
  assert.equal(neonEndpointId(productionUrl), PRODUCTION);
  assert.equal(neonEndpointId(`${PRODUCTION}.c-0.us-east-2.aws.neon.tech`), PRODUCTION);
  assert.equal(neonEndpointId(PRODUCTION), PRODUCTION);
  assert.equal(neonEndpointId(sampleUrl), null);
  assert.equal(neonEndpointId(undefined), null);
});

test("sameNeonEndpoint treats a compute-specific id as its endpoint", () => {
  assert.equal(sameNeonEndpoint(PRODUCTION, PRODUCTION), true);
  assert.equal(sameNeonEndpoint(`${PRODUCTION}-vh8`, PRODUCTION), true);
  assert.equal(sameNeonEndpoint(PRODUCTION, `${PRODUCTION}-vh8`), true);
  assert.equal(sameNeonEndpoint("ep-example-copy-e5f6a7b8", PRODUCTION), false);
});

test("shouldMigrate allows an unset environment", () => {
  assert.equal(
    shouldMigrate({ vercelEnv: undefined, allowPreviewMigrations: undefined, databaseUrl: sampleUrl }),
    true,
  );
});

test("shouldMigrate skips an empty database URL", () => {
  assert.equal(
    shouldMigrate({ vercelEnv: "production", allowPreviewMigrations: "on", databaseUrl: "" }),
    false,
  );
});

test("the migrate target line has the Neon endpoint id only", () => {
  // Vercel redacts the full host in build logs; the endpoint id stays readable.
  const password = "not-the-real-password";
  const databaseUrl = new URL("postgres://ep-example-a1b2-pooler.c-0.us-east-2.aws.neon.tech/neondb");
  databaseUrl.username = "appuser";
  databaseUrl.password = password;
  databaseUrl.searchParams.set("sslmode", "require");
  const line = migrateTargetLine({ databaseUrl: databaseUrl.href, vercelEnv: "production" });
  assert.equal(line.includes("@"), false);
  assert.equal(line.includes(password), false);
  assert.equal(line, "[migrate] target: ep-example-a1b2 · VERCEL_ENV=production");
  const unset = migrateTargetLine({ databaseUrl: databaseUrl.href, vercelEnv: undefined });
  assert.equal(unset.includes("@"), false);
  assert.equal(unset.includes(password), false);
  assert.equal(unset, "[migrate] target: ep-example-a1b2 · VERCEL_ENV=unset");
});

test("off Neon, the migrate target line falls back to the hostname", () => {
  assert.equal(
    migrateTargetLine({ databaseUrl: "postgres://db.example/book", vercelEnv: undefined }),
    "[migrate] target: db.example · VERCEL_ENV=unset",
  );
});

test("this workspace's auth schema copy is byte-identical to its source", () => {
  // An edited copy diverges silently: basename keying skips it on a database
  // that already ran the original, and applies it on a fresh PGLite preview.
  const pair = authSchemaCopy(projectRoot());
  if (pair === null) return; // sign-in off — nothing has been copied up
  assert.equal(
    pair.copy,
    pair.source,
    "migrations/0001_auth.sql has been edited — it must stay a verbatim copy of migrations/auth/0001_auth.sql",
  );
});

test("the copy check reads both files and catches an edit", () => {
  const root = mkdtempSync(join(tmpdir(), "auth-schema-"));
  mkdirSync(join(root, "migrations/auth"), { recursive: true });
  writeFileSync(join(root, "migrations/auth", AUTH_MIGRATION), "create table t ();\n");
  assert.equal(authSchemaCopy(root), null);

  writeFileSync(join(root, "migrations", AUTH_MIGRATION), "create table t ();\n");
  const same = authSchemaCopy(root);
  assert.equal(same.copy, same.source);

  writeFileSync(join(root, "migrations", AUTH_MIGRATION), "create table t (x int);\n");
  const drifted = authSchemaCopy(root);
  assert.notEqual(drifted.copy, drifted.source);
});

test("shouldScrubPreviewSessions is true only for an allowed preview", () => {
  assert.equal(shouldScrubPreviewSessions({ vercelEnv: "preview", skipReason: null }), true);
  assert.equal(shouldScrubPreviewSessions({ vercelEnv: "production", skipReason: null }), false);
  assert.equal(
    shouldScrubPreviewSessions({
      vercelEnv: "preview",
      skipReason: migrateSkipReason(preview({ allowPreviewMigrations: undefined })),
    }),
    false,
  );
  assert.equal(shouldScrubPreviewSessions({ vercelEnv: "preview", skipReason: "skipped" }), false);
  assert.equal(shouldScrubPreviewSessions({ vercelEnv: undefined, skipReason: null }), false);
  assert.equal(shouldScrubPreviewSessions({ vercelEnv: "development", skipReason: null }), false);
  assert.equal(shouldScrubPreviewSessions({ vercelEnv: "Preview", skipReason: null }), false);
});

test("migrate clears preview sessions after the nothing-to-do return", () => {
  const source = readFileSync(join(projectRoot(), "scripts", "migrate.mjs"), "utf8");
  const nothing = source.indexOf('console.log("[migrate] no migrations — nothing to do.");');
  const scrub = source.indexOf("await scrubPreviewIfNeeded();", nothing);
  const ret = source.indexOf("return;", scrub);
  assert.ok(nothing > 0);
  assert.ok(scrub > nothing);
  assert.ok(ret > scrub);
  assert.match(source, /DELETE FROM "session"/);
  assert.match(source, /DELETE FROM verification/);
  assert.match(source, /DELETE FROM "twoFactor"/);
  assert.match(source, /DELETE FROM "rateLimit"/);
  assert.match(source, /UPDATE "user" SET "twoFactorEnabled" = false/);
  assert.match(
    source,
    /UPDATE mail_outbox SET text_body = '\[removed in preview copy\]', html_body = NULL WHERE text_body <> '\[removed in preview copy\]' OR html_body IS NOT NULL/,
  );
  assert.match(source, /mail_outbox \$\{mail\.rowCount \?\? 0\}/);
  const scrubFn = source.indexOf("async function clearPreviewSignIns");
  const factors = source.indexOf('DELETE FROM "twoFactor"', scrubFn);
  const mail = source.indexOf("UPDATE mail_outbox", scrubFn);
  const commit = source.indexOf('await client.query("COMMIT")', factors);
  assert.ok(scrubFn > 0);
  assert.ok(factors > scrubFn);
  assert.ok(mail > factors);
  assert.ok(commit > mail);
  assert.equal(source.slice(scrubFn, commit).includes('"account"'), false);
  assert.equal(source.includes("shouldScrubPreviewSessions"), true);
});
