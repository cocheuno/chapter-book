import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  findForbiddenSql,
  formatViolation,
  guardMigrationDir,
  isGuardedMigration,
  maskSql,
  readMigrationBaseline,
  sha256Migration,
} from "./migration-guard.mjs";
import { projectRoot } from "./with-app-env.mjs";

/** Files pinned when the baseline was introduced. Later entries may be added. */
const BASELINE_FILES = [
  "0001_auth.sql",
  "0002_chapter_book.sql",
  "0003_partners_and_lists.sql",
  "0004_uniques.sql",
  "0005_person_name_parts.sql",
  "0006_contact_and_site.sql",
  "0007_street2_and_site_settings.sql",
  "0008_event_admission.sql",
  "0009_operators.sql",
  "0010_org_address.sql",
  "0011_event_attendance.sql",
  "0012_site_pages.sql",
  "0013_conference_page.sql",
  "0014_site_images.sql",
  "0015_site_image_files.sql",
  "0016_conference_public.sql",
  "0017_event_web_page.sql",
  "0018_event_speakers.sql",
  "0019_one_chapter.sql",
  "0020_site_item_on_shelf.sql",
  "0021_site_item_dates.sql",
  "0022_person_post_nominals.sql",
  "0023_operator_resets.sql",
  "0024_person_status_dated_offices.sql",
  "0025_registration.sql",
  "0026_audit_log_index.sql",
  "0027_person_emails.sql",
  "0028_task_assignee.sql",
  "0029_tags_segments.sql",
  "0030_person_forgotten.sql",
  "0031_safe_environment.sql",
  "0032_site_item_section_order.sql",
  "0033_ticket_payment_link.sql",
  "0034_registration_details.sql",
  "0035_registration_safety.sql",
  "0036_homepage_control.sql",
  "0037_site_item_theme.sql",
  "0038_payments_intent_uq.sql",
  "0039_two_factor.sql",
];

/**
 * @param {string} sql
 * @returns {string}
 */
function sha256(sql) {
  return sha256Migration(sql);
}

/**
 * @param {string} dir
 * @param {string} name
 * @param {string} sql
 */
function writeSql(dir, name, sql) {
  writeFileSync(join(dir, name), sql);
}

test("only migrations numbered 0019 and up are checked", () => {
  assert.equal(isGuardedMigration("0018_event_speakers.sql"), false);
  assert.equal(isGuardedMigration("0019_notes.sql"), true);
  assert.equal(isGuardedMigration("0100_later.sql"), true);
  assert.equal(isGuardedMigration("0001_auth.sql"), false);
  assert.equal(isGuardedMigration("auth"), false);
});

test("comments and string literals are blanked without moving newlines", () => {
  const sql = "-- update site_items\nselect 'delete\nfrom persons';\n";
  const masked = maskSql(sql);
  assert.equal(masked.length, sql.length);
  assert.equal(masked.split("\n").length, sql.split("\n").length);
  assert.equal(/\bupdate\b/i.test(masked), false);
  assert.equal(/\bdelete\b/i.test(masked), false);
});

test("every forbidden form is reported from a fixture file", () => {
  const dir = mkdtempSync(join(tmpdir(), "migration-guard-bad-"));
  const cases = [
    ["0019_update.sql", "update site_items set title = 'x';\n", "update"],
    ["0020_delete.sql", "delete from persons;\n", "delete"],
    ["0021_truncate.sql", "truncate site_items;\n", "truncate"],
    ["0022_drop.sql", "drop table site_items;\n", "drop"],
    ["0023_rename.sql", "alter table site_items rename column title to name;\n", "rename"],
    [
      "0024_type.sql",
      "alter table site_items alter column title type text;\n",
      "alter column ... type",
    ],
    [
      "0025_default.sql",
      "alter table site_items alter column title set default 'x';\n",
      "alter column ... set default",
    ],
    [
      "0026_conflict.sql",
      "insert into site_items (id) values ('a') on conflict (id) do update set title = 'x';\n",
      "on conflict do update",
    ],
    [
      "0027_data_type.sql",
      "alter table site_items alter column title set data type text;\n",
      "alter column ... type",
    ],
  ];
  for (const [name, sql] of cases) writeSql(dir, name, sql);
  const found = guardMigrationDir(dir);
  for (const [name, , form] of cases) {
    const hit = found.find((row) => row.file === name && row.form === form);
    assert.ok(hit, `${name} should report ${form}`);
    assert.equal(hit.line, 1);
    assert.equal(formatViolation(hit), `${name}:1: ${form}`);
  }
  const conflict = found.filter((row) => row.file === "0026_conflict.sql");
  assert.deepEqual(
    conflict.map((row) => row.form),
    ["insert into", "on conflict do update"],
  );
  const dataType = found.filter((row) => row.file === "0027_data_type.sql");
  assert.deepEqual(
    dataType.map((row) => row.form),
    ["alter column ... type"],
  );
});

test("allowed forms, comments, and strings are not reported", () => {
  const dir = mkdtempSync(join(tmpdir(), "migration-guard-ok-"));
  const files = {
    "0019_create.sql": "create table if not exists scratch (id text);\n",
    "0020_add_column.sql": "alter table notes add column if not exists note text;\n",
    "0021_create_index.sql": "create index if not exists notes_idx on notes (id);\n",
    "0022_comments.sql":
      "-- update site_items set title = 'x'\n" +
      "/*\ndelete from persons;\ntruncate site_items;\ndrop table persons;\nrename column title to name;\n" +
      "alter column title type text;\nalter column title set data type text;\n" +
      "alter column title set default 'a';\n" +
      "insert into site_items (id) values ('a');\ncopy site_items (id) from stdin;\n" +
      "do $$ begin execute 'delete from persons'; end $$;\n" +
      "create or replace function f() returns void language sql as 'select 1';\n" +
      "grant select on persons to public;\nrevoke all on persons from public;\n" +
      "alter table persons owner to current_user;\nset role admin;\n" +
      "merge into site_items t using (select 'a' as id) s on t.id = s.id when not matched then insert (id) values (s.id);\n*/\n" +
      "select 'update delete truncate drop rename insert into copy merge' as note;\n",
    "0023_delete_cascade.sql":
      "alter table notes add column parent_id text references chapters (id) on delete cascade;\n",
    "0024_delete_set_null.sql":
      "alter table notes add column parent_id text references chapters (id) on delete set null;\n",
    "0025_delete_restrict.sql":
      "alter table notes add column parent_id text references chapters (id) on delete restrict;\n",
    "0026_delete_no_action.sql":
      "alter table notes add column parent_id text references chapters (id) on delete no action;\n",
    "0027_update_cascade.sql":
      "alter table notes add column parent_id text references chapters (id) on update cascade;\n",
    "0028_update_actions.sql":
      "create table t (\n" +
      "  parent_id text references chapters (id) on update set null,\n" +
      "  other_id text references chapters (id) on update restrict,\n" +
      "  third_id text references chapters (id) on update no action,\n" +
      "  fourth_id text references chapters (id) on update set default\n" +
      ");\n",
    "0029_drop_index.sql":
      "create index if not exists notes_idx on notes (id);\ndrop index if exists notes_idx;\n",
    "0030_drop_index_plain.sql":
      "create unique index Notes_Idx on notes (id);\ndrop index notes_idx;\n",
    "0031_conflict_nothing.sql":
      "create table if not exists notes (id text);\n" +
      "insert into notes (id) values ('a') on conflict (id) do nothing;\n",
    "0032_string_default.sql":
      "alter table notes add column if not exists note text default 'do not update';\n",
    "0033_quoted_index.sql":
      'create index "Notes_Idx" on notes (id);\ndrop index if exists "Notes_Idx";\n',
  };
  for (const [name, sql] of Object.entries(files)) writeSql(dir, name, sql);
  assert.deepEqual(guardMigrationDir(dir), []);
});

test("insert, copy, and merge are forbidden unless the same file creates the table", () => {
  const forbidden = [
    ["insert into site_items (id) values ('a');\n", ["insert into"]],
    ["copy site_items (id) from stdin;\n", ["copy", "copy ... from"]],
    ['copy "Site_Items" (id) from stdin;\n', ["copy", "copy ... from"]],
    [
      "merge into site_items t using (select 'a' as id) s on t.id = s.id when not matched then insert (id) values (s.id);\n",
      ["merge into"],
    ],
    [
      "merge into public.site_items t using (select 'a' as id) s on t.id = s.id when not matched then insert (id) values (s.id);\n",
      ["merge into"],
    ],
    ["-- create table notes (id text);\ninsert into notes (id) values ('a');\n", ["insert into"]],
  ];
  for (const [sql, forms] of forbidden) {
    assert.deepEqual(
      findForbiddenSql("0019_write.sql", sql).map((row) => row.form),
      forms,
    );
  }
  assert.equal(
    findForbiddenSql(
      "0019_write.sql",
      "-- create table notes (id text);\ninsert into notes (id) values ('a');\n",
    )[0].line,
    2,
  );

  const allowed = [
    "create table notes (id text);\ninsert into notes (id) values ('a');\n",
    "create table \"Notes\" (id text);\ninsert into public.notes (id) values ('a');\n",
    'create table notes (id text);\nmerge into "public"."Notes" t using (select \'a\' as id) s on t.id = s.id when not matched then insert (id) values (s.id);\n',
    "on conflict (id) do nothing;\n",
    "select $1;\n",
  ];
  for (const sql of allowed) {
    assert.deepEqual(findForbiddenSql("0019_new.sql", sql), []);
  }
  assert.deepEqual(
    findForbiddenSql(
      "0019_new.sql",
      "create table if not exists notes (id text);\ncopy notes (id) from stdin;\n",
    ).map((row) => row.form),
    ["copy"],
  );
  assert.deepEqual(
    findForbiddenSql("0019_new.sql", 'create table public.notes (id text);\ncopy "Notes" (id) from stdin;\n').map(
      (row) => row.form,
    ),
    ["copy"],
  );
  assert.deepEqual(
    findForbiddenSql("0019_new.sql", "copy site_items to stdout;\n").map((row) => row.form),
    ["copy"],
  );

  const mixed =
    "create table notes (id text);\n" +
    "insert into notes (id) values ('a');\n" +
    "insert into site_items (id) values ('b');\n";
  assert.deepEqual(findForbiddenSql("0019_mix.sql", mixed), [
    { file: "0019_mix.sql", line: 3, form: "insert into" },
  ]);
});

test("create table if not exists does not reopen a table from an earlier migration", () => {
  const sql =
    "create table if not exists site_items (id text); insert into site_items (id) values ('x');";
  assert.deepEqual(
    findForbiddenSql("0019_y.sql", sql, new Set(["site_items"])).map((row) => row.form),
    ["insert into"],
  );
  assert.deepEqual(
    findForbiddenSql(
      "0019_new.sql",
      "create table notes (id text); insert into notes (id) values ('a');",
      new Set(["site_items"]),
    ),
    [],
  );

  const dir = mkdtempSync(join(tmpdir(), "migration-guard-earlier-"));
  writeSql(dir, "0002_x.sql", "create table site_items (id text);\n");
  writeSql(dir, "0019_y.sql", `${sql}\n`);
  const found = guardMigrationDir(dir);
  assert.ok(found.some((row) => row.file === "0019_y.sql" && row.form === "insert into"));
  assert.equal(
    found.some((row) => row.file === "0002_x.sql"),
    false,
  );
});

test("a table created under migrations/auth already exists", () => {
  const dir = mkdtempSync(join(tmpdir(), "migration-guard-auth-"));
  mkdirSync(join(dir, "auth"));
  writeSql(join(dir, "auth"), "0001_auth.sql", 'create table "User" (id text);\n');
  writeSql(
    dir,
    "0019_user.sql",
    "create table if not exists public.user (id text);\ninsert into \"User\" (id) values ('a');\n",
  );
  assert.deepEqual(guardMigrationDir(dir), [
    { file: "0019_user.sql", line: 2, form: "insert into" },
  ]);
});

test("alter column set data type is the type form", () => {
  assert.deepEqual(
    findForbiddenSql(
      "0019_type.sql",
      'alter table site_items alter column "Title" set data type text;\n',
    ),
    [{ file: "0019_type.sql", line: 1, form: "alter column ... type" }],
  );
});

test("drop index is forbidden when the same file does not create it", () => {
  const dir = mkdtempSync(join(tmpdir(), "migration-guard-drop-"));
  writeSql(dir, "0019_drop_index.sql", "drop index if exists notes_idx;\n");
  writeSql(
    dir,
    "0020_commented_create.sql",
    "-- create index fake_idx on notes (id);\ndrop index if exists fake_idx;\n",
  );
  const found = guardMigrationDir(dir);
  assert.equal(
    found.some((row) => row.file === "0019_drop_index.sql" && row.form === "drop"),
    true,
  );
  assert.equal(
    found.some(
      (row) => row.file === "0020_commented_create.sql" && row.line === 2 && row.form === "drop",
    ),
    true,
  );
});

test("on update outside a foreign-key clause is forbidden", () => {
  const found = findForbiddenSql("0019_on_update.sql", "on update cascade;\n");
  assert.deepEqual(
    found.map((row) => row.form),
    ["update"],
  );
});

test("on delete set default is not one of the allowed actions", () => {
  const found = findForbiddenSql(
    "0019_set_default.sql",
    "alter table notes add column parent_id text references chapters (id) on delete set default;\n",
  );
  assert.equal(
    found.some((row) => row.form === "delete"),
    true,
  );
});

test("a real update is reported on its own line when the file also has an allowed foreign key", () => {
  const sql =
    "create table t (\n" +
    "  parent_id text references chapters (id) on delete cascade\n" +
    ");\n" +
    "update site_items set title = 'x';\n";
  const found = findForbiddenSql("0019_mixed.sql", sql);
  assert.deepEqual(found, [{ file: "0019_mixed.sql", line: 4, form: "update" }]);
});

test("case does not hide a forbidden word, and updated_at is a different word", () => {
  assert.deepEqual(findForbiddenSql("0019_case.sql", "UPDATE site_items SET title = 'kept';\n"), [
    { file: "0019_case.sql", line: 1, form: "update" },
  ]);
  assert.deepEqual(
    findForbiddenSql(
      "0019_word.sql",
      "alter table t add column if not exists updated_at timestamptz;\n",
    ),
    [],
  );
});

test("older files and migrations/auth are not checked", () => {
  const dir = mkdtempSync(join(tmpdir(), "migration-guard-skip-"));
  writeSql(dir, "0018_old.sql", "update site_items set title = 'x';\n");
  mkdirSync(join(dir, "auth"));
  writeSql(join(dir, "auth"), "0019_auth.sql", "delete from persons;\n");
  writeSql(join(dir, "auth"), "fix.sql", "DO $$ BEGIN EXECUTE 'DELETE FROM persons'; END $$;\n");
  writeSql(dir, "0019_ok.sql", "create table if not exists notes (id text);\n");
  assert.deepEqual(guardMigrationDir(dir), []);
});

test("dollar quotes, do blocks, and the other new forms are rejected", () => {
  const example = "DO $$ BEGIN EXECUTE 'DELETE FROM persons'; END $$;\n";
  const exampleForms = findForbiddenSql("0019_do.sql", example).map((row) => row.form);
  assert.equal(exampleForms.includes("delete"), false);
  assert.ok(exampleForms.includes("do"));
  assert.ok(exampleForms.includes("dollar quote"));
  assert.ok(exampleForms.includes("execute"));

  const cases = [
    ["$$;\n", "dollar quote"],
    ["$tag$ begin $tag$;\n", "dollar quote"],
    ["do $tag$ begin $tag$;\n", "do"],
    ["do language plpgsql $$ begin end $$;\n", "do"],
    ["execute 'select 1';\n", "execute"],
    ["create function f() returns void language sql as 'select 1';\n", "create function"],
    ["create or replace procedure p() language sql as 'select 1';\n", "create procedure"],
    ["create trigger t before insert on notes execute function f();\n", "create trigger"],
    ["create or replace rule r as on insert to notes do instead nothing;\n", "create rule"],
    ["copy notes to stdout;\n", "copy"],
    ["grant select on notes to public;\n", "grant"],
    ["revoke all on notes from public;\n", "revoke"],
    ["alter table notes owner to current_user;\n", "alter ... owner to"],
    ["set role admin;\n", "set role"],
  ];
  for (const [sql, form] of cases) {
    const found = findForbiddenSql("0019_form.sql", sql);
    assert.ok(
      found.some((row) => row.form === form),
      `${sql} should report ${form}, got ${found.map((row) => row.form).join(", ")}`,
    );
  }
});

test("an unnumbered sql file directly in migrations fails the guard", () => {
  const dir = mkdtempSync(join(tmpdir(), "migration-guard-name-"));
  writeSql(dir, "fix.sql", "create table if not exists notes (id text);\n");
  assert.deepEqual(guardMigrationDir(dir), [{ file: "fix.sql", line: 1, form: "file name" }]);
});

test("the real migrations folder has no guarded violation", () => {
  const violations = guardMigrationDir(join(projectRoot(), "migrations"), readMigrationBaseline());
  assert.deepEqual(violations, []);
});

test("the migration baseline only grows", () => {
  const baseline = readMigrationBaseline();
  const dir = join(projectRoot(), "migrations");
  for (const name of BASELINE_FILES) {
    assert.equal(typeof baseline[name], "string", name);
    const hash = sha256Migration(readFileSync(join(dir, name)));
    assert.equal(baseline[name], hash, name);
  }
  for (const [name, hash] of Object.entries(baseline)) {
    const onDisk = sha256Migration(readFileSync(join(dir, name)));
    assert.equal(onDisk, hash, name);
  }
  assert.equal(Object.hasOwn(baseline, "auth/0001_auth.sql"), false);
});

test("a baseline hash is the same for LF and CRLF", () => {
  const dir = mkdtempSync(join(tmpdir(), "migration-guard-eol-"));
  const text = "create table if not exists notes (id text);\n";
  const lf = join(dir, "lf.sql");
  const crlf = join(dir, "crlf.sql");
  writeFileSync(lf, text);
  writeFileSync(crlf, text.replace(/\n/g, "\r\n"));
  assert.equal(sha256Migration(readFileSync(lf)), sha256Migration(readFileSync(crlf)));
});

test("an edited baseline file must not change", () => {
  const dir = mkdtempSync(join(tmpdir(), "migration-guard-edit-"));
  const original = "create table if not exists notes (id text);\n";
  writeSql(dir, "0001_old.sql", original);
  const baseline = { "0001_old.sql": sha256(original) };
  writeSql(dir, "0001_old.sql", "create table if not exists notes (id text); \n");
  const found = guardMigrationDir(dir, baseline);
  assert.ok(found.some((row) => row.form === "0001_old.sql has already run and must not change."));
});

test("a deleted baseline file must not change", () => {
  const dir = mkdtempSync(join(tmpdir(), "migration-guard-gone-"));
  const baseline = { "0001_old.sql": sha256("create table if not exists notes (id text);\n") };
  const found = guardMigrationDir(dir, baseline);
  assert.deepEqual(found, [
    { file: "0001_old.sql", line: 1, form: "0001_old.sql has already run and must not change." },
  ]);
});

test("a new file numbered 0005 must be numbered above the baseline", () => {
  const dir = mkdtempSync(join(tmpdir(), "migration-guard-low-"));
  const original = "create table if not exists notes (id text);\n";
  writeSql(dir, "0039_done.sql", original);
  writeSql(dir, "0005_extra.sql", "create table if not exists extra (id text);\n");
  const baseline = { "0039_done.sql": sha256(original) };
  const found = guardMigrationDir(dir, baseline);
  assert.ok(found.some((row) => row.form === "0005_extra.sql must be numbered above 0039."));
});

test("a new file numbered 0040 with a forbidden statement is rejected", () => {
  const dir = mkdtempSync(join(tmpdir(), "migration-guard-forbid-"));
  const original = "create table if not exists notes (id text);\n";
  writeSql(dir, "0039_done.sql", original);
  writeSql(dir, "0040_bad.sql", "delete from persons;\n");
  const baseline = { "0039_done.sql": sha256(original) };
  const found = guardMigrationDir(dir, baseline);
  assert.equal(
    found.some((row) => row.form.includes("must be numbered above")),
    false,
  );
  assert.ok(found.some((row) => row.file === "0040_bad.sql" && row.form === "delete"));
});

test("a new clean file numbered 0040 passes", () => {
  const dir = mkdtempSync(join(tmpdir(), "migration-guard-clean-"));
  const original = "create table if not exists notes (id text);\n";
  writeSql(dir, "0039_done.sql", original);
  writeSql(dir, "0040_ok.sql", "create table if not exists extra (id text);\n");
  const baseline = { "0039_done.sql": sha256(original) };
  assert.deepEqual(guardMigrationDir(dir, baseline), []);
});
