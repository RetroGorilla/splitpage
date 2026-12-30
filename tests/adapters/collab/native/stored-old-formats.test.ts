import { test } from "node:test";
import assert from "node:assert/strict";
import * as Y from "yjs";
import { diffNativeSnapshots } from "../../../../src/adapters/collab/native/history-diff.ts";
import { declareNativeRoots } from "../../../../src/adapters/collab/native/roots.ts";
import { readOldScript, storedBytes as bytes, storedFixture, storedStates } from "./stored-old-formats.ts";

type Comparison = { source?: string; before: string; after: string; result: { diff: { entries: { kind: string; id: string; status: string }[] } } };
const stored = storedStates(), comparisons = storedFixture("old-format-comparisons") as Comparison[];

test("the stored scripts hold each old format", () => {
  const formats = new Map<unknown, number>();
  for (const item of stored) {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, item.state);
    const format = doc.getMap("meta").get("format");
    formats.set(format, (formats.get(format) ?? 0) + 1);
    doc.destroy();
  }
  assert.ok([1, 2, 3].every(format => (formats.get(format) ?? 0) >= 10), JSON.stringify([...formats]));
});

for (const item of stored) test(`a stored old script still reads the same: ${item.name}`, () => {
  assert.deepEqual(readOldScript(item.state), item.reads);
});

function full(state: string): Y.Doc {
  const doc = new Y.Doc({ gc: false });
  declareNativeRoots(doc);
  Y.applyUpdate(doc, bytes(state));
  return doc;
}

function versions(item: Comparison) {
  if (!item.source) return { before: full(item.before), after: full(item.after) };
  const source = full(item.source), before = Y.decodeSnapshotV2(bytes(item.before)), after = Y.decodeSnapshotV2(bytes(item.after));
  const cut = (marker: Y.Snapshot) => {
    const doc = new Y.Doc({ gc: false });
    declareNativeRoots(doc);
    return Y.createDocFromSnapshot(source, marker, doc);
  };
  return { before: cut(before), after: cut(after), paired: { source, before, after } };
}

for (const [index, item] of comparisons.entries()) {
  const shown = item.result.diff.entries.map(entry => entry.id + " " + entry.status).join(", ");
  test(`two stored versions of an old script still compare the same: ${index}, ${shown}`, () => {
    const { before, after, paired } = versions(item);
    try { assert.deepEqual(JSON.parse(JSON.stringify(diffNativeSnapshots(before, after, paired))), item.result); }
    finally { before.destroy(); after.destroy(); paired?.source.destroy(); }
  });
}
