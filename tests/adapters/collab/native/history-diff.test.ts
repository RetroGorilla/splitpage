import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { diffNativeSnapshots } from "../../../../src/adapters/collab/native/history-diff.ts";
import { declareNativeRoots } from "../../../../src/adapters/collab/native/roots.ts";
import { openNativeSession } from "../../../../src/adapters/collab/native/session.ts";
import { toHtml } from "../../../../src/core/text/html.ts";
import type { Run } from "../../../../src/core/text/runs.ts";
import { imageRecordOf } from "../../../../src/core/document/media.ts";
import type { SharedHistoryBeatDiff } from "../../../../src/application/collaboration/history-changes.ts";
import { convertedScript } from "./helpers.ts";
import { BODY_PORTS } from "./record-harness.ts";

const seedDoc = migrateRows({
  schema: 2, title: "Synthetic", docId: "d0000000000000000000000000000001",
  rows: [
    { id: "A", audioText: "alpha", visualText: "a" },
    { id: "B", audioText: "bravo", visualText: "b" },
    { id: "C", audioText: "charlie", visualText: "c" }
  ]
});
const seeded = convertedScript(seedDoc, 3000);
const baseline = Y.encodeStateAsUpdate(seeded.doc);
seeded.doc.destroy();

function anchor(session: ReturnType<typeof openNativeSession>, beat: string, from: number, to = from) {
  const out = session.commands.anchorText({ beat, cell: "narration" }, from, to);
  assert.equal(out.kind, "anchored");
  return out.range;
}

function written<T extends { kind: string }>(out: T): T {
  assert.equal(out.kind, "written");
  return out;
}

function cut(source: Y.Doc, marker: Y.Snapshot) {
  const doc = new Y.Doc({ gc: false });
  declareNativeRoots(doc);
  Y.createDocFromSnapshot(source, Y.decodeSnapshot(Y.encodeSnapshot(marker)), doc);
  assert.ok(Y.equalSnapshots(Y.snapshot(doc), marker));
  return doc;
}

function runCase(
  prepare: ((session: ReturnType<typeof openNativeSession>) => void) | null,
  action: (session: ReturnType<typeof openNativeSession>) => void
) {
  const session = openNativeSession({ kind: "state", state: baseline }, {
    actor: "Fixture", sanitize: value => BODY_PORTS.sanitize(typeof value === "string" ? value : "")
  });
  session.ydoc.clientID = 4000;
  const source = new Y.Doc({ gc: false });
  declareNativeRoots(source);
  Y.applyUpdate(source, baseline);
  session.subscribeLocalUpdates(packet => Y.applyUpdate(source, packet));
  prepare?.(session);
  const beforeMarker = Y.snapshot(source);
  action(session);
  const afterMarker = Y.snapshot(source);
  const beforeDoc = cut(source, beforeMarker);
  const afterDoc = cut(source, afterMarker);
  try {
    const result = diffNativeSnapshots(beforeDoc, afterDoc, { source, before: beforeMarker, after: afterMarker });
    const reopened = cut(source, beforeMarker);
    reopened.destroy();
    const serialized = JSON.stringify(result.diff);
    assert.equal(serialized.includes("4000"), false, "diff must never expose Yjs client IDs");
    assert.equal(serialized.includes("3000"), false, "diff must never expose seed client IDs");
    return result.diff;
  } finally {
    beforeDoc.destroy();
    afterDoc.destroy();
    source.destroy();
    session.close();
  }
}

function beatsOf(diff: ReturnType<typeof runCase>): SharedHistoryBeatDiff[] {
  return diff.entries.filter((entry): entry is SharedHistoryBeatDiff => entry.kind === "beat");
}

function plain(beat: SharedHistoryBeatDiff, field: "narration" | "visual"): string {
  return beat[field].runs.map(run => run.text).join("");
}

test("spike case 1: insert marks added narration characters inline", () => {
  const diff = runCase(null, session => {
    written(session.commands.typeText(anchor(session, "B", 2), "X", {}));
  });
  assert.equal(diff.hasChanges, true);
  const beats = beatsOf(diff);
  assert.deepEqual(beats.map(beat => [beat.id, beat.status, beat.moved]), [
    ["A", "unchanged", false],
    ["B", "changed", false],
    ["C", "unchanged", false]
  ]);
  assert.deepEqual(beats[1]?.narration.parts, [
    { kind: "same", text: "br" },
    { kind: "added", text: "X" },
    { kind: "same", text: "avo" }
  ]);
  assert.equal(beats[1]?.narration.formattingChanged, false);
  assert.equal(beats[1]?.visual.changed, false);
});

test("spike case 2: delete marks removed narration characters inline", () => {
  const diff = runCase(null, session => {
    written(session.commands.deleteText(anchor(session, "B", 1, 3)));
  });
  assert.equal(diff.hasChanges, true);
  const beats = beatsOf(diff);
  assert.deepEqual(beats.map(beat => [beat.id, beat.status, beat.moved]), [
    ["A", "unchanged", false],
    ["B", "changed", false],
    ["C", "unchanged", false]
  ]);
  assert.deepEqual(beats[1]?.narration.parts, [
    { kind: "same", text: "b" },
    { kind: "removed", text: "ra" },
    { kind: "same", text: "vo" }
  ]);
});

test("spike case 3: move plus edit marks the moved beat and its inline text change", () => {
  const diff = runCase(null, session => {
    written(session.commands.moveBlocks([{ kind: "beat", id: "C" }], { kind: "beat", id: "A" }));
    written(session.commands.typeText(anchor(session, "C", 2), "X", {}));
  });
  assert.equal(diff.hasChanges, true);
  const beats = beatsOf(diff);
  assert.deepEqual(beats.map(beat => [beat.id, beat.status, beat.moved]), [
    ["C", "changed", true],
    ["A", "unchanged", false],
    ["B", "unchanged", false]
  ]);
  assert.deepEqual(beats[0]?.narration.parts, [
    { kind: "same", text: "ch" },
    { kind: "added", text: "X" },
    { kind: "same", text: "arlie" }
  ]);
});

test("spike case 4: split plus edit marks the removed tail on the original beat and adds the new beat", () => {
  const diff = runCase(null, session => {
    written(session.commands.splitRow(anchor(session, "B", 2)));
    written(session.commands.typeText(anchor(session, "B", 1), "X", {}));
  });
  assert.equal(diff.hasChanges, true);
  const beats = beatsOf(diff);
  assert.equal(beats.length, 4);
  assert.equal(beats[0]?.id, "A");
  assert.equal(beats[0]?.status, "unchanged");
  assert.equal(beats[1]?.id, "B");
  assert.equal(beats[1]?.status, "changed");
  assert.equal(beats[1]?.moved, false);
  assert.deepEqual(beats[1]?.narration.parts, [
    { kind: "same", text: "b" },
    { kind: "added", text: "X" },
    { kind: "same", text: "r" },
    { kind: "removed", text: "avo" }
  ]);
  assert.equal(beats[2]?.status, "added");
  assert.equal(beats[2]?.moved, false);
  assert.equal(plain(beats[2] as SharedHistoryBeatDiff, "narration"), "avo");
  assert.equal(beats[3]?.id, "C");
  assert.equal(beats[3]?.status, "unchanged");
});

test("spike case 5: join shows appended narration and visual on the surviving row and marks the joined beat removed", () => {
  const diff = runCase(null, session => {
    written(session.commands.joinRow("B", "A", " "));
  });
  assert.equal(diff.hasChanges, true);
  const beats = beatsOf(diff);
  assert.deepEqual(beats.map(beat => [beat.id, beat.status, beat.moved]), [
    ["A", "changed", false],
    ["B", "removed", false],
    ["C", "unchanged", false]
  ]);
  assert.deepEqual(beats[0]?.narration.parts, [
    { kind: "same", text: "alpha" },
    { kind: "added", text: " bravo" }
  ]);
  assert.deepEqual(beats[0]?.visual.parts, [
    { kind: "same", text: "a" },
    { kind: "added", text: "\nb" }
  ]);
  assert.equal(plain(beats[1] as SharedHistoryBeatDiff, "narration"), "bravo");
  assert.equal(plain(beats[1] as SharedHistoryBeatDiff, "visual"), "b");
});

test("spike case 6: unjoin shows removed tail on the head row and marks the unjoined beat added", () => {
  const diff = runCase(
    session => { written(session.commands.joinRow("B", "A", " ")); },
    session => { written(session.commands.unjoinRow("B")); }
  );
  assert.equal(diff.hasChanges, true);
  const beats = beatsOf(diff);
  assert.deepEqual(beats.map(beat => [beat.id, beat.status, beat.moved]), [
    ["A", "changed", false],
    ["B", "added", false],
    ["C", "unchanged", false]
  ]);
  assert.deepEqual(beats[0]?.narration.parts, [
    { kind: "same", text: "alpha" },
    { kind: "removed", text: " bravo" }
  ]);
  assert.deepEqual(beats[0]?.visual.parts, [
    { kind: "same", text: "a" },
    { kind: "removed", text: "\nb" }
  ]);
  assert.equal(plain(beats[1] as SharedHistoryBeatDiff, "narration"), "bravo");
  assert.equal(plain(beats[1] as SharedHistoryBeatDiff, "visual"), "b");
});

test("spike case 7: missing beat record shows recovered narration on the receiving beat and marks the lost beat removed", () => {
  const diff = runCase(null, session => {
    session.ydoc.getMap("beats").delete("B");
  });
  assert.equal(diff.hasChanges, true);
  const beats = beatsOf(diff);
  assert.deepEqual(beats.map(beat => [beat.id, beat.status, beat.moved]), [
    ["A", "changed", false],
    ["B", "removed", false],
    ["C", "unchanged", false]
  ]);
  assert.deepEqual(beats[0]?.narration.parts, [
    { kind: "same", text: "alpha" },
    { kind: "added", text: "bravo" }
  ]);
  assert.equal(beats[0]?.visual.changed, false);
  assert.equal(plain(beats[1] as SharedHistoryBeatDiff, "narration"), "bravo");
});

test("spike case 8: format-only change marks changed formatting and keeps formatted runs", () => {
  const diff = runCase(null, session => {
    written(session.commands.formatText(anchor(session, "B", 1, 3), { kind: "plain", mark: "b", on: true }));
  });
  assert.equal(diff.hasChanges, true);
  const beats = beatsOf(diff);
  assert.deepEqual(beats.map(beat => [beat.id, beat.status, beat.moved]), [
    ["A", "unchanged", false],
    ["B", "changed", false],
    ["C", "unchanged", false]
  ]);
  assert.equal(beats[1]?.formattingChanged, true);
  assert.equal(beats[1]?.narration.formattingChanged, true);
  assert.equal(beats[1]?.narration.parts, undefined);
  assert.equal(toHtml(beats[1]?.narration.runs ?? []), "b<strong>ra</strong>vo");
  assert.equal(beats[1]?.visual.changed, false);
});

test("control: comparing a cut with itself shows no changes", () => {
  const diff = runCase(null, () => {});
  assert.equal(diff.hasChanges, false);
  assert.equal(diff.title.changed, false);
  const beats = beatsOf(diff);
  assert.deepEqual(beats.map(beat => [beat.id, beat.status, beat.moved, beat.formattingChanged, beat.narration.changed, beat.visual.changed]), [
    ["A", "unchanged", false, false, false, false],
    ["B", "unchanged", false, false, false, false],
    ["C", "unchanged", false, false, false, false]
  ]);
});

test("a packaging-only change counts as a change and lists its thumbnail picture", () => {
  const picture = { sha256: "e".repeat(64), width: 1280, height: 720, mime: "image/png" };
  const added = runCase(null, session => {
    written(session.commands.changePackaging({ kind: "addThumbnail", imageRef: picture, name: "Cover" }));
  });
  assert.equal(added.hasChanges, true);
  assert.equal(added.title.changed, false);
  assert.ok(beatsOf(added).every(beat => beat.status === "unchanged"));
  const renamed = runCase(session => {
    written(session.commands.changePackaging({ kind: "addTitle", text: "First" }));
  }, session => {
    const id = session.document().packaging?.titles[0]?.id;
    assert.ok(id);
    written(session.commands.changePackaging({ kind: "editTitle", id, text: "Second" }));
  });
  assert.equal(renamed.hasChanges, true);
  const before = new Y.Doc({ gc: false }), after = new Y.Doc({ gc: false });
  declareNativeRoots(before);
  declareNativeRoots(after);
  Y.applyUpdate(before, baseline);
  const edit = openNativeSession({ kind: "state", state: baseline }, {
    actor: "Fixture", sanitize: value => BODY_PORTS.sanitize(typeof value === "string" ? value : "")
  });
  written(edit.commands.changePackaging({ kind: "addThumbnail", imageRef: picture }));
  Y.applyUpdate(after, edit.encodeState());
  edit.close();
  try { assert.deepEqual(diffNativeSnapshots(before, after).hashes, [picture.sha256]); }
  finally { before.destroy(); after.destroy(); }
});

test("aligned narration uses Yjs paired delta identity for repeated characters", () => {
  const firstDeleted = runCase(
    session => { written(session.commands.typeText(anchor(session, "B", 5), "oo", {})); },
    session => { written(session.commands.deleteText(anchor(session, "B", 5, 6))); }
  );
  const secondDeleted = runCase(
    session => { written(session.commands.typeText(anchor(session, "B", 5), "oo", {})); },
    session => { written(session.commands.deleteText(anchor(session, "B", 6, 7))); }
  );
  assert.deepEqual(beatsOf(firstDeleted)[1]?.narration.parts, [
    { kind: "same", text: "bravo" },
    { kind: "removed", text: "o" },
    { kind: "same", text: "o" }
  ]);
  assert.deepEqual(beatsOf(secondDeleted)[1]?.narration.parts, [
    { kind: "same", text: "bravoo".slice(0, 6) },
    { kind: "removed", text: "o" }
  ]);
});

test("title, picture and unpaired legacy comparisons report their changes accurately", () => {
  const png = Uint8Array.from(Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/Z7cAAAAASUVORK5CYII=", "base64"
  ));
  const picture = imageRecordOf(png);
  assert.ok(picture);
  const diff = runCase(null, session => {
    const titleRange = session.commands.anchorText({ beat: "", cell: "title" }, 9);
    assert.equal(titleRange.kind, "anchored");
    written(session.commands.replaceTitle(titleRange.range, " revised"));
    written(session.commands.setField({ kind: "gallery", id: "A" }, { imageRef: picture }));
  });
  assert.equal(diff.hasChanges, true);
  assert.equal(diff.title.changed, true);
  assert.deepEqual(diff.title.parts, [
    { kind: "same", text: "Synthetic" },
    { kind: "added", text: " revised" }
  ]);
  const beats = beatsOf(diff);
  assert.equal(beats[0]?.status, "changed");
  assert.equal(beats[0]?.pictureChanged, true);
  assert.deepEqual(beats[0]?.imageRef, picture);

  const before = new Y.Doc({ gc: false });
  const after = new Y.Doc({ gc: false });
  declareNativeRoots(before);
  declareNativeRoots(after);
  Y.applyUpdate(before, baseline);
  const edit = openNativeSession({ kind: "state", state: baseline }, {
    actor: "Fixture", sanitize: value => BODY_PORTS.sanitize(typeof value === "string" ? value : "")
  });
  written(edit.commands.typeText(anchor(edit, "B", 2), "Z", {}));
  Y.applyUpdate(after, edit.encodeState());
  edit.close();
  try {
    const legacy = diffNativeSnapshots(before, after).diff;
    assert.equal(legacy.hasChanges, true);
    assert.deepEqual(beatsOf(legacy)[1]?.narration.parts, [
      { kind: "same", text: "br" },
      { kind: "added", text: "Z" },
      { kind: "same", text: "avo" }
    ]);
  } finally {
    before.destroy();
    after.destroy();
  }
});

test("headings track additions, renames and removals alongside beats", () => {
  const added = runCase(null, session => {
    written(session.commands.createHeading(anchor(session, "B", 0), "H1", "Scene One"));
  });
  assert.equal(added.hasChanges, true);
  assert.deepEqual(added.entries.map(entry => [entry.kind, entry.id, entry.status]), [
    ["beat", "A", "unchanged"],
    ["heading", "H1", "added"],
    ["beat", "B", "unchanged"],
    ["beat", "C", "unchanged"]
  ]);

  const renamed = runCase(
    session => { written(session.commands.createHeading(anchor(session, "B", 0), "H1", "Scene One")); },
    session => {
      const range = session.commands.anchorText({ beat: "H1", cell: "name" }, 6, 9);
      assert.equal(range.kind, "anchored");
      written(session.commands.renameHeading(range.range, "Two"));
    }
  );
  const heading = renamed.entries.find(entry => entry.kind === "heading");
  assert.equal(heading?.kind, "heading");
  assert.equal(heading?.status, "changed");
  assert.deepEqual(heading?.parts, [
    { kind: "same", text: "Scene " },
    { kind: "removed", text: "One" },
    { kind: "added", text: "Two" }
  ]);

  const removed = runCase(
    session => { written(session.commands.createHeading(anchor(session, "B", 0), "H1", "Scene One")); },
    session => { written(session.commands.removeHeading("H1")); }
  );
  assert.equal(removed.hasChanges, true);
  assert.deepEqual(removed.entries.map(entry => [entry.kind, entry.id, entry.status, entry.moved]), [
    ["beat", "A", "unchanged", false],
    ["heading", "H1", "removed", false],
    ["beat", "B", "unchanged", false],
    ["beat", "C", "unchanged", false]
  ]);
});

test("adjacent moves disambiguate the mover from its neighbor in both directions", () => {
  const moveADown = runCase(null, session => {
    written(session.commands.moveBlocks([{ kind: "beat", id: "A" }], { kind: "beat", id: "C" }));
    written(session.commands.typeText(anchor(session, "A", 5), " moved", {}));
  });
  const downBeats = beatsOf(moveADown);
  assert.deepEqual(downBeats.map(beat => [beat.id, beat.status, beat.moved]), [
    ["B", "unchanged", false],
    ["A", "changed", true],
    ["C", "unchanged", false]
  ]);
  assert.deepEqual(downBeats[1]?.narration.parts, [
    { kind: "same", text: "alpha" },
    { kind: "added", text: " moved" }
  ]);
  assert.equal(downBeats[0]?.narration.changed, false);

  const moveBUp = runCase(null, session => {
    written(session.commands.moveBlocks([{ kind: "beat", id: "B" }], { kind: "beat", id: "A" }));
    written(session.commands.typeText(anchor(session, "B", 5), " up", {}));
  });
  const upBeats = beatsOf(moveBUp);
  assert.deepEqual(upBeats.map(beat => [beat.id, beat.status, beat.moved]), [
    ["B", "changed", true],
    ["A", "unchanged", false],
    ["C", "unchanged", false]
  ]);
  assert.deepEqual(upBeats[0]?.narration.parts, [
    { kind: "same", text: "bravo" },
    { kind: "added", text: " up" }
  ]);
  assert.equal(upBeats[1]?.narration.changed, false);
});

test("mixed rich content stays intact alongside inline edits", () => {
  const png = Uint8Array.from(Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/Z7cAAAAASUVORK5CYII=", "base64"
  ));
  const picture = imageRecordOf(png);
  assert.ok(picture);
  let tagId = "";
  const diff = runCase(
    session => {
      written(session.commands.changeRegistry({ kind: "create", collection: "tags", fields: { cat: "prop", name: "Red mug" } }));
      tagId = session.document().productionTags[0]?.id ?? "";
      assert.ok(tagId);
      const visualRange = session.commands.anchorText({ beat: "A", cell: "visual" }, 0, 1);
      assert.equal(visualRange.kind, "anchored");
      written(session.commands.replaceText(visualRange.range, [
        { atom: "image", ref: picture, text: "", marks: {} },
        { text: " ", marks: {} },
        { atom: "video", href: "https://example.com/clip", host: "example.com", text: "", marks: {} },
        { text: "Bold", marks: { b: true } },
        { text: " ", marks: {} },
        { text: "Link", marks: { href: "https://example.com/doc" } },
        { text: " ", marks: {} },
        { text: "Mug", marks: { tag: tagId } }
      ]));
    },
    session => {
      const tail = session.commands.anchorText({ beat: "A", cell: "visual" }, 16);
      assert.equal(tail.kind, "anchored");
      written(session.commands.typeText(tail.range, " X", {}));
    }
  );
  const beatA = beatsOf(diff)[0];
  assert.ok(beatA);
  assert.equal(beatA.visual.changed, true);
  assert.ok(beatA.visual.richParts);
  const sameRuns = beatA.visual.richParts.filter(part => part.kind === "same").flatMap(part => part.runs);
  const addedRuns = beatA.visual.richParts.filter(part => part.kind === "added").flatMap(part => part.runs);
  assert.ok(sameRuns.some(run => run.atom === "image" && run.ref.sha256 === picture.sha256));
  assert.ok(sameRuns.some(run => run.atom === "video" && run.href === "https://example.com/clip"));
  assert.ok(sameRuns.some(run => !run.atom && run.text === "Bold" && run.marks.b === true));
  assert.ok(sameRuns.some(run => !run.atom && run.text === "Link" && run.marks.href === "https://example.com/doc"));
  assert.ok(sameRuns.some(run => !run.atom && run.text === "Mug" && run.marks.tag === tagId));
  assert.equal(addedRuns.map(run => run.text).join(""), " X");
  assert.deepEqual(diff.tags?.[tagId], { cat: "prop", name: "Red mug" });

  const richNarration = runCase(
    session => {
      written(session.commands.formatText(anchor(session, "A", 0, 5), { kind: "plain", mark: "b", on: true }));
    },
    session => {
      written(session.commands.typeText(anchor(session, "A", 5), "!", {}));
    }
  );
  const beatNarration = beatsOf(richNarration)[0]?.narration;
  assert.ok(beatNarration?.richParts);
  assert.deepEqual(beatNarration.richParts, [
    { kind: "same", runs: [{ text: "alpha", marks: { b: true } }] },
    { kind: "added", runs: [{ text: "!", marks: {} }] }
  ]);
});

test("multi-beat move prefers stationary native rank anchors over longer reranked subsequences", () => {
  let dId = "";
  const diff = runCase(
    session => {
      const inserted = session.commands.insertAdjacentBeat("C", "below");
      assert.equal(inserted.kind, "written");
      dId = inserted.created;
      written(session.commands.typeText(anchor(session, dId, 0), "delta", {}));
    },
    session => {
      written(session.commands.moveBlocks([{ kind: "beat", id: "A" }], { kind: "beat", id: dId }));
      written(session.commands.moveBlocks([{ kind: "beat", id: "B" }], { kind: "beat", id: dId }));
    }
  );
  const beats = beatsOf(diff);
  assert.deepEqual(beats.map(beat => [beat.id, beat.status, beat.moved]), [
    ["C", "unchanged", false],
    ["A", "moved", true],
    ["B", "moved", true],
    [dId, "unchanged", false]
  ]);
});

test("applying an existing custom production tag with no text edit is detected with its registry entry", () => {
  let tagId = "";
  const diff = runCase(
    session => {
      written(session.commands.changeRegistry({ kind: "create", collection: "tags", fields: { cat: "prop", name: "Red mug" } }));
      tagId = session.document().productionTags[0]?.id ?? "";
      assert.ok(tagId);
      written(session.commands.replaceText(anchor(session, "A", 0, 5), [{ text: "Mug", marks: {} }]));
    },
    session => {
      written(session.commands.replaceText(anchor(session, "A", 0, 3), [{ text: "Mug", marks: { tag: tagId } }]));
    }
  );
  assert.equal(diff.hasChanges, true);
  assert.deepEqual(diff.tags?.[tagId], { cat: "prop", name: "Red mug" });
  const beatA = beatsOf(diff)[0];
  assert.ok(beatA);
  assert.equal(beatA.status, "changed");
  assert.equal(beatA.formattingChanged, true);
  assert.equal(beatA.narration.changed, true);
  assert.equal(beatA.narration.formattingChanged, true);
  assert.equal(
    toHtml(beatA.narration.runs, { tagOf: id => diff.tags?.[id] ?? null }),
    '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="Red mug" contenteditable="false">Mug</span>'
  );
});

test("moving an inline video from between letters to start shows before/after placement rather than formatting", () => {
  const video = { atom: "video" as const, href: "https://example.com/clip", host: "example.com", text: "" as const, marks: {} };
  const diff = runCase(
    session => {
      const visualRange = session.commands.anchorText({ beat: "A", cell: "visual" }, 0, 1);
      assert.equal(visualRange.kind, "anchored");
      written(session.commands.replaceText(visualRange.range, [
        { text: "ab", marks: {} },
        video,
        { text: "cd", marks: {} }
      ]));
    },
    session => {
      const visualRange = session.commands.anchorText({ beat: "A", cell: "visual" }, 0, 5);
      assert.equal(visualRange.kind, "anchored");
      written(session.commands.replaceText(visualRange.range, [
        video,
        { text: "abcd", marks: {} }
      ]));
    }
  );
  assert.equal(diff.hasChanges, true);
  const beatA = beatsOf(diff)[0];
  assert.ok(beatA);
  assert.equal(beatA.status, "changed");
  assert.equal(beatA.formattingChanged, false);
  assert.equal(beatA.visual.changed, true);
  assert.equal(beatA.visual.formattingChanged, false);
  assert.ok(beatA.visual.richParts);
  assert.deepEqual(
    beatA.visual.richParts.map(part => [part.kind, part.runs.map(run => run.atom ? run.atom : run.text)]),
    [
      ["added", ["video"]],
      ["same", ["ab"]],
      ["removed", ["video"]],
      ["same", ["cd"]]
    ]
  );
});

for (const toStart of [true, false]) {
  test(`moving an inline video ${toStart ? "before" : "after"} one character preserves stationary text`, () => {
    const video = { atom: "video" as const, href: "https://example.com/clip", host: "example.com", text: "" as const, marks: {} };
    const middle = [{ text: "a", marks: {} }, video, { text: " b", marks: {} }];
    const start = [video, { text: "a b", marks: {} }];
    const diff = runCase(
      session => {
        const range = session.commands.anchorText({ beat: "A", cell: "visual" }, 0, 1);
        assert.equal(range.kind, "anchored");
        written(session.commands.replaceText(range.range, toStart ? middle : start));
      },
      session => {
        const range = session.commands.anchorText({ beat: "A", cell: "visual" }, 0, 4);
        assert.equal(range.kind, "anchored");
        written(session.commands.replaceText(range.range, toStart ? start : middle));
      }
    );
    const visual = beatsOf(diff)[0]?.visual;
    assert.ok(visual?.richParts);
    assert.equal(visual.formattingChanged, false);
    assert.deepEqual(visual.richParts.map(part => [part.kind, part.runs.map(run => run.atom ?? run.text)]), [
      [toStart ? "added" : "removed", ["video"]],
      ["same", ["a"]],
      [toStart ? "removed" : "added", ["video"]],
      ["same", [" b"]]
    ]);
  });
}

for (const toStart of [true, false]) {
  test(`moving an inline video ${toStart ? "before" : "after"} unchanged text alongside a text edit`, () => {
    const video = { atom: "video" as const, href: "https://example.com/clip", host: "example.com", text: "" as const, marks: {} };
    const middle = [{ text: "a", marks: {} }, video, { text: "b", marks: {} }];
    const start = [video, { text: "ac", marks: {} }];
    const diff = runCase(
      session => {
        const range = session.commands.anchorText({ beat: "A", cell: "visual" }, 0, 1);
        assert.equal(range.kind, "anchored");
        written(session.commands.replaceText(range.range, toStart ? middle : start));
      },
      session => {
        const range = session.commands.anchorText({ beat: "A", cell: "visual" }, 0, 3);
        assert.equal(range.kind, "anchored");
        written(session.commands.replaceText(range.range, toStart ? start : middle));
      }
    );
    const visual = beatsOf(diff)[0]?.visual;
    assert.ok(visual?.richParts);
    assert.equal(visual.formattingChanged, false);
    const placement = (side: "added" | "removed") => visual.richParts
      ?.filter(part => part.kind === "same" || part.kind === side)
      .flatMap(part => part.runs.map(run => [part.kind, run.atom ?? run.text]));
    assert.deepEqual(placement(toStart ? "added" : "removed"), [
      [toStart ? "added" : "removed", "video"], ["same", "a"], [toStart ? "added" : "removed", "c"]
    ]);
    assert.deepEqual(placement(toStart ? "removed" : "added"), [
      ["same", "a"], [toStart ? "removed" : "added", "video"], [toStart ? "removed" : "added", "b"]
    ]);
  });
}

for (const reverse of [false, true]) {
  for (const repeated of [false, true]) {
    test(`independent surrounding edits retain the video ${repeated ? "with repeated text" : "between different letters"} (${reverse ? "reverse" : "forward"})`, () => {
      const video = { atom: "video" as const, href: "https://example.com/clip", host: "example.com", text: "" as const, marks: {} };
      const left = repeated ? "aa" : "a";
      const right = repeated ? "bb" : "b";
      const replacement = repeated ? "cc" : "c";
      const size = left.length;
      const diff = runCase(
        session => {
          const range = session.commands.anchorText({ beat: "A", cell: "visual" }, 0, 1);
          assert.equal(range.kind, "anchored");
          written(session.commands.replaceText(range.range, [
            { text: reverse ? replacement : left, marks: {} }, video, { text: reverse ? left : right, marks: {} }
          ]));
        },
        session => {
          for (const [start, next] of [[0, reverse ? left : replacement], [size + 1, reverse ? right : left]] as const) {
            const range = session.commands.anchorText({ beat: "A", cell: "visual" }, start, start + size);
            assert.equal(range.kind, "anchored");
            written(session.commands.replaceText(range.range, [{ text: next, marks: {} }]));
          }
        }
      );
      const visual = beatsOf(diff)[0]?.visual;
      assert.ok(visual?.richParts);
      assert.equal(visual.formattingChanged, false);
      assert.deepEqual(visual.richParts.filter(part => part.kind === "same").flatMap(part => part.runs), [video]);
      assert.deepEqual(visual.richParts.filter(part => part.kind !== "same").flatMap(part => part.runs).filter(run => run.atom), []);
    });
  }
}

for (const reverse of [false, true]) {
  test(`moving a video independently alongside a repeated-letter edit (${reverse ? "reverse" : "forward"})`, () => {
    const video = { atom: "video" as const, href: "https://example.com/clip", host: "example.com", text: "" as const, marks: {} };
    const aa = { text: "aa", marks: {} }, bb = { text: "bb", marks: {} }, cc = { text: "cc", marks: {} };
    const diff = runCase(
      session => {
        const initial = session.commands.anchorText({ beat: "A", cell: "visual" }, 0, 1);
        assert.equal(initial.kind, "anchored");
        written(session.commands.replaceText(initial.range, reverse ? [video, aa, cc] : [aa, video, bb]));
      },
      session => {
        const from = reverse ? 0 : 2, to = reverse ? 2 : 0;
        const oldAtom = session.commands.anchorText({ beat: "A", cell: "visual" }, from, from + 1);
        assert.equal(oldAtom.kind, "anchored");
        written(session.commands.replaceText(oldAtom.range, []));
        const newAtom = session.commands.anchorText({ beat: "A", cell: "visual" }, to);
        assert.equal(newAtom.kind, "anchored");
        written(session.commands.replaceText(newAtom.range, [video]));
        const tail = session.commands.anchorText({ beat: "A", cell: "visual" }, 3, 5);
        assert.equal(tail.kind, "anchored");
        written(session.commands.replaceText(tail.range, [reverse ? bb : cc]));
      }
    );
    const visual = beatsOf(diff)[0]?.visual;
    assert.ok(visual?.richParts);
    for (const kind of ["added", "removed", "same"] as const) {
      const runs: readonly Run[] = visual.richParts.filter(part => part.kind === kind).flatMap(part => part.runs);
      if (kind === "same") assert.deepEqual(runs, [aa]);
      else assert.deepEqual(runs.filter(run => !!run.atom), [video]);
    }
  });
}

test("independent visual text histories show both rich cuts without claiming an atom moved", () => {
  const before = convertedScript(seedDoc, 3001), after = convertedScript(seedDoc, 3002);
  const href = "https://example.com/clip", host = "example.com";
  try {
    for (const [script, first, last] of [[before, "a", "b"], [after, "c", "a"]] as const) {
      const visual = script.roots.visuals.get("A");
      assert.ok(visual);
      visual.delete(0, 1);
      visual.insert(0, first);
      visual.insertEmbed(1, { video: href, host });
      visual.insert(2, last);
    }
    const visual = beatsOf(diffNativeSnapshots(before.doc, after.doc).diff)[0]?.visual;
    assert.equal(visual?.changed, true);
    assert.equal(visual?.formattingChanged, false);
    assert.equal(visual?.richParts, undefined);
    assert.deepEqual(visual?.beforeRuns?.map(run => run.atom ?? run.text), ["a", "video", "b"]);
    assert.deepEqual(visual?.runs.map(run => run.atom ?? run.text), ["c", "video", "a"]);
  } finally {
    before.doc.destroy();
    after.doc.destroy();
  }
});
