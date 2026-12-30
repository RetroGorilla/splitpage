import assert from "node:assert/strict";
import { after, test } from "node:test";
import * as Y from "yjs";
import { dom } from "../../../../src/test/_dom.mjs";
import { readNativeOnce } from "../../../../src/adapters/collab/native/reader.ts";
import { freshlyShown, shown } from "./helpers.ts";
import { largeState, loadedCopy, narrationText } from "./structural.ts";

after(() => { dom.window.close(); });

const state = largeState();

test("a keystroke from another copy reparses one segment and rebuilds one row, with no structural pass", () => {
  const copy = loadedCopy(state, 2), writer = loadedCopy(state, 3), before = copy.reader.counts();
  const place = narrationText(writer, "B451"), vector = Y.encodeStateVector(writer.doc);
  writer.doc.transact(() => { place.text.insert(place.start + 5, "k", {}); }, writer.origin);
  Y.applyUpdate(copy.doc, Y.encodeStateAsUpdate(writer.doc, vector), "remote");
  const changes = copy.reader.refresh(), after = copy.reader.counts();
  assert.deepEqual(changes.rows, ["B451"]);
  assert.equal(changes.outline, false);
  assert.deepEqual([after.parses - before.parses, after.rowsBuilt - before.rowsBuilt, after.structures - before.structures], [1, 1, 0]);
  assert.deepEqual(shown(copy), freshlyShown(copy));
});

test("control: a full rebuild reads the same script but reparses every segment", () => {
  const copy = loadedCopy(state, 2);
  readNativeOnce(copy.roots, fresh => {
    fresh.rows();
    assert.equal(fresh.counts().parses, copy.roots.order.length);
    assert.ok(fresh.counts().parses > 1);
    assert.deepEqual(fresh.rows().map(row => row.audioText), copy.reader.rows().map(row => row.audioText));
  });
});
