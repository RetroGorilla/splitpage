import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { TestContext } from "node:test";
import * as Y from "yjs";
import { refsIn } from "../../../../shared/blob-policy.ts";
import { dom } from "../../../../src/test/_dom.mjs";
import { archivedBeats } from "../../../../src/core/document/archive.ts";
import type { DocumentShape } from "../../../../src/core/document/validated.ts";
import { namedTagId } from "../../../../src/core/text/runs.ts";
import { projectNativeRegistries } from "../../../../src/adapters/collab/native/registry-projection.ts";
import type { NativeTextTarget } from "../../../../src/adapters/collab/native/text-commands.ts";
import { format4ToDocument, projectBeat, upgradeNativeToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import { liveReader } from "../../../../src/adapters/collab/format4/live-reader.ts";
import { openFormat4LiveSession } from "../../../../src/adapters/collab/format4/live-session.ts";
import { commentAnchor, readBlocks } from "../../../../src/adapters/collab/format4/reader.ts";
import { declareFormat4Roots } from "../../../../src/adapters/collab/format4/roots.ts";
import { attachFormat4Session, createFormat4Session } from "../../../../src/adapters/collab/format4/session.ts";
import type { Format4Session } from "../../../../src/adapters/collab/format4/session.ts";
import { seed, written } from "../native/restore-harness.ts";

after(() => { dom.window.close(); });

const options = { actor: "Ann", sanitize: (v: unknown) => String(v), noticeJournal: true as const };
const at = "2026-12-17T00:00:00.000Z";
const stamp = { by: "Ann", at };
const image = { sha256: "a".repeat(64), width: 10, height: 20, mime: "image/png" };
const other = { sha256: "b".repeat(64), width: 30, height: 40, mime: "image/png" };
const cover = { sha256: "c".repeat(64), width: 50, height: 60, mime: "image/png" };
const pasted = "d".repeat(64);
const TAG = "t:prop:lamp";
const RECORDS = ["sections", "comments", "people", "productionTags", "brollShots", "packaging", "archivedBeats"] as const;

type Live = ReturnType<typeof openFormat4LiveSession>;
type Reader = ReturnType<typeof liveReader>["reader"];
interface Harness {
  readonly session: Live;
  readonly s: Format4Session;
  readonly reader: Reader;
}

function ids(count: number): string[] {
  return Array.from({ length: count }, (_, i) => "R" + i);
}

function longScript(fields: Record<string, unknown> = {}) {
  return upgradeNativeToFormat4(seed({
    rows: ids(72).map(id => ({ id, audioText: "beat " + id, visualText: "shot " + id })),
    sections: [{ id: "H1", name: "Intro", firstSceneId: "R0" }, { id: "H2", name: "Middle", firstSceneId: "R40" }],
    ...fields
  }));
}

function open(t: TestContext, state: Uint8Array, actor = "Ann"): Harness {
  const session = openFormat4LiveSession({ kind: "state", state }, { ...options, actor });
  t.after(session.close);
  const s = attachFormat4Session(session.ydoc, declareFormat4Roots(session.ydoc));
  const { reader } = liveReader(s, () => false);
  reader.document();
  reader.refreshNotice();
  return { session, s, reader };
}

function range(h: Harness, beat: string, from: number, to = from, cell: NativeTextTarget["cell"] = "narration") {
  const result = h.session.commands.anchorText({ beat, cell }, from, to);
  assert.equal(result.kind, "anchored", JSON.stringify(result));
  return result.range;
}

function type(h: Harness, beat: string, offset: number, text: string, cell: NativeTextTarget["cell"] = "narration", by?: typeof stamp) {
  written(h.session.commands.typeText(range(h, beat, offset, offset, cell), text, {}, by));
}

function truthRow(s: Format4Session, block: Extract<ReturnType<typeof readBlocks>[number], { kind: "beat" }>) {
  const { id: rowId, audioText, visualText, ...fields } = projectBeat(s, block);
  return { id: rowId, members: [block.id], narration: block.audioRuns, visual: block.visualRuns,
    audioText: audioText ?? "", visualText: visualText ?? "", fields };
}

function truthRows(s: Format4Session) {
  return readBlocks(s, false).flatMap(block => block.kind === "beat" ? [truthRow(s, block)] : []);
}

function truthOutline(s: Format4Session) {
  return readBlocks(s, false).map(block => block.kind === "heading" ? { kind: "heading", id: block.id, name: block.name } : { kind: "row", id: block.id });
}

function truth(s: Format4Session) {
  const document = format4ToDocument(s);
  const projected = projectNativeRegistries(document, s.roots, () => truthRows(s));
  return { document, ...projected };
}

function truthAnchor(s: Format4Session, id: string) {
  const found = commentAnchor(s, id);
  return found && { rowId: found.id, field: found.field === "visual" ? "visualText" : "audioText" };
}

function sorted(values: readonly string[]) {
  return [...values].sort();
}

function tagNames(doc: DocumentShape) {
  return doc.productionTags.map(tag => tag?.name);
}

function sectionsOf(doc: DocumentShape) {
  return doc.sections as readonly { id: string; name: string; firstSceneId: string }[] | undefined;
}

function check(h: Harness, label = "parity"): DocumentShape {
  const { s, reader } = h, want = truth(s), doc = reader.document();
  assert.deepEqual(doc, want.document, label + ": document");
  assert.ok(Object.isFrozen(doc) && Object.isFrozen(doc.rows) && doc.rows.every(row => Object.isFrozen(row)), label + ": frozen");
  assert.equal(reader.document(), doc, label + ": an unchanged read is cached");
  const rows = truthRows(s);
  assert.deepEqual(reader.rows(), rows, label + ": rows");
  assert.deepEqual(reader.outline(), truthOutline(s), label + ": outline");
  for (const row of rows) assert.deepEqual(reader.row(row.id), row, label + ": row " + row.id);
  for (const row of archivedBeats(doc)) assert.equal(reader.row(row.id), null, label + ": archived row " + row.id);
  for (const tag of doc.productionTags) if (tag?.id) assert.deepEqual(reader.tagGroup(tag.id), want.groups.get(tag.id), label + ": group " + tag.id);
  assert.deepEqual(reader.shotAlternatives(), want.shotAlternatives, label + ": shot alternatives");
  for (const comment of doc.comments) {
    const id = comment.anchorId || comment.id;
    assert.deepEqual(reader.commentAnchor(id), truthAnchor(s, id), label + ": anchor " + id);
  }
  assert.deepEqual(sorted(reader.pictureReferences().required), sorted(refsIn(want.document)), label + ": pictures");
  const fresh = createFormat4Session(Y.encodeStateAsUpdate(s.doc));
  try {
    assert.deepEqual(doc, liveReader(fresh, () => false).reader.document(), label + ": fresh reader");
  } finally { fresh.doc.destroy(); }
  return doc;
}

function sameRecords(before: DocumentShape, after: DocumentShape, label: string, except: readonly string[] = []) {
  for (const key of RECORDS) {
    if (except.includes(key)) continue;
    assert.equal(after[key], before[key], label + ": " + key + " is reused");
  }
}

function onlyRowsChanged(before: DocumentShape, after: DocumentShape, changed: readonly string[], label: string) {
  assert.deepEqual(after.rows.map(row => row.id), before.rows.map(row => row.id), label + ": same order");
  after.rows.forEach((row, i) => {
    if (changed.includes(row.id)) assert.notEqual(row, before.rows[i], label + ": " + row.id + " is rebuilt");
    else assert.equal(row, before.rows[i], label + ": " + row.id + " is reused");
  });
}

function notice(h: Harness) {
  const result = h.reader.refreshNotice();
  return { beats: sorted(result.beats), layout: result.layout };
}

function decorated(t: TestContext) {
  const h = open(t, longScript());
  const { changeRegistry, changePackaging } = h.session.commands;
  written(changeRegistry({ kind: "create", collection: "people", fields: { name: "Ann" } }));
  written(changePackaging({ kind: "addTitle", text: "Opening" }));
  written(h.session.commands.createComment({ author: "Ann", body: "check", createdAt: at, field: "audioText", rowId: "R20",
    anchorId: "mark", quotedText: "beat", range: range(h, "R20", 0, 4) }));
  check(h, "decorated");
  h.reader.refreshNotice();
  return h;
}

function peerOf(t: TestContext, h: Harness, actor = "Bob") {
  return open(t, h.session.encodeState(), actor);
}

function receive(h: Harness, from: Harness) {
  Y.applyUpdate(h.session.ydoc, Y.encodeStateAsUpdate(from.session.ydoc, Y.encodeStateVector(h.session.ydoc)));
}

test("typing one narration beat of a 72-beat, two-strand script rebuilds that beat alone and reuses every record list", t => {
  const h = decorated(t);
  assert.equal(h.s.roots.narration.size, 2, "setup: the script spans two narration strands");
  for (const [beat, offset] of [["R65", 2], ["R3", 0], ["R59", 8], ["R60", 0]] as const) {
    const before = h.reader.document(), kept = h.reader.row("R1");
    type(h, beat, offset, "x");
    const now = check(h, beat);
    assert.deepEqual(notice(h), { beats: [beat], layout: false }, beat + ": notice");
    onlyRowsChanged(before, now, [beat], beat);
    sameRecords(before, now, beat);
    assert.equal(h.reader.row("R1"), kept, beat + ": an untouched read row is reused");
    assert.equal(now.title, before.title);
  }
  assert.equal(h.reader.document().rows.find(row => row.id === "R65")?.audioText, "bexat R65");
});

test("typing in the Visual, formatting and stamping one beat rebuild only that beat", t => {
  const h = decorated(t), c = h.session.commands;
  const steps: [string, () => void][] = [
    ["R10", () => { type(h, "R10", 4, " wide", "visual"); }],
    ["R11", () => { written(c.formatText(range(h, "R11", 0, 4), { kind: "plain", mark: "b", on: true })); }],
    ["R12", () => { type(h, "R12", 0, "Now ", "narration", stamp); }],
    ["R13", () => { written(c.setField({ kind: "beat", id: "R13", field: "status" }, "ready")); }],
    ["R14", () => { written(c.setField({ kind: "beat", id: "R14", field: "lengthSeconds" }, 3)); }],
    ["R15", () => { written(c.setField({ kind: "beat", id: "R15", field: "paragraphStart" }, true)); }],
    ["R12", () => { h.s.doc.transact(() => { h.s.roots.edited.set("R12", JSON.stringify({ updatedAt: at, updatedBy: "Cy" })); }); }]
  ];
  for (const [beat, edit] of steps) {
    const before = h.reader.document();
    edit();
    const now = check(h, beat);
    assert.deepEqual(notice(h), { beats: [beat], layout: false }, beat + ": notice");
    onlyRowsChanged(before, now, [beat], beat);
    sameRecords(before, now, beat);
  }
  const rows = new Map(h.reader.document().rows.map(row => [row.id, row]));
  assert.equal(rows.get("R10")?.visualText, "shot wide R10");
  assert.match(rows.get("R11")?.audioText ?? "", /^<(b|strong)>beat<\/\1>/);
  assert.deepEqual([rows.get("R12")?.updatedBy, rows.get("R13")?.status, rows.get("R14")?.lengthSeconds, rows.get("R15")?.paragraphStart],
    ["Cy", "ready", 3, true]);
});

test("document fields change without rebuilding a beat", t => {
  const h = decorated(t), c = h.session.commands;
  const before = h.reader.document();
  written(c.setMeta({ field: "targetSeconds", value: 90 }));
  written(c.replaceTitle(range(h, "", 0, before.title.length, "title"), "Draft"));
  const now = check(h, "meta");
  onlyRowsChanged(before, now, [], "meta");
  sameRecords(before, now, "meta");
  assert.deepEqual([now.title, now.targetSeconds], ["Draft", 90]);
  assert.deepEqual(notice(h), { beats: [], layout: false });
});

test("production tags and sound cues added, edited and removed derive the same missing tags as a whole read", t => {
  const h = decorated(t), c = h.session.commands;
  const tagged = (beat: string, on: boolean) => {
    written(c.formatText(range(h, beat, 0, 4), { kind: "tag", id: TAG, on }));
  };
  let before = h.reader.document();
  tagged("R5", true);
  let now = check(h, "tag R5");
  assert.deepEqual(tagNames(now), ["lamp"]);
  assert.notEqual(now.productionTags, before.productionTags);
  onlyRowsChanged(before, now, ["R5"], "tag R5");
  tagged("R66", true);
  check(h, "tag R66");
  before = h.reader.document();
  type(h, "R30", 0, "plain ");
  now = check(h, "untagged typing");
  sameRecords(before, now, "untagged typing");
  tagged("R5", false);
  assert.deepEqual(tagNames(check(h, "untag R5")), ["lamp"], "R66 still names the tag");
  tagged("R66", false);
  assert.deepEqual(check(h, "untag R66").productionTags, []);
  const mug = written(c.changeRegistry({ kind: "create", collection: "tags", fields: { name: "Mug", cat: "prop" } }));
  assert.ok("created" in mug);
  written(c.formatText(range(h, "R6", 0, 4), { kind: "tag", id: namedTagId("prop", "Mug"), on: true }));
  const registered = check(h, "registered");
  assert.deepEqual(registered.productionTags.map(tag => [tag?.id, tag?.name]), [[mug.created, "Mug"]], "a registered tag is not derived again");
  written(c.changeRegistry({ kind: "remove", collection: "tags", ids: [mug.created] }));
  const derived = check(h, "unregistered");
  assert.deepEqual(tagNames(derived), ["Mug"], "the tagged text derives the removed entry again");
  written(c.changeRegistry({ kind: "restore", collection: "tags", ids: [mug.created] }));
  check(h, "registered again");
  type(h, "R7", 0, "SFX:");
  before = h.reader.document();
  written(c.formatCue("R7", 4));
  const cued = check(h, "cue");
  assert.notEqual(cued.rows.find(row => row.id === "R7")?.audioText, before.rows.find(row => row.id === "R7")?.audioText);
  onlyRowsChanged(before, cued, ["R7"], "cue");
  type(h, "R7", 4, " boom");
  check(h, "typing in a cue");
  const receipt = h.session.captureTagRanges([{ row: "R8", cell: "narration", from: 0, to: 4 }], () => true);
  assert.ok(receipt);
  written(c.tagRanges(receipt, "prop", "Cup", stamp));
  assert.ok(tagNames(check(h, "tag ranges")).includes("Cup"));
  written(c.undo());
  check(h, "undo tag ranges");
});

test("B-roll embeds and shot claim edits keep parity, including beats with two embeds", t => {
  const h = decorated(t), c = h.session.commands;
  type(h, "R8", 0, "B-roll:Desk\n", "visual");
  written(c.closeBroll("R8"));
  const one = check(h, "one embed");
  assert.equal(one.brollShots.length, 1);
  type(h, "R8", h.reader.visualItems("R8").reduce((n, item) => n + (typeof item.insert === "string" ? item.insert.length : 1), 0), "\nB-roll:Wide", "visual");
  written(c.closeBroll("R8"));
  const two = check(h, "two embeds");
  assert.equal(two.brollShots.length, 2);
  let before = h.reader.document();
  type(h, "R9", 0, "x");
  sameRecords(before, check(h, "typing elsewhere"), "typing elsewhere");
  const shot = two.brollShots[0]?.id;
  assert.ok(shot);
  h.reader.refreshNotice();
  before = h.reader.document();
  written(c.changeRegistry({ kind: "set", collection: "shots", ids: [shot], fields: { notes: "tripod" } }));
  const noted = check(h, "shot notes");
  assert.deepEqual(notice(h), { beats: [], layout: false }, "a note is no claim and rebuilds no beat");
  onlyRowsChanged(before, noted, [], "shot notes");
  written(c.changeRegistry({ kind: "remove", collection: "shots", ids: [shot] }));
  check(h, "removed shot");
  assert.ok(notice(h).beats.includes("R8"), "a claim change rebuilds the beat with two embeds");
  written(c.changeRegistry({ kind: "restore", collection: "shots", ids: [shot] }));
  check(h, "restored shot");
  assert.ok(notice(h).beats.includes("R8"));
  written(c.undo());
  check(h, "undo restore");
});

test("concurrent closes of one B-roll line fold to one claim on both copies", t => {
  const h = decorated(t), c = h.session.commands;
  type(h, "R44", 0, "B-roll:Desk\n", "visual");
  const peer = peerOf(t, h);
  written(c.closeBroll("R44"));
  written(peer.session.commands.closeBroll("R44"));
  receive(h, peer);
  receive(peer, h);
  check(h, "mine");
  check(peer, "peer");
  assert.deepEqual(h.reader.document(), peer.reader.document());
  const shot = h.reader.document().brollShots[0]?.id;
  assert.ok(shot);
  written(c.changeRegistry({ kind: "remove", collection: "shots", ids: [shot] }));
  check(h, "removed folded shot");
  receive(peer, h);
  check(peer, "peer heard the removal");
  assert.deepEqual(h.reader.document(), peer.reader.document());
});

test("gallery slots renamed, linked, reordered and emptied rebuild only their beat", t => {
  const h = open(t, longScript({ rows: ids(72).map(id => ({ id, audioText: "beat " + id,
    ...id === "R9" ? { imageRef: image, imageName: "Cup", moreImages: [{ imageRef: other, name: "Desk" }] } : {} })) }));
  const c = h.session.commands, target = { kind: "gallery", id: "R9" } as const;
  const link = { href: "https://example.test/one", poster: true }, desk = { imageRef: other, name: "Desk" };
  const steps: [string, Record<string, unknown>][] = [
    ["rename", { imageRef: image, imageName: "Mug", moreImages: [desk] }],
    ["link", { imageRef: image, imageName: "Mug", imageLinks: [link], moreImages: [desk] }],
    ["reorder", { imageRef: other, imageName: "Desk", moreImages: [{ imageRef: image, name: "Mug", links: [link] }] }],
    ["unlink", { imageRef: other, imageName: "Desk", moreImages: [{ imageRef: image, name: "Mug" }] }],
    ["empty", { imageRef: null }]
  ];
  for (const [label, value] of steps) {
    const before = h.reader.document();
    written(c.setField(target, value));
    const now = check(h, label);
    assert.deepEqual(notice(h), { beats: ["R9"], layout: false }, label + ": notice");
    onlyRowsChanged(before, now, ["R9"], label);
    sameRecords(before, now, label);
  }
  assert.equal(h.reader.document().rows.find(row => row.id === "R9")?.imageRef, null);
});

test("gallery slots added to a beat and removed again rebuild only their beat", t => {
  const h = decorated(t), c = h.session.commands, target = { kind: "gallery", id: "R9" } as const;
  const steps: [string, Record<string, unknown>][] = [
    ["add", { imageRef: image, imageName: "Cup" }],
    ["second slot", { imageRef: image, imageName: "Cup", moreImages: [{ imageRef: other, name: "Desk" }] }],
    ["first slot removed", { imageRef: other, imageName: "Desk" }],
    ["empty", { imageRef: null }]
  ];
  for (const [label, value] of steps) {
    const before = h.reader.document();
    written(c.setField(target, value));
    const now = check(h, label);
    assert.deepEqual(notice(h), { beats: ["R9"], layout: false }, label + ": notice");
    onlyRowsChanged(before, now, ["R9"], label);
    sameRecords(before, now, label);
  }
  const beforeUndo = h.reader.document();
  written(c.undo());
  const undone = check(h, "undo");
  assert.deepEqual(notice(h), { beats: ["R9"], layout: false }, "undo: notice");
  onlyRowsChanged(beforeUndo, undone, ["R9"], "undo");
  sameRecords(beforeUndo, undone, "undo");
  assert.deepEqual(undone.rows.find(row => row.id === "R9")?.imageRef, other);
});

test("a removed beat comes back when a peer gives it a picture, and when a peer types in it", t => {
  const h = decorated(t);
  for (const [beat, revive] of [
    ["R21", (peer: Harness) => { written(peer.session.commands.setField({ kind: "gallery", id: "R21" }, { imageRef: image, imageName: "Cup" })); }],
    ["R62", (peer: Harness) => { type(peer, "R62", 0, "kept "); }]
  ] as const) {
    const peer = peerOf(t, h);
    written(h.session.commands.removeRows([beat]));
    assert.equal(check(h, beat + " removed").rows.some(row => row.id === beat), false);
    assert.equal(notice(h).layout, true);
    revive(peer);
    receive(h, peer);
    receive(peer, h);
    const merged = check(h, beat + " merged");
    assert.equal(merged.rows.some(row => row.id === beat), true, beat + " is visible again");
    check(peer, beat + " peer");
    assert.deepEqual(merged, peer.reader.document());
    assert.ok(notice(h).beats.includes(beat));
  }
});

test("comments reuse the list for edits away from anchors and follow anchors that move", t => {
  const h = decorated(t), c = h.session.commands;
  const first = h.reader.document().comments[0], comment = first?.id;
  assert.ok(first && comment);
  const mark = first.anchorId || comment;
  const placed = () => h.reader.document().comments.find(entry => entry.id === comment);
  assert.deepEqual([first.rowId, first.field], ["R20", "audioText"]);
  assert.deepEqual(h.reader.commentAnchor(mark), { rowId: "R20", field: "audioText" });
  let before = h.reader.document();
  type(h, "R31", 0, "x");
  assert.equal(check(h, "elsewhere").comments, before.comments);
  before = h.reader.document();
  type(h, "R20", 8, "!");
  assert.equal(check(h, "same beat, outside the mark").comments, before.comments);
  written(c.createReply(comment, { author: "Bob", body: "agreed", createdAt: at }));
  written(c.setCommentBody({ comment }, "check again"));
  check(h, "reply and body");
  const seen = written(c.createComment({ author: "Ann", body: "visual", createdAt: at, field: "visualText", rowId: "R25",
    anchorId: "seen", quotedText: "shot", range: range(h, "R25", 0, 4, "visual") })).created;
  const visual = check(h, "visual anchor").comments.find(entry => entry.id === seen);
  assert.ok(visual);
  const seenMark = visual.anchorId || seen;
  assert.deepEqual([visual.rowId, visual.field], ["R25", "visualText"]);
  written(c.moveBlocks([{ kind: "beat", id: "R20" }], { kind: "beat", id: "R2" }));
  check(h, "moved anchored beat");
  const { created } = written(c.splitRow(range(h, "R20", 2)));
  check(h, "split inside the mark");
  assert.equal(placed()?.rowId, "R20", "the first piece of the mark keeps the thread");
  written(c.joinRow(created, "R20", ""));
  check(h, "joined back");
  const moved = written(c.splitRow(range(h, "R20", 0))).created;
  check(h, "split before the mark");
  assert.equal(placed()?.rowId, moved, "the thread follows its text into the new beat");
  assert.deepEqual(h.reader.commentAnchor(mark), { rowId: moved, field: "audioText" });
  written(c.setField({ kind: "editor-beat", id: "R25", field: "beatArchived" }, true));
  assert.equal(check(h, "archived anchor").comments.find(entry => entry.id === seen)?.rowId, "R25");
  assert.equal(h.reader.commentAnchor(seenMark), null);
  written(c.clearField({ kind: "editor-beat", id: "R25", field: "beatArchived" }));
  check(h, "restored anchor");
  assert.deepEqual(h.reader.commentAnchor(seenMark), { rowId: "R25", field: "visualText" });
  written(c.deleteText(range(h, moved, 0, 4)));
  check(h, "anchored text deleted");
  written(c.removeComment({ comment }));
  check(h, "comment removed");
  written(c.undo());
  check(h, "comment restored");
});

test("headings created, renamed, removed, restored and moved keep the sections of a whole read", t => {
  const h = decorated(t), c = h.session.commands;
  const steps: [string, () => void][] = [
    ["create", () => { written(c.createHeading(range(h, "R50", 0), "H3", "Late")); }],
    ["rename", () => { written(c.renameHeading(range(h, "H3", 0, 4, "name"), "Later")); }],
    ["remove", () => { written(c.removeHeading("H3")); }],
    ["restore", () => { written(c.restoreHeading("H3")); }],
    ["move", () => { written(c.moveHeading("H3", { kind: "beat", id: "R10" })); }],
    ["undo", () => { written(c.undo()); }],
    ["redo", () => { written(c.redo()); }]
  ];
  for (const [label, edit] of steps) {
    const before = h.reader.document();
    edit();
    const now = check(h, label);
    assert.notEqual(now.sections, before.sections, label + ": sections are rebuilt");
    assert.equal(notice(h).layout, true, label + ": layout notice");
  }
  assert.deepEqual(sectionsOf(h.reader.document())?.map(section => section.name), ["Intro", "Later", "Middle"]);
});

test("a script marked as keeping sections projects an empty list until it has a heading, and none for a removed one", t => {
  const h = open(t, upgradeNativeToFormat4(seed()));
  assert.equal("sections" in check(h, "never had sections"), false);
  h.s.doc.transact(() => { h.s.roots.meta.set("sections", true); });
  assert.deepEqual(check(h, "marked").sections, []);
  assert.equal(notice(h).layout, true, "the sections mark changes the layout");
  written(h.session.commands.createHeading(range(h, "B", 0), "H", "Two"));
  assert.deepEqual(check(h, "one").sections, [{ id: "H", name: "Two", firstSceneId: "B" }]);
  written(h.session.commands.removeHeading("H"));
  assert.equal("sections" in check(h, "removed"), false, "a removed heading still counts as a heading");
  written(h.session.commands.restoreHeading("H"));
  assert.deepEqual(check(h, "restored").sections, [{ id: "H", name: "Two", firstSceneId: "B" }]);
  h.s.doc.transact(() => { h.s.roots.headings.delete("H"); });
  assert.deepEqual(check(h, "heading text gone").sections, []);
  h.s.doc.transact(() => { h.s.roots.meta.delete("sections"); });
  assert.equal("sections" in check(h, "unmarked"), false);
});

test("splitting, joining, moving, archiving and restoring beats keep the rows, archive and sections of a whole read", t => {
  const h = decorated(t), c = h.session.commands, archived = { kind: "editor-beat", id: "R40", field: "beatArchived" } as const;
  const { created } = written(c.splitRow(range(h, "R33", 3)));
  check(h, "split");
  written(c.joinRow(created, "R33", " "));
  check(h, "join");
  written(c.moveBlocks([{ kind: "beat", id: "R70" }, { kind: "beat", id: "R71" }], { kind: "beat", id: "R1" }));
  assert.deepEqual(check(h, "move").rows.slice(0, 4).map(row => row.id), ["R0", "R70", "R71", "R1"]);
  written(c.setField(archived, true));
  const hidden = check(h, "archive the first beat of a section");
  assert.deepEqual(archivedBeats(hidden).map(row => row.id), ["R40"]);
  assert.ok(archivedBeats(hidden)[0]?.archivePosition);
  assert.equal(sectionsOf(hidden)?.find(section => section.id === "H2")?.firstSceneId, "R41");
  let before = h.reader.document();
  written(c.setField({ kind: "beat", id: "R40", field: "status" }, "ready"));
  const later = check(h, "status of an archived beat");
  assert.equal(archivedBeats(later)[0]?.status, "ready");
  onlyRowsChanged(before, later, [], "archived status");
  before = h.reader.document();
  h.s.doc.transact(() => { h.s.roots.visuals.get("R40")?.insert(0, "Hidden "); });
  const edited = check(h, "archived Visual edited directly");
  assert.equal(archivedBeats(edited)[0]?.visualText, "Hidden shot R40");
  assert.notEqual(edited.archivedBeats, before.archivedBeats);
  onlyRowsChanged(before, edited, [], "archived edit");
  sameRecords(before, edited, "archived edit", ["archivedBeats"]);
  before = h.reader.document();
  type(h, "R2", 0, "x");
  const typed = check(h, "typing beside an archive");
  assert.equal(typed.archivedBeats, before.archivedBeats);
  written(c.setField({ kind: "editor-beat", id: "R41", field: "beatArchived" }, true));
  assert.deepEqual(archivedBeats(check(h, "two archived")).map(row => row.id), ["R40", "R41"]);
  written(c.clearField(archived));
  const back = check(h, "restore");
  assert.deepEqual(archivedBeats(back).map(row => row.id), ["R41"]);
  assert.equal(sectionsOf(back)?.find(section => section.id === "H2")?.firstSceneId, "R40");
  written(c.removeRows(["R42"]));
  check(h, "remove beside the archive");
  written(c.undo());
  check(h, "undo removal");
});

test("Undo and Redo of typing and structure keep parity and notice the touched beats", t => {
  const h = decorated(t), c = h.session.commands;
  type(h, "R4", 0, "one ");
  h.session.stopCapturing();
  written(c.splitRow(range(h, "R5", 2)));
  check(h, "edited");
  h.reader.refreshNotice();
  written(c.undo());
  check(h, "undo split");
  assert.equal(notice(h).layout, true);
  written(c.undo());
  check(h, "undo typing");
  assert.deepEqual(notice(h), { beats: ["R4"], layout: false });
  written(c.redo());
  check(h, "redo typing");
  written(c.redo());
  check(h, "redo split");
});

test("a peer's typing arrives through a Yjs update and rebuilds only the beats it touched", t => {
  const h = decorated(t), peer = peerOf(t, h);
  const before = h.reader.document();
  type(peer, "R61", 0, "peer ");
  type(peer, "R2", 0, "peer ");
  receive(h, peer);
  const now = check(h, "received");
  assert.deepEqual(notice(h), { beats: ["R2", "R61"], layout: false });
  onlyRowsChanged(before, now, ["R2", "R61"], "received");
  sameRecords(before, now, "received");
});

test("a concurrent removal and edit of one beat resurrect it on both copies", t => {
  const h = decorated(t), peer = peerOf(t, h);
  written(h.session.commands.removeRows(["R45"]));
  type(peer, "R45", 0, "still ");
  written(peer.session.commands.formatText(range(peer, "R46", 0, 4), { kind: "tag", id: TAG, on: true }));
  check(h, "removed here");
  check(peer, "edited there");
  receive(h, peer);
  receive(peer, h);
  const merged = check(h, "merged here");
  check(peer, "merged there");
  assert.deepEqual(merged, peer.reader.document());
  assert.equal(merged.rows.some(row => row.id === "R45"), true);
  assert.deepEqual(tagNames(merged), ["lamp"]);
});

test("picture references follow gallery, comment and packaging edits", t => {
  const h = decorated(t), c = h.session.commands;
  assert.deepEqual(h.reader.pictureReferences().required, []);
  written(c.setField({ kind: "gallery", id: "R3" }, { imageRef: image, imageName: "Cup" }));
  assert.deepEqual(h.reader.pictureReferences().required, [image.sha256]);
  written(c.setField({ kind: "gallery", id: "R70" }, { imageRef: other, imageName: "Desk" }));
  written(c.createComment({ author: "Ann", body: `<img data-blob="${pasted}">`, createdAt: at, field: "audioText", rowId: "R4",
    anchorId: "pic", quotedText: "beat", range: range(h, "R4", 0, 4) }));
  const thumb = c.changePackaging({ kind: "addThumbnail", imageRef: cover, name: "Cover" });
  written(thumb);
  check(h, "all three");
  assert.deepEqual(sorted(h.reader.pictureReferences().required), sorted([image.sha256, other.sha256, pasted, cover.sha256]));
  written(c.setField({ kind: "editor-beat", id: "R70", field: "beatArchived" }, true));
  check(h, "archived picture");
  assert.ok(h.reader.pictureReferences().required.includes(other.sha256), "an archived beat keeps its picture");
  written(c.setField({ kind: "gallery", id: "R3" }, { imageRef: null }));
  check(h, "gallery cleared");
  assert.equal(h.reader.pictureReferences().required.includes(image.sha256), false);
  written(c.undo());
  check(h, "undo clear");
  assert.ok(h.reader.pictureReferences().required.includes(image.sha256));
});
