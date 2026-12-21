import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { nativeJoinOf, writeNativeSeparator } from "../../../../src/adapters/collab/native/join-separators.ts";
import { declareNativeRoots } from "../../../../src/adapters/collab/native/roots.ts";
import { cellOf, scriptCellOf } from "../../../../src/bootstrap/richtext.ts";
import type { Frozen } from "../../../../src/core/document/freeze.ts";
import { normalizeTagName } from "../../../../src/core/document/tags.ts";
import { createProductionReaders } from "../../../../src/core/production/readers.ts";
import { retagCell, tagFieldOccurrences, tagOccurrences } from "../../../../src/core/production/tags.ts";
import { namedTagId, projection, withTagStack } from "../../../../src/core/text/runs.ts";
import type { Run } from "../../../../src/core/text/runs.ts";
import { convertedScript } from "./helpers.ts";
import { noticeCopy, noticeDeliver, noticeRange } from "./notice-harness.ts";
import { registrySource } from "./registry-harness.ts";

type Copy = ReturnType<typeof noticeCopy>;
type Cell = "visual" | "narration";
type Row = { readonly id: string; readonly visualText: string; readonly audioText: string };

const readers = { cellOf, scriptCellOf };
const tag = (cat: string, name: string, inner: string) => `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="${name}" contenteditable="false">${inner}</span>`;
const cue = (inner: string) => `<span class="audio-cue">${inner}</span>`;
const link = (inner: string) => `<a href="https://example.com/">${inner}</a>`;
const shownLink = (inner: string) => `<a href="https://example.com/" target="_blank" rel="noopener">${inner}</a>`;

function seed(rows: readonly Row[], productionTags?: readonly Record<string, unknown>[]): Uint8Array {
  const script = convertedScript(registrySource({ rows, ...productionTags ? { productionTags } : {} }));
  try { return Y.encodeStateAsUpdate(script.doc); } finally { script.doc.destroy(); }
}

function pair(rows: readonly Row[], productionTags?: readonly Record<string, unknown>[]): [Copy, Copy] {
  const state = seed(rows, productionTags);
  return [noticeCopy(state, 4), noticeCopy(state, 9)];
}

function texts(copy: Copy): [string, string, string][] {
  return copy.document().rows.map(row => [row.id, String(row.visualText ?? ""), String(row.audioText ?? "")]);
}

function entries(copy: Copy): string[] {
  return copy.document().productionTags.flatMap(entry => entry ? [entry.cat + ":" + entry.name] : []).sort();
}

function mentions(copy: Copy, phrase: string, cells: readonly Cell[] = ["visual", "narration"]) {
  return copy.document().rows.flatMap(row => cells.flatMap(cell =>
    tagOccurrences(scriptCellOf(String((cell === "visual" ? row.visualText : row.audioText) ?? "")), phrase)
      .map(({ from, to }) => ({ row: row.id, cell, from, to }))));
}

function phraseCheck(phrase: string) {
  return (runs: readonly Run[], from: number, to: number) => tagOccurrences(runs, phrase).some(hit => hit.from === from && hit.to === to);
}

function tagEvery(copy: Copy, phrase: string, cat: string, name: string) {
  const receipt = copy.captureTagRanges(mentions(copy, phrase), phraseCheck(phrase));
  assert.ok(receipt);
  return copy.commands.tagRanges(receipt, cat, name, { by: "Writer", at: "2026-12-10T10:00:00.000Z" });
}

function standaloneTagged(rows: readonly [string, string, string][], phrase: string, cat: string, name: string) {
  const field = (html: string) => tagFieldOccurrences(html, phrase, cat, name, false, undefined, readers, () => null).html as string;
  return rows.map(([id, visual, audio]) => [id, field(visual), field(audio)]);
}

const productionReaders = createProductionReaders(cellOf, <T>(value: T) => value as Frozen<T>);

function standaloneUntagged(rows: readonly [string, string, string][], tags: readonly { cat: string; name: string }[]) {
  const field = (html: string) => tags.reduce((out, { cat, name }) => {
    const target = normalizeTagName(name);
    const named = productionReaders.tagsInField(out).some(found => found.catId === cat && normalizeTagName(found.name) === target);
    return named ? retagCell(out, cat, target, null, readers) : out;
  }, html);
  return rows.map(([id, visual, audio]) => [id, field(visual), field(audio)]);
}

function updatesOf(copy: Copy, run: () => void): Uint8Array[] {
  const updates: Uint8Array[] = [];
  const listener = (update: Uint8Array, origin: unknown) => { if (origin !== "peer") updates.push(update); };
  copy.ydoc.on("update", listener);
  try { run(); } finally { copy.ydoc.off("update", listener); }
  return updates;
}

function keysOf(copy: Copy, name: string): string[] {
  const keys = new Set<string>();
  const visit = (text: Y.Text) => {
    for (const item of text.toDelta() as { attributes?: Record<string, unknown> }[]) {
      for (const key of Object.keys(item.attributes ?? {})) if (key.startsWith("t:") && key.includes(name)) keys.add(key);
    }
  };
  copy.ydoc.getMap<Y.Text>("visuals").forEach(visit);
  copy.ydoc.getMap<Y.Map<unknown>>("segments").forEach(record => { const text = record.get("text"); if (text instanceof Y.Text) visit(text); });
  return [...keys].sort();
}

const ROWS: Row[] = [
  { id: "R1", visualText: "a lamp, a Lamp and " + tag("prop", "Lamp", "lamp"), audioText: "The lamp glows" },
  { id: "R2", visualText: "lamps and " + link("lamp"), audioText: "No light. Then lamp." },
  { id: "R3", visualText: "Wide", audioText: "lamp" }
];

test("tagging ranges across beats and both columns matches standalone in one update and one Undo step", t => {
  const [writer, peer] = pair(ROWS);
  t.after(() => { writer.close(); peer.close(); });
  const before = texts(writer), expected = standaloneTagged(before, "lamp", "prop", "Lamp");
  let outcome: ReturnType<typeof tagEvery> | undefined;
  const updates = updatesOf(writer, () => { outcome = tagEvery(writer, "lamp", "prop", "Lamp"); });
  assert.deepEqual(outcome, { kind: "written", hits: 5 });
  assert.equal(updates.length, 1);
  assert.deepEqual(texts(writer), expected);
  assert.deepEqual(entries(writer).filter(entry => entry.endsWith(":Lamp")), ["prop:Lamp"]);
  noticeDeliver(writer, peer);
  assert.deepEqual(peer.document(), writer.document());
  assert.equal(writer.commands.undo().kind, "written");
  assert.deepEqual(texts(writer), before);
  assert.equal(writer.commands.undo().kind, "unchanged");
  noticeDeliver(writer, peer);
  assert.deepEqual(peer.document(), writer.document());
  assert.equal(writer.commands.redo().kind, "written");
  noticeDeliver(writer, peer);
  assert.deepEqual(texts(peer), expected);
  assert.deepEqual(peer.document(), writer.document());
});

test("a ruled rewrite and its new Production entry reach a co-writer as one update, and Undo keeps the entry", t => {
  const rows: Row[] = [
    { id: "R1", visualText: "a <strong>mug</strong> here", audioText: "the mug" },
    { id: "R2", visualText: "Mug", audioText: "mugs" }
  ];
  const [writer, peer] = pair(rows);
  t.after(() => { writer.close(); peer.close(); });
  const before = texts(writer), expected = standaloneTagged(before, "mug", "prop", "Cup");
  let outcome: ReturnType<typeof tagEvery> | undefined;
  const updates = updatesOf(writer, () => { outcome = tagEvery(writer, "mug", "prop", "Cup"); });
  assert.deepEqual(outcome, { kind: "written", hits: 3 });
  assert.equal(updates.length, 1);
  assert.deepEqual(texts(writer), expected);
  assert.ok(entries(writer).includes("prop:Cup"));
  Y.applyUpdate(peer.ydoc, updates[0] as Uint8Array, "peer");
  assert.deepEqual(texts(peer), expected);
  assert.ok(entries(peer).includes("prop:Cup"));
  assert.equal(writer.commands.undo().kind, "written");
  assert.deepEqual(texts(writer), before);
  assert.ok(entries(writer).includes("prop:Cup"));
  noticeDeliver(writer, peer);
  assert.deepEqual(peer.document(), writer.document());
});

test("ranges that are tagged, linked, repeated, or overlap another across joined beats are skipped and the rest are written", t => {
  const rows: Row[] = [
    { id: "A", visualText: "cup " + tag("gear", "Cup", "cup") + " " + link("cup"), audioText: "one cup" },
    { id: "B", visualText: "Shot", audioText: "cup two" }
  ];
  const [writer, peer] = pair(rows);
  t.after(() => { writer.close(); peer.close(); });
  assert.equal(writer.commands.joinRow("B", "A", " ").kind, "written");
  const before = texts(writer);
  assert.deepEqual(before.map(([id, , audio]) => [id, audio]), [["A", "one cup cup two"]]);
  const receipt = writer.captureTagRanges([
    { row: "A", cell: "visual", from: 0, to: 3 }, { row: "A", cell: "visual", from: 0, to: 3 },
    { row: "A", cell: "visual", from: 4, to: 7 }, { row: "A", cell: "visual", from: 8, to: 11 },
    { row: "A", cell: "narration", from: 4, to: 7 }, { row: "A", cell: "narration", from: 4, to: 11 },
    { row: "A", cell: "narration", from: 8, to: 11 }
  ], () => true);
  assert.ok(receipt);
  assert.deepEqual(writer.commands.tagRanges(receipt, "prop", "cup"), { kind: "written", hits: 3 });
  const [[, visual, audio]] = texts(writer) as [[string, string, string]];
  assert.equal(visual, tag("prop", "cup", "cup") + " " + tag("gear", "Cup", "cup") + " " + shownLink("cup") + "<br>Shot");
  assert.equal(audio, "one " + tag("prop", "cup", "cup") + " " + tag("prop", "cup", "cup") + " two");
  noticeDeliver(writer, peer);
  assert.deepEqual(peer.document(), writer.document());
  assert.equal(writer.commands.undo().kind, "written");
  assert.deepEqual(texts(writer), before);
});

test("bad tag ranges write nothing", t => {
  const [writer] = pair(ROWS);
  t.after(() => writer.close());
  const receipt = writer.captureTagRanges(mentions(writer, "lamp"), phraseCheck("lamp"));
  assert.ok(receipt);
  const before = writer.document();
  for (const [cat, name] of [["nope", "Lamp"], ["prop", " "], ["prop", 7 as unknown as string]] as const) {
    assert.deepEqual(writer.commands.tagRanges(receipt, cat, name), { kind: "refused", reason: "value" });
  }
  assert.deepEqual(writer.commands.tagRanges(Object.freeze({ hits: 6 }), "prop", "Lamp"), { kind: "refused", reason: "value" });
  assert.deepEqual(writer.document(), before);
  assert.equal(writer.commands.undo().kind, "unchanged");
});

for (const writerFirst of [true, false]) {
  test("tagging ranges while a co-writer types inside one range and beside another converges, " + (writerFirst ? "writer" : "co-writer") + " delivered first", t => {
    const [writer, peer] = pair(ROWS);
    t.after(() => { writer.close(); peer.close(); });
    const receipt = writer.captureTagRanges(mentions(writer, "lamp"), phraseCheck("lamp"));
    assert.ok(receipt);
    assert.equal(peer.commands.typeText(noticeRange(peer, "R1", "visual", 4), "X", {}).kind, "written");
    assert.equal(peer.commands.typeText(noticeRange(peer, "R3", "narration", 0), "A ", {}).kind, "written");
    noticeDeliver(peer, writer);
    assert.deepEqual(writer.commands.tagRanges(receipt, "prop", "Lamp"), { kind: "written", hits: 4 });
    const later = peer.commands.typeText(noticeRange(peer, "R2", "narration", 0), "Q", {});
    assert.equal(later.kind, "written");
    if (writerFirst) { noticeDeliver(writer, peer); noticeDeliver(peer, writer); } else { noticeDeliver(peer, writer); noticeDeliver(writer, peer); }
    assert.deepEqual(peer.document(), writer.document());
    const [r1, r2, r3] = texts(writer);
    assert.equal(r1?.[1], "a laXmp, a " + tag("prop", "Lamp", "Lamp") + " and " + tag("prop", "Lamp", "lamp"));
    assert.equal(r2?.[2], "QNo light. Then " + tag("prop", "Lamp", "lamp") + ".");
    assert.equal(r3?.[2], "A " + tag("prop", "Lamp", "lamp"));
    assert.equal(writer.commands.undo().kind, "written");
    noticeDeliver(writer, peer);
    assert.deepEqual(peer.document(), writer.document());
    assert.deepEqual(texts(writer).map(([, visual, audio]) => [visual, audio]), [
      ["a laXmp, a Lamp and " + tag("prop", "Lamp", "lamp"), "The lamp glows"],
      ["lamps and " + shownLink("lamp"), "QNo light. Then lamp."],
      ["Wide", "A lamp"]
    ]);
  });
}

function tagPhrase(copy: Copy, phrase: string, cat: string, name: string) {
  const receipt = copy.captureTagMentions(copy.document().rows, phrase);
  assert.ok(receipt);
  return copy.commands.tagRanges(receipt, cat, name, { by: "Writer", at: "2026-12-11T10:00:00.000Z" });
}

for (const [label, rows, phrase, name, hits] of [
  ["a phrase", ROWS, " lamp ", "Lamp", 5],
  ["a ruled phrase with another name", [
    { id: "R1", visualText: "a <strong>mug</strong> here", audioText: "the mug" },
    { id: "R2", visualText: "Mug", audioText: "mugs" }
  ], "mug", "Cup", 3]
] as const) {
  test(`tagging every mention of ${label} in both columns matches standalone in one update, and one Undo step gives the words back`, t => {
    const [writer, peer] = pair(rows);
    t.after(() => { writer.close(); peer.close(); });
    const before = texts(writer), expected = standaloneTagged(before, phrase.trim(), "prop", name);
    let outcome: ReturnType<typeof tagPhrase> | undefined;
    const updates = updatesOf(writer, () => { outcome = tagPhrase(writer, phrase, "prop", name); });
    assert.deepEqual(outcome, { kind: "written", hits });
    assert.equal(updates.length, 1);
    assert.deepEqual(texts(writer), expected);
    assert.deepEqual(entries(writer).filter(entry => entry === "prop:" + name), ["prop:" + name]);
    Y.applyUpdate(peer.ydoc, updates[0] as Uint8Array, "peer");
    assert.deepEqual(peer.document(), writer.document());
    assert.equal(writer.commands.undo().kind, "written");
    assert.deepEqual(texts(writer), before);
    assert.equal(writer.commands.undo().kind, "unchanged");
    assert.equal(writer.commands.redo().kind, "written");
    assert.deepEqual(texts(writer), expected);
    noticeDeliver(writer, peer);
    assert.deepEqual(peer.document(), writer.document());
  });
}

test("a phrase split by a picture counts once and is tagged around the picture, in either column, in one Undo step", t => {
  const sha256 = "a".repeat(64);
  const image = '<img class="comment-img" data-blob="' + sha256 + '" data-w="10" data-h="10" data-mime="image/png">';
  const [writer, peer] = pair([{ id: "R1", visualText: "red cup", audioText: "a red cup" }]);
  t.after(() => { writer.close(); peer.close(); });
  for (const [cell, at] of [["visual", 4], ["narration", 6]] as const) {
    assert.equal(writer.commands.replaceText(noticeRange(writer, "R1", cell, at), [
      { atom: "image", ref: { sha256, width: 10, height: 10, mime: "image/png" }, text: "", marks: {} }
    ]).kind, "written");
  }
  const before = texts(writer);
  assert.deepEqual(before, [["R1", "red " + image + "cup", "a red " + image + "cup"]]);
  assert.deepEqual(tagPhrase(writer, "red cup", "prop", "red cup"), { kind: "written", hits: 2 });
  const labelled = tag("prop", "red cup", "red ") + image + tag("prop", "red cup", "cup");
  assert.deepEqual(texts(writer), [["R1", labelled, "a " + labelled]]);
  noticeDeliver(writer, peer);
  assert.deepEqual(peer.document(), writer.document());
  assert.equal(writer.commands.undo().kind, "written");
  assert.deepEqual(texts(writer), before);
});

test("a phrase with no mention left, or no words, writes nothing", t => {
  const [writer] = pair(ROWS);
  t.after(() => writer.close());
  const before = writer.document();
  for (const phrase of ["", "   ", 7 as unknown as string]) assert.equal(writer.captureTagMentions(before.rows, phrase), null);
  assert.deepEqual(tagPhrase(writer, "lantern", "prop", "Lantern"), { kind: "unchanged" });
  assert.deepEqual(writer.document(), before);
  assert.equal(writer.commands.undo().kind, "unchanged");
});

for (const writerFirst of [true, false]) {
  test("tagging every mention of a phrase while a co-writer types inside one mention skips it, keeps both edits and converges, " +
    (writerFirst ? "writer" : "co-writer") + " delivered first", t => {
    const [writer, peer] = pair(ROWS);
    t.after(() => { writer.close(); peer.close(); });
    const receipt = writer.captureTagMentions(writer.document().rows, "lamp");
    assert.ok(receipt);
    assert.equal(peer.commands.typeText(noticeRange(peer, "R1", "narration", 6), "X", {}).kind, "written");
    noticeDeliver(peer, writer);
    assert.deepEqual(writer.commands.tagRanges(receipt, "prop", "Lamp"), { kind: "written", hits: 4 });
    const later = peer.commands.typeText(noticeRange(peer, "R3", "narration", 0), "A ", {});
    assert.equal(later.kind, "written");
    if (writerFirst) { noticeDeliver(writer, peer); noticeDeliver(peer, writer); } else { noticeDeliver(peer, writer); noticeDeliver(writer, peer); }
    assert.deepEqual(peer.document(), writer.document());
    const [r1, , r3] = texts(writer);
    assert.equal(r1?.[2], "The laXmp glows");
    assert.equal(r3?.[2], "A " + tag("prop", "Lamp", "lamp"));
    assert.equal(writer.commands.undo().kind, "written");
    noticeDeliver(writer, peer);
    assert.deepEqual(peer.document(), writer.document());
    assert.deepEqual(texts(writer).map(([, visual, audio]) => [visual, audio]), [
      ["a lamp, a Lamp and " + tag("prop", "Lamp", "lamp"), "The laXmp glows"],
      ["lamps and " + shownLink("lamp"), "No light. Then lamp."],
      ["Wide", "A lamp"]
    ]);
  });
}

function joinedCopies(rows: readonly Row[], glue: string, visualGlue: string, prepare?: (copy: Copy) => void): [Copy, Copy] {
  const [writer, peer] = pair(rows);
  prepare?.(writer);
  for (const [index, row] of rows.entries()) {
    if (index) assert.equal(writer.commands.joinRow(row.id, rows[index - 1]?.id ?? "", glue).kind, "written");
  }
  if (visualGlue !== "\n") {
    const beats = declareNativeRoots(writer.ydoc).beats;
    writer.ydoc.transact(() => {
      for (const row of rows.slice(1)) {
        const record = beats.get(row.id), join = nativeJoinOf(record);
        assert.ok(record && join);
        writeNativeSeparator(record, join, true, visualGlue);
      }
    });
    assert.equal(String(writer.document().rows[0]?.visualText ?? "").includes("<br>"), false);
  }
  noticeDeliver(writer, peer);
  return [writer, peer];
}

for (const cell of ["visual", "narration"] as const) {
  test("a typed " + cell + " name consumes only the matched join space and refuses stale pieces", t => {
    const rows = ["Near [Red", "Ca tail", "end"].map((words, i) => ({ id: "J" + i, audioText: words, visualText: words }));
    const [writer, peer] = joinedCopies(rows, " ", " ");
    t.after(() => { writer.close(); peer.close(); });
    const read = (copy: Copy) => String(copy.document().rows[0]?.[cell === "visual" ? "visualText" : "audioText"]);
    const complete = (words: string) => writer.commands.completeTypedTag("J0", cell, 5, 12, { cat: "prop", name: "Red Camera", words });
    const unchanged = writer.encodeState();
    assert.equal(complete("[Red_Ca").kind, "refused");
    assert.equal(complete("[Red Co").kind, "refused");
    assert.deepEqual(writer.encodeState(), unchanged);
    assert.equal(complete("[Red Ca").kind, "written");
    const result = 'Near <span class="tag-anchor" data-tag-cat="prop" data-tag-name="Red Camera" contenteditable="false">Red Camera</span> tail end';
    assert.equal(read(writer), result);
    assert.equal(peer.commands.typeText(noticeRange(peer, "J1", cell, 7), "!", {}).kind, "written");
    const check = (text: string) => {
      noticeDeliver(peer, writer);
      noticeDeliver(writer, peer);
      assert.equal(read(peer), text);
      assert.deepEqual(peer.document(), writer.document());
      const reopened = noticeCopy(writer.encodeState(), 77);
      try { assert.deepEqual(reopened.document(), writer.document()); } finally { reopened.close(); }
    };
    check(result.replace("tail", "tail!"));
    assert.equal(writer.commands.undo().kind, "written");
    check("Near [Red Ca tail! end");
    assert.equal(writer.commands.redo().kind, "written");
    check(result.replace("tail", "tail!"));
  });
}

test("a shared person inside a direction keeps bold without putting the direction on the atom", t => {
  const visualText = '<span class="stage-dir"><strong>x @Sa tail</strong></span>';
  const [writer, peer] = pair([{ id: "A", audioText: "", visualText }]);
  t.after(() => { writer.close(); peer.close(); });
  const before = writer.document().rows[0]?.visualText;
  assert.equal(writer.commands.completeTypedTag("A", "visual", 2, 5, { cat: "who", name: "Sam", words: "@Sa" }).kind, "written");
  noticeDeliver(writer, peer);
  assert.deepEqual(peer.document(), writer.document());
  const runs = cellOf(String(peer.document().rows[0]?.visualText));
  assert.deepEqual(runs.map(run => run.marks), [{ dir: true, b: true }, { b: true }, { dir: true, b: true }]);
  assert.equal(runs[1]?.atom, "who");
  assert.equal(writer.commands.undo().kind, "written");
  assert.equal(writer.document().rows[0]?.visualText, before);
});

test("a shared person across joined Visuals stays a single atom through peer edits, Undo and reopen", t => {
  const rows = ["Near @S", "a tail"].map((words, i) => ({ id: "J" + i, audioText: words, visualText: words }));
  const [writer, peer] = joinedCopies(rows, "", "");
  t.after(() => { writer.close(); peer.close(); });
  const before = writer.encodeState();
  const complete = (words: string, name = "Sam", cell: Cell = "visual") =>
    writer.commands.completeTypedTag("J0", cell, 5, 8, { cat: "who", words, name });
  assert.equal(complete("@So").kind, "refused");
  assert.equal(complete("@Sa", "@Sam").kind, "refused");
  assert.equal(complete("@Sa", "Sam", "narration").kind, "refused");
  assert.deepEqual(writer.encodeState(), before);
  assert.equal(complete("@Sa").kind, "written");
  assert.equal(peer.commands.typeText(noticeRange(peer, "J1", "visual", 6), "!", {}).kind, "written");
  const check = (text: string) => {
    noticeDeliver(peer, writer);
    noticeDeliver(writer, peer);
    assert.equal(peer.document().rows[0]?.visualText, text);
    assert.deepEqual(peer.document(), writer.document());
    const reopened = noticeCopy(writer.encodeState(), 77);
    try { assert.deepEqual(reopened.document(), writer.document()); } finally { reopened.close(); }
  };
  const tagged = 'Near <span class="who-anchor" data-who="Sam" contenteditable="false">@Sam</span> tail!';
  check(tagged);
  assert.equal(writer.commands.undo().kind, "written");
  check("Near @Sa tail!");
  assert.equal(writer.commands.redo().kind, "written");
  check(tagged);
});

function offeredCount(copy: Copy, phrase: string, cells: readonly Cell[] = ["visual", "narration"]): number {
  return copy.document().rows.reduce((sum, row) => sum + cells.reduce((count, cell) =>
    count + tagOccurrences(cellOf(String((cell === "visual" ? row.visualText : row.audioText) ?? "")), phrase).length, 0), 0);
}

function letters(copy: Copy): string {
  return [...copy.document().rows.flatMap(row => [row.visualText, row.audioText])
    .map(html => scriptCellOf(String(html ?? "")).map(run => run.atom ? "" : run.text).join("")).join("").replace(/\s/g, "")].sort().join("");
}

const JOINED: { readonly label: string; readonly rows: Row[]; readonly phrase: string; readonly glue: string; readonly visualGlue: string }[] = [
  { label: "two members joined with a space", phrase: "red cup", glue: " ", visualGlue: " ", rows: [
    { id: "J1", visualText: "a red", audioText: "the red" }, { id: "J2", visualText: "cup here", audioText: "cup now and a Red Cup" }
  ] },
  { label: "three members joined with a space", phrase: "red cup lid", glue: " ", visualGlue: " ", rows: [
    { id: "J1", visualText: "red", audioText: "a red" }, { id: "J2", visualText: "cup", audioText: "cup" }, { id: "J3", visualText: "lid", audioText: "lid on" }
  ] },
  { label: "three members joined with no separator", phrase: "red cup", glue: "", visualGlue: "", rows: [
    { id: "J1", visualText: "re", audioText: "a red c" }, { id: "J2", visualText: "d c", audioText: "u" }, { id: "J3", visualText: "up", audioText: "p" }
  ] }
];

for (const { label, rows, phrase, glue, visualGlue } of JOINED) {
  test(`every mention across ${label} is tagged in both columns as standalone, and the count offered is the count written`, t => {
    const [writer, peer] = joinedCopies(rows, glue, visualGlue);
    t.after(() => { writer.close(); peer.close(); });
    const before = texts(writer), offered = mentions(writer, phrase).length, expected = standaloneTagged(before, phrase, "prop", phrase);
    assert.equal(before.length, 1);
    assert.ok(offered >= 2);
    let outcome: ReturnType<typeof tagPhrase> | undefined;
    const updates = updatesOf(writer, () => { outcome = tagPhrase(writer, phrase, "prop", phrase); });
    assert.deepEqual(outcome, { kind: "written", hits: offered });
    assert.equal(updates.length, 1);
    assert.deepEqual(texts(writer), expected);
    assert.equal(mentions(writer, phrase).length, 0);
    Y.applyUpdate(peer.ydoc, updates[0] as Uint8Array, "peer");
    assert.deepEqual(peer.document(), writer.document());
    assert.equal(writer.commands.undo().kind, "written");
    assert.deepEqual(texts(writer), before);
    assert.equal(writer.commands.redo().kind, "written");
    assert.deepEqual(texts(writer), expected);
    noticeDeliver(writer, peer);
    assert.deepEqual(peer.document(), writer.document());
  });

  test(`Tag all mentions and Find's tag reach every mention across ${label} too`, t => {
    const [writer, peer] = joinedCopies(rows, glue, visualGlue);
    t.after(() => { writer.close(); peer.close(); });
    const before = texts(writer), offered = mentions(writer, phrase).length;
    assert.deepEqual(tagEvery(writer, phrase, "prop", phrase), { kind: "written", hits: offered });
    assert.deepEqual(texts(writer), standaloneTagged(before, phrase, "prop", phrase));
    const shown = mentions(peer, phrase, ["visual"]).length, receipt = peer.captureBulkTags(peer.document().rows, phrase, false);
    assert.ok(shown >= 1);
    assert.equal(receipt?.hits, shown);
    assert.deepEqual(peer.commands.tagRanges(receipt as NonNullable<typeof receipt>, "prop", phrase), { kind: "written", hits: shown });
    assert.deepEqual(texts(peer).map(([id, visual]) => [id, visual]), texts(writer).map(([id, visual]) => [id, visual]));
  });

  for (const writerFirst of [true, false]) {
    test(`tagging mentions across ${label} while a co-writer unjoins converges with every letter kept, ` +
      (writerFirst ? "writer" : "co-writer") + " delivered first", t => {
      const [writer, peer] = joinedCopies(rows, glue, visualGlue);
      t.after(() => { writer.close(); peer.close(); });
      const kept = letters(writer), offered = mentions(writer, phrase).length;
      assert.equal(peer.commands.unjoinRow(rows[1]?.id ?? "").kind, "written");
      assert.deepEqual(tagPhrase(writer, phrase, "prop", phrase), { kind: "written", hits: offered });
      if (writerFirst) { noticeDeliver(writer, peer); noticeDeliver(peer, writer); } else { noticeDeliver(peer, writer); noticeDeliver(writer, peer); }
      assert.deepEqual(peer.document(), writer.document());
      assert.equal(letters(writer), kept);
      assert.equal(writer.document().rows.length, 2);
      assert.equal(writer.commands.undo().kind, "written");
      noticeDeliver(writer, peer);
      assert.deepEqual(peer.document(), writer.document());
      assert.equal(letters(writer), kept);
    });
  }
}

type Occurrence = { readonly row: string; readonly cell: Cell; readonly words: string; readonly from: number; readonly to: number };

function shownText(copy: Copy, row: string, cell: Cell): string {
  const shown = copy.document().rows.find(item => item.id === row);
  return projection(scriptCellOf(String((cell === "visual" ? shown?.visualText : shown?.audioText) ?? "")));
}

function tagOne(copy: Copy, occurrence: Occurrence, cat: string, name: string, text = shownText(copy, occurrence.row, occurrence.cell)) {
  const receipt = copy.captureTagOccurrence({ ...occurrence, text });
  assert.ok(receipt);
  return copy.commands.tagRanges(receipt, cat, name, { by: "Writer", at: "2026-12-11T10:00:00.000Z" });
}

function standaloneOne(rows: readonly [string, string, string][], { row, cell, words, from, to }: Occurrence, cat: string, name: string) {
  return rows.map(([id, visual, audio]) => {
    if (id !== row) return [id, visual, audio];
    const field = (html: string) => tagFieldOccurrences(html, words, cat, name, false, { from, to }, readers, () => null).html as string;
    return cell === "visual" ? [id, field(visual), audio] : [id, visual, field(audio)];
  });
}

const ONE_ROWS: Row[] = [
  { id: "R1", visualText: "A lamp here", audioText: "The lamp glows, the <strong>mug</strong> waits" },
  { id: "R2", visualText: "Rain", audioText: "Rain on the lamp and rain" }
];

for (const [label, occurrence, cat, name] of [
  ["a Prop in Audio", { row: "R1", cell: "narration", words: "lamp", from: 3, to: 9 }, "prop", "Lamp"],
  ["a Prop in Audio named differently, which rewrites the words", { row: "R1", cell: "narration", words: "mug", from: 20, to: 23 }, "prop", "Blue cup"],
  ["a sound in Audio, which keeps the words", { row: "R2", cell: "narration", words: "rain", from: 21, to: 25 }, "sound", "heavy rain"],
  ["a Location in Visual", { row: "R1", cell: "visual", words: "lamp", from: 2, to: 6 }, "location", "Lamp"]
] as const) {
  test(`tagging one occurrence, ${label}, matches standalone in one update with its entry, and one Undo step gives the words back`, t => {
    const [writer, peer] = pair(ONE_ROWS);
    t.after(() => { writer.close(); peer.close(); });
    const before = texts(writer), expected = standaloneOne(before, occurrence, cat, name);
    let outcome: ReturnType<typeof tagOne> | undefined;
    const updates = updatesOf(writer, () => { outcome = tagOne(writer, occurrence, cat, name); });
    assert.deepEqual(outcome, { kind: "written", hits: 1 });
    assert.equal(updates.length, 1);
    assert.deepEqual(texts(writer), expected);
    assert.deepEqual(entries(writer).filter(entry => entry === cat + ":" + name), [cat + ":" + name]);
    Y.applyUpdate(peer.ydoc, updates[0] as Uint8Array, "peer");
    assert.deepEqual(peer.document(), writer.document());
    assert.equal(writer.commands.undo().kind, "written");
    assert.deepEqual(texts(writer), before);
    assert.deepEqual(entries(writer).filter(entry => entry === cat + ":" + name), [cat + ":" + name]);
    assert.equal(writer.commands.undo().kind, "unchanged");
    assert.equal(writer.commands.redo().kind, "written");
    assert.deepEqual(texts(writer), expected);
    noticeDeliver(writer, peer);
    assert.deepEqual(peer.document(), writer.document());
  });
}

test("tagging one occurrence writes nothing for part of a word, a tagged mention, or text that changed since it was shown, as standalone finds nothing", t => {
  const [writer] = pair([{ id: "R1", visualText: "Wide", audioText: "The lamp and " + tag("prop", "Lamp", "lamp") }]);
  t.after(() => writer.close());
  const before = writer.document();
  for (const [occurrence, text] of [
    [{ row: "R1", cell: "narration", words: "lam", from: 4, to: 7 }, undefined],
    [{ row: "R1", cell: "narration", words: "lamp", from: 13, to: 17 }, undefined],
    [{ row: "R1", cell: "narration", words: "lamp", from: 4, to: 8 }, "The lamp and lamp now"],
    [{ row: "R9", cell: "narration", words: "lamp", from: 4, to: 8 }, "The lamp"]
  ] as const) {
    const { html } = tagFieldOccurrences(String(before.rows[0]?.audioText), occurrence.words, "prop", "Lamp", false,
      { from: occurrence.from, to: occurrence.to }, readers, () => null);
    if (!text && occurrence.row === "R1") assert.equal(html, before.rows[0]?.audioText, "standalone finds nothing either");
    assert.deepEqual(tagOne(writer, occurrence, "prop", "Lamp", text), { kind: "unchanged" });
  }
  assert.equal(writer.captureTagOccurrence({ row: "R1", cell: "narration", words: "", text: "The lamp", from: 0, to: 3 }), null);
  assert.deepEqual(writer.document(), before);
  assert.equal(writer.commands.undo().kind, "unchanged");
});

for (const inside of [true, false]) {
  test(`tagging one occurrence while a co-writer types ${inside ? "inside the mention" : "elsewhere in the cell"} keeps both edits on both copies, ` +
    "and Undo leaves the co-writer's", t => {
    const [writer, peer] = pair(ONE_ROWS);
    t.after(() => { writer.close(); peer.close(); });
    assert.equal(peer.commands.typeText(noticeRange(peer, "R1", "narration", inside ? 6 : 0), inside ? "X" : "So ", {}).kind, "written");
    assert.deepEqual(tagOne(writer, { row: "R1", cell: "narration", words: "lamp", from: 4, to: 8 }, "prop", "Lamp"), { kind: "written", hits: 1 });
    noticeDeliver(peer, writer);
    noticeDeliver(writer, peer);
    assert.deepEqual(peer.document(), writer.document());
    const audio = texts(writer)[0]?.[2];
    assert.equal(audio, inside ? "The " + tag("prop", "Lamp", "laXmp") + " glows, the <strong>mug</strong> waits"
      : "So The " + tag("prop", "Lamp", "lamp") + " glows, the <strong>mug</strong> waits");
    assert.equal(writer.commands.undo().kind, "written");
    noticeDeliver(writer, peer);
    assert.deepEqual(peer.document(), writer.document());
    assert.equal(texts(writer)[0]?.[2], (inside ? "The laXmp" : "So The lamp") + " glows, the <strong>mug</strong> waits");
  });
}

for (const { label, rows, phrase, glue, visualGlue } of JOINED) {
  for (const cell of ["visual", "narration"] as const) {
    for (const writerFirst of [true, false]) {
      test(`tagging one ${cell} occurrence across ${label} while a co-writer unjoins converges with every letter kept, ` +
        (writerFirst ? "writer" : "co-writer") + " delivered first", t => {
        const [writer, peer] = joinedCopies(rows, glue, visualGlue);
        t.after(() => { writer.close(); peer.close(); });
        const kept = letters(writer), text = shownText(writer, "J1", cell), from = text.toLowerCase().indexOf(phrase);
        assert.ok(from >= 0);
        const before = texts(writer), expected = standaloneOne(before, { row: "J1", cell, words: phrase, from, to: from + phrase.length }, "gear", phrase);
        assert.equal(peer.commands.unjoinRow(rows[1]?.id ?? "").kind, "written");
        assert.deepEqual(tagOne(writer, { row: "J1", cell, words: phrase, from, to: from + phrase.length }, "gear", phrase), { kind: "written", hits: 1 });
        assert.deepEqual(texts(writer), expected);
        if (writerFirst) { noticeDeliver(writer, peer); noticeDeliver(peer, writer); } else { noticeDeliver(peer, writer); noticeDeliver(writer, peer); }
        assert.deepEqual(peer.document(), writer.document());
        assert.equal(letters(writer), kept);
        assert.match(JSON.stringify(texts(writer)), /data-tag-cat=\\"gear\\"/);
        assert.equal(writer.commands.undo().kind, "written");
        noticeDeliver(writer, peer);
        assert.deepEqual(peer.document(), writer.document());
        assert.doesNotMatch(JSON.stringify(texts(writer)), /data-tag-cat=\\"gear\\"/);
        assert.equal(letters(writer), kept);
        assert.equal(writer.document().rows.length, 2);
      });
    }
  }
}

const PICTURE_SHA = "b".repeat(64);
const PICTURE = '<img class="comment-img" data-blob="' + PICTURE_SHA + '" data-w="10" data-h="10" data-mime="image/png">';

function insertPicture(copy: Copy, beat: string, cell: Cell, at: number) {
  assert.equal(copy.commands.replaceText(noticeRange(copy, beat, cell, at), [
    { atom: "image", ref: { sha256: PICTURE_SHA, width: 10, height: 10, mime: "image/png" }, text: "", marks: {} }
  ]).kind, "written");
}

const PICTURED: { readonly label: string; readonly rows: Row[]; readonly phrase: string; readonly at: readonly [string, number]; readonly tagged: string }[] = [
  { label: "two members, the picture right after the separator", phrase: "red cup", at: ["J2", 0],
    tagged: tag("prop", "red cup", "red ") + PICTURE + tag("prop", "red cup", "cup"), rows: [
      { id: "J1", visualText: "red", audioText: "red" }, { id: "J2", visualText: "cup", audioText: "cup" }
    ] },
  { label: "two members, the picture right before the separator", phrase: "red cup", at: ["J1", 5],
    tagged: "a " + tag("prop", "red cup", "red") + PICTURE + tag("prop", "red cup", " cup") + " on", rows: [
      { id: "J1", visualText: "a red", audioText: "a red" }, { id: "J2", visualText: "cup on", audioText: "cup on" }
    ] },
  { label: "three members, the picture inside the first member's word", phrase: "red cup lid", at: ["J1", 2],
    tagged: tag("prop", "red cup lid", "re") + PICTURE + tag("prop", "red cup lid", "d cup lid"), rows: [
      { id: "J1", visualText: "red", audioText: "red" }, { id: "J2", visualText: "cup", audioText: "cup" }, { id: "J3", visualText: "lid", audioText: "lid" }
    ] },
  { label: "three members, the picture inside the middle member", phrase: "red cup lid", at: ["J2", 1],
    tagged: tag("prop", "red cup lid", "red c") + PICTURE + tag("prop", "red cup lid", "up lid"), rows: [
      { id: "J1", visualText: "red", audioText: "red" }, { id: "J2", visualText: "cup", audioText: "cup" }, { id: "J3", visualText: "lid", audioText: "lid" }
    ] }
];

for (const { label, rows, phrase, at: [beat, offset], tagged } of PICTURED) {
  const pictured = () => joinedCopies(rows, " ", " ", copy => {
    for (const cell of ["visual", "narration"] as const) insertPicture(copy, beat, cell, offset);
  });

  test(`a mention across ${label} is tagged around the picture in both columns as standalone, with the count offered written`, t => {
    const [writer, peer] = pictured();
    t.after(() => { writer.close(); peer.close(); });
    const before = texts(writer), offered = offeredCount(writer, phrase), expected = [["J1", tagged, tagged]];
    assert.equal(offered, 2);
    assert.ok(before[0]?.slice(1).every(html => html.split(PICTURE).length === 2));
    let outcome: ReturnType<typeof tagPhrase> | undefined;
    const updates = updatesOf(writer, () => { outcome = tagPhrase(writer, phrase, "prop", phrase); });
    assert.deepEqual(outcome, { kind: "written", hits: offered });
    assert.equal(updates.length, 1);
    assert.deepEqual(texts(writer), expected);
    assert.ok(texts(writer)[0]?.slice(1).every(html => html.split(PICTURE).length === 2));
    assert.equal(offeredCount(writer, phrase), 0);
    noticeDeliver(writer, peer);
    assert.deepEqual(peer.document(), writer.document());
    assert.equal(writer.commands.undo().kind, "written");
    assert.deepEqual(texts(writer), before);
    noticeDeliver(writer, peer);
    assert.deepEqual(peer.document(), writer.document());
  });

  test(`Tag all mentions and Find's tag write every Visual mention they count across ${label}`, t => {
    const [writer, peer] = pictured();
    t.after(() => { writer.close(); peer.close(); });
    const shown = offeredCount(writer, phrase, ["visual"]), expected = [["J1", tagged]];
    assert.equal(shown, 1);
    for (const copy of [writer, peer]) {
      const receipt = copy.captureBulkTags(copy.document().rows, phrase, false);
      assert.equal(receipt?.hits, shown);
      assert.deepEqual(copy.commands.tagRanges(receipt as NonNullable<typeof receipt>, "prop", phrase), { kind: "written", hits: shown });
      assert.deepEqual(texts(copy).map(([id, visual]) => [id, visual]), expected);
    }
  });
}

function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

test("for generated joined rows and separators, every caller is offered exactly the mentions it then writes, and tagging changes no letter", () => {
  const words = ["red", "cup", "red cup", "a red", "cup on", "lid", "Red Cup", ""];
  const glues = [" ", "", " red ", " cup ", " red cup ", "x", ", ", " a "];
  let offered = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const random = seeded(seed), pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)] as T;
    const rows: Row[] = Array.from({ length: 2 + Math.floor(random() * 3) }, (_, index) => ({ id: "G" + index, visualText: pick(words), audioText: pick(words) }));
    for (const kind of ["field", "visual"] as const) {
      const [writer, peer] = pair(rows);
      try {
        for (const [index, row] of rows.entries()) {
          if (index) assert.equal(writer.commands.joinRow(row.id, rows[index - 1]?.id ?? "", pick(glues)).kind, "written");
        }
        const beats = declareNativeRoots(writer.ydoc).beats;
        writer.ydoc.transact(() => {
          for (const row of rows.slice(1)) {
            const record = beats.get(row.id), join = nativeJoinOf(record);
            if (record && join) writeNativeSeparator(record, join, true, pick([...glues, "\n"]));
          }
        });
        const before = texts(writer), plain = before.map(([, visual, audio]) => [plainText(visual), plainText(audio)]);
        const receipt = kind === "field" ? writer.captureTagMentions(writer.document().rows, "red cup") : writer.captureBulkTags(writer.document().rows, "red cup", false);
        assert.ok(receipt);
        const outcome = writer.commands.tagRanges(receipt, "prop", "red cup");
        const label = `seed ${seed}, ${kind}: ${JSON.stringify(plain)}`;
        assert.deepEqual(outcome, receipt.hits ? { kind: "written", hits: receipt.hits } : { kind: "unchanged" }, label);
        assert.deepEqual(texts(writer).map(([, visual, audio]) => [plainText(visual), plainText(audio)]), plain, label);
        offered += receipt.hits;
        noticeDeliver(writer, peer);
        assert.deepEqual(peer.document(), writer.document(), label);
        if (receipt.hits) assert.equal(writer.commands.undo().kind, "written", label);
        assert.deepEqual(texts(writer), before, label);
      } finally { writer.close(); peer.close(); }
    }
  }
  assert.ok(offered > 60);
});

const SAME_MOMENT: Row[] = [{ id: "J1", visualText: "red", audioText: "the red" }, { id: "J2", visualText: "cup", audioText: "cup now" }];

function plainText(html: string): string {
  return scriptCellOf(html).map(run => run.atom ? "" : run.text).join("");
}

for (const writerFirst of [true, false]) {
  const order = (writerFirst ? "writer" : "co-writer") + " delivered first";
  const exchange = (writer: Copy, peer: Copy) => {
    if (writerFirst) { noticeDeliver(writer, peer); noticeDeliver(peer, writer); } else { noticeDeliver(peer, writer); noticeDeliver(writer, peer); }
  };

  test("two writers tagging the same mention across a separator at once keep the separator once, and both Undos give back the row, " + order, t => {
    const [writer, peer] = joinedCopies(SAME_MOMENT, " ", "\n");
    t.after(() => { writer.close(); peer.close(); });
    const before = texts(writer);
    assert.deepEqual(before.map(([, visual, audio]) => [plainText(visual), plainText(audio)]), [["red\ncup", "the red cup now"]]);
    assert.deepEqual(tagPhrase(writer, "red cup", "prop", "red cup"), { kind: "written", hits: 1 });
    assert.deepEqual(tagPhrase(peer, "red cup", "prop", "red cup"), { kind: "written", hits: 1 });
    exchange(writer, peer);
    assert.deepEqual(peer.document(), writer.document());
    assert.deepEqual(texts(writer), [["J1", "red<br>cup", "the " + tag("prop", "red cup", "red cup") + " now"]]);
    assert.equal(writer.commands.undo().kind, "written");
    assert.equal(peer.commands.undo().kind, "written");
    exchange(writer, peer);
    assert.deepEqual(peer.document(), writer.document());
    assert.deepEqual(texts(writer), before);
  });

  test("two writers tagging the same mention across an edited Visual separator at once keep every letter once and agree, " + order, t => {
    const [writer, peer] = joinedCopies(SAME_MOMENT, " ", " ");
    t.after(() => { writer.close(); peer.close(); });
    const kept = letters(writer);
    assert.deepEqual(tagPhrase(writer, "red cup", "prop", "red cup"), { kind: "written", hits: 2 });
    assert.deepEqual(tagPhrase(peer, "red cup", "prop", "red cup"), { kind: "written", hits: 2 });
    exchange(writer, peer);
    assert.deepEqual(peer.document(), writer.document());
    assert.deepEqual(texts(writer), [["J1", tag("prop", "red cup", "red cup"), "the " + tag("prop", "red cup", "red cup") + " now"]]);
    assert.equal(writer.commands.undo().kind, "written");
    assert.equal(peer.commands.undo().kind, "written");
    exchange(writer, peer);
    assert.deepEqual(peer.document(), writer.document());
    assert.equal(letters(writer), kept);
    assert.equal(plainText(texts(writer)[0]?.[2] ?? ""), "the red cup now");
  });

  test("two writers tagging the same mention across a separator in different categories at once keep the separator once, " + order, t => {
    const [writer, peer] = joinedCopies(SAME_MOMENT, " ", "\n");
    t.after(() => { writer.close(); peer.close(); });
    assert.deepEqual(tagPhrase(writer, "red cup", "prop", "red cup"), { kind: "written", hits: 1 });
    assert.deepEqual(tagPhrase(peer, "red cup", "location", "red cup"), { kind: "written", hits: 1 });
    exchange(writer, peer);
    assert.deepEqual(peer.document(), writer.document());
    assert.equal(plainText(texts(writer)[0]?.[2] ?? ""), "the red cup now");
  });

  test("tagging a mention across a separator while a co-writer types at the end of the first member keeps the separator after the letter, " + order, t => {
    const [writer, peer] = joinedCopies(SAME_MOMENT, " ", "\n");
    t.after(() => { writer.close(); peer.close(); });
    assert.deepEqual(tagPhrase(writer, "red cup", "prop", "red cup"), { kind: "written", hits: 1 });
    assert.equal(peer.commands.typeText(noticeRange(peer, "J1", "narration", 7), "X", {}).kind, "written");
    exchange(writer, peer);
    assert.deepEqual(peer.document(), writer.document());
    assert.deepEqual(texts(writer).map(([, visual, audio]) => [visual, plainText(audio)]), [["red<br>cup", "the redX cup now"]]);
    assert.equal(writer.commands.undo().kind, "written");
    exchange(writer, peer);
    assert.deepEqual(peer.document(), writer.document());
    assert.deepEqual(texts(writer), [["J1", "red<br>cup", "the redX cup now"]]);
  });

  test("two writers replacing the same words across a separator at once with Find both write them, " + order, t => {
    const [writer, peer] = joinedCopies(SAME_MOMENT, " ", "\n");
    t.after(() => { writer.close(); peer.close(); });
    const hits = [{ row: "J1", cell: "narration", start: 4, end: 11, projected: true }] as const;
    assert.equal(writer.commands.replaceAll(hits, "blue mug").kind, "written");
    assert.equal(peer.commands.replaceAll(hits, "blue mug").kind, "written");
    exchange(writer, peer);
    assert.deepEqual(peer.document(), writer.document());
    assert.equal(plainText(texts(writer)[0]?.[2] ?? ""), "the blue mugblue mug now");
  });
}

const ITEM_ID = (copy: Copy) => copy.document().productionTags.find(entry => entry?.name === "red cup")?.id ?? "";

for (const [label, change, audio] of [
  ["renaming it to a ruled name rewrites the words and the separator inside them",
    (copy: Copy) => copy.commands.changeRegistry({ kind: "set", collection: "tags", ids: [ITEM_ID(copy)], fields: { name: "Blue mug" } }),
    "the " + tag("prop", "Blue mug", "Blue mug") + " now"],
  ["a case-only rename keeps the words and the separator",
    (copy: Copy) => copy.commands.changeRegistry({ kind: "set", collection: "tags", ids: [ITEM_ID(copy)], fields: { name: "Red Cup" } }),
    "the " + tag("prop", "Red Cup", "red cup") + " now"],
  ["removing its labels leaves the separator plain",
    (copy: Copy) => copy.commands.changeRegistry({ kind: "untag", tags: [{ cat: "prop", name: "red cup" }], ids: [], attribution: { by: "Writer", at: "2026-12-10T10:00:00.000Z" } }),
    "the red cup now"],
  ["Edit tag to another category keeps it one tag",
    (copy: Copy) => copy.commands.changeTag({ beat: "J1", cell: "narration" }, { id: namedTagId("prop", "red cup"), start: 4, end: 11, depth: 0, cat: "sound", name: "red cup", words: "red cup" }),
    "the " + tag("sound", "red cup", "red cup") + " now"],
  ["Edit tag to a ruled item rewrites the words and the separator inside them",
    (copy: Copy) => copy.commands.changeTag({ beat: "J1", cell: "narration" }, { id: namedTagId("prop", "red cup"), start: 4, end: 11, depth: 0, cat: "gear", name: "Torch", words: "red cup", completion: "Torch" }),
    "the " + tag("gear", "Torch", "Torch") + " now"]
] as const) {
  test("a mention tagged across a separator: " + label + ", on both copies, and Undo gives the tag back", t => {
    const [writer, peer] = joinedCopies(SAME_MOMENT, " ", "\n");
    t.after(() => { writer.close(); peer.close(); });
    assert.deepEqual(tagPhrase(writer, "red cup", "prop", "red cup"), { kind: "written", hits: 1 });
    noticeDeliver(writer, peer);
    const tagged = texts(writer);
    assert.deepEqual(tagged, [["J1", "red<br>cup", "the " + tag("prop", "red cup", "red cup") + " now"]]);
    assert.equal((change as (copy: Copy) => { kind: string })(writer).kind, "written");
    noticeDeliver(writer, peer);
    assert.deepEqual(texts(peer), [["J1", "red<br>cup", audio]]);
    assert.deepEqual(peer.document(), writer.document());
    assert.equal(writer.commands.undo().kind, "written");
    noticeDeliver(writer, peer);
    assert.deepEqual(texts(peer), tagged);
  });
}

const UNTAG_ROWS: Row[] = [
  { id: "R1", visualText: tag("prop", "Rope", "the " + tag("prop", "Lamp", "Lamp")) + " and " + tag("prop", "lamp", "old " + tag("prop", "Case", "case")),
    audioText: "A " + tag("prop", "Lamp", "Lamp") + " hums." },
  { id: "R2", visualText: tag("gear", "Lamp", "Lamp") + " stays", audioText: "Nothing" },
  { id: "R3", visualText: "Plain", audioText: cue("SFX: Boom") + "<br>Then " + tag("sound", "Boom", "boom") + "<br>" + cue("SFX: Hiss") }
];

const UNTAG_TAGS = [
  { id: "t_lamp", name: "Lamp", cat: "prop" }, { id: "t_rope", name: "Rope", cat: "prop" }, { id: "t_case", name: "Case", cat: "prop" },
  { id: "t_glamp", name: "Lamp", cat: "gear" }, { id: "t_boom", name: "Boom", cat: "sound" }
];

test("removing an item's labels clears only its applications in both columns, as standalone, in one update and one Undo step", t => {
  const [writer, peer] = pair(UNTAG_ROWS, UNTAG_TAGS);
  t.after(() => { writer.close(); peer.close(); });
  const before = texts(writer), expected = standaloneUntagged(before, [{ cat: "prop", name: "Lamp" }]);
  const rope = keysOf(writer, "Rope"), cases = keysOf(writer, "Case"), gear = keysOf(writer, "gear:");
  let outcome: unknown;
  const updates = updatesOf(writer, () => {
    outcome = writer.commands.changeRegistry({ kind: "untag", tags: [{ cat: "prop", name: "lamp" }], ids: [], attribution: { by: "Writer", at: "2026-12-10T10:00:00.000Z" } });
  });
  assert.deepEqual(outcome, { kind: "written" });
  assert.equal(updates.length, 1);
  assert.deepEqual(texts(writer), expected);
  assert.deepEqual(texts(writer)[0]?.slice(1), [tag("prop", "Rope", "the Lamp") + " and old " + tag("prop", "Case", "case"), "A Lamp hums."]);
  assert.deepEqual([keysOf(writer, "Rope"), keysOf(writer, "Case"), keysOf(writer, "gear:")], [rope, cases, gear]);
  assert.deepEqual(keysOf(writer, "prop:Lamp").concat(keysOf(writer, "prop:lamp")), []);
  assert.ok(entries(writer).includes("prop:Lamp"));
  assert.equal(writer.document().rows[0]?.updatedBy, "Writer");
  noticeDeliver(writer, peer);
  assert.deepEqual(peer.document(), writer.document());
  assert.equal(writer.commands.undo().kind, "written");
  assert.deepEqual(texts(writer), before);
  noticeDeliver(writer, peer);
  assert.deepEqual(peer.document(), writer.document());
  assert.equal(writer.commands.redo().kind, "written");
  noticeDeliver(writer, peer);
  assert.deepEqual(texts(peer), expected);
});

test("removing a Music/SFX item's labels takes the cue off its cue lines, as standalone", t => {
  const [writer] = pair(UNTAG_ROWS, UNTAG_TAGS);
  t.after(() => writer.close());
  const before = texts(writer), expected = standaloneUntagged(before, [{ cat: "sound", name: "Boom" }]);
  assert.deepEqual(writer.commands.changeRegistry({ kind: "untag", tags: [{ cat: "sound", name: "Boom" }], ids: [] }), { kind: "written" });
  assert.deepEqual(texts(writer), expected);
  assert.equal(texts(writer)[2]?.[2], "SFX: Boom<br>Then boom<br>" + cue("SFX: Hiss"));
  assert.equal(writer.commands.undo().kind, "written");
  assert.deepEqual(texts(writer), before);
});

const CUE_ROWS: Row[] = [
  { id: "C1", visualText: "Wide", audioText: cue("SFX: Boom") + "<br>Then " + tag("sound", "Boom", "boom") },
  { id: "C2", visualText: "Close", audioText: cue("SFX: boom") },
  { id: "C3", visualText: cue("SFX: Boom"), audioText: "Quiet" },
  { id: "C4", visualText: "Plain", audioText: cue("SFX: Hiss") + "<br>" + tag("prop", "Lamp", "Lamp") }
];

const CUE_TAGS = [{ id: "t_boom", name: "Boom", cat: "sound" }, { id: "t_hiss", name: "Hiss", cat: "sound" }, { id: "t_lamp", name: "Lamp", cat: "prop" }];

test("removing a sound clears its cue lines with no label, in every beat and both columns, as standalone, in one update", t => {
  const [writer, peer] = pair(CUE_ROWS, CUE_TAGS);
  t.after(() => { writer.close(); peer.close(); });
  const before = texts(writer), expected = standaloneUntagged(before, [{ cat: "sound", name: "Boom" }]);
  assert.notDeepEqual(expected, before);
  let outcome: unknown;
  const updates = updatesOf(writer, () => { outcome = writer.commands.changeRegistry({ kind: "untag", tags: [{ cat: "sound", name: "Boom" }], ids: [] }); });
  assert.deepEqual(outcome, { kind: "written" });
  assert.equal(updates.length, 1);
  assert.deepEqual(texts(writer), expected);
  assert.deepEqual(texts(writer).map(([, visual, audio]) => [visual, audio]), [
    ["Wide", "SFX: Boom<br>Then boom"], ["Close", "SFX: boom"], ["SFX: Boom", "Quiet"], before[3]?.slice(1)
  ]);
  Y.applyUpdate(peer.ydoc, updates[0] as Uint8Array, "peer");
  assert.deepEqual(peer.document(), writer.document());
  assert.equal(writer.commands.undo().kind, "written");
  assert.deepEqual(texts(writer), before);
  assert.equal(writer.commands.redo().kind, "written");
  assert.deepEqual(texts(writer), expected);
});

test("removing a sound whose only mention is one cue line clears that cue and leaves other tags, as standalone", t => {
  const [writer] = pair(CUE_ROWS, CUE_TAGS);
  t.after(() => writer.close());
  const before = texts(writer), expected = standaloneUntagged(before, [{ cat: "sound", name: "Hiss" }]);
  assert.deepEqual(writer.commands.changeRegistry({ kind: "untag", tags: [{ cat: "sound", name: "Hiss" }], ids: [] }), { kind: "written" });
  assert.deepEqual(texts(writer), expected);
  assert.equal(texts(writer)[3]?.[2], "SFX: Hiss<br>" + tag("prop", "Lamp", "Lamp"));
  assert.deepEqual(texts(writer).slice(0, 3), before.slice(0, 3));
});

test("deleting a sound with only cue mentions clears them and removes the entry in one update", t => {
  const [writer, peer] = pair(CUE_ROWS, CUE_TAGS);
  t.after(() => { writer.close(); peer.close(); });
  const before = texts(writer), registry = entries(writer), expected = standaloneUntagged(before, [{ cat: "sound", name: "Hiss" }]);
  let outcome: unknown;
  const updates = updatesOf(writer, () => { outcome = writer.commands.changeRegistry({ kind: "untag", tags: [{ cat: "sound", name: "Hiss" }], ids: ["t_hiss"] }); });
  assert.deepEqual(outcome, { kind: "written" });
  assert.equal(updates.length, 1);
  assert.deepEqual([texts(writer), entries(writer)], [expected, registry.filter(entry => entry !== "sound:Hiss")]);
  Y.applyUpdate(peer.ydoc, updates[0] as Uint8Array, "peer");
  assert.deepEqual(peer.document(), writer.document());
  assert.equal(writer.commands.undo().kind, "written");
  assert.deepEqual([texts(writer), entries(writer)], [before, registry]);
});

test("removing a sound clears cue lines in each member of a joined Audio row, as untagging before the join does", () => {
  const results = (["join first", "untag first"] as const).map(order => {
    const [writer] = pair(CUE_ROWS, CUE_TAGS);
    try {
      const join = () => assert.equal(writer.commands.joinRow("C2", "C1", " ").kind, "written");
      const untag = () => assert.deepEqual(writer.commands.changeRegistry({ kind: "untag", tags: [{ cat: "sound", name: "Boom" }], ids: [] }), { kind: "written" });
      if (order === "join first") { join(); untag(); } else { untag(); join(); }
      return writer.document().rows.map(row => [row.id, String(row.visualText ?? ""), String(row.audioText ?? "")]);
    } finally { writer.close(); }
  });
  assert.deepEqual(results[0], results[1]);
  assert.ok(!(results[0] ?? []).some(([, visual, audio]) => /SFX: [Bb]oom<\/span>/.test(String(visual) + String(audio))));
});

test("deleting labelled entries removes their labels and the entries in one update, and Undo brings both back", t => {
  const [writer, peer] = pair(UNTAG_ROWS, UNTAG_TAGS);
  t.after(() => { writer.close(); peer.close(); });
  const before = texts(writer), registry = entries(writer);
  const tags = [{ cat: "prop", name: "Lamp" }, { cat: "prop", name: "Case" }];
  const expected = standaloneUntagged(before, tags);
  let outcome: unknown;
  const updates = updatesOf(writer, () => { outcome = writer.commands.changeRegistry({ kind: "untag", tags, ids: ["t_lamp", "t_case"] }); });
  assert.deepEqual(outcome, { kind: "written" });
  assert.equal(updates.length, 1);
  assert.deepEqual(texts(writer), expected);
  assert.deepEqual(entries(writer), registry.filter(entry => entry !== "prop:Lamp" && entry !== "prop:Case"));
  Y.applyUpdate(peer.ydoc, updates[0] as Uint8Array, "peer");
  assert.deepEqual(peer.document(), writer.document());
  assert.equal(writer.commands.undo().kind, "written");
  assert.deepEqual([texts(writer), entries(writer)], [before, registry]);
  noticeDeliver(writer, peer);
  assert.deepEqual(peer.document(), writer.document());
});

test("bad untag requests write nothing", t => {
  const [writer] = pair(UNTAG_ROWS, UNTAG_TAGS);
  t.after(() => writer.close());
  const before = writer.document();
  for (const change of [
    { kind: "untag", tags: [], ids: [] }, { kind: "untag", tags: [{ cat: "nope", name: "Lamp" }], ids: [] },
    { kind: "untag", tags: [{ cat: "prop", name: "Lamp" }], ids: ["t_lamp", "t_lamp"] },
    { kind: "untag", tags: [{ cat: "prop", name: "Lamp" }], ids: [], attribution: { by: 1 } }
  ]) assert.equal(writer.commands.changeRegistry(change as Parameters<Copy["commands"]["changeRegistry"]>[0]).kind, "refused");
  assert.deepEqual(writer.commands.changeRegistry({ kind: "untag", tags: [{ cat: "prop", name: "Lamp" }], ids: ["t_missing"] }), { kind: "refused", reason: "missing" });
  assert.deepEqual(writer.document(), before);
  assert.equal(writer.commands.undo().kind, "unchanged");
});

for (const writerFirst of [true, false]) {
  test("removing labels while a co-writer types inside one and tags another mention converges, " + (writerFirst ? "writer" : "co-writer") + " delivered first", t => {
    const [writer, peer] = pair(UNTAG_ROWS, UNTAG_TAGS);
    t.after(() => { writer.close(); peer.close(); });
    const inside = withTagStack({}, [namedTagId("prop", "Lamp")]);
    assert.equal(peer.commands.typeText(noticeRange(peer, "R1", "narration", 4), "X", inside).kind, "written");
    assert.equal(peer.commands.formatText(noticeRange(peer, "R3", "visual", 0, 5), { kind: "tag", id: "t:prop:Lamp", on: true }).kind, "written");
    assert.deepEqual(writer.commands.changeRegistry({ kind: "untag", tags: [{ cat: "prop", name: "Lamp" }], ids: [] }), { kind: "written" });
    if (writerFirst) { noticeDeliver(writer, peer); noticeDeliver(peer, writer); } else { noticeDeliver(peer, writer); noticeDeliver(writer, peer); }
    assert.deepEqual(peer.document(), writer.document());
    const [r1, , r3] = texts(writer);
    assert.equal(r1?.[2], "A LaXmp hums.");
    assert.equal(r3?.[1], tag("prop", "Lamp", "Plain"));
    assert.equal(writer.commands.undo().kind, "written");
    noticeDeliver(writer, peer);
    assert.deepEqual(peer.document(), writer.document());
    assert.equal(texts(writer)[0]?.[2], "A " + tag("prop", "Lamp", "LaXmp") + " hums.");
    assert.equal(texts(writer)[2]?.[1], tag("prop", "Lamp", "Plain"));
  });

  test("removing labels while a co-writer inserts a plain letter inside one keeps every letter and converges, as the one-label untag does, " +
    (writerFirst ? "writer" : "co-writer") + " delivered first", () => {
    const results = (["untag", "one label"] as const).map(kind => {
      const [writer, peer] = pair(UNTAG_ROWS, UNTAG_TAGS);
      try {
        assert.equal(peer.commands.typeText(noticeRange(peer, "R1", "narration", 4), "X", {}).kind, "written");
        const outcome = kind === "untag" ? writer.commands.changeRegistry({ kind: "untag", tags: [{ cat: "prop", name: "Lamp" }], ids: [] })
          : writer.commands.formatText(noticeRange(writer, "R1", "narration", 2, 6), { kind: "tag", id: namedTagId("prop", "Lamp"), on: false });
        assert.equal(outcome.kind, "written");
        if (writerFirst) { noticeDeliver(writer, peer); noticeDeliver(peer, writer); } else { noticeDeliver(peer, writer); noticeDeliver(writer, peer); }
        assert.deepEqual(peer.document(), writer.document());
        return texts(writer)[0]?.[2] ?? "";
      } finally { writer.close(); peer.close(); }
    });
    assert.equal(scriptCellOf(results[0] ?? "").map(run => run.atom ? "" : run.text).join(""), "A LaXmp hums.");
    assert.equal(results[0], results[1]);
  });
}

test("a co-writer's Undo of their own tag still works after another writer removed an item's labels", t => {
  const [writer, peer] = pair(UNTAG_ROWS, UNTAG_TAGS);
  t.after(() => { writer.close(); peer.close(); });
  assert.equal(peer.commands.formatText(noticeRange(peer, "R1", "narration", 0, 1), { kind: "tag", id: "t:prop:Rope", on: true }).kind, "written");
  noticeDeliver(peer, writer);
  assert.deepEqual(writer.commands.changeRegistry({ kind: "untag", tags: [{ cat: "prop", name: "Lamp" }], ids: [] }), { kind: "written" });
  noticeDeliver(writer, peer);
  assert.equal(texts(peer)[0]?.[2], tag("prop", "Rope", "A") + " Lamp hums.");
  assert.equal(peer.commands.undo().kind, "written");
  noticeDeliver(peer, writer);
  assert.deepEqual(peer.document(), writer.document());
  assert.equal(texts(writer)[0]?.[2], "A Lamp hums.");
});

for (const route of ["Tag all mentions", "Find"]) {
  test(route + ": undoing a move then a bulk tag preserves the created entry's position on both copies", t => {
    const tags = ["Alpha", "Zulu"].map(name => ({ id: "t_" + name.toLowerCase(), cat: "prop", name, status: "needed", owner: "", notes: "" }));
    const [writer, peer] = pair([{ id: "a", visualText: "Lamp", audioText: "" }], tags);
    t.after(() => { writer.close(); peer.close(); });
    const check = (order: string[]) => {
      noticeDeliver(writer, peer);
      assert.deepEqual(writer.document().productionTags.map(entry => entry?.name), order);
      assert.deepEqual(peer.document(), writer.document());
    };
    const initial = ["Alpha", "Zulu", "Lamp"], moved = ["Lamp", "Alpha", "Zulu"];
    const receipt = route === "Find" ? writer.captureBulkTags(writer.document().rows, "Lamp", false)
      : writer.captureTagRanges(mentions(writer, "Lamp"), phraseCheck("Lamp"));
    assert.ok(receipt);
    assert.equal(writer.commands.tagRanges(receipt, "prop", "Lamp").kind, "written");
    check(initial);
    const id = writer.document().productionTags[2]?.id;
    assert.ok(id);
    assert.equal(writer.commands.changeRegistry({ kind: "move", collection: "tags", id, before: "t_alpha" }).kind, "written");
    check(moved);
    assert.equal(writer.commands.undo().kind, "written");
    check(initial);
    assert.equal(writer.commands.undo().kind, "written");
    check(initial);
    assert.equal(writer.document().rows[0]?.visualText, "Lamp");
    assert.equal(writer.commands.redo().kind, "written");
    check(initial);
    assert.equal(writer.commands.redo().kind, "written");
    check(moved);
  });
}
