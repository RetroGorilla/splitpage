import "../../../../src/test/_dom.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { upgradeNativeToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import { diffNativeSnapshots } from "../../../../src/adapters/collab/native/history-diff.ts";
import { declareNativeRoots } from "../../../../src/adapters/collab/native/roots.ts";
import type { SharedHistoryOtherChange } from "../../../../src/application/collaboration/history-changes.ts";
import { rowSlots } from "../../../../src/core/document/gallery.ts";
import { toHtml } from "../../../../src/core/text/html.ts";
import { anchor, open, receive, seed, written } from "../native/restore-harness.ts";
import type { RestoreTestSession } from "../native/restore-harness.ts";

const AT = "2026-12-01T10:00:00.000Z";
const image = (digit: string) => ({ sha256: digit.repeat(64), width: 10, height: 10, mime: "image/png" });
const pen = { kind: "pen", color: "#e5383b", width: 0.02, points: [0.1, 0.2, 0.3, 0.4] };
const first = { imageRef: image("a"), imageName: "Wide" };
const second = { imageRef: image("c"), name: "Close", annotation: { imageRef: image("b"), marks: [pen] } };
const visualText = toHtml([{ atom: "broll", id: "bs1", text: "B-roll:", marks: {} }, { text: " Harbour", marks: {} }]);
const audioText = toHtml([{ text: "The ", marks: {} }, { text: "lamp", marks: { tag: "t:prop:lamp" } }, { text: " glows", marks: {} }]);
const base = upgradeNativeToFormat4(seed({
  rows: [{ id: "A", audioText: "alpha" }, { id: "B", audioText, visualText, ...first, moreImages: [second] }, { id: "C", audioText: "charlie" }],
  people: [{ id: "p1", name: "Jordan" }, { id: "p2", name: "Sam" }],
  productionTags: [{ id: "t_lamp", cat: "prop", name: "lamp", owner: "p1", notes: "brass", status: "have" },
    { id: "t_rope", cat: "prop", name: "rope", owner: "", notes: "", status: "needed" }],
  brollShots: [{ id: "bs1", name: "Harbour", desc: "", status: "needed", reshoot: false, notes: "at dawn", owner: "", audioRef: "", location: "", props: [], origin: "script" },
    { id: "bs2", name: "Market", desc: "", status: "needed", reshoot: false, notes: "", owner: "", audioRef: "", location: "", props: [] }]
}));

const gallery = (...moreImages: unknown[]) => (session: RestoreTestSession) =>
  void written(session.commands.setField({ kind: "gallery", id: "B" }, { ...first, ...(moreImages.length ? { moreImages } : {}) }));

const prepared = (() => {
  const session = open(base, 9);
  written(session.commands.createComment({ author: "Ann", body: "Check this", createdAt: AT, field: "audioText", rowId: "A",
    anchorId: "c1", quotedText: "alpha", range: anchor(session, 0, 5) }));
  const state = session.encodeState();
  assert.equal(rowSlots(session.document().rows[1])[1]?.annotation?.marks.length, 1);
  session.close();
  return state;
})();

function compare(source: Y.Doc, before: Y.Snapshot, after: Y.Snapshot) {
  const [old, now] = [before, after].map(marker => {
    const doc = new Y.Doc({ gc: false });
    declareNativeRoots(doc);
    return Y.createDocFromSnapshot(source, marker, doc);
  }) as [Y.Doc, Y.Doc];
  try { return diffNativeSnapshots(old, now, { source, before, after }).diff; } finally { old.destroy(); now.destroy(); }
}

function changesOf(swapped: boolean, act: (session: RestoreTestSession) => void) {
  const copies = [open(prepared, swapped ? 22 : 11), open(prepared, swapped ? 11 : 22)] as const;
  try {
    const before = Y.snapshot(copies[0].ydoc);
    act(copies[0]);
    receive(copies[1], copies[0].encodeState());
    assert.deepEqual(copies[1].document(), copies[0].document());
    const [diff, other] = copies.map(copy => compare(copy.ydoc, before, Y.snapshot(copy.ydoc)));
    assert.deepEqual(other, diff);
    assert.ok(diff);
    return diff;
  } finally { copies.forEach(copy => { copy.close(); }); }
}

const tag = (fields: Record<string, unknown>) => (session: RestoreTestSession) =>
  void written(session.commands.changeRegistry({ kind: "set", collection: "tags", ids: ["t_lamp"], fields }));
const remove = (collection: "people" | "tags" | "shots", id: string) => (session: RestoreTestSession) =>
  void written(session.commands.changeRegistry({ kind: "remove", collection, ids: [id] }));
const comment = (session: RestoreTestSession) => session.document().comments[0]?.id ?? "";

const cases: readonly (readonly [string, (session: RestoreTestSession) => void, readonly SharedHistoryOtherChange[]])[] = [
  ["an item's notes", tag({ notes: "steel" }), ["production"]],
  ["an item's owner", tag({ owner: "p2" }), ["production"]],
  ["an item's status", tag({ status: "sourcing" }), ["production"]],
  ["an item's file path", tag({ path: "C:/props/lamp.png" }), ["production"]],
  ["a removed item", remove("tags", "t_rope"), ["production"]],
  ["a shot's notes", session => void written(session.commands.changeRegistry({ kind: "set", collection: "shots", ids: ["bs1"], fields: { notes: "at dusk" } })), ["shots"]],
  ["a removed shot", remove("shots", "bs2"), ["shots"]],
  ["a removed person", remove("people", "p2"), ["people"]],
  ["a beat's status", session => void written(session.commands.setField({ kind: "beat", id: "A", field: "status" }, "ready")), ["statuses"]],
  ["a beat's length", session => void written(session.commands.setField({ kind: "beat", id: "A", field: "lengthSeconds" }, 12)), ["lengths"]],
  ["the target length", session => void written(session.commands.setMeta({ field: "targetSeconds", value: 90 })), ["target"]],
  ["the reading speed", session => void written(session.commands.setMeta({ field: "wordsPerMinute", value: 180 })), ["speed"]],
  ["the second picture of a gallery", gallery(), ["pictures"]],
  ["a renamed picture", gallery({ ...second, name: "Closer" }), ["pictures"]],
  ["a picture's removed drawing", gallery({ imageRef: image("b"), name: "Close" }), ["pictures"]],
  ["a resolved comment", session => void written(session.commands.resolveComment({ comment: comment(session) }, { by: "Ann", at: AT })), ["comments"]],
  ["Packaging alone", session => void written(session.commands.changePackaging({ kind: "addTitle", text: "A title" })), ["packaging"]],
  ["several kinds at once", session => { tag({ notes: "steel" })(session); remove("shots", "bs2")(session); }, ["production", "shots"]]
];

for (const swapped of [false, true]) for (const [name, act, kinds] of cases) {
  test("a comparison reports " + name + (swapped ? ", the other way round" : ""), () => {
    const diff = changesOf(swapped, act);
    assert.equal(diff.hasChanges, true);
    assert.deepEqual(diff.otherChanges, kinds);
    assert.ok(diff.entries.every(entry => entry.status === "unchanged"));
  });
}

test("a change to the words alone names nothing else", () => {
  const diff = changesOf(false, session => { written(session.commands.typeText(anchor(session, 5), "!", {})); });
  assert.equal(diff.hasChanges, true);
  assert.deepEqual(diff.otherChanges, []);
});

for (const [name, act] of [
  ["nothing done", () => {}],
  ["values changed and changed back", session => {
    tag({ notes: "steel", status: "sourcing" })(session);
    tag({ notes: "brass", status: "have" })(session);
    written(session.commands.setField({ kind: "beat", id: "A", field: "status" }, "ready"));
    written(session.commands.setField({ kind: "beat", id: "A", field: "status" }, "todo"));
  }],
  ["a removal undone", session => { remove("tags", "t_rope")(session); written(session.commands.undo()); }],
  ["an item deleted and made again under another id", session => {
    remove("tags", "t_rope")(session);
    written(session.commands.changeRegistry({ kind: "create", collection: "tags", fields: { cat: "prop", name: "rope" } }));
  }]
] as readonly (readonly [string, (session: RestoreTestSession) => void])[]) {
  test("a comparison reports no changes after " + name, () => {
    const diff = changesOf(false, act);
    assert.deepEqual(diff.otherChanges, []);
    assert.equal(diff.hasChanges, false);
  });
}
