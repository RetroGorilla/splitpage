import test from "node:test";
import assert from "node:assert/strict";
import { firstSurvivingBeat, indexBeatRows, lineBreaksChanged, paragraphMembership, resolveWordAtPlace } from "./beat-place.ts";

function countingIndex(ids: readonly string[]) {
  const base = indexBeatRows(ids);
  let lookups = 0;
  const map: ReadonlyMap<string, number> = {
    get size() { return base.size; },
    get(key: string) { lookups++; return base.get(key); },
    has(key: string) { return base.has(key); },
    forEach(cb, thisArg) { base.forEach(cb, thisArg); },
    entries() { return base.entries(); },
    keys() { return base.keys(); },
    values() { return base.values(); },
    [Symbol.iterator]() { return base[Symbol.iterator](); }
  };
  return { map, lookups: () => lookups };
}

test("firstSurvivingBeat stops at the first match and stays linear across large deletions", () => {
  const original = Array.from({ length: 800 }, (_, i) => "b" + i);

  const same = countingIndex(original);
  assert.equal(firstSurvivingBeat(original, same.map, 0), 0);
  assert.equal(same.lookups(), 1);

  const moved = countingIndex([...original.slice(1), "b0"]);
  assert.equal(firstSurvivingBeat(original, moved.map, 0), 799);
  assert.equal(moved.lookups(), 1);

  const deletedHalf = countingIndex(original.slice(400));
  assert.equal(firstSurvivingBeat(original, deletedHalf.map, 0), 0);
  assert.equal(deletedHalf.lookups(), 401);

  const deletedTail = countingIndex(original.slice(0, 10));
  assert.equal(firstSurvivingBeat(original, deletedTail.map, 790), -1);
  assert.equal(deletedTail.lookups(), 10);
});

test("indexBeatRows keeps the first index for each beat ID", () => {
  const index = indexBeatRows(["a", "b", "a", "c"]);
  assert.equal(index.get("a"), 0);
  assert.equal(index.get("b"), 1);
  assert.equal(index.get("c"), 3);
});

test("resolveWordAtPlace keeps the edited word on a surviving beat and falls forward on deletion", () => {
  const original = Array.from({ length: 800 }, (_, i) => "b" + i);
  const afterDelete = original.slice(400);
  const indexed = countingIndex(afterDelete);
  const start = afterDelete.map((_, i) => i * 2);
  const end = afterDelete.map((_, i) => i * 2 + 2);
  const word = resolveWordAtPlace(
    { rowIds: original, from: 0, offset: 1, words: ["old", "word"], word: 1, script: ["old", "word"] },
    indexed.map, start, end, afterDelete.length * 2, () => ["new", "word"]
  );
  assert.equal(word, 0);
  assert.equal(indexed.lookups(), 401);

  const same = countingIndex(original);
  const kept = resolveWordAtPlace(
    { rowIds: original, from: 0, offset: 1, words: ["alpha", "beta"], word: 1, script: ["alpha", "beta"] },
    same.map,
    original.map((_, i) => i * 3),
    original.map((_, i) => i * 3 + 3),
    original.length * 3,
    () => ["intro", "alpha", "beta"]
  );
  assert.equal(kept, 2);
  assert.equal(same.lookups(), 1);
});

test("lineBreaksChanged detects scene and paragraphStart boundary changes without firing on heading renames", () => {
  const makeBreaks = (rows: { id: string; paragraphStart?: boolean }[], sentenceBreakAt: boolean[], sections?: { id: string; name: string; firstSceneId: string }[]) => {
    const doc = { rows, sections };
    const membership = paragraphMembership(doc);
    const ids = rows.map(row => row.id);
    const lineBreakAt = ids.map((id, i) => i === 0 || Boolean(sentenceBreakAt[i]) || membership.get(id) !== membership.get(ids[i - 1] as string));
    return { ids, sentenceBreakAt, lineBreakAt };
  };

  const joined = makeBreaks([{ id: "a" }, { id: "b" }], [true, false]);
  assert.equal(lineBreaksChanged({ rows: [{ id: "a" }, { id: "b" }] }, joined), false);
  assert.equal(lineBreaksChanged({ rows: [{ id: "a" }, { id: "b" }], sections: [{ id: "s1", name: "Scene", firstSceneId: "b" }] }, joined), true);
  assert.equal(lineBreaksChanged({ rows: [{ id: "a" }, { id: "b", paragraphStart: true }] }, joined), true);

  const sentenceSeparated = makeBreaks(
    [{ id: "a" }, { id: "b" }],
    [true, true],
    [{ id: "s1", name: "Pier", firstSceneId: "a" }]
  );
  assert.equal(lineBreaksChanged({ rows: [{ id: "a" }, { id: "b" }], sections: [{ id: "s1", name: "Boathouse", firstSceneId: "a" }] }, sentenceSeparated), false);
  assert.equal(lineBreaksChanged({ rows: [{ id: "a" }, { id: "b" }], sections: [{ id: "s1", name: "Boathouse", firstSceneId: "b" }] }, sentenceSeparated), false);

  const acrossEmpty = { ids: ["a", "c"], sentenceBreakAt: [true, false], lineBreakAt: [true, false] };
  assert.equal(
    lineBreaksChanged({ rows: [{ id: "a" }, { id: "b" }, { id: "c" }], sections: [{ id: "s1", name: "Cut", firstSceneId: "b" }] }, acrossEmpty),
    true
  );
});
