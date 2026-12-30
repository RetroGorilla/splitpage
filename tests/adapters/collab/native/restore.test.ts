import assert from "node:assert/strict";
import test from "node:test";
import * as Y from "yjs";
import { createNativeShareSnapshot } from "../../../../src/adapters/collab/native/convert.ts";
import { prepareNativeHistoryRestore } from "../../../../src/adapters/collab/native/restore.ts";
import { openNativeSession } from "../../../../src/adapters/collab/native/session.ts";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { cells } from "./helpers.ts";
import { anchor, historyMarker, open, receive, relaySeed, restoreUpdate, view, written } from "./restore-harness.ts";
import type { RestoreTestSession } from "./restore-harness.ts";
import { AT, commentInput, replyInput } from "./record-harness.ts";

const image = (letter: string) => ({ sha256: letter.repeat(64), width: 10, height: 20, mime: "image/png" as const });
const comment = { ...commentInput("thread", "First"), author: "Editor" };

function restore(old: Uint8Array, live: Y.Doc): Uint8Array {
  const update = restoreUpdate(live, historyMarker(old));
  assert.ok(update, "expected a restore update");
  return update;
}

test("restore recovers the shared beat's historical minute and editor", t => {
  const live = open(relaySeed());
  t.after(live.close);
  written(live.commands.typeText(anchor(live, 0), "Earlier ", {}, { by: "Writer", at: AT }));
  const old = live.encodeState();
  written(live.commands.typeText(anchor(live, 0), "Later ", {}, { by: "Peer", at: "2026-11-19T01:03:05.000Z" }));
  receive(live, restore(old, live.ydoc));

  const reopened = open(live.encodeState());
  t.after(reopened.close);
  for (const copy of [live, reopened]) {
    const row = copy.document().rows.find(row => row.id === "A");
    assert.equal(row?.audioText, "Earlier alpha");
    assert.equal(row?.updatedBy, "Writer");
    assert.equal(row?.updatedAt, "2026-11-19T01:02:00.000Z");
  }
});

function assertFidelity(old: Uint8Array, head: RestoreTestSession): void {
  const baseline = open(old), live = head.encodeState(), cold = open(live);
  const oldEncoding = baseline.encodeState();
  const expected = view(baseline);
  const expectedBefore = view(head);
  assert.notDeepEqual(expectedBefore, expected);
  try {
    for (const source of [head, cold]) {
      const sourceEncoding = source.encodeState();
      const receiver = open(live, 105);
      try {
        assert.deepEqual(view(receiver), expectedBefore);
        const update = restore(old, source.ydoc);
        receive(receiver, update);
        assert.deepEqual(view(receiver), expected);
        const reopened = open(receiver.encodeState());
        try { assert.deepEqual(view(reopened), expected); } finally { reopened.close(); }
        assert.equal(restoreUpdate(receiver.ydoc, historyMarker(old)), null);

        receive(receiver, restore(live, receiver.ydoc));
        assert.deepEqual(view(receiver), expectedBefore, "the before-restore state is itself restorable");
        assert.deepEqual(source.encodeState(), sourceEncoding);
      } finally { receiver.close(); }
    }
    assert.deepEqual(baseline.encodeState(), oldEncoding);
  } finally { baseline.close(); cold.close(); }
}

function richVersion(): { old: Uint8Array; shot: string } {
  const base = open(relaySeed({
    rows: [
      { id: "A", audioText: 'alpha<br><span class="audio-cue">SFX: Bell</span>' },
      { id: "B", audioText: "bravo" },
      { id: "C", audioText: "charlie", visualText: "Visual", imageRef: image("a"), imageName: "Cover",
        imageLinks: [{ href: "https://192.0.2.1/old-video" }],
        imageAnnotation: { imageRef: image("e"), marks: [{ kind: "pen", color: "#111111", width: 0.02, points: [0, 1] }] },
        moreImages: [{ imageRef: image("b"), name: "Detail" }, { imageRef: image("c"), name: "Reverse" }] },
      { id: "D", audioText: "delta" },
      { id: "E", audioText: "echo" }
    ],
    sections: [{ id: "HA", name: "Opening", firstSceneId: "A" }, { id: "HC", name: "End", firstSceneId: "C" },
      { id: "HE", name: "Hidden", firstSceneId: "E" }],
    comments: [{ ...comment, replies: [{ ...replyInput("reply"), author: "Editor" }], resolved: false, kind: "anchor" }],
    people: [{ id: "crew", name: "Crew" }], targetSeconds: 120, wordsPerMinute: 155, personColors: { Crew: "#80BDFB" },
    productionTags: [{ id: "t_lamp", name: "Lamp", cat: "prop", owner: "crew" },
      { id: "t_card", name: "Card", cat: "prop" }, { id: "t_hidden", name: "Hidden", cat: "prop" }]
  }));
  try {
    const cmd = base.commands;
    written(cmd.formatText(anchor(base, 0, 5), { kind: "plain", mark: "b", on: true }));
    written(cmd.formatText(anchor(base, 0, 5), { kind: "comment", id: "thread", on: true }));
    written(cmd.formatText(anchor(base, 0, 5), { kind: "tag", id: "t:prop:lamp", on: true }));
    written(cmd.typeText(anchor(base, 0, 0, "A", "visual"), "B-roll: Desk", {}));
    written(cmd.closeBroll("A"));
    written(cmd.typeText(anchor(base, 0, 0, "B", "visual"), "B-roll: Door", {}));
    const [shot] = base.document().brollShots;
    assert.ok(shot);
    written(cmd.changeRegistry({ kind: "addProp", id: shot.id, prop: "Lamp" }));
    written(cmd.changeRegistry({ kind: "addProp", id: shot.id, prop: "Card" }));
    written(cmd.removeHeading("HE"));
    written(cmd.changeRegistry({ kind: "remove", collection: "tags", ids: ["t_hidden"] }));
    const document = base.document(), first = document.rows[0];
    assert.match(first?.audioText ?? "", /<strong>/);
    assert.match(first?.audioText ?? "", /data-cmt="thread"/);
    assert.match(first?.audioText ?? "", /audio-cue/);
    assert.match(first?.audioText ?? "", /data-tag-name="lamp"/);
    assert.match(first?.visualText ?? "", /class="broll-key"/);
    assert.equal(base.brollClaimState(shot.id), "named");
    const gallery = document.rows.find(row => row.id === "C");
    assert.ok(Array.isArray(gallery?.moreImages));
    assert.equal(gallery.moreImages.length, 2);
    assert.ok(Array.isArray(gallery.imageLinks) && gallery.imageLinks.length === 1);
    assert.deepEqual(document.personColors, { Crew: "#80BDFB" });
    return { old: base.encodeState(), shot: shot.id };
  } finally { base.close(); }
}

test("restores rich script, records, inline marks, outline, gallery and metadata through warm and reopened readers", () => {
  const { old, shot } = richVersion(), head = open(old, 103);
  try {
    const cmd = head.commands;
    written(cmd.formatText(anchor(head, 0, 5), { kind: "plain", mark: "b", on: false }));
    written(cmd.formatText(anchor(head, 0, 5), { kind: "comment", id: "thread", on: false }));
    written(cmd.formatText(anchor(head, 0, 5), { kind: "tag", id: "t:prop:lamp", on: false }));
    written(cmd.deleteText(anchor(head, 5, 15)));
    written(cmd.typeText(anchor(head, 5), " later", { i: true }, { by: "Editor", at: AT }));
    written(cmd.setCommentBody({ comment: "thread" }, "Edited thread"));
    written(cmd.removeComment({ comment: "thread", reply: "reply" }));
    written(cmd.createReply("thread", { ...replyInput("new", "Later reply"), author: "Editor" }));
    written(cmd.removeComment({ comment: "thread" }));
    written(cmd.createComment({ ...commentInput("later", "Later thread"), author: "Editor" }));
    written(cmd.changeRegistry({ kind: "set", collection: "tags", ids: ["t_lamp"], fields: { notes: "New note" } }));
    const hidden = head.ydoc.getMap<Y.Map<unknown>>("tags").get("t_hidden");
    assert.ok(hidden);
    assert.equal(hidden.get("removed"), true);
    hidden.delete("removed");
    written(cmd.changeRegistry({ kind: "create", collection: "tags", fields: { name: "Later prop", cat: "prop" } }));
    written(cmd.changeRegistry({ kind: "create", collection: "people", fields: { name: "Later crew" } }));
    written(cmd.changeRegistry({ kind: "set", collection: "shots", ids: [shot], fields: { notes: "New shot note", status: "shot" } }));
    written(cmd.changeRegistry({ kind: "removeProp", id: shot, prop: "t_lamp" }));
    written(cmd.changeRegistry({ kind: "addProp", id: shot, prop: "Later prop" }));
    written(cmd.closeBroll("B"));
    written(cmd.typeText(anchor(head, 6, 6, "C", "visual"), " changed", {}));
    written(cmd.setField({ kind: "gallery", id: "C" }, { imageRef: image("d"), imageName: "New cover" }));
    written(cmd.replaceTitle(anchor(head, 0, 6, "", "title"), "After"));
    const meta = head.ydoc.getMap<string>("meta");
    head.ydoc.transact(() => {
      meta.set("targetSeconds", "180");
      meta.set("wordsPerMinute", "140");
      const extra: Record<string, unknown> = JSON.parse(meta.get("extra") ?? "{}") as Record<string, unknown>;
      meta.set("extra", JSON.stringify({ ...extra, personColors: { Crew: "#123456" } }));
    });
    written(cmd.renameHeading(anchor(head, 0, 3, "HC", "name"), "Finish"));
    written(cmd.restoreHeading("HE"));
    written(cmd.moveBlocks([{ kind: "heading", id: "HC" }, { kind: "beat", id: "C" }], { kind: "heading", id: "HA" }));
    written(cmd.removeRows(["D"]));
    written(cmd.joinRow("B", "A", " "));
    const added = written(cmd.insertAdjacentBeat("E", "below")).created;
    assert.ok(added);
    written(cmd.typeText(anchor(head, 0, 0, added, "visual"), "Keep this hidden visual", {}));
    assertFidelity(old, head);
  } finally { head.close(); }
});

test("restores a version without tags or shots over subsequent tags, shots and shot props", () => {
  const old = relaySeed(), head = open(old);
  try {
    assert.deepEqual(["tags", "tagKeys", "shots"].map(key => head.ydoc.getMap(key).size), [0, 0, 0]);
    written(head.commands.changeRegistry({ kind: "create", collection: "tags", fields: { name: "Lamp", cat: "prop" } }));
    written(head.commands.typeText(anchor(head, 0, 0, "A", "visual"), "B-roll: Desk", {}));
    written(head.commands.closeBroll("A"));
    const [shot] = head.document().brollShots;
    assert.ok(shot);
    written(head.commands.changeRegistry({ kind: "addProp", id: shot.id, prop: "Lamp" }));
    written(head.commands.typeText(anchor(head, 1), "\nSFX: Bell", { cue: true }));
    assert.match(head.narrationHtml("A") ?? "", /audio-cue/);
    assertFidelity(old, head);
  } finally { head.close(); }
});

test("an unused later tag disappears from Production", () => {
  const old = relaySeed(), head = open(old);
  try {
    const add = written(head.commands.changeRegistry({ kind: "create", collection: "tags", fields: { name: "Lamp", cat: "prop" } }));
    assert.ok("created" in add);
    assert.equal(head.document().productionTags[0]?.id, add.created);
    assertFidelity(old, head);
  } finally { head.close(); }
});

test("history can switch between versions before and after a Visual selection split", t => {
  const live = open(relaySeed({ rows: [{ id: "A", audioText: "One", visualText: "Look at the lamp" }, { id: "B", audioText: "Two" }] }));
  t.after(live.close);
  const visuals = () => {
    const reopened = open(live.encodeState());
    try { assert.deepEqual(reopened.document(), live.document()); } finally { reopened.close(); }
    return live.document().rows.map(row => row.visualText);
  };
  const before = live.encodeState();
  written(live.commands.splitVisual("A", "Look at the lamp", 5, 8));
  const split = live.encodeState();
  receive(live, restore(before, live.ydoc));
  assert.deepEqual(visuals(), ["Look at the lamp", ""]);
  receive(live, restore(split, live.ydoc));
  assert.deepEqual(visuals(), ["Look ", "the lamp", ""]);
});

test("a version from before a split hides the new beat's picture, and the later version shows it again", t => {
  const old = relaySeed(), live = open(old);
  t.after(live.close);
  const { created } = written(live.commands.splitRow(anchor(live, 2)));
  written(live.commands.setField({ kind: "gallery", id: created }, { imageRef: image("d") }));
  const later = live.encodeState(), shown = view(live);
  receive(live, restore(old, live.ydoc));
  assert.deepEqual(live.document().rows.map(row => row.id), ["A", "B", "C"]);
  assert.deepEqual(live.pictureReferences().required, []);
  receive(live, restore(later, live.ydoc));
  assert.deepEqual(view(live), shown);
  assert.deepEqual(live.document().rows[1]?.imageRef, image("d"));
});

test("a beat a restore brings back can be joined, and a co-writer's copy agrees", t => {
  const old = relaySeed(), live = open(old), peer = open(old, 1103);
  t.after(live.close);
  t.after(peer.close);
  written(live.commands.removeRows(["B"]));
  receive(live, restore(old, live.ydoc));
  receive(peer, live.encodeState());
  written(peer.commands.joinRow("B", "A", " "));
  receive(live, peer.encodeState());
  for (const copy of [live, peer]) assert.deepEqual(copy.document().rows.map(row => row.audioText), ["alpha x", "charlie"]);
  assert.deepEqual(view(live), view(peer));
});

for (const at of [1, 4]) test(`a restore returns a split undone beside a co-writer's typing at ${String(at)}`, t => {
  const seed = relaySeed(), live = open(seed), peer = open(seed, 1103);
  t.after(live.close);
  t.after(peer.close);
  written(live.commands.splitRow(anchor(live, 3)));
  written(peer.commands.typeText(anchor(peer, at), "X", {}));
  receive(live, peer.encodeState());
  receive(peer, live.encodeState());
  const both = live.encodeState(), shown = view(live);
  assert.deepEqual(live.document().rows.map(row => row.audioText).slice(0, 2), at === 1 ? ["aXlp", "ha"] : ["alp", "hXa"]);
  written(live.commands.undo());
  assert.equal(live.document().rows.length, 3);
  receive(live, restore(both, live.ydoc));
  receive(peer, live.encodeState());
  assert.deepEqual(view(live), shown);
  assert.deepEqual(view(peer), shown);
});

test("restores the historical winner, group and alternatives of concurrently created tags", () => {
  const initial = relaySeed(), left = open(initial, 104), right = open(initial, 105);
  try {
    const add = { kind: "create", collection: "tags", fields: { name: "Lamp", cat: "prop" } } as const;
    const addedLeft = written(left.commands.changeRegistry({ ...add, fields: { ...add.fields, notes: "Left note" } }));
    const addedRight = written(right.commands.changeRegistry({ ...add, fields: { ...add.fields, notes: "Right note" } }));
    assert.ok("created" in addedLeft && "created" in addedRight);
    const first = addedLeft.created, second = addedRight.created;
    receive(left, right.encodeState());
    const [tag] = left.document().productionTags;
    assert.ok(tag?.sharedFold);
    assert.equal(tag.unmergedEdits?.length, 1);
    assert.deepEqual(left.tagGroup(first), [first, second].sort());
    const old = left.encodeState();
    written(left.commands.changeRegistry({ kind: "set", collection: "tags", ids: [second], fields: { notes: "Latest note" } }));
    assert.equal(left.document().productionTags[0]?.notes, "Latest note");
    assertFidelity(old, left);
  } finally { left.close(); right.close(); }
});

test("recognizes snapshot equality, delete-only changes, cancelled typing and 120 to 180 to 120", () => {
  const old = relaySeed({ targetSeconds: 120 }), live = open(old), original = open(old);
  try {
    for (const id of [102, 103]) {
      live.ydoc.clientID = id;
      assert.equal(restoreUpdate(live.ydoc, historyMarker(old)), null);
    }
    written(live.commands.typeText(anchor(live, 0), "z", {}));
    written(live.commands.undo());
    assert.equal(Y.equalSnapshots(Y.snapshot(live.ydoc), Y.snapshot(original.ydoc)), false);
    assert.deepEqual(view(live), view(original));
    assert.equal(restoreUpdate(live.ydoc, historyMarker(old)), null);
    const meta = live.ydoc.getMap("meta");
    meta.set("targetSeconds", "180");
    assert.equal(live.document().targetSeconds, 180);
    meta.set("targetSeconds", "120");
    assert.deepEqual(view(live), view(original));
    assert.equal(restoreUpdate(live.ydoc, historyMarker(old)), null);
    const beforeDelete = live.encodeState();
    const vector = Y.encodeStateVector(live.ydoc);
    written(live.commands.deleteText(anchor(live, 0, 1)));
    const afterDelete = live.encodeState(), reopened = open(afterDelete);
    try {
      assert.deepEqual(Y.encodeStateVector(live.ydoc), vector);
      assert.equal(restoreUpdate(live.ydoc, historyMarker(afterDelete)), null);
      assert.equal(restoreUpdate(reopened.ydoc, historyMarker(afterDelete)), null);
      receive(live, restore(beforeDelete, live.ydoc));
      assert.deepEqual(view(live), view(original));
    } finally { reopened.close(); }
  } finally { live.close(); original.close(); }
});

test("each restore writes with the first unused positive client ID", () => {
  const old = relaySeed(), head = open(old, 1);
  try {
    written(head.commands.deleteText(anchor(head, 0, 1)));
    written(head.commands.typeText(anchor(head, 0), "Z", {}));
    const before = head.encodeState();
    const update = restore(old, head.ydoc);
    assert.deepEqual([...new Set(Y.decodeUpdate(update).structs.map(item => item.id.client))], [2]);
    receive(head, update);
    assert.equal(head.narrationHtml("A"), "alpha");
    const reversal = restore(before, head.ydoc);
    assert.deepEqual([...new Set(Y.decodeUpdate(reversal).structs.map(item => item.id.client))], [3]);
    receive(head, reversal);
    assert.equal(head.narrationHtml("A"), "Zlpha");
    const other = open(relaySeed());
    try {
      written(other.commands.typeText(anchor(other, 0), "Y", {}));
      assert.throws(() => restore(other.encodeState(), head.ydoc), /complete current state/);
    } finally { other.close(); }
  } finally { head.close(); }
});

test("uses the last reserved ID and refuses a restore if the range is exhausted", () => {
  const old = relaySeed(), live = open(old);
  try {
    const ids = live.ydoc.getMap("reserved-ids-fixture");
    for (let id = 1; id < 1023; id++) {
      live.ydoc.clientID = id;
      ids.set(String(id), true);
    }
    live.ydoc.clientID = 1102;
    written(live.commands.deleteText(anchor(live, 0, 1)));
    const update = restore(old, live.ydoc);
    assert.deepEqual([...new Set(Y.decodeUpdate(update).structs.map(item => item.id.client))], [1023]);
    live.ydoc.clientID = 1023;
    ids.set("1023", true);
    assert.throws(() => restoreUpdate(live.ydoc, historyMarker(old)), /All reserved restore client IDs have been used/);
    assert.equal(restoreUpdate(live.ydoc, historyMarker(live.encodeState())), null);
  } finally { live.close(); }
});

test("new native writers redraw an initial ID inside the reserved range", () => {
  const document = migrateRows({ schema: 2, title: "Before", rows: [{ id: "A", audioText: "alpha" }] });
  const conversion = { cells, creation: "restore-fixture", by: "Editor", at: AT };
  Object.defineProperty(Y.Doc.prototype, "clientID", {
    configurable: true,
    set(this: Y.Doc) {
      Object.defineProperty(this, "clientID", { value: 1023, configurable: true, enumerable: true, writable: true });
    }
  });
  try {
    const snapshot = createNativeShareSnapshot(document, conversion);
    const sessions = [
      openNativeSession({ kind: "empty" }, { actor: "Editor", sanitize: String }),
      openNativeSession({ kind: "document", document, conversion }, { actor: "Editor", sanitize: String }),
      openNativeSession({ kind: "state", state: snapshot }, { actor: "Editor", sanitize: String }),
      openNativeSession({ kind: "stored-script", state: snapshot }, { actor: "Editor", sanitize: String })
    ];
    try {
      for (const session of sessions) assert.ok(session.ydoc.clientID >= 1024);
      const ids = Y.decodeStateVector(Y.encodeStateVectorFromUpdate(snapshot));
      assert.equal(ids.size, 1);
      assert.ok([...ids.keys()].every(id => id >= 1024), "the initial share must also be outside the reserved range");
    } finally { for (const session of sessions) session.close(); }
  } finally { Reflect.deleteProperty(Y.Doc.prototype, "clientID"); }
});

test("a later peer clash that draws a reserved ID redraws it before the next local write", () => {
  const old = relaySeed(), editor = open(old, 1102), peer = open(old, 1102);
  let client = editor.ydoc.clientID, assignments = 0;
  Object.defineProperty(editor.ydoc, "clientID", {
    configurable: true,
    get: () => client,
    set(next: number) { client = ++assignments === 1 ? 1 : next; }
  });
  try {
    written(peer.commands.typeText(anchor(peer, 0), "peer ", {}));
    receive(editor, peer.encodeState());
    const afterClash = assignments;
    assert.ok(afterClash >= 2);
    assert.ok(editor.ydoc.clientID >= 1024);
    const afterPeer = Y.encodeStateVector(editor.ydoc);
    written(editor.commands.typeText(anchor(editor, 0), "local ", {}));
    const local = Y.decodeUpdate(Y.encodeStateAsUpdate(editor.ydoc, afterPeer));
    assert.deepEqual([...new Set(local.structs.map(item => item.id.client))], [editor.ydoc.clientID]);
    assert.equal(assignments, afterClash);
  } finally { editor.close(); peer.close(); }
});

test("rejects a version with missing structs and a live state with pending deletions", () => {
  const old = relaySeed(), writer = open(old, 103), live = open(old, 104);
  try {
    const oldVector = Y.encodeStateVector(writer.ydoc);
    written(writer.commands.typeText(anchor(writer, 0), "z", {}));
    const missingBase = Y.encodeStateAsUpdate(writer.ydoc, oldVector);
    assert.throws(() => prepareNativeHistoryRestore(missingBase, historyMarker(old)), /complete current state/);

    const vector = Y.encodeStateVector(writer.ydoc);
    written(writer.commands.deleteText(anchor(writer, 0, 1)));
    receive(live, Y.encodeStateAsUpdate(writer.ydoc, vector));
    written(live.commands.typeText(anchor(live, 0), "y", {}));
    assert.throws(() => restoreUpdate(live.ydoc, historyMarker(old)), /complete current state/);
  } finally { writer.close(); live.close(); }
});

test("an unseen collaborator at ID 1024 wins the same field over the restore in both delivery orders", () => {
  const old = relaySeed(), head = open(old, 1025);
  const target = { kind: "beat", id: "A", field: "status" } as const;
  try {
    written(head.commands.setField(target, "shot"));
    const collaborator = open(head.encodeState(), 1024);
    try {
      const update = restore(old, head.ydoc);
      assert.deepEqual([...new Set(Y.decodeUpdate(update).structs.map(item => item.id.client))], [1]);
      const vector = Y.encodeStateVector(head.ydoc);
      written(collaborator.commands.setField(target, "ready"));
      const expected = collaborator.document();
      receive(head, update);
      assert.equal(head.document().rows[0]?.status, "todo");
      receive(head, Y.encodeStateAsUpdate(collaborator.ydoc, vector));
      receive(collaborator, update);
      assert.deepEqual(head.document(), expected);
      assert.deepEqual(collaborator.document(), expected);
    } finally { collaborator.close(); }
  } finally { head.close(); }
});

test("clearing existing Undo and Redo prevents stale writes after restoration and allows new undo", () => {
  const old = relaySeed(), stale = open(old, 103), cleared = open(old, 104);
  try {
    for (const editor of [stale, cleared]) {
      written(editor.commands.removeRows(["B"]));
      written(editor.commands.typeText(anchor(editor, 0), "z", {}));
      written(editor.commands.undo());
      assert.equal(editor.narrationHtml("B"), undefined);
      receive(editor, restore(old, editor.ydoc));
      assert.equal(editor.narrationHtml("B"), "x");
    }
    const revision = cleared.revision();
    assert.equal(cleared.clearUndoHistory(), true);
    assert.equal(cleared.revision(), revision);
    assert.equal(cleared.commands.undo().kind, "unchanged");
    assert.equal(cleared.commands.redo().kind, "unchanged");
    assert.equal(cleared.narrationHtml("B"), "x");
    assert.equal(cleared.narrationHtml("A"), "alpha");
    written(stale.commands.undo());
    assert.equal(stale.narrationHtml("B"), "xx");
    assert.equal(stale.document().rows.filter(row => row.id === "B").length, 1);
    written(cleared.commands.typeText(anchor(cleared, 1, 1, "B"), "y", {}));
    assert.equal(cleared.narrationHtml("B"), "xy");
    written(cleared.commands.undo());
    assert.equal(cleared.narrationHtml("B"), "x");
  } finally { stale.close(); cleared.close(); }
});

test("restore takes packaging back: later records go and earlier edits come back", () => {
  const packaging = { thumbnails: [{ id: "K1", imageRef: image("a"), name: "Old", note: "", layers: {} }], titles: [{ id: "T1", text: "Old" }], pairs: [] };
  const live = open(relaySeed({ packaging }));
  try {
    const old = live.encodeState();
    const added = written(live.commands.changePackaging({ kind: "addThumbnail", imageRef: image("b"), name: "Later" }));
    written(live.commands.changePackaging({ kind: "renameThumbnail", id: "K1", name: "New" }));
    written(live.commands.changePackaging({ kind: "layerMarks", id: "K1", person: "Ada", marks: [{ kind: "pen", color: "#e5383b", width: 0.01, points: [0.1, 0.1, 0.2, 0.2] }] }));
    assert.ok("created" in added);
    receive(live, restore(old, live.ydoc));
    assert.deepEqual(live.document().packaging, packaging);
    assert.equal(live.ydoc.getMap("packaging").has("thumb:" + added.created), false);
    assert.deepEqual(live.pictureReferences().required, [image("a").sha256]);
  } finally { live.close(); }
});

test("after restoring a version with no packaging, a new title is created, edited, undone and redone", () => {
  const live = open(relaySeed());
  try {
    const old = live.encodeState();
    written(live.commands.changePackaging({ kind: "addTitle", text: "Later" }));
    receive(live, restore(old, live.ydoc));
    assert.equal(live.document().packaging, undefined);
    const created = written(live.commands.changePackaging({ kind: "addTitle", text: "Fresh" }));
    assert.ok("created" in created);
    written(live.commands.changePackaging({ kind: "editTitle", id: created.created, text: "Fresher" }));
    assert.deepEqual(live.document().packaging?.titles, [{ id: created.created, text: "Fresher" }]);
    written(live.commands.undo());
    assert.deepEqual(live.document().packaging?.titles, [{ id: created.created, text: "Fresh" }]);
    written(live.commands.undo());
    assert.equal(live.document().packaging, undefined);
    written(live.commands.redo());
    assert.deepEqual(live.document().packaging?.titles, [{ id: created.created, text: "Fresh" }]);
    written(live.commands.redo());
    assert.deepEqual(live.document().packaging?.titles, [{ id: created.created, text: "Fresher" }]);
  } finally { live.close(); }
});
