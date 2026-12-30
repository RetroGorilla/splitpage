import assert from "node:assert/strict";
import { test } from "node:test";
import type { NativeUndoSelectionInput } from "../../../../src/adapters/collab/native/text-commands.ts";
import { compoundSeed, settleCompound, shownDuring } from "./compound-harness.ts";
import { noticeCopy, noticeDeliver, noticeRange } from "./notice-harness.ts";

test("first beat without narration shows as one change and is one undo step", t => {
  const copy = noticeCopy(compoundSeed({}), 2);
  t.after(copy.close);
  const { commands } = copy, before = copy.encodeState();
  for (const invalid of [null, 1, [], { toString() { assert.fail("unexpected coercion"); } }, "\u0000"]) {
    assert.deepEqual(commands.createFirstBeat(invalid as string), { kind: "refused", reason: "text" });
    assert.deepEqual(copy.encodeState(), before);
  }
  const oddSelection = { get anchor() { copy.close(); return undefined; }, head: undefined };
  assert.deepEqual(commands.createFirstBeat.withSelection(oddSelection as unknown as NativeUndoSelectionInput).result,
    { kind: "refused", reason: "range" });
  assert.deepEqual(copy.encodeState(), before);
  const empty = copy.document();
  let first: ReturnType<typeof commands.createFirstBeat> | undefined;
  const shown = shownDuring(copy, () => { first = commands.createFirstBeat(); });
  assert.ok(first?.kind === "written");
  assert.deepEqual(shown, [empty, copy.document()]);
  const made = copy.encodeState();
  assert.deepEqual(copy.document().rows.map(row => [row.id, row.audioText]), [[first.created, ""]]);
  assert.deepEqual(commands.createFirstBeat("ignored"), { kind: "unchanged" });
  assert.deepEqual(copy.encodeState(), made);
  assert.equal(commands.undo().kind, "written");
  assert.deepEqual(copy.document().rows, []);
  assert.deepEqual(commands.undo(), { kind: "unchanged" });
  assert.equal(commands.redo().kind, "written");
  assert.equal(copy.document().rows[0]?.id, first.created);
});

test("words typed in a beat a peer removes keep that beat, so a first beat is not made", t => {
  const seed = compoundSeed({ A: "old" }), writer = noticeCopy(seed, 2), peer = noticeCopy(seed, 3);
  t.after(() => { writer.close(); peer.close(); });
  assert.equal(writer.commands.removeRows(["A"]).kind, "written");
  assert.equal(peer.commands.typeText(noticeRange(peer, "A", "narration", 1), "stray", {}).kind, "written");
  settleCompound(writer, peer, ["stray"]);
  assert.deepEqual(writer.commands.createFirstBeat("new"), { kind: "unchanged" });
  settleCompound(peer, writer, ["stray"]);
});

function history(seed: number, mute = false): void {
  const state = compoundSeed({}), writer = noticeCopy(state, 2), peer = noticeCopy(state, 3);
  try {
    const a = `left${seed}`, b = `right${seed}`;
    if (!mute) writer.commands.createFirstBeat(a);
    const second = peer.commands.createFirstBeat(b);
    assert.equal(second.kind, "written");
    const order = seed % 2 ? [writer, peer] as const : [peer, writer] as const;
    settleCompound(...order, [a, b]);
    assert.equal(peer.commands.typeText(noticeRange(peer, second.created, "narration", b.length), "!", {}).kind, "written");
    noticeDeliver(peer, writer);
    assert.equal(writer.commands.undo().kind, "written");
    settleCompound(...order, [b + "!"]);
    assert.equal(writer.commands.redo().kind, "written");
    settleCompound(...order, [a, b + "!"]);
  } finally { writer.close(); peer.close(); }
}

test("generated first-beat races keep both texts in both delivery orders", () => {
  for (let seed = 0; seed < 12; seed++) history(seed);
});

test("control: omitting the first create fails the issued narration check", () => {
  assert.throws(() => history(0, true), /issued narration/);
});
