import assert from "node:assert/strict";
import { test } from "node:test";
import { setNativeMeta } from "../../../../src/adapters/collab/native/meta-commands.ts";
import type { DocumentSetting } from "../../../../src/application/commands/document-settings.ts";
import type { NativeScript } from "../../../../src/adapters/collab/native/script.ts";
import type { Delivery } from "./helpers.ts";
import { beatField, freshRecordRead, recordCopies, recordRead, recordSnapshot, recordUndo, unchangedRecord } from "./record-harness.ts";
import { setNativeField } from "../../../../src/adapters/collab/native/record-commands.ts";

const WRITTEN = { kind: "written" };
const orders: readonly Delivery[] = ["forward", "reverse", "twice", "shuffled", "state"];

function settings(script: NativeScript) {
  const { targetSeconds, wordsPerMinute } = script.reader.document();
  return { targetSeconds, wordsPerMinute };
}

function agree(scripts: readonly NativeScript[]): void {
  const [first] = scripts;
  assert.ok(first);
  for (const script of scripts) {
    assert.deepEqual(recordSnapshot(script), recordSnapshot(first));
    assert.deepEqual(recordRead(script), recordRead(first));
    assert.deepEqual(recordRead(script), freshRecordRead(script));
  }
}

function copies(ids: readonly number[] = [4, 9]) {
  const { scripts, net } = recordCopies(ids), [left, right] = scripts;
  assert.ok(left && right);
  return { left, right, scripts, net, close: () => { for (const script of scripts) script.doc.destroy(); } };
}

test("target length and words per minute reach every copy, and clearing the target removes its key", () => {
  const { left, right, scripts, net, close } = copies();
  try {
    assert.deepEqual(settings(left), { targetSeconds: undefined, wordsPerMinute: 150 });
    assert.deepEqual(setNativeMeta(left, { field: "targetSeconds", value: 90 }), WRITTEN);
    assert.deepEqual(setNativeMeta(right, { field: "wordsPerMinute", value: 180 }), WRITTEN);
    net.settle();
    for (const script of scripts) assert.deepEqual(settings(script), { targetSeconds: 90, wordsPerMinute: 180 });
    agree(scripts);
    assert.deepEqual(setNativeMeta(right, { field: "targetSeconds", value: null }), WRITTEN);
    net.settle();
    for (const script of scripts) {
      assert.equal(script.roots.meta.has("targetSeconds"), false);
      assert.deepEqual(settings(script), { targetSeconds: undefined, wordsPerMinute: 180 });
    }
    agree(scripts);
  } finally { close(); }
});

test("equal values write nothing and values the core would change, other fields and malformed settings refuse", () => {
  const { left, close } = copies();
  try {
    unchangedRecord(left, () => setNativeMeta(left, { field: "wordsPerMinute", value: 150 }));
    unchangedRecord(left, () => setNativeMeta(left, { field: "targetSeconds", value: null }));
    assert.deepEqual(setNativeMeta(left, { field: "targetSeconds", value: 60 }), WRITTEN);
    unchangedRecord(left, () => setNativeMeta(left, { field: "targetSeconds", value: 60 }));
    const refused: unknown[] = [
      { field: "wordsPerMinute", value: 59 }, { field: "wordsPerMinute", value: 401 }, { field: "wordsPerMinute", value: 150.5 },
      { field: "wordsPerMinute", value: null }, { field: "wordsPerMinute", value: "180" }, { field: "wordsPerMinute", value: Number.NaN },
      { field: "targetSeconds", value: 0 }, { field: "targetSeconds", value: 86401 }, { field: "targetSeconds", value: 1.5 },
      { field: "targetSeconds", value: "90" }, { field: "docId", value: 90 }, { field: "title", value: 90 }, { field: "extra", value: 90 }
    ];
    for (const setting of refused) unchangedRecord(left, () => setNativeMeta(left, setting as DocumentSetting), "value");
    unchangedRecord(left, () => setNativeMeta(left, { get field(): "targetSeconds" { throw new Error("read"); }, value: 1 }), "value");
    assert.deepEqual(setNativeMeta(left, { field: "targetSeconds", value: 86400 }), WRITTEN);
    assert.deepEqual(setNativeMeta(left, { field: "wordsPerMinute", value: 400 }), WRITTEN);
  } finally { close(); }
});

test("the author's Undo restores each previous value as one step, Redo reapplies it, and a co-writer's edit stays", () => {
  for (const delivery of orders) {
    const { left, right, scripts, net, close } = copies();
    const history = recordUndo(left);
    try {
      assert.deepEqual(setNativeMeta(left, { field: "targetSeconds", value: 120 }), WRITTEN);
      assert.deepEqual(setNativeMeta(left, { field: "wordsPerMinute", value: 200 }), WRITTEN);
      assert.deepEqual(setNativeField(right, beatField("B", "status"), "ready"), WRITTEN);
      net.settle(delivery);
      assert.ok(history.undo());
      net.settle(delivery);
      for (const script of scripts) {
        assert.deepEqual(settings(script), { targetSeconds: 120, wordsPerMinute: 150 });
        assert.equal(script.reader.row("B")?.fields.status, "ready");
      }
      assert.ok(history.undo());
      net.settle(delivery);
      for (const script of scripts) assert.deepEqual(settings(script), { targetSeconds: undefined, wordsPerMinute: 150 });
      assert.ok(history.redo());
      assert.ok(history.redo());
      net.settle(delivery);
      for (const script of scripts) assert.deepEqual(settings(script), { targetSeconds: 120, wordsPerMinute: 200 });
      agree(scripts);
    } finally { history.destroy(); close(); }
  }
});

test("concurrent sets end on one value on every copy, last writer by client order", () => {
  for (const ids of [[4, 9], [9, 4], [4, 9, 7]]) for (const delivery of orders) {
    const { scripts, net, close } = copies(ids);
    try {
      for (const [index, script] of scripts.entries()) {
        assert.deepEqual(setNativeMeta(script, { field: "targetSeconds", value: 60 + index }), WRITTEN);
        assert.deepEqual(setNativeMeta(script, { field: "wordsPerMinute", value: 160 + index }), WRITTEN);
      }
      if (scripts[0]) assert.deepEqual(setNativeMeta(scripts[0], { field: "targetSeconds", value: null }), WRITTEN);
      net.settle(delivery);
      const values = scripts.map(script => settings(script));
      for (const value of values) assert.deepEqual(value, values[0]);
      assert.ok([160, 161, 162].includes(Number(values[0]?.wordsPerMinute)));
      agree(scripts);
    } finally { close(); }
  }
});
