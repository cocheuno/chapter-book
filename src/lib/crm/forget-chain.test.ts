import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { collectMergedPersonIds, nextMergedIds } from "./forget-chain.ts";

function links(graph: Record<string, readonly string[]>) {
  return (known: readonly string[]) => known.flatMap((id) => graph[id] ?? []);
}

describe("nextMergedIds", () => {
  it("returns a direct merge that is not already known", () => {
    assert.deepEqual(nextMergedIds(["b"], ["a"]), ["a"]);
  });

  it("skips blank ids and ids already known", () => {
    assert.deepEqual(nextMergedIds(["b"], [null, "", "b"]), []);
  });
});

describe("collectMergedPersonIds", () => {
  it("follows a direct merge", async () => {
    const ids = await collectMergedPersonIds("b", links({ b: ["a"] }));
    assert.deepEqual(ids, ["b", "a"]);
  });

  it("follows a chain of three", async () => {
    const ids = await collectMergedPersonIds("b", links({ b: ["a"], a: ["c"] }));
    assert.deepEqual(ids, ["b", "a", "c"]);
  });

  it("follows two branches into one person", async () => {
    const ids = await collectMergedPersonIds("b", links({ b: ["a", "c"] }));
    assert.deepEqual(ids, ["b", "a", "c"]);
  });

  it("ends when a merge points back at someone already found", async () => {
    const ids = await collectMergedPersonIds("b", links({ b: ["a"], a: ["b"] }));
    assert.deepEqual(ids, ["b", "a"]);
  });

  it("returns only the starting person when nothing was merged", async () => {
    const ids = await collectMergedPersonIds("b", links({}));
    assert.deepEqual(ids, ["b"]);
  });

  it("stops after 20 passes", async () => {
    const graph: Record<string, string[]> = {};
    let current = "p0";
    for (let i = 1; i <= 25; i++) {
      const next = "p" + i;
      graph[current] = [next];
      current = next;
    }
    const ids = await collectMergedPersonIds("p0", links(graph));
    assert.equal(ids.length, 21);
    assert.equal(ids[0], "p0");
    assert.equal(ids[20], "p20");
    assert.equal(ids.includes("p21"), false);
  });
});
