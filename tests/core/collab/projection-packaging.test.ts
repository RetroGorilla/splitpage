import assert from "node:assert/strict";
import { test } from "node:test";
import {
  projectSharedPackaging, readSharedPackagingKey, sharedPackagingClearedField, sharedPackagingKey, sharedPackagingLayerField
} from "../../../src/core/collab/projection/packaging.ts";
import type { SharedPackagingRecord } from "../../../src/core/collab/projection/packaging.ts";

const picture = (ch: string) => ({ sha256: ch.repeat(64), width: 1, height: 1, mime: "image/png" });
const pen = { kind: "pen", color: "#e5383b", width: 0.01, points: [0.1, 0.1, 0.2, 0.2] };
const record = (key: string, rank: string | null, fields: Record<string, unknown>, removed = false): SharedPackagingRecord =>
  ({ key, rank, removed, fields });

test("packaging keys name their kind and id, and anything else is not a packaging record", () => {
  assert.equal(sharedPackagingKey("thumb", "K1"), "thumb:K1");
  assert.deepEqual(readSharedPackagingKey("pair:P1"), { kind: "pair", id: "P1" });
  for (const key of ["thumb:", ":K1", "other:K1", "thumb"]) assert.equal(readSharedPackagingKey(key), null, key);
  assert.equal(sharedPackagingLayerField("ada"), 'layer:"ada"');
  assert.equal(sharedPackagingClearedField("a\"b"), 'cleared:"a\\"b"');
});

test("the projection orders each kind by rank then key, skips removed and unknown records, and rebuilds layers", () => {
  const packaging = projectSharedPackaging([
    record("thumb:K2", "V2", { imageRef: picture("b"), name: "Two", note: "" }),
    record("thumb:K1", "V1", { imageRef: picture("a"), name: "One", note: "n", favourite: true,
      [sharedPackagingLayerField("ada")]: { by: "Ada", rev: 2, marks: [pen] }, [sharedPackagingClearedField("ada")]: 1 }),
    record("thumb:K3", "V0", { imageRef: picture("c"), name: "Gone", note: "" }, true),
    record("title:T2", "V1", { text: "Same rank, later key" }),
    record("title:T1", "V1", { text: "Same rank, earlier key" }),
    record("pair:P1", null, { thumb: "K1", title: "T2" }),
    record("pair:P2", null, { thumb: "K3", title: "T1" }),
    record("stray:X", "V0", { text: "ignored" })
  ]);
  assert.deepEqual(packaging, {
    thumbnails: [
      { id: "K1", imageRef: picture("a"), name: "One", note: "n", favourite: true, layers: { ada: { by: "Ada", rev: 2, marks: [pen] } }, cleared: { ada: 1 } },
      { id: "K2", imageRef: picture("b"), name: "Two", note: "", layers: {} }
    ],
    titles: [{ id: "T1", text: "Same rank, earlier key" }, { id: "T2", text: "Same rank, later key" }],
    pairs: [{ id: "P1", thumb: "K1", title: "T2" }]
  });
  assert.equal(projectSharedPackaging([record("title:T1", "V1", { text: "x" }, true)]), undefined);
});
