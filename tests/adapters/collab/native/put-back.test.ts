import assert from "node:assert/strict";
import test from "node:test";
import type { NativePutBackBeat } from "../../../../src/adapters/collab/native/session-edits.ts";
import { base } from "./notice-histories.ts";
import { noticeCopy, noticeDeliver, noticeRange, noticeSeed } from "./notice-harness.ts";

const LAMP = "t:prop:lamp", ROPE = "t:prop:rope";
type Copy = ReturnType<typeof noticeCopy>;

function savedBeat(id = "B", scene: string | null = null, sceneOrder = ["A", "B", "C", "D"]): NativePutBackBeat {
  return {
    id, placement: { scene, left: null, right: null, sceneOrder },
    narration: [{ text: "go", marks: { b: true, tag: LAMP, innerTags: [ROPE] } },
      { text: " now", marks: { tag: LAMP } }, { text: " ", marks: {} },
      { text: "there", marks: { tag: LAMP } }, { atom: "broll", id: "shot", text: "B-roll: Cutaway", marks: { i: true } }],
    visual: [{ text: "frame", marks: { tag: LAMP } }, { atom: "who", name: "Crew", text: "@Crew", marks: {} }],
    fields: { status: "shot", lengthSeconds: 2, notes: { line: "keep" } }
  };
}

function putBack(copy: Copy, saved: NativePutBackBeat | null): string {
  const result = copy.commands.putBack(saved);
  assert.equal(result.kind, "written", JSON.stringify(result));
  return result.created;
}

function audio(copy: Copy, id: string): string | null | undefined {
  return copy.document().rows.find(row => row.id === id)?.audioText;
}

function rowIds(copy: Copy): string[] {
  return copy.document().rows.map(row => row.id);
}

test("put-back restores both rich cells and content fields in one ordinary undo step", () => {
  const state = noticeSeed(base), writer = noticeCopy(state, 2, true), cutter = noticeCopy(state, 3);
  try {
    const { narration, visual, fields: { status, lengthSeconds } } = savedBeat(), commands = writer.commands;
    assert.equal(commands.replaceText(noticeRange(writer, "B", "narration", 0, 3), narration).kind, "written");
    assert.equal(commands.replaceText(noticeRange(writer, "B", "visual", 0, 1), visual).kind, "written");
    noticeDeliver(writer, cutter);
    assert.equal(commands.setField({ kind: "beat", id: "B", field: "status" }, status).kind, "written");
    assert.equal(commands.setField({ kind: "beat", id: "B", field: "lengthSeconds" }, lengthSeconds).kind, "written");
    const shown = writer.readBeat("B");
    assert.equal(cutter.commands.removeRows(["B"]).kind, "written");
    noticeDeliver(cutter, writer);
    const [clash] = writer.offlineNotice("returning");
    assert.ok(clash?.mine);
    const id = putBack(writer, clash.mine);
    assert.notEqual(id, "B");
    assert.deepEqual(rowIds(writer).slice(0, 3), ["A", id, "C"]);
    const restored = writer.readBeat(id);
    assert.deepEqual(restored?.narration, shown?.narration);
    assert.deepEqual(restored?.visual, shown?.visual);
    assert.deepEqual(restored?.fields, { status, lengthSeconds });
    noticeDeliver(writer, cutter);
    assert.deepEqual(cutter.document(), writer.document());
    assert.equal(commands.undo().kind, "written");
    assert.equal(writer.readBeat(id), null);
    noticeDeliver(writer, cutter);
    assert.deepEqual(cutter.document(), writer.document());
    assert.deepEqual(rowIds(writer).slice(0, 2), ["A", "C"]);
  } finally {
    writer.close();
    cutter.close();
  }
});

test("two put-backs of the same old beat converge as two fresh beats and local undo removes one", () => {
  const state = noticeSeed(base), first = noticeCopy(state, 2, true), second = noticeCopy(state, 3, true), cutter = noticeCopy(state, 4);
  try {
    assert.equal(first.commands.setField({ kind: "beat", id: "B", field: "lengthSeconds" }, 2).kind, "written");
    assert.equal(second.commands.setField({ kind: "beat", id: "B", field: "lengthSeconds" }, 3).kind, "written");
    assert.equal(cutter.commands.removeRows(["B"]).kind, "written");
    noticeDeliver(cutter, first);
    noticeDeliver(cutter, second);
    const [one] = first.offlineNotice("returning"), [two] = second.offlineNotice("returning");
    assert.ok(one?.mine && two?.mine);
    const firstId = putBack(first, one.mine), secondId = putBack(second, two.mine);
    assert.notEqual(firstId, secondId);
    noticeDeliver(first, second);
    noticeDeliver(second, first);
    assert.deepEqual(first.document(), second.document());
    assert.deepEqual(new Set(first.document().rows.slice(1, 3).map(row => row.lengthSeconds)), new Set([2, 3]));
    assert.equal(first.commands.undo().kind, "written");
    noticeDeliver(first, second);
    assert.deepEqual(first.document(), second.document());
    assert.deepEqual(rowIds(second).slice(0, 3), ["A", secondId, "C"]);
  } finally {
    first.close();
    second.close();
    cutter.close();
  }
});

test("a put-back stays pending and can itself be removed before confirmation", () => {
  const state = noticeSeed(base), writer = noticeCopy(state, 2, true), cutter = noticeCopy(state, 3);
  try {
    const id = putBack(writer, savedBeat());
    noticeDeliver(writer, cutter);
    assert.equal(cutter.commands.removeRows([id]).kind, "written");
    noticeDeliver(cutter, writer);
    const [clash] = writer.offlineNotice("returning");
    assert.equal(clash?.id, id);
    assert.equal(clash?.possibleRemoval, true);
    assert.deepEqual(clash?.kinds, ["narration"]);
    assert.equal(clash?.mine?.fields.status, "shot");
  } finally {
    writer.close();
    cutter.close();
  }
});

test("put-back after double delete and double undo adds a third copy of the narration", () => {
  const state = noticeSeed(base), first = noticeCopy(state, 2, true), second = noticeCopy(state, 3, true);
  try {
    for (const copy of [first, second]) {
      assert.equal(copy.commands.removeRows(["B"]).kind, "written");
      assert.equal(copy.commands.undo().kind, "written");
    }
    noticeDeliver(first, second);
    noticeDeliver(second, first);
    const [clash] = first.offlineNotice("returning");
    assert.deepEqual(clash?.kinds, ["double-undo"]);
    assert.ok(clash?.mine);
    const id = putBack(first, clash.mine);
    assert.deepEqual([audio(first, "B"), audio(first, id)], ["defdef", "def"]);
  } finally {
    first.close();
    second.close();
  }
});

test("put-back refuses invalid and unavailable input before writing", async () => {
  const state = noticeSeed(base), copy = noticeCopy(state, 2, true), saved = savedBeat();
  try {
    const before = copy.encodeState(), journal = copy.pendingEdits?.data();
    const bad = [
      { ...saved, visual: [{ text: "\u0000", marks: {} }] },
      { ...saved, narration: [{ text: "\u0000", marks: {} }] }
    ];
    for (const payload of bad) assert.deepEqual(copy.commands.putBack(payload), { kind: "refused", reason: "text" });
    assert.deepEqual(copy.commands.putBack(null), { kind: "refused", reason: "missing" });
    assert.deepEqual(copy.ydoc.transact(() => copy.commands.putBack(saved)), { kind: "refused", reason: "busy" });
    assert.deepEqual(copy.encodeState(), before);
    assert.deepEqual(copy.pendingEdits?.data(), journal);
    copy.close();
    assert.deepEqual(copy.commands.putBack(saved), { kind: "refused", reason: "closed" });
    await Promise.resolve();
    assert.deepEqual(copy.encodeState(), before);
  } finally { copy.close(); }
});
