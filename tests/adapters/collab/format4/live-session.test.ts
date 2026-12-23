import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { TestContext } from "node:test";
import * as Y from "yjs";
import { archivedBeats } from "../../../../src/core/document/archive.ts";
import { dom } from "../../../../src/test/_dom.mjs";
import { openFormat4LiveSession } from "../../../../src/adapters/collab/format4/live-session.ts";
import { upgradeNativeToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import { writerEditPlan } from "../../../../src/bootstrap/wiring/native-writer-edit.ts";
import { beatPos } from "../../../../src/core/flow/flow.ts";
import { setVisualForRange } from "../../../../src/core/flow/visual.ts";
import { createFlowLoadRuntime } from "../../../core/flow/load.ts";
import type { NativeTextTarget } from "../../../../src/adapters/collab/native/text-commands.ts";
import { seed, written } from "../native/restore-harness.ts";

after(() => { dom.window.close(); });

const options = { actor: "Ann", sanitize: (v: unknown) => String(v), noticeJournal: true as const };
const at = "2026-11-19T00:00:00.000Z";
const stamp = { by: "Ann", at };
const image = { sha256: "a".repeat(64), width: 10, height: 20, mime: "image/png" };

function live(t: TestContext, state = upgradeNativeToFormat4(seed())) {
  const session = openFormat4LiveSession({ kind: "state", state }, options);
  t.after(session.close);
  return session;
}

function anchor(session: ReturnType<typeof live>, from: number, to = from, beat = "A", cell: NativeTextTarget["cell"] = "narration") {
  const result = session.commands.anchorText({ beat, cell }, from, to);
  assert.equal(result.kind, "anchored");
  return result.range;
}

test("typing boundaries, selection, history, local updates and independent metadata", t => {
  const s = live(t), c = s.commands, updates: Uint8Array[] = [];
  s.subscribeLocalUpdates(bytes => updates.push(bytes));
  const before = anchor(s, 5);
  const step = c.typeText.withSelection(before, before, "x", {}, stamp);
  written(step.result);
  step.recordAfter(anchor(s, 6));
  written(c.typeText(anchor(s, 6), "y", {}, stamp));
  s.stopCapturing();
  written(c.typeText(anchor(s, 7), "z", {}));
  assert.equal(s.readRow("A")?.audioText, "alphaxyz");
  written(c.undo());
  assert.equal(s.narrationHtml("A"), "alphaxy");
  assert.equal(written(c.undo()).selection?.head.offset, 5);
  assert.equal(s.narrationHtml("A"), "alpha");
  written(c.redo());
  assert.ok(s.pendingEdits?.hasPending());
  assert.ok(updates.length >= 6);
  written(c.replaceTitle(anchor(s, 0, 6, "", "title"), "Draft"));
  written(c.setMeta({ field: "targetSeconds", value: 90 }));
  written(c.setMeta({ field: "wordsPerMinute", value: 175 }));
  for (const [field, value] of [["status", "ready"], ["paragraphStart", true], ["lengthSeconds", 3]] as const) {
    written(c.setField({ kind: "beat", id: "B", field }, value));
  }
  const target = { kind: "editor-beat", id: "B", field: "beatArchived" } as const;
  written(c.setField(target, true));
  assert.equal(archivedBeats(s.document())[0]?.id, "B");
  written(c.clearField(target));
  const copy = live(t, s.encodeState()).document();
  assert.equal(copy.title, "Draft");
  assert.equal(copy.targetSeconds, 90);
  assert.equal(copy.wordsPerMinute, 175);
  assert.equal(copy.rows[1]?.status, "ready");
  assert.equal(copy.rows[1]?.paragraphStart, true);
  assert.equal(copy.rows[1]?.lengthSeconds, 3);
  assert.equal(copy.rows[0]?.updatedBy, "Ann");
  assert.ok(Object.isFrozen(copy.rows));
});

test("collapsed end carets and presence keep the left association in both cells", t => {
  const session = live(t);
  written(session.commands.typeText(anchor(session, 0, 0, "A", "visual"), "Desk", {}));
  for (const [cell, side, length] of [["narration", "audioText", 5], ["visual", "visualText", 4]] as const) {
    const caret = anchor(session, length, length, "A", cell);
    assert.equal(caret.from.assoc, -1);
    assert.equal(session.presencePoint("A", side, length, 0)?.assoc, -1);
    assert.equal(session.presencePoint("A", side, length - 1, 0)?.assoc, 0);
    assert.equal(session.resolveTextSelection(caret)?.head.offset, length);
  }
});

test("anchoring in a beat that lost its narration gives it one, outside Undo and once", t => {
  const s = live(t), peer = live(t, s.encodeState());
  written(peer.commands.typeText(anchor(peer, 0, 0, "B", "visual"), "Desk", {}));
  written(s.commands.joinRow("B", "A", " "));
  Y.applyUpdate(s.ydoc, peer.encodeState());
  assert.equal(s.narrationHtml("B"), "");
  const broken = s.encodeState(), entry = s.latestUndoEntry(), updates: Uint8Array[] = [];
  s.subscribeLocalUpdates(bytes => updates.push(bytes));
  const full = openFormat4LiveSession({ kind: "state", state: broken }, { ...options, sizeLimit: broken.length });
  t.after(full.close);
  assert.deepEqual(full.commands.anchorText({ beat: "B", cell: "narration" }, 0), { kind: "refused", reason: "missing" });
  assert.deepEqual(full.encodeState(), broken);
  anchor(s, 0, 0, "B");
  anchor(s, 0, 0, "B");
  assert.equal(updates.length, 1);
  assert.equal(s.latestUndoEntry(), entry);
  assert.deepEqual(s.document(), live(t, broken).document());
  written(s.commands.typeText(anchor(s, 0, 0, "B"), "again", {}));
  written(s.commands.undo());
  assert.equal(s.narrationHtml("B"), "");
  written(s.commands.removeRows(["B"]));
  const removed = s.encodeState();
  assert.deepEqual(s.commands.anchorText({ beat: "B", cell: "narration" }, 0), { kind: "refused", reason: "missing" });
  assert.deepEqual(s.encodeState(), removed);
});

test("typing a new word starts a fresh Format 4 undo group", t => {
  const session = live(t);
  written(session.commands.typeText(anchor(session, 5), " one ", {}));
  written(session.commands.typeText(anchor(session, 10), "two", {}));
  written(session.commands.undo());
  assert.equal(session.narrationHtml("A"), "alpha one ");
  written(session.commands.undo());
  assert.equal(session.narrationHtml("A"), "alpha");
});

const NOTED = [{ cat: "prop", name: "Lamp" }, { cat: "prop", name: "Rope" }] as const;

function noting(t: TestContext) {
  const session = live(t, upgradeNativeToFormat4(seed({ productionTags: NOTED.map(({ cat, name }, i) => ({ id: "t_" + i, cat, name, notes: "old" })) })));
  const write = (field: "notes" | "path", at: number, tag: 0 | 1, ...texts: string[]) => {
    for (const text of texts) written(session.commands.typeTagField({ kind: "updateTags", tags: [NOTED[tag]], fields: { [field]: text } }, at));
  };
  const steps = () => {
    const seen: string[] = [];
    while (session.commands.undo().kind === "written") {
      seen.push(session.document().productionTags.map(tag => tag?.notes + "/" + (tag?.path ?? "")).join(" "));
    }
    return seen;
  };
  return { session, write, steps };
}

test("a typed tag note is one Undo step a word, and deleting is a step of its own", t => {
  const { write, steps } = noting(t);
  write("notes", 0, 0, "old ", "old r", "old re", "old red");
  write("notes", 500, 0, "old re", "old r", "old ");
  write("notes", 900, 0, "old b", "old bl");
  assert.deepEqual(steps(), ["old / old/", "old red/ old/", "old / old/", "old/ old/"]);
});

test("a tag note typed after a pause, on another item or in another field starts a new Undo step", t => {
  const { write, steps } = noting(t);
  write("notes", 0, 0, "olde", "older");
  write("notes", 1000, 0, "olders");
  write("notes", 1001, 1, "olde");
  write("path", 1002, 1, "a", "ab");
  assert.deepEqual(steps(), ["olders/ olde/", "olders/ old/", "older/ old/", "old/ old/"]);
});

test("any other edit between two letters of a tag note is a step of its own", t => {
  const { session, write, steps } = noting(t);
  write("notes", 0, 0, "olde");
  written(session.commands.typeText(anchor(session, 5), "!", {}));
  write("notes", 1, 0, "older");
  written(session.commands.changeRegistry({ kind: "updateTags", tags: [NOTED[1]], fields: { notes: "new" } }));
  write("notes", 2, 0, "olders");
  assert.deepEqual(steps(), ["older/ new/", "older/ old/", "olde/ old/", "olde/ old/", "old/ old/"]);
});

for (const operation of ["split", "prefix"]) test("beat-end caret stays with the final letter across peer " + operation, t => {
  const s = live(t), peer = live(t, s.encodeState());
  const caret = anchor(s, 5);
  assert.equal(caret.from.assoc, -1);
  assert.equal(s.narrationOffset("A", caret), 5);
  if (operation === "split") {
    written(peer.commands.splitRow(anchor(peer, 5)));
  } else {
    const before = { rows: peer.document().rows, comments: [] };
    const range = { anchor: beatPos("A", 0), head: beatPos("A", 2) };
    let i = 0;
    const ports = { ...createFlowLoadRuntime().ports, operations: { id: "Wide", by: "Ann" }, newId: () => "Wide" + ++i };
    const result = setVisualForRange(before, range, "Wide", ports);
    assert.ok(result && "rows" in result);
    const plan = writerEditPlan(before, result, range, ports);
    assert.ok(plan);
    assert.equal(peer.commands.writerEdit(plan, stamp).kind, "written");
    assert.equal(peer.document().rows[0]?.audioText, "al");
    assert.equal(peer.document().rows[0]?.visualText, "Wide");
  }
  Y.applyUpdate(s.ydoc, peer.encodeState());
  assert.deepEqual(s.resolveTextSelection(caret)?.head, {
    target: { beat: "A", cell: "narration" }, offset: operation === "split" ? 5 : 3
  });
  written(s.commands.typeText(caret, "!", {}));
  assert.equal(s.narrationHtml("A"), operation === "split" ? "alpha!" : "pha!");
});

test("people, tags, shots, props, moves, removal, restoration and packaging persist", t => {
  const s = live(t), { changeRegistry: edit, changePackaging: pack } = s.commands;
  function created(result: ReturnType<typeof edit> | ReturnType<typeof pack>) {
    assert(result.kind === "written" && "created" in result);
    return result.created;
  }
  const owner = created(edit({ kind: "create", collection: "people", fields: { name: "Ann" } }));
  const tag = created(edit({ kind: "create", collection: "tags", fields: { name: "Cup", cat: "prop", owner } }));
  const shot = created(edit({ kind: "create", collection: "shots", fields: { name: "Wide" } }));
  written(edit({ kind: "set", collection: "shots", ids: [shot], fields: { notes: "Use tripod", owner } }));
  written(edit({ kind: "addProp", id: shot, prop: "Cup" }));
  written(edit({ kind: "addProp", id: shot, prop: "Desk" }));
  const desk = s.document().brollShots[0]?.props?.[1]?.id;
  assert.ok(desk);
  written(edit({ kind: "moveProp", id: shot, prop: desk, before: tag }));
  written(edit({ kind: "removeProp", id: shot, prop: desk }));
  written(edit({ kind: "remove", collection: "people", ids: [owner] }));
  written(edit({ kind: "restore", collection: "people", ids: [owner] }));
  const title = created(pack({ kind: "addTitle", text: "Opening" }));
  const thumb = created(pack({ kind: "addThumbnail", imageRef: image, name: "Cover" }));
  created(pack({ kind: "addPair", title, thumb }));
  written(pack({ kind: "thumbnailNote", id: thumb, note: "bright" }));
  const doc = live(t, s.encodeState()).document();
  assert.equal(doc.people[0]?.name, "Ann");
  assert.equal(doc.productionTags[0]?.id, tag);
  assert.equal(doc.brollShots[0]?.notes, "Use tripod");
  assert.deepEqual(doc.brollShots[0]?.props, [{ id: tag, name: "Cup" }]);
  assert.equal(doc.packaging?.pairs[0]?.title, title);
  assert.equal(doc.packaging?.thumbnails[0]?.note, "bright");
  assert.deepEqual(s.pictureReferences().required, [image.sha256]);
});

test("anchored threads follow a split, support replies, assignment and resolution", t => {
  const s = live(t), c = s.commands;
  const base = { author: "Ann", body: "check", createdAt: at };
  const comment = written(c.createComment({ ...base, field: "audioText", rowId: "A", anchorId: "mark",
    quotedText: "pha", range: anchor(s, 2, 5) })).created;
  const reply = written(c.createReply(comment, base)).created;
  written(c.setCommentBody({ comment, reply }, "new"));
  written(c.setCommentAssignee(comment, "Bob"));
  written(c.resolveComment({ comment }, stamp));
  assert.equal(s.document().comments[0]?.resolved, true);
  written(c.reopenComment({ comment }));
  const { created } = written(c.splitRow(anchor(s, 2)));
  const thread = live(t, s.encodeState()).document().comments[0];
  assert.equal(thread?.rowId, created);
  assert.equal(thread?.assignee, "Bob");
  assert.equal(thread?.replies?.[0]?.body, "new");
  written(c.removeComment({ comment, reply }));
  written(c.removeComment({ comment }));
  assert.deepEqual(s.document().comments, []);
  assert.ok(s.document().rows.every(row => !row.audioText?.includes("cmt-anchor")));
  written(c.undo());
  assert.equal(s.document().comments[0]?.id, comment);
  assert.ok(s.document().rows.some(row => row.audioText?.includes("cmt-anchor")));
});

test("gallery edits, Visual B-roll gap and concurrent close survive reopen", t => {
  const s = live(t), c = s.commands;
  const target = { kind: "gallery", id: "A" } as const;
  written(c.setField(target, { imageRef: image, imageName: "Cup" }));
  written(c.setField(target, { imageRef: image, imageName: "Wide" }));
  assert.equal(s.document().rows[0]?.imageName, "Wide");
  written(c.setField(target, { imageRef: null }));
  written(c.undo());
  written(c.typeText(anchor(s, 0, 0, "A", "visual"), "B-roll:Desk", {}));
  const peer = live(t, s.encodeState());
  written(c.closeBroll("A"));
  written(peer.commands.closeBroll("A"));
  Y.applyUpdate(s.ydoc, peer.encodeState());
  const delta = s.ydoc.getMap<Y.Text>("visuals").get("A")?.toDelta();
  assert.match(JSON.stringify(delta), /brollGap/);
  assert.match(JSON.stringify(delta), /brollMarker/);
  const doc = live(t, s.encodeState()).document();
  assert.equal(doc.rows[0]?.imageName, "Wide");
  assert.equal(doc.brollShots.length, 1);
  assert.match(doc.rows[0]?.visualText ?? "", /<\/span> Desk$/);
});

for (const text of ["B-roll: drone", "B-roll:drone", "B-roll:"]) test(`a line closed again after Undo keeps one label on Redo: ${text}`, t => {
  const s = live(t);
  written(s.commands.typeText(anchor(s, 0, 0, "A", "visual"), text, {}));
  written(s.commands.closeBroll("A"));
  const closed = s.readRow("A")?.visualText ?? "";
  written(s.commands.undo());
  const peer = live(t, s.encodeState());
  written(peer.commands.closeBroll("A"));
  Y.applyUpdate(s.ydoc, peer.encodeState());
  written(s.commands.redo());
  Y.applyUpdate(peer.ydoc, s.encodeState());
  for (const copy of [s, peer, live(t, s.encodeState())]) {
    const html = copy.readRow("A")?.visualText ?? "";
    assert.equal(html.split("B-roll:").length, 2);
    assert.equal(html.replace(/<[^>]+>/g, ""), closed.replace(/<[^>]+>/g, ""));
  }
});

for (const action of ["undo", "redo"] as const) test("a peer edit gives an explicit skipped " + action, t => {
  const s = live(t), c = s.commands;
  written(c.typeText(anchor(s, 0, 0, "B", "visual"), "Desk", {}));
  written(c.joinRow("B", "A", " "));
  if (action === "redo") written(c.undo());
  const peer = live(t, s.encodeState());
  written(peer.commands.typeText(anchor(peer, 1, 1, action === "undo" ? "A" : "B", "visual"), "X", {}));
  Y.applyUpdate(s.ydoc, peer.encodeState());
  const before = s.encodeState();
  assert.deepEqual(c[action](), { kind: "skipped", reason: "peer-modified" });
  assert.deepEqual(s.encodeState(), before);
});

test("structural commands keep scene order and content through removal, Undo and reopen", t => {
  const s = live(t), c = s.commands;
  const inserted = written(c.insertAdjacentBeat("A", "below", stamp, false, "middle")).created;
  assert.equal(s.document().rows[1]?.audioText, "middle");
  written(c.moveBlocks([{ kind: "beat", id: inserted }], { kind: "beat", id: "A" }));
  assert.equal(s.document().rows[0]?.id, inserted);
  written(c.removeRows([inserted]));
  assert.equal(s.readRow(inserted), null);
  written(c.undo());
  assert.equal(s.narrationHtml(inserted), "middle");
  const tail = written(c.deleteAndSplit(anchor(s, 1, 3))).created;
  assert.equal(s.narrationHtml("A"), "a");
  assert.equal(s.narrationHtml(tail), "ha");
  written(c.typeText(anchor(s, 0, 0, "A", "visual"), "left right", {}));
  const visual = written(c.splitVisual("A", "left right", 4, 5, stamp)).created;
  assert.equal(s.readRow("A")?.visualText, "left");
  assert.equal(s.readRow(visual)?.visualText, "right");
  written(c.createHeading(anchor(s, 0), "Scene", "Intro"));
  written(c.renameHeading(anchor(s, 0, 5, "Scene", "name"), "Start"));
  written(c.removeHeading("Scene"));
  written(c.restoreHeading("Scene"));
  const copy = live(t, s.encodeState());
  assert.deepEqual(copy.document(), s.document());
  assert.deepEqual(copy.document().sections, [{ id: "Scene", name: "Start", firstSceneId: "A" }]);
});

test("Undo of tagRanges keeps the Production entry and a peer's note", t => {
  const s = live(t, upgradeNativeToFormat4(seed({ rows: [{ id: "A", audioText: "Cup" }] })));
  const receipt = s.captureTagRanges([{ row: "A", cell: "narration", from: 0, to: 3 }], () => true);
  assert.ok(receipt);
  written(s.commands.tagRanges(receipt, "prop", "Cup", stamp));
  const peer = live(t, s.encodeState()), id = peer.document().productionTags[0]?.id;
  assert.ok(id);
  written(peer.commands.changeRegistry({ kind: "set", collection: "tags", ids: [id], fields: { notes: "Blue" } }));
  Y.applyUpdate(s.ydoc, peer.encodeState());
  written(s.commands.undo());
  assert.equal(s.narrationHtml("A"), "Cup");
  const entry = s.document().productionTags[0];
  assert.equal(entry?.id, id);
  assert.equal(entry?.name, "Cup");
  assert.equal(entry?.notes, "Blue");
});

test("splitVisual uses shown offsets after concurrent B-roll closes", t => {
  const s = live(t);
  written(s.commands.typeText(anchor(s, 0, 0, "A", "visual"), "B-roll:Desk\nleft right", {}));
  const peer = live(t, s.encodeState());
  written(s.commands.closeBroll("A"));
  written(peer.commands.closeBroll("A"));
  Y.applyUpdate(s.ydoc, peer.encodeState());
  const expected = s.readRow("A")?.visualText;
  assert.ok(expected);
  const space = "\uFFFC Desk\nleft".length;
  assert.equal(s.commands.splitVisual("A", expected, space, space + 7).kind, "refused");
  const { created } = written(s.commands.splitVisual("A", expected, space, space + 1));
  assert.match(s.readRow("A")?.visualText ?? "", /Desk<br>left$/);
  assert.equal(s.readRow(created)?.visualText, "right");
});

test("finalizing a whole heading removes A and lands on B without a paragraph break", t => {
  const s = live(t, upgradeNativeToFormat4(seed({ rows: [
    { id: "A", audioText: "# Intro" }, { id: "B", audioText: "body", paragraphStart: true }
  ] })));
  const result = written(s.commands.finalizeHeading("A", 7, true));
  assert.equal(result.beat, "B");
  assert.equal(result.offset, 0);
  assert.deepEqual(s.document().rows.map(row => row.id), ["B"]);
  assert.ok(!s.document().rows[0]?.paragraphStart);
  assert.deepEqual(s.document().sections, [{ id: result.heading, name: "Intro", firstSceneId: "B" }]);
});

test("finalizing the first beat of One keeps a blank for One and lands in Two", t => {
  const s = live(t, upgradeNativeToFormat4(seed({ rows: [{ id: "A", audioText: "# Two" }],
    sections: [{ id: "H", name: "One", firstSceneId: "A" }] })));
  const result = written(s.commands.finalizeHeading("A", 5, true));
  const { rows, sections } = s.document();
  assert.deepEqual(rows.map(row => row.audioText), ["", ""]);
  assert.deepEqual(sections, [{ id: "H", name: "One", firstSceneId: rows[0]?.id },
    { id: result.heading, name: "Two", firstSceneId: result.beat }]);
  assert.equal(rows[1]?.id, result.beat);
});

test("moving a heading with Opening refuses a taken id and undoes both changes together", t => {
  const s = live(t), c = s.commands, drop = { kind: "beat", id: "A" } as const;
  written(c.createHeading(anchor(s, 0, 0, "B"), "H", "Two"));
  const bytes = s.encodeState(), before = s.document();
  assert.equal(c.moveHeading("H", drop, "H").kind, "refused");
  assert.deepEqual(s.encodeState(), bytes);
  written(c.moveHeading("H", drop, "Open"));
  assert.deepEqual(s.document().sections, [
    { id: "H", name: "Two", firstSceneId: "B" }, { id: "Open", name: "Opening", firstSceneId: "A" }
  ]);
  assert.deepEqual(s.document().rows.map(row => row.id), ["B", "C", "A"]);
  written(c.undo());
  assert.deepEqual(s.document(), before);
});

test("Undo keeps the editor stamp even when the peer already erased the edit", t => {
  const s = live(t), c = s.commands;
  written(c.typeText(anchor(s, 5), "!", {}, stamp));
  written(c.undo());
  assert.equal(s.document().rows[0]?.updatedBy, "Ann");
  written(c.typeText(anchor(s, 5), "!", {}, { ...stamp, by: "Bob" }));
  const peer = live(t, s.encodeState());
  written(peer.commands.typeText(anchor(peer, 5, 6), "", {}));
  Y.applyUpdate(s.ydoc, peer.encodeState());
  assert.deepEqual(c.undo(), { kind: "unchanged", spent: true });
  assert.equal(s.document().rows[0]?.updatedBy, "Bob");
});
