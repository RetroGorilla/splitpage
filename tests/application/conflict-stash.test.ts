import { test } from "node:test";
import assert from "node:assert/strict";
import { createConflictStash } from "../../src/application/recovery/conflict-stash.ts";
import { MAY_EDIT } from "./plan-views.ts";
import type { KeyValueStorage, StashedWork } from "../../src/application/recovery/conflict-stash.ts";

const SHA = "a".repeat(64);
const OTHER_SHA = "b".repeat(64);

function memoryStorage(): KeyValueStorage & { readonly items: Map<string, string> } {
  const items = new Map<string, string>();
  return {
    items: items,
    getItem: function (key: string): string | null { return items.has(key) ? items.get(key) as string : null; },
    setItem: function (key: string, value: string): void { items.set(key, value); },
    removeItem: function (key: string): void { items.delete(key); }
  };
}

function failingStorage(): KeyValueStorage {
  const fail = function (): never { throw new Error("storage is off"); };
  return { getItem: fail, setItem: fail, removeItem: fail };
}

function stashWith(storage: KeyValueStorage | null, interned: string[] = []) {
  return createConflictStash({ capability: MAY_EDIT, entryCapability: MAY_EDIT, storage: () => storage, internImage: (dataUrl: string) => { interned.push(dataUrl); } });
}

test("an entry refusal blocks stash read and accept while admitted stash bookkeeping still writes and clears", () => {
  const calls = { read: 0, write: 0, clear: 0, intern: 0 };
  const stash = createConflictStash({ capability: MAY_EDIT, entryCapability: { stash: () => ({ allowed: false, reason: "session-switching" }) },
    storage: () => ({ getItem: () => { calls.read++; return "{}"; }, setItem: () => { calls.write++; }, removeItem: () => { calls.clear++; } }),
    internImage: () => { calls.intern++; } });
  const work = { imagesStripped: true, mine: { rows: [{ id: "R1", visualImage: "__IMAGE__" }] }, blobs: { [SHA]: "data:image/png;base64,AAAA" } };
  assert.equal(stash.save(work), true);
  assert.equal(stash.read(), null);
  assert.equal(stash.accept(work), work);
  stash.clear(); stash.dropReloadGuard();
  assert.deepEqual(calls, { read: 0, write: 1, clear: 2, intern: 0 });
});

test("a saved stash reads back as written, under the conflict-stash key in session storage, until it is cleared", () => {
  const storage = memoryStorage();
  const stash = stashWith(storage);
  assert.equal(stash.read(), null, "nothing stashed reads as none");
  const payload = { at: "2026-10-21T00:00:00.000Z", by: "Sam", base: { rows: [] }, mine: { rows: [{ id: "r1" }] } };
  assert.equal(stash.save(payload), true);
  assert.deepEqual([...storage.items.keys()], ["splitpage-conflict-stash"]);
  assert.deepEqual(stash.read(), payload);
  stash.clear();
  assert.equal(stash.read(), null);
  assert.equal(storage.items.size, 0);
  stash.clear();
  assert.equal(storage.items.size, 0, "clearing twice is harmless");
});

test("a stash that is not JSON, or storage that is missing or throws, reads as none and never throws", () => {
  const storage = memoryStorage();
  storage.items.set("splitpage-conflict-stash", "{ not json");
  assert.equal(stashWith(storage).read(), null);
  storage.items.set("splitpage-conflict-stash", "");
  assert.equal(stashWith(storage).read(), null, "an empty value reads as none");
  for (const broken of [null, failingStorage()]) {
    const stash = stashWith(broken);
    assert.equal(stash.save({ mine: { rows: [] } }), false, "a write that fails says so");
    assert.equal(stash.read(), null);
    assert.doesNotThrow(() => stash.clear());
    assert.doesNotThrow(() => stash.dropReloadGuard());
  }
  const throwing = createConflictStash({ capability: MAY_EDIT, entryCapability: MAY_EDIT, storage: () => { throw new Error("no access"); }, internImage: () => {} });
  assert.equal(throwing.save({}), false, "a storage getter that throws is a failed write");
  assert.equal(throwing.read(), null);
});

test("a payload that cannot be written as JSON is a failed save and leaves the stash that was there", () => {
  const storage = memoryStorage();
  const stash = stashWith(storage);
  stash.save({ mine: { rows: [] }, by: "first" });
  const loop: StashedWork = { mine: null };
  loop.mine = loop;
  assert.equal(stash.save(loop), false);
  assert.equal(stash.read()?.by, "first");
});

test("dropping the reload guard removes only the guard key", () => {
  const storage = memoryStorage();
  storage.items.set("splitpage-conflict-reloaded", "1");
  const stash = stashWith(storage);
  stash.save({ mine: { rows: [] } });
  stash.dropReloadGuard();
  assert.deepEqual([...storage.items.keys()], ["splitpage-conflict-stash"]);
});

test("accepting a stash interns each carried picture whose key is a SHA-256, and nothing else", () => {
  const interned: string[] = [];
  const stash = stashWith(memoryStorage(), interned);
  const work = { mine: { rows: [] }, blobs: { [SHA]: "data:image/png;base64,AAA", [OTHER_SHA]: 7, "not-a-sha": "data:image/png;base64,BBB" } };
  assert.equal(stash.accept(work), work, "the same stash comes back");
  assert.deepEqual(interned, ["data:image/png;base64,AAA"]);
  for (const blobs of [undefined, null, "x", 3]) {
    stash.accept({ mine: { rows: [] }, blobs: blobs });
  }
  assert.equal(interned.length, 1, "blobs that are not a table intern nothing");
});

test("accepting something that is not a stash hands it back untouched", () => {
  const interned: string[] = [];
  const stash = stashWith(memoryStorage(), interned);
  for (const value of [null, undefined, 0, "", "text", false]) assert.equal(stash.accept(value), value);
  assert.deepEqual(interned, []);
});
