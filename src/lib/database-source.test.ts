import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { databaseSource, type DatabaseSource } from "./database-source.ts";

const neonUrl = "postgres://example.com/book";
const liveUrl = "postgres://book@ep-live-book.example.test/book";
const otherUrl = "postgres://book@ep-preview-other.example.test/book";
const poolerUrl = "postgres://book@ep-live-book-pooler.example.test/book";

describe("databaseSource", () => {
  const cases: Array<
    [
      string,
      {
        databaseUrl: string | undefined;
        vercelEnv: string | undefined;
        productionEndpoint?: string;
      },
      DatabaseSource,
    ]
  > = [
    ["production with URL", { databaseUrl: neonUrl, vercelEnv: "production" }, "neon"],
    ["url and no host env", { databaseUrl: neonUrl, vercelEnv: undefined }, "neon"],
    ["url and blank host env", { databaseUrl: neonUrl, vercelEnv: "  " }, "neon"],
    [
      "preview with a different endpoint",
      { databaseUrl: otherUrl, vercelEnv: "preview", productionEndpoint: "ep-live-book" },
      "neon",
    ],
    [
      "preview with the same endpoint",
      { databaseUrl: liveUrl, vercelEnv: "preview", productionEndpoint: "ep-live-book" },
      "refused",
    ],
    [
      "preview with the pooler form of the same endpoint",
      { databaseUrl: poolerUrl, vercelEnv: "preview", productionEndpoint: "ep-live-book" },
      "refused",
    ],
    [
      "preview with a blank production endpoint",
      { databaseUrl: otherUrl, vercelEnv: "preview", productionEndpoint: "  " },
      "refused",
    ],
    [
      "preview with a malformed production endpoint",
      { databaseUrl: otherUrl, vercelEnv: "preview", productionEndpoint: "not-an-endpoint" },
      "refused",
    ],
    [
      "preview with a non-Neon URL",
      { databaseUrl: `  ${neonUrl}  `, vercelEnv: "preview", productionEndpoint: "ep-live-book" },
      "refused",
    ],
    ["no URL hosted", { databaseUrl: undefined, vercelEnv: "production" }, "missing"],
    ["empty url on preview", { databaseUrl: "", vercelEnv: "preview" }, "missing"],
    ["blank url on development", { databaseUrl: "   ", vercelEnv: "development" }, "missing"],
    ["no URL local", { databaseUrl: undefined, vercelEnv: undefined }, "pglite"],
    ["empty url and empty host env", { databaseUrl: "", vercelEnv: "" }, "pglite"],
    ["blank url and blank host env", { databaseUrl: "  ", vercelEnv: "   " }, "pglite"],
  ];

  for (const [label, input, expected] of cases) {
    it(label, () => {
      assert.equal(databaseSource(input), expected);
    });
  }
});
