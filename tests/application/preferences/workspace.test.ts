import { test } from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceViewStore } from "../../../src/application/preferences/workspace.ts";

function memory(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    storage: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } }
  };
}

test("workspace sub-views are saved per workspace under their own key", () => {
  const { values, storage } = memory();
  const store = createWorkspaceViewStore({ storage: () => storage });
  assert.equal(store.read("production"), null);
  store.save("production", "packing");
  store.save("post", "assets");
  assert.equal(store.read("production"), "packing");
  assert.equal(store.read("post"), "assets");
  assert.deepEqual(JSON.parse(values.get("splitpage-workspace-views") ?? "{}"), { production: "packing", post: "assets" });
});

test("a malformed or hostile stored view reads as nothing and is never written", () => {
  const { storage } = memory({ "splitpage-workspace-views": JSON.stringify({ production: "<b>", post: 3, split: "x".repeat(50) }) });
  const store = createWorkspaceViewStore({ storage: () => storage });
  assert.equal(store.read("production"), null);
  assert.equal(store.read("post"), null);
  assert.equal(store.read("split"), null);
  store.save("production", "Not A View");
  assert.equal(store.read("production"), null);
  const broken = memory({ "splitpage-workspace-views": "{not json" });
  assert.equal(createWorkspaceViewStore({ storage: () => broken.storage }).read("post"), null);
});

test("unavailable storage is tolerated", () => {
  const store = createWorkspaceViewStore({ storage: () => { throw new Error("blocked"); } });
  assert.equal(store.read("production"), null);
  store.save("production", "items");
  assert.equal(createWorkspaceViewStore({ storage: () => null }).read("post"), null);
});
