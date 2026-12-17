import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { missingHostVariables } from "./check-env.mjs";
import { projectRoot } from "./with-app-env.mjs";

test("missingHostVariables stays quiet when VERCEL_ENV is blank", () => {
  assert.deepEqual(
    missingHostVariables({
      vercelEnv: "",
      databaseUrl: "",
      betterAuthSecret: "",
      betterAuthUrl: "",
    }),
    [],
  );
  assert.deepEqual(missingHostVariables({ vercelEnv: "  " }), []);
  assert.deepEqual(missingHostVariables({}), []);
});

test("missingHostVariables names every blank production variable", () => {
  assert.deepEqual(
    missingHostVariables({
      vercelEnv: "production",
      databaseUrl: "",
      betterAuthSecret: " ",
      betterAuthUrl: "",
    }),
    ["DATABASE_URL", "BETTER_AUTH_SECRET", "BETTER_AUTH_URL"],
  );
  assert.deepEqual(
    missingHostVariables({
      vercelEnv: "production",
      databaseUrl: "postgres://db.example/book",
      betterAuthSecret: "set",
      betterAuthUrl: "",
    }),
    ["BETTER_AUTH_URL"],
  );
  assert.deepEqual(
    missingHostVariables({
      vercelEnv: "production",
      databaseUrl: "postgres://db.example/book",
      betterAuthSecret: "set",
      betterAuthUrl: "https://chapter.example",
    }),
    [],
  );
});

test("missingHostVariables on any other hosted env skips the public origin", () => {
  assert.deepEqual(
    missingHostVariables({
      vercelEnv: "preview",
      databaseUrl: "",
      betterAuthSecret: "",
      betterAuthUrl: "",
    }),
    ["DATABASE_URL", "BETTER_AUTH_SECRET"],
  );
  assert.deepEqual(
    missingHostVariables({
      vercelEnv: "development",
      databaseUrl: "postgres://db.example/book",
      betterAuthSecret: "set",
      betterAuthUrl: "",
    }),
    [],
  );
});

test("the script prints missing names and exits 1", () => {
  const planted = "planted-secret-value";
  const result = spawnSync(process.execPath, [join(projectRoot(), "scripts", "check-env.mjs")], {
    cwd: projectRoot(),
    encoding: "utf8",
    env: {
      ...process.env,
      VERCEL_ENV: "production",
      DATABASE_URL: "",
      BETTER_AUTH_SECRET: planted,
      BETTER_AUTH_URL: " ",
    },
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "DATABASE_URL\nBETTER_AUTH_URL\n");
  assert.equal(result.stdout.includes(planted), false);
});

test("the script exits 0 when VERCEL_ENV is unset", () => {
  const env = { ...process.env };
  delete env.VERCEL_ENV;
  const result = spawnSync(process.execPath, [join(projectRoot(), "scripts", "check-env.mjs")], {
    cwd: projectRoot(),
    encoding: "utf8",
    env,
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, "");
});
