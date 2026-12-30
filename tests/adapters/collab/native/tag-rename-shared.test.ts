import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { bulkTagNativeVisual, captureNativeBulkTags } from "../../../../src/adapters/collab/native/bulk-tags.ts";
import { tagNativeRanges } from "../../../../src/adapters/collab/native/tag-ranges.ts";
import { formatNativeText, labelNativeVisual } from "../../../../src/adapters/collab/native/format-commands.ts";
import { splitNativeVisual } from "../../../../src/adapters/collab/native/insert-commands.ts";
import { nativeJoinOf, writeNativeSeparator } from "../../../../src/adapters/collab/native/join-separators.ts";
import { moveNativeBlocks } from "../../../../src/adapters/collab/native/move-commands.ts";
import { changeNativeRegistry } from "../../../../src/adapters/collab/native/registry-commands.ts";
import { nativeMergedTagId } from "../../../../src/adapters/collab/native/tag-identity.ts";
import type { NativeRegistryChange } from "../../../../src/adapters/collab/native/registry-commands.ts";
import type { NativeScript } from "../../../../src/adapters/collab/native/script.ts";
import { newNativeShotProps } from "../../../../src/adapters/collab/native/shot-props.ts";
import { joinNativeRow, splitNativeRow } from "../../../../src/adapters/collab/native/structure-commands.ts";
import { anchorNativeText, typeNativeText } from "../../../../src/adapters/collab/native/text-commands.ts";
import { openNativeUndo } from "../../../../src/adapters/collab/native/undo-commands.ts";
import { renameRewrites } from "../../../../src/application/commands/tag-rewrites.ts";
import { text } from "../../../../src/bootstrap/wiring/ports/text.ts";
import type { DocumentShape, DocumentShot, DocumentTag, ValidatedDocument } from "../../../../src/core/document/validated.ts";
import { mintTagId, registryKey } from "../../../../src/core/document/tags.ts";
import { renameRegistryTag } from "../../../../src/core/production/records.ts";
import type { LiveRecords } from "../../../../src/core/production/records.ts";
import { toHtml } from "../../../../src/core/text/html.ts";
import { cells, convertedScript, edit, joinedScript } from "./helpers.ts";
import { registryCopies, registryReload, registrySource, registryUndoCopies, cellOf, labels, names, span, words } from "./registry-harness.ts";

const TIMEOUT = { timeout: 20000 };

const EXTRA_TAGS = [
  { id: "t_rain", name: "Rain", cat: "sound" }, { id: "t_flare", name: "Flare", cat: "vfx" },
  { id: "t_maya", name: "Maya", cat: "cast" }, { id: "t_kitchen", name: "Maya's kitchen", cat: "location" }
];

function scriptSource(rows: readonly Record<string, string>[]): ValidatedDocument {
  const base = registrySource();
  return registrySource({ rows, productionTags: [...base.productionTags, ...EXTRA_TAGS] });
}

const ROPE_ROWS = [
  { id: "R1", audioText: "Hold " + span("prop", "Rope", "Rope") + " tight", visualText: "Bring " + span("prop", "Rope", "the rope") + " here" },
  { id: "R2", audioText: "Plain words", visualText: span("prop", "Rope", "rope") + " and " + span("prop", "Case", "case") }
];

function rename(script: NativeScript, id: string, name: string) {
  return changeNativeRegistry(script, { kind: "set", collection: "tags", ids: [id], fields: { name } });
}

function written(result: ReturnType<typeof rename>): void {
  assert.equal(result.kind, "written", JSON.stringify(result));
}

function stored(script: NativeScript, id: string): Readonly<Record<string, unknown>> | undefined {
  return script.reader.document().productionTags.find(tag => tag?.id === id) ?? undefined;
}

function removedMark(script: NativeScript, id: string): boolean {
  return script.roots.tags.get(id)?.get("removed") === true;
}

for (const mode of ["rejoined", "reordered", "separated"] as const) {
  test("renaming counts visible narration mentions across " + mode + " beats", TIMEOUT, () => {
    const rope = (part: string) => span("prop", "Rope", part);
    const rows = mode === "reordered" ? [
      { id: "R2", audioText: rope("pe") + " tight", visualText: "" },
      { id: "R1", audioText: "Hold " + rope("Ro"), visualText: "" }
    ] : [{ id: "R1", audioText: "Hold " + rope("Rope") + " tight", visualText: "" }];
    registryCopies((left, right, settle) => {
      const undo = openNativeUndo(left);
      const separated = mode === "separated";
      const before = separated ? "Hold Ro pe tight" : "Hold Rope tight";
      const after = separated ? "Hold Blue cord Blue cord tight" : "Hold Blue cord tight";
      try {
        assert.equal(words(left, "R1", false), before);
        const result = rename(left, "t_rope", "Blue cord");
        written(result);
        settle();
        assert.equal(words(right, "R1", false), after);
        assert.deepEqual("renamed" in result && result.renamed, { updated: separated ? 2 : 1, steps: [] });
        assert.deepEqual(labels(right, "R1", false), Array(separated ? 2 : 1).fill(["Blue cord", "t:prop:Blue cord"]));
        assert.equal(undo.undo().kind, "written");
        settle();
        assert.equal(words(right, "R1", false), before);
        assert.equal(undo.redo().kind, "written");
        settle();
        const reopened = joinedScript(right, 19);
        try { assert.equal(words(reopened, "R1", false), after); } finally { reopened.doc.destroy(); }
      } finally { undo.destroy(); }
    }, seed => {
      let lower = "R2";
      if (mode === "reordered") {
        assert.equal(moveNativeBlocks(seed, [{ kind: "beat", id: "R1" }], { kind: "beat", id: lower }).kind, "written");
      } else {
        const at = anchorNativeText(seed, { beat: "R1", cell: "narration" }, 7);
        assert.equal(at.kind, "anchored");
        const split = splitNativeRow(seed, at.range);
        assert.equal(split.kind, "written");
        lower = split.created;
      }
      assert.equal(joinNativeRow(seed, lower, "R1", mode === "separated" ? " " : "").kind, "written");
    }, scriptSource(rows), true);
  });
}

for (const visual of [false, true]) {
  test("a rejoined " + (visual ? "Visual" : "Audio") + " tag with an inner label uses the nesting shown across both pieces", TIMEOUT, () => {
    const label = span("prop", "Rope", "Ro" + span("sound", "Rain", "pe"));
    const rows = [{ id: "R1", audioText: visual ? "" : label, visualText: visual ? label : "" }];
    registryCopies((left, right, settle) => {
      const undo = openNativeUndo(left);
      try {
        const before = toHtml(cellOf(left, "R1", visual));
        const result = rename(left, "t_rope", "Long pe");
        written(result);
        settle();
        const expected = [["Long ", "t:prop:Long pe"], ["pe", "t:prop:Long pe > t:sound:Rain"]];
        assert.deepEqual(labels(right, "R1", visual), expected);
        assert.deepEqual("renamed" in result && result.renamed, { updated: 1, steps: [] });
        assert.equal(undo.undo().kind, "written");
        settle();
        assert.equal(toHtml(cellOf(right, "R1", visual)), before);
        assert.equal(undo.redo().kind, "written");
        settle();
        assert.deepEqual(labels(right, "R1", visual), expected);
      } finally { undo.destroy(); }
    }, seed => {
      let lower: string;
      if (visual) {
        const split = splitNativeVisual(seed, "R1", seed.reader.row("R1")?.visualText ?? "", 2, 2);
        assert.equal(split.kind, "written");
        lower = split.created;
      } else {
        const at = anchorNativeText(seed, { beat: "R1", cell: "narration" }, 2);
        assert.equal(at.kind, "anchored");
        const split = splitNativeRow(seed, at.range);
        assert.equal(split.kind, "written");
        lower = split.created;
      }
      assert.equal(joinNativeRow(seed, lower, "R1", "").kind, "written");
      if (visual) {
        const record = seed.roots.beats.get(lower), join = nativeJoinOf(record);
        assert.ok(record && join);
        writeNativeSeparator(record, join, true, "");
      }
    }, scriptSource(rows), true);
  });
}

test("a rename of a ruled tag in use rewrites every mention in both columns as one change on every copy", TIMEOUT, () => {
  registryCopies((left, right, settle) => {
    const result = rename(left, "t_rope", "Blue cord");
    written(result);
    assert.deepEqual("renamed" in result && result.renamed, { updated: 3, steps: [] });
    settle();
    for (const copy of [left, right]) {
      assert.equal(words(copy, "R1"), "Bring Blue cord here");
      assert.equal(words(copy, "R1", false), "Hold Blue cord tight");
      assert.equal(words(copy, "R2"), "Blue cord and case");
      assert.deepEqual(labels(copy, "R1"), [["Blue cord", "t:prop:Blue cord"]]);
      assert.deepEqual(labels(copy, "R1", false), [["Blue cord", "t:prop:Blue cord"]]);
      assert.equal(stored(copy, "t_rope")?.name, "Blue cord");
      assert.ok(!names(copy).includes("prop:Rope"));
    }
  }, undefined, scriptSource(ROPE_ROWS));
});

test("a case-only rename writes the name and the labels and leaves every word as it was", TIMEOUT, () => {
  registryCopies((left, right, settle) => {
    written(rename(left, "t_rope", "ROPE"));
    settle();
    for (const copy of [left, right]) {
      assert.equal(words(copy, "R1"), "Bring the rope here");
      assert.equal(words(copy, "R1", false), "Hold Rope tight");
      assert.deepEqual(labels(copy, "R2"), [["rope", "t:prop:ROPE"], ["case", "t:prop:Case"]]);
      assert.equal(stored(copy, "t_rope")?.name, "ROPE");
    }
  }, undefined, scriptSource(ROPE_ROWS));
});

test("Undo and Redo by the author restore the words and the name together, and never delete the item", TIMEOUT, () => {
  registryCopies((left, right, settle) => {
    const undo = openNativeUndo(left);
    try {
      const before = names(left);
      written(rename(left, "t_rope", "Blue cord"));
      settle();
      assert.equal(undo.undo().kind, "written");
      settle();
      for (const copy of [left, right]) {
        assert.equal(words(copy, "R1"), "Bring the rope here");
        assert.equal(words(copy, "R1", false), "Hold Rope tight");
        assert.deepEqual(labels(copy, "R2"), [["rope", "t:prop:Rope"], ["case", "t:prop:Case"]]);
        assert.equal(stored(copy, "t_rope")?.name, "Rope");
        assert.deepEqual(names(copy), before);
      }
      assert.equal(undo.redo().kind, "written");
      settle();
      for (const copy of [left, right]) {
        assert.equal(words(copy, "R1"), "Bring Blue cord here");
        assert.equal(stored(copy, "t_rope")?.name, "Blue cord");
      }
    } finally { undo.destroy(); }
  }, undefined, scriptSource(ROPE_ROWS), true);
});

test("a merge rewrites every mention to the kept item's name and label, marks the other removed, and Undo brings both back", TIMEOUT, () => {
  registryCopies((left, right, settle) => {
    const undo = openNativeUndo(left);
    try {
      const before = names(left);
      written(rename(left, "t_rope", "CASE"));
      settle();
      for (const copy of [left, right]) {
        assert.equal(words(copy, "R1"), "Bring Case here");
        assert.equal(words(copy, "R1", false), "Hold Case tight");
        assert.deepEqual(labels(copy, "R2"), [["Case", "t:prop:Case"], ["case", "t:prop:Case"]]);
        assert.equal(removedMark(copy, "t_rope"), true);
        assert.equal(stored(copy, "t_rope"), undefined);
        assert.equal(stored(copy, "t_case")?.name, "Case");
      }
      assert.equal(undo.undo().kind, "written");
      settle();
      for (const copy of [left, right]) {
        assert.equal(words(copy, "R1"), "Bring the rope here");
        assert.deepEqual(labels(copy, "R2"), [["rope", "t:prop:Rope"], ["case", "t:prop:Case"]]);
        assert.equal(removedMark(copy, "t_rope"), false);
        assert.deepEqual(names(copy), before);
      }
      assert.equal(undo.redo().kind, "written");
      settle();
      assert.equal(removedMark(right, "t_rope"), true);
      assert.equal(words(right, "R1"), "Bring Case here");
    } finally { undo.destroy(); }
  }, undefined, scriptSource(ROPE_ROWS), true);
});

test("race: a co-writer types next to a mention during a rename; both land, their letters outside the tag, and survive the author's Undo", TIMEOUT, () => {
  registryCopies((left, right, settle) => {
    const undo = openNativeUndo(left);
    try {
      assert.equal(edit(right, { beat: "R1", cell: "visual" }, 14, 14, [{ text: "!", marks: {} }]).kind, "written");
      written(rename(left, "t_rope", "Blue cord"));
      settle();
      for (const copy of [left, right]) {
        assert.equal(words(copy, "R1"), "Bring Blue cord! here");
        assert.deepEqual(labels(copy, "R1"), [["Blue cord", "t:prop:Blue cord"]]);
      }
      assert.equal(undo.undo().kind, "written");
      settle();
      for (const copy of [left, right]) {
        assert.equal(words(copy, "R1"), "Bring the rope! here");
        assert.deepEqual(labels(copy, "R1"), [["the rope", "t:prop:Rope"]]);
      }
    } finally { undo.destroy(); }
  }, undefined, scriptSource(ROPE_ROWS), true);
});

test("race: a co-writer deletes the words holding a mention during a rename; the new name survives and the mention comes back", TIMEOUT, () => {
  registryCopies((left, right, settle) => {
    assert.equal(edit(right, { beat: "R1", cell: "visual" }, 0, 19, []).kind, "written");
    written(rename(left, "t_rope", "Blue cord"));
    settle();
    for (const copy of [left, right]) {
      assert.equal(words(copy, "R1"), "Blue cord");
      assert.deepEqual(labels(copy, "R1"), [["Blue cord", "t:prop:Blue cord"]]);
    }
  }, undefined, scriptSource(ROPE_ROWS));
});

test("race: a co-writer tags new words with the old item during a rename; their words keep the old name, which Production lists again", TIMEOUT, () => {
  const rows = [...ROPE_ROWS, { id: "R3", audioText: "More", visualText: "spare rope" }];
  registryCopies((left, right, settle) => {
    const anchored = anchorNativeText(right, { beat: "R3", cell: "visual" }, 6, 10);
    assert.equal(anchored.kind, "anchored");
    assert.equal(anchored.kind === "anchored" && labelNativeVisual(right, anchored.range, { cat: "prop", name: "Rope", words: "rope" }).kind, "written");
    written(rename(left, "t_rope", "Blue cord"));
    settle();
    for (const copy of [left, right]) {
      assert.equal(words(copy, "R1"), "Bring Blue cord here");
      assert.deepEqual(labels(copy, "R3"), [["rope", "t:prop:Rope"]]);
      assert.equal(stored(copy, "t_rope")?.name, "Blue cord");
      assert.ok(names(copy).includes("prop:Rope"));
    }
  }, undefined, scriptSource(rows));
});

test("race: two people rename the same item at once; the name is one of the two and each mention holds both inserts side by side", TIMEOUT, () => {
  registryCopies((left, right, settle) => {
    written(rename(left, "t_rope", "Blue cord"));
    written(rename(right, "t_rope", "Big line"));
    settle();
    const visual = words(left, "R1");
    assert.ok(visual === "Bring Blue cordBig line here" || visual === "Bring Big lineBlue cord here", visual);
    assert.equal(words(right, "R1"), visual);
    assert.ok(["Blue cord", "Big line"].includes(String(stored(left, "t_rope")?.name)));
    assert.deepEqual(names(right), names(left));
  }, undefined, scriptSource(ROPE_ROWS));
});

test("race: the author undoes a rename after a co-writer used the new name elsewhere; the co-writer's mention stays and reads differently", TIMEOUT, () => {
  const rows = [...ROPE_ROWS, { id: "R3", audioText: "More", visualText: "spare cord" }];
  registryCopies((left, right, settle) => {
    const undo = openNativeUndo(left);
    try {
      written(rename(left, "t_rope", "Blue cord"));
      settle();
      const anchored = anchorNativeText(right, { beat: "R3", cell: "visual" }, 6, 10);
      assert.equal(anchored.kind === "anchored" && labelNativeVisual(right, anchored.range, { cat: "prop", name: "Blue cord", words: "cord" }).kind, "written");
      settle();
      assert.equal(undo.undo().kind, "written");
      settle();
      for (const copy of [left, right]) {
        assert.equal(words(copy, "R1"), "Bring the rope here");
        assert.equal(stored(copy, "t_rope")?.name, "Rope");
        assert.deepEqual(labels(copy, "R3"), [["cord", "t:prop:Blue cord"]]);
        assert.ok(names(copy).includes("prop:Blue cord"));
      }
    } finally { undo.destroy(); }
  }, undefined, scriptSource(rows), true);
});

test("three writers: a rename, typing beside a mention and a cut of another mention converge in every delivery order, the cut mention returns as the new name, and reload agrees", TIMEOUT, () => {
  for (const order of [[0, 1, 2], [2, 1, 0], [1, 2, 0]]) {
    const seed = convertedScript(scriptSource(ROPE_ROWS));
    const copies = [joinedScript(seed, 4), joinedScript(seed, 9), joinedScript(seed, 12)] as const;
    try {
      const [a, b, c] = copies, vectors = copies.map(copy => Y.encodeStateVector(copy.doc));
      written(rename(a, "t_rope", "Blue cord"));
      assert.equal(edit(b, { beat: "R1", cell: "visual" }, 5, 5, [{ text: " now", marks: {} }]).kind, "written");
      assert.equal(edit(c, { beat: "R2", cell: "visual" }, 0, 9, []).kind, "written");
      const updates = copies.map((copy, index) => Y.encodeStateAsUpdate(copy.doc, vectors[index]));
      for (const index of order) for (const copy of copies) Y.applyUpdate(copy.doc, updates[index] as Uint8Array, "peer");
      const document = a.reader.document();
      for (const copy of [b, c]) assert.deepEqual(copy.reader.document(), document);
      assert.equal(words(a, "R1"), "Bring now Blue cord here");
      assert.equal(words(a, "R2"), "Blue cordcase");
      assert.deepEqual(labels(a, "R2"), [["Blue cord", "t:prop:Blue cord"], ["case", "t:prop:Case"]]);
      assert.equal(words(a, "R1", false), "Hold Blue cord tight");
      assert.deepEqual(document, registryReload(document));
      const reopened = convertedScript(registryReload(document), 30);
      try { assert.deepEqual(reopened.reader.document().rows, document.rows); } finally { reopened.doc.destroy(); }
    } finally { for (const copy of [...copies, seed]) copy.doc.destroy(); }
  }
});

test("a ruled tag inside another ruled tag: the outer follows the inner's rename, and a rename that drops the inner label is refused naming it", TIMEOUT, () => {
  const rows = [{ id: "K1", audioText: "Scene", visualText: "In " + span("location", "Maya's kitchen", span("cast", "Maya", "Maya") + "'s kitchen") + " today" }];
  registryCopies((left, right, settle) => {
    const refused = rename(left, "t_kitchen", "The kitchen");
    assert.equal(refused.kind, "refused");
    assert.deepEqual("blocked" in refused && refused.blocked,
      { why: "inner", label: { cat: "cast", name: "Maya" }, other: { cat: "location", name: "Maya's kitchen" }, to: "The kitchen" });
    const result = rename(left, "t_maya", "Maya Lopez");
    written(result);
    assert.deepEqual("renamed" in result && result.renamed.steps, [{ cat: "location", from: "Maya's kitchen", to: "Maya Lopez's kitchen" }]);
    settle();
    for (const copy of [left, right]) {
      assert.equal(words(copy, "K1"), "In Maya Lopez's kitchen today");
      assert.deepEqual(labels(copy, "K1"), [
        ["Maya Lopez", "t:location:Maya Lopez's kitchen > t:cast:Maya Lopez"], ["'s kitchen", "t:location:Maya Lopez's kitchen"]
      ]);
      assert.equal(stored(copy, "t_maya")?.name, "Maya Lopez");
      assert.equal(stored(copy, "t_kitchen")?.name, "Maya Lopez's kitchen");
    }
  }, undefined, scriptSource(rows));
});

function singleUserVisual(document: DocumentShape, cat: string, name: string, to: string): string {
  const plan = renameRewrites(text, { cat, name }, to)(registryReload(document));
  return toHtml(cells(plan.rewrites.find(rewrite => rewrite.field === "visualText")?.html ?? String(document.rows[0]?.visualText)));
}

const SAME_LETTERS = [
  ["a case-only rename of the inner of two ruled tags on the same letters keeps the outer outside",
    "In " + span("location", "Case", span("cast", "case", "Case")) + " today",
    [{ id: "t_place", cat: "location", name: "Case" }, { id: "t_who", cat: "cast", name: "case" }], null, "t_who", "case", "Case"],
  ["after a co-writer relabels the outer, a case-only rename of the inner on the same letters keeps the outer outside",
    "In " + span("location", "case", span("cast", "case", "Case")) + " today",
    [{ id: "t_place", cat: "location", name: "case" }, { id: "t_who", cat: "cast", name: "case" }], ["t_place", "Case"], "t_who", "case", "Case"],
  ["a case-only rename of the outer of two ruled tags on the same letters keeps it outside",
    "In " + span("location", "case", span("cast", "Case", "Case")) + " today",
    [{ id: "t_place", cat: "location", name: "case" }, { id: "t_who", cat: "cast", name: "Case" }], null, "t_place", "case", "Case"],
  ["a case-only rename of the middle of three ruled tags on the same letters keeps their order",
    "In " + span("location", "Case", span("cast", "case", span("prop", "Case", "Case"))) + " today",
    [{ id: "t_place", cat: "location", name: "Case" }, { id: "t_who", cat: "cast", name: "case" }], null, "t_who", "case", "Case"]
] as const;

for (const [title, visualText, tags, first, id, from, to] of SAME_LETTERS) {
  test(title + ", as the single-user rename does, on every copy and after a reload", TIMEOUT, () => {
    const base = registrySource();
    const source = registrySource({ rows: [{ id: "N1", audioText: "Scene", visualText }], productionTags: [...base.productionTags, ...tags] });
    const cat = tags.find(tag => tag.id === id)?.cat ?? "";
    const shown = (copy: NativeScript) => toHtml(cells(String(copy.reader.document().rows[0]?.visualText)));
    registryCopies((left, right, settle) => {
      if (first) {
        const before = singleUserVisual(right.reader.document(), "location", "case", first[1]);
        written(rename(right, first[0], first[1]));
        settle();
        assert.equal(shown(left), before);
      }
      const expected = singleUserVisual(left.reader.document(), cat, from, to);
      assert.notEqual(expected, shown(left));
      written(rename(left, id, to));
      settle();
      for (const copy of [left, right]) assert.equal(shown(copy), expected);
    }, undefined, source);
  });
}

test("a blocked nested rename gives the single-user reason when narration and visual would block for different reasons", TIMEOUT, () => {
  const rows = [{ id: "K1",
    audioText: "At " + span("location", "Maya's kitchen", "Maya's kitchen"),
    visualText: "In " + span("location", "Maya's kitchen", span("cast", "Maya", "Maya") + "'s place") }];
  const script = convertedScript(scriptSource(rows));
  try {
    const single = renameRewrites(text, { cat: "cast", name: "Maya" }, "Maya Lopez")(registryReload(script.reader.document())).blocked;
    assert.equal(single?.why, "differs");
    const refused = rename(script, "t_maya", "Maya Lopez");
    assert.deepEqual("blocked" in refused && refused.blocked, single);
  } finally { script.doc.destroy(); }
});

test("a cascade where one outer takes the name another outer gives up follows the single-user planner, and a name that stays taken is refused alike", TIMEOUT, () => {
  const van = span("prop", "Tom's van", span("cast", "Tom", "Tom") + "'s van"), rays = span("prop", "Tom Ray's van", span("cast", "Tom", "Tom") + " Ray's van");
  const items = [{ id: "t_tom", cat: "cast", name: "Tom" }, { id: "t_van", cat: "prop", name: "Tom's van" }, { id: "t_rays", cat: "prop", name: "Tom Ray's van" }];
  const base = registrySource();
  const visuals = (document: DocumentShape) => document.rows.map(row => toHtml(cells(String(row.visualText))));
  const accepted = registrySource({ rows: [{ id: "V1", audioText: "One", visualText: van }, { id: "V2", audioText: "Two", visualText: rays }],
    productionTags: [...base.productionTags, ...items] });
  registryCopies((left, right, settle) => {
    const before = registryReload(left.reader.document());
    const plan = renameRewrites(text, { cat: "cast", name: "Tom" }, "Tom Ray")(before);
    assert.equal(plan.blocked, null);
    const expected = before.rows.map(row => toHtml(cells(plan.rewrites.find(rewrite => rewrite.rowId === row.id && rewrite.field === "visualText")?.html ?? String(row.visualText))));
    const result = rename(left, "t_tom", "Tom Ray");
    written(result);
    assert.deepEqual("renamed" in result && result.renamed.steps, plan.cascade);
    settle();
    for (const copy of [left, right]) {
      assert.deepEqual(visuals(copy.reader.document()), expected);
      assert.deepEqual([stored(copy, "t_van")?.name, stored(copy, "t_rays")?.name], ["Tom Ray's van", "Tom Ray Ray's van"]);
    }
  }, undefined, accepted);
  const plain = span("prop", "Tom Ray's van", "Tom Ray's van");
  const script = convertedScript(registrySource({ rows: [{ id: "V1", audioText: "One", visualText: van }, { id: "V2", audioText: "Two", visualText: plain }],
    productionTags: [...base.productionTags, ...items] }));
  try {
    const single = renameRewrites(text, { cat: "cast", name: "Tom" }, "Tom Ray")(registryReload(script.reader.document())).blocked;
    assert.equal(single?.why, "taken");
    const before = Y.encodeStateAsUpdate(script.doc), refused = rename(script, "t_tom", "Tom Ray");
    assert.deepEqual("blocked" in refused && refused.blocked, single);
    assert.deepEqual(Y.encodeStateAsUpdate(script.doc), before);
  } finally { script.doc.destroy(); }
});

test("Music/SFX and VFX keep today's refusals for a rename in use and for a merge", TIMEOUT, () => {
  const rows = [{ id: "S1", audioText: "Hear " + span("sound", "Rain", "rain"), visualText: "See " + span("vfx", "Flare", "flare") }];
  const extra = [{ id: "t_storm", name: "Storm", cat: "sound" }, { id: "t_glow", name: "Glow", cat: "vfx" }];
  const base = scriptSource(rows);
  registryCopies((left, right, settle) => {
    const before = Y.encodeStateAsUpdate(left.doc);
    for (const [id, name] of [["t_rain", "Heavy rain"], ["t_flare", "Lens flare"], ["t_storm", "Rain"], ["t_glow", "flare"]] as const) {
      assert.deepEqual(rename(left, id, name), { kind: "refused", reason: "value" }, id);
    }
    assert.deepEqual(Y.encodeStateAsUpdate(left.doc), before);
    written(rename(left, "t_storm", "Thunder"));
    settle();
    assert.equal(words(right, "S1", false), "Hear rain");
  }, undefined, registrySource({ ...base, productionTags: [...base.productionTags, ...extra] }));
});

test("Find's Tag all as in a shared script rewrites matches that differ from the name beyond case, and only for ruled categories", TIMEOUT, () => {
  for (const [cat, needle, visual, expected, label, name] of [
    ["prop", "mug <old>", "a mug &lt;old&gt; here", "a mug <old> here", [["mug <old>", "t:prop:mug <old>"]], "mug <old>"],
    ["sound", "mug <old>", "a mug &lt;old&gt; here", "a mug <old> here", [["mug <old>", "t:sound:mug <old>"]], "mug <old>"],
    ["prop", "mug <old>", "a mug &lt;old&gt; here", "a mug here", [["mug", "t:prop:mug"]], "mug"],
    ["sound", "mug <old>", "a mug &lt;old&gt; here", "a mug <old> here", [["mug <old>", "t:sound:mug"]], "mug"],
    ["prop", "MUG", "a mug here", "a mug here", [["mug", "t:prop:MUG"]], "MUG"]
  ] as const) {
    registryCopies((left, right, settle) => {
      const shown = left.reader.document().rows.map(row => ({ id: row.id, visualText: row.visualText }));
      const receipt = captureNativeBulkTags(left, shown, needle, false);
      assert.ok(receipt);
      const tagged = name === needle ? bulkTagNativeVisual(left, receipt, cat) : tagNativeRanges(left, receipt, cat, name);
      assert.equal(tagged.kind, "written");
      settle();
      for (const copy of [left, right]) {
        assert.equal(words(copy, "M1"), expected, cat + " " + needle + " as " + name);
        assert.deepEqual(labels(copy, "M1"), label);
        assert.ok(copy.reader.document().productionTags.some(tag => tag?.cat === cat && tag.name === name), cat + " item " + name);
      }
    }, undefined, scriptSource([{ id: "M1", audioText: "Mugs", visualText: visual }]));
  }
});

function mergeSource(): ValidatedDocument {
  const base = scriptSource(ROPE_ROWS);
  return registrySource({ ...base,
    productionTags: base.productionTags.map(tag => tag?.id === "t_rope" ? { ...tag, owner: "p2", notes: "Red one", status: "have" }
      : tag?.id === "t_case" ? { ...tag, notes: "Spare", status: "sourcing" } : tag),
    brollShots: [
      { id: "bs1", name: "Wide", origin: "list", props: [{ id: "t_rope", name: "Rope" }, { id: "t_lamp", name: "Lamp" }] },
      { id: "bs2", name: "Close", origin: "list", props: [{ id: "t_case", name: "Case" }, { id: "t_rope", name: "Rope" }] },
      { id: "bs3", name: "Medium", origin: "list" }
    ] });
}

type Records = { readonly productionTags: readonly (DocumentTag | null | undefined)[]; readonly brollShots: readonly DocumentShot[] };

function merged(document: Records) {
  const kept = document.productionTags.find(tag => tag?.id === "t_case");
  return { owner: kept?.owner, notes: kept?.notes, status: kept?.status, shots: document.brollShots.map(shot => [shot.id, shot.props ?? []]) };
}

test("a merge gives the kept item the other's owner, notes and higher status and moves shot props to it, as the single-user merge does", TIMEOUT, () => {
  const source = mergeSource();
  const single = structuredClone(source) as unknown as LiveRecords;
  assert.equal(renameRegistryTag(single, "prop", "Rope", "Case"), true);
  const expected = merged(single);
  assert.deepEqual([expected.owner, expected.notes, expected.status], ["p2", "Spare\nRed one", "have"]);
  registryCopies((left, right, settle) => {
    const undo = openNativeUndo(left);
    try {
      const before = merged(left.reader.document());
      written(rename(left, "t_rope", "Case"));
      settle();
      for (const copy of [left, right]) {
        assert.deepEqual(merged(copy.reader.document()), expected);
        assert.equal(stored(copy, "t_rope"), undefined);
      }
      assert.equal(undo.undo().kind, "written");
      settle();
      for (const copy of [left, right]) {
        assert.deepEqual(merged(copy.reader.document()), before);
        assert.equal(stored(copy, "t_rope")?.notes, "Red one");
      }
      assert.equal(undo.redo().kind, "written");
      settle();
      assert.deepEqual(merged(right.reader.document()), expected);
    } finally { undo.destroy(); }
  }, undefined, source, true);
});

test("a merge keeps the renamed item's file path and both items' unmerged edits on every copy, as the single-user merge does (#2357)", TIMEOUT, () => {
  const notes = (value: string) => ({ field: "notes", value }) as const, path = (value: string) => ({ field: "path", value }) as const;
  const details = (document: Records, name: string) => {
    const tag = document.productionTags.find(entry => entry?.name === name);
    return [tag?.notes, tag?.path, tag?.unmergedEdits ?? []];
  };
  for (const [rope, own, expected] of [
    [{ path: "rope.pdf" }, {}, ["Spare\nRed one", "rope.pdf", []]],
    [{ path: "rope.pdf" }, { path: "case.pdf", unmergedEdits: [notes("Old case")] }, ["Spare\nRed one", "case.pdf", [notes("Old case"), path("rope.pdf")]]],
    [{ notes: "", unmergedEdits: [notes("Old rope")] }, { unmergedEdits: [notes("Old case")] }, ["Spare", undefined, [notes("Old case"), notes("Old rope")]]]
  ] as const) {
    const base = mergeSource();
    const source = registrySource({ ...base, productionTags: base.productionTags.map(tag => tag?.id === "t_rope" ? { ...tag, ...rope }
      : tag?.id === "t_case" ? { ...tag, ...own } : tag) });
    const single = structuredClone(source) as unknown as LiveRecords;
    assert.equal(renameRegistryTag(single, "prop", "Rope", "Case"), true);
    assert.deepEqual(details(single, "Case"), expected);
    registryCopies((left, right, settle) => {
      const undo = openNativeUndo(left);
      try {
        const before = ["Case", "Rope"].map(name => details(left.reader.document(), name));
        written(rename(left, "t_rope", "Case"));
        settle();
        for (const copy of [left, right]) assert.deepEqual(details(copy.reader.document(), "Case"), expected);
        assert.equal(undo.undo().kind, "written");
        settle();
        for (const copy of [left, right]) assert.deepEqual(["Case", "Rope"].map(name => details(copy.reader.document(), name)), before);
      } finally { undo.destroy(); }
    }, undefined, source, true);
  }
});

test("a merge into an item Production shows only from a label gives it a record with the merged fields, moves shot props to it, and Undo restores the rest", TIMEOUT, () => {
  registryCopies((left, right, settle) => {
    written(changeNativeRegistry(left, { kind: "remove", collection: "tags", ids: ["t_case"] }));
    settle();
    const derived = left.reader.document().productionTags.find(tag => tag?.cat === "prop" && tag.name === "Case");
    assert.ok(derived?.id && !(left.roots.tags.get(derived.id) instanceof Y.Map), JSON.stringify(derived));
    const single = structuredClone(left.reader.document()) as unknown as LiveRecords;
    assert.equal(renameRegistryTag(single, "prop", "Rope", "Case"), true);
    const named = (document: Records) => {
      const kept = document.productionTags.find(tag => tag?.cat === "prop" && tag.name === "Case");
      return { owner: kept?.owner, notes: kept?.notes, status: kept?.status,
        shots: document.brollShots.map(shot => [shot.id, (shot.props ?? []).map(prop => [prop?.name, prop?.id === kept?.id])]) };
    };
    const expected = named(single);
    const undo = openNativeUndo(left);
    try {
      const before = named(left.reader.document());
      written(rename(left, "t_rope", "Case"));
      settle();
      for (const copy of [left, right]) {
        assert.deepEqual(named(copy.reader.document()), expected);
        assert.equal(stored(copy, "t_rope"), undefined);
      }
      assert.equal(undo.undo().kind, "written");
      settle();
      for (const copy of [left, right]) {
        assert.deepEqual(named(copy.reader.document()), before);
        assert.equal(stored(copy, "t_rope")?.notes, "Red one");
      }
    } finally { undo.destroy(); }
  }, undefined, mergeSource(), true);
});

test("a co-writer's concurrent note on the kept item and the merged notes settle on one value on every copy, and the note survives the author's Undo", TIMEOUT, () => {
  registryCopies((left, right, settle) => {
    const undo = openNativeUndo(left);
    try {
      written(changeNativeRegistry(right, { kind: "set", collection: "tags", ids: ["t_case"], fields: { notes: "Pack it" } }));
      written(rename(left, "t_rope", "Case"));
      settle();
      const kept = left.reader.document().productionTags.find(tag => tag?.id === "t_case");
      assert.deepEqual(right.reader.document().productionTags.find(tag => tag?.id === "t_case"), kept);
      assert.ok(kept?.notes === "Pack it" || kept?.notes === "Spare\nRed one", String(kept?.notes));
      assert.deepEqual([kept?.owner, kept?.status], ["p2", "have"]);
      assert.equal(undo.undo().kind, "written");
      settle();
      for (const copy of [left, right]) {
        assert.equal(stored(copy, "t_case")?.notes, "Pack it");
        assert.equal(stored(copy, "t_rope")?.notes, "Red one");
      }
    } finally { undo.destroy(); }
  }, undefined, mergeSource(), true);
});

test("a merge's own Undo never deletes a Production item even after a peer edits the kept item", TIMEOUT, () => {
  registryCopies((left, right, settle) => {
    const undo = openNativeUndo(left);
    try {
      written(rename(left, "t_rope", "Case"));
      settle();
      written(changeNativeRegistry(right, { kind: "set", collection: "tags", ids: ["t_case"], fields: { notes: "Pack it" } } satisfies NativeRegistryChange));
      settle();
      assert.equal(undo.undo().kind, "written");
      settle();
      for (const copy of [left, right]) {
        assert.equal(stored(copy, "t_case")?.notes, "Pack it");
        assert.equal(stored(copy, "t_rope")?.name, "Rope");
      }
    } finally { undo.destroy(); }
  }, undefined, scriptSource(ROPE_ROWS), true);
});

test("a shared rename stamps only the changed beats in the same edit", TIMEOUT, () => {
  const attribution = { by: "Renamer", at: "2026-12-12T10:00:00.000Z" };
  registryCopies((left, right, settle) => {
    const undo = openNativeUndo(left);
    try {
      const before = left.reader.document().rows;
      written(changeNativeRegistry(left, { kind: "set", collection: "tags", ids: ["t_rope"], fields: { name: "Cord" }, attribution }));
      settle();
      const rows = right.reader.document().rows;
      assert.deepEqual(rows.slice(0, 2).map(row => ({ by: row.updatedBy, at: row.updatedAt })), [attribution, attribution]);
      assert.deepEqual(rows[2], before[2]);
      assert.equal(undo.undo().kind, "written");
      settle();
      assert.deepEqual(labels(right, "R2"), [["rope", "t:prop:Rope"], ["case", "t:prop:Case"]]);
    } finally { undo.destroy(); }
  }, undefined, scriptSource([...ROPE_ROWS, { id: "R3", visualText: "Rope" }]), true);
});

function nestedCaseSource(): ValidatedDocument {
  return registrySource({
    rows: [{ id: "R1", visualText: "In " + span("location", "case", span("cast", "case", "Case")) + " today" }],
    productionTags: [{ id: "t_actor", cat: "cast", name: "case" }, { id: "t_place", cat: "location", name: "case" }]
  });
}

test("concurrent case renames keep one label per item on the same letters", TIMEOUT, () => {
  const source = nestedCaseSource();
  for (const first of ["cast", "location"]) registryCopies((left, right, settle) => {
    const cast = openNativeUndo(left), location = openNativeUndo(right);
    try {
      written(rename(left, "t_actor", "Case"));
      written(rename(right, "t_place", "Case"));
      settle();
      const expected = [["Case", "t:location:Case > t:cast:Case"]];
      assert.deepEqual(labels(left, "R1"), expected);
      const reopened = convertedScript(registryReload(right.reader.document()));
      try { assert.deepEqual(labels(reopened, "R1"), expected); } finally { reopened.doc.destroy(); }
      assert.equal((first === "cast" ? cast : location).undo().kind, "written");
      settle();
      assert.deepEqual(labels(left, "R1"), first === "cast" ? [["Case", "t:location:Case > t:cast:case"]] : expected);
      assert.equal((first === "cast" ? location : cast).undo().kind, "written");
      settle();
      assert.deepEqual(labels(left, "R1"), [["Case", "t:location:case > t:cast:case"]]);
      assert.equal((first === "cast" ? location : cast).redo().kind, "written");
      settle();
      assert.equal((first === "cast" ? cast : location).redo().kind, "written");
      settle();
      assert.deepEqual(labels(left, "R1"), expected);
    } finally { cast.destroy(); location.destroy(); }
  }, undefined, source, true);
});

test("an intervening tag cannot reveal a shorter spelling of the same application after Undo", TIMEOUT, () => {
  registryCopies((left, right, settle) => {
    const undo = openNativeUndo(right);
    try {
      written(rename(left, "t_actor", "Case"));
      written(rename(right, "t_place", "Case"));
      settle();
      assert.equal(undo.undo().kind, "written");
      settle();
      const target = { beat: "R1", cell: "visual" } as const;
      const caret = anchorNativeText(left, target, 7, 7);
      assert.equal(caret.kind, "anchored");
      assert.equal(typeNativeText(left, caret.range, "xy", { tag: "t:location:Case" }).kind, "written");
      const range = anchorNativeText(left, target, 3, 8);
      assert.equal(range.kind, "anchored");
      assert.equal(formatNativeText(left, range.range, { kind: "tag", id: "t:gear:Camera", on: true }).kind, "written");
      settle();
      assert.deepEqual(labels(right, "R1"), [
        ["Case", "t:location:Case > t:gear:Camera > t:cast:Case"],
        ["x", "t:location:Case > t:gear:Camera"],
        ["y", "t:location:Case"]
      ]);
    } finally { undo.destroy(); }
  }, undefined, nestedCaseSource(), true);
});

const NO_RECORD = [
  ["never had a record", (seed: NativeScript) => { seed.roots.tags.delete("t_rope"); seed.roots.tagKeys.delete("t_rope"); }],
  ["had its record removed", (seed: NativeScript) => { seed.roots.tags.get("t_rope")?.set("removed", true); }]
] as const;
const shownId = (script: NativeScript, name: string) => {
  const id = script.reader.document().productionTags.find(tag => tag?.name === name)?.id;
  assert.ok(id, name);
  return id;
};

for (const [why, prepare] of NO_RECORD) {
  test("an item that " + why + " and stands only in the text renames like any other, with Undo and Redo", TIMEOUT, () => {
    registryCopies((left, right, settle) => {
      const undo = openNativeUndo(left), id = shownId(left, "Rope");
      try {
        const result = rename(left, id, "Blue cord");
        written(result);
        assert.deepEqual("renamed" in result && result.renamed, { updated: 3, steps: [] });
        settle();
        for (const copy of [left, right]) {
          assert.deepEqual([words(copy, "R1"), words(copy, "R1", false), words(copy, "R2")],
            ["Bring Blue cord here", "Hold Blue cord tight", "Blue cord and case"]);
          assert.ok(names(copy).includes("prop:Blue cord") && !names(copy).includes("prop:Rope"));
          assert.equal(nativeMergedTagId(copy, id), shownId(copy, "Blue cord"));
        }
        assert.equal(undo.undo().kind, "written");
        settle();
        assert.equal(words(right, "R1"), "Bring the rope here");
        assert.ok(names(right).includes("prop:Rope") && !names(right).includes("prop:Blue cord"));
        assert.equal(undo.redo().kind, "written");
        settle();
        assert.equal(words(right, "R1"), "Bring Blue cord here");
        written(rename(right, shownId(right, "Blue cord"), "Line"));
        settle();
        assert.equal(words(left, "R1"), "Bring Line here");
      } finally { undo.destroy(); }
    }, prepare, scriptSource(ROPE_ROWS), true);
  });

  test("an item that " + why + " and stands only in the text merges into another item", TIMEOUT, () => {
    registryCopies((left, right, settle) => {
      written(rename(left, shownId(left, "Rope"), "Case"));
      settle();
      assert.equal(words(right, "R1"), "Bring Case here");
      assert.ok(!names(right).includes("prop:Rope"));
    }, prepare, scriptSource(ROPE_ROWS));
  });

  test("the first note on an item that " + why + " keeps the item under the id it was shown with", TIMEOUT, () => {
    registryCopies((left, right, settle) => {
      const id = shownId(left, "Rope");
      for (const [copy, fields] of [[left, { notes: "ten metres" }], [right, { status: "have" }]] as const) {
        assert.equal(changeNativeRegistry(copy, { kind: "updateTags", tags: [{ cat: "prop", name: "Rope" }], fields }).kind, "written");
        assert.equal(copy.reader.tagGroup(id)?.[0], shownId(copy, "Rope"));
      }
      settle();
      for (const copy of [left, right]) {
        const rope = copy.reader.document().productionTags.filter(tag => tag?.name === "Rope");
        assert.deepEqual(rope.map(tag => [tag?.notes, tag?.status]), [["ten metres", "have"]]);
        assert.equal(copy.reader.tagGroup(id)?.[0], rope[0]?.id);
        assert.equal(nativeMergedTagId(copy, id), rope[0]?.id);
      }
    }, prepare, scriptSource(ROPE_ROWS));
  });

  test("deleting an item that " + why + " with its labels clears the labels", TIMEOUT, () => {
    registryCopies((left, right, settle) => {
      const result = changeNativeRegistry(left, { kind: "untag", tags: [{ cat: "prop", name: "Rope" }], ids: [shownId(left, "Rope")] });
      assert.equal(result.kind, "written", JSON.stringify(result));
      settle();
      assert.equal(words(right, "R1"), "Bring the rope here");
      assert.ok(!names(right).includes("prop:Rope"));
    }, prepare, scriptSource(ROPE_ROWS));
  });
}

test("a mention of the old name that arrives after a rename is its own item and renames alone", TIMEOUT, () => {
  registryCopies((left, right, settle) => {
    written(rename(left, shownId(left, "Rope"), "Blue cord"));
    assert.equal(edit(right, { beat: "R3", cell: "visual" }, 0, 0, cellOf(right, "R2")).kind, "written");
    settle();
    const late = shownId(right, "Rope"), cord = shownId(right, "Blue cord");
    assert.equal(nativeMergedTagId(right, late), late);
    assert.equal(right.reader.tagGroup(late), undefined);
    written(rename(right, late, "Line"));
    settle();
    assert.equal(words(left, "R1"), "Bring Blue cord here");
    assert.equal(words(left, "R3"), "Line and case");
    assert.equal(shownId(left, "Blue cord"), cord);
  }, NO_RECORD[0][1], scriptSource([...ROPE_ROWS, { id: "R3", audioText: "Later", visualText: "" }]));
});

test("after two people rename one item at once, both resulting tags can be renamed", TIMEOUT, () => {
  registryCopies((left, right, settle) => {
    written(rename(left, "t_rope", "Cup"));
    written(rename(right, "t_rope", "Mug"));
    settle();
    written(rename(left, shownId(left, "Cup"), "Glass"));
    settle();
    written(rename(right, shownId(right, "Mug"), "Jug"));
    settle();
    assert.ok(["Glass", "Jug"].every(name => names(left).includes("prop:" + name)));
    assert.ok(["Cup", "Mug"].every(name => !names(left).includes("prop:" + name)));
    assert.match(words(left, "R1"), /^Bring (GlassJug|JugGlass) here$/);
  }, undefined, scriptSource(ROPE_ROWS));
});

const LATER_ROWS = [...ROPE_ROWS, { id: "R3", audioText: "Later", visualText: "" }];
const answers = (script: NativeScript, id: string) => [script.reader.tagGroup(id)?.[0] ?? id, nativeMergedTagId(script, id)];

test("an explicit merge of two Props from one name never redirects its record or props to a third item", TIMEOUT, () => {
  registryCopies((left, right, settle) => {
    const pasteRope = (beat: string) => assert.equal(edit(left, { beat, cell: "visual" }, 0, 0, cells(span("prop", "Rope", "Rope"))).kind, "written");
    const addProp = (copy: NativeScript, id: string) => assert.equal(changeNativeRegistry(copy, { kind: "addProp", id, prop: "Line" }).kind, "written");
    written(rename(left, shownId(left, "Rope"), "Cord"));
    const cord = shownId(left, "Cord");
    pasteRope("R3");
    written(rename(left, shownId(left, "Rope"), "Line"));
    const line = shownId(left, "Line");
    pasteRope("R4");
    settle();
    addProp(right, "bs2");
    settle();
    written(rename(left, line, "Cord"));
    addProp(right, "bs3");
    settle();
    for (const copy of [left, right]) {
      const props = (id: string) => copy.reader.document().brollShots.find(shot => shot.id === id)?.props;
      assert.deepEqual(answers(copy, line), [line, cord]);
      assert.deepEqual(props("bs2"), [{ id: cord, name: "Cord" }]);
      assert.deepEqual(props("bs3"), [{ id: line, name: "Line" }]);
    }
  }, NO_RECORD[0][1], scriptSource([...LATER_ROWS, { id: "R4", audioText: "Again", visualText: "" }]));
});

function bothCopies(check: (copy: NativeScript) => void, ...copies: NativeScript[]): void {
  for (const copy of copies) check(copy);
}

test("the id of an item that stands under its own name again never leads to the renamed one", TIMEOUT, () => {
  registryCopies((left, right, settle) => {
    const shown = shownId(left, "Rope"), rope = cellOf(left, "R2");
    written(rename(left, shown, "Cord"));
    assert.equal(edit(left, { beat: "R3", cell: "visual" }, 0, 0, rope).kind, "written");
    settle();
    assert.equal(shownId(right, "Rope"), shown);
    assert.equal(changeNativeRegistry(right, { kind: "updateTags", tags: [{ cat: "prop", name: "Rope" }], fields: { notes: "second" } }).kind, "written");
    settle();
    bothCopies(copy => {
      const second = shownId(copy, "Rope");
      assert.notEqual(second, shownId(copy, "Cord"));
      assert.deepEqual(answers(copy, shown), [second, second]);
    }, left, right);
    written(rename(left, shown, "Tow Rope"));
    settle();
    bothCopies(copy => {
      assert.equal(words(copy, "R1"), "Bring Cord here");
      assert.equal(words(copy, "R3"), "Tow Rope and case");
    }, left, right);
  }, NO_RECORD[0][1], scriptSource(LATER_ROWS));
});

test("every reader leads the id of a removed entry to the same item after a note and a rename at once", TIMEOUT, () => {
  const id = mintTagId("prop", "Rope"), source = scriptSource(ROPE_ROWS);
  const tags = source.productionTags.map(tag => tag?.id === "t_rope" ? { ...tag, id } : tag);
  registryCopies((left, right, settle) => {
    assert.equal(shownId(left, "Rope"), id);
    assert.equal(changeNativeRegistry(left, { kind: "updateTags", tags: [{ cat: "prop", name: "Rope" }], fields: { notes: "ten metres" } }).kind, "written");
    written(rename(right, id, "Cord"));
    settle();
    bothCopies(copy => {
      const [card, inspector] = answers(copy, id);
      assert.equal(card, inspector);
      assert.equal(card, shownId(copy, "Rope"));
    }, left, right);
  }, seed => { seed.roots.tags.get(id)?.set("removed", true); }, registrySource({ rows: ROPE_ROWS, productionTags: tags }));
});

test("the id an item was shown with follows its entry into another item", TIMEOUT, () => {
  registryCopies((left, right, settle) => {
    const shown = shownId(left, "Rope");
    assert.equal(changeNativeRegistry(right, { kind: "updateTags", tags: [{ cat: "prop", name: "Rope" }], fields: { notes: "ten metres" } }).kind, "written");
    settle();
    const entry = shownId(left, "Rope");
    written(rename(right, entry, "Case"));
    settle();
    bothCopies(copy => {
      assert.equal(nativeMergedTagId(copy, entry), "t_case");
      assert.deepEqual(answers(copy, shown), ["t_case", "t_case"]);
    }, left, right);
    const status = changeNativeRegistry(left, { kind: "set", collection: "tags", ids: [shown], fields: { status: "have" } });
    assert.equal(status.kind, "written", JSON.stringify(status));
    settle();
    bothCopies(copy => assert.equal(copy.reader.document().productionTags.find(tag => tag?.id === "t_case")?.status, "have"), left, right);
  }, NO_RECORD[0][1], scriptSource(ROPE_ROWS));
});

test("a shot prop that points to an item's old id can be removed as the item it shows", TIMEOUT, () => {
  const id = mintTagId("prop", "Rope");
  registryCopies((left, right, settle) => {
    written(rename(left, "t_rope", "Cord"));
    left.roots.shots.get("bs1")?.set("props", newNativeShotProps([{ id, name: "Rope" }]));
    settle();
    const prop = (copy: NativeScript) => copy.reader.document().brollShots.find(shot => shot.id === "bs1")?.props ?? [];
    assert.deepEqual(prop(right), [{ id: "t_rope", name: "Cord" }]);
    assert.equal(edit(right, { beat: "R3", cell: "visual" }, 0, 0, cells(span("prop", "Rope", "Rope"))).kind, "written");
    settle();
    bothCopies(copy => {
      const shown = prop(copy)[0]?.id ?? "";
      assert.equal(shown, shownId(copy, "Rope"));
      assert.deepEqual(answers(copy, id), [shown, shown]);
    }, left, right);
    assert.equal(changeNativeRegistry(left, { kind: "removeProp", id: "bs1", prop: id }).kind, "written");
    settle();
    bothCopies(copy => { assert.deepEqual(prop(copy), []); }, left, right);
  }, seed => {
    for (const item of [id, "t_rope"]) seed.roots.tagKeys.set(item, registryKey("prop", "Rope"));
  }, scriptSource(LATER_ROWS));
});

for (const lower of ["first", "second"]) test("an old id leads to none of several items that came from one name, the " + lower + " with the lower id", TIMEOUT, () => {
  registryCopies((one, two, settle) => {
    const [left, right] = lower === "first" ? [one, two] : [two, one];
    const shown = shownId(left, "Rope"), rope = cellOf(left, "R2");
    const note = (copy: NativeScript, notes: string) =>
      assert.equal(changeNativeRegistry(copy, { kind: "updateTags", tags: [{ cat: "prop", name: "Rope" }], fields: { notes } }).kind, "written");
    note(left, "first");
    const first = shownId(left, "Rope");
    written(rename(left, first, "Cord"));
    settle();
    assert.deepEqual(answers(right, shown), [first, first]);
    assert.equal(edit(left, { beat: "R3", cell: "visual" }, 0, 0, rope).kind, "written");
    settle();
    const undo = openNativeUndo(right);
    try {
      written(rename(right, shown, "Line"));
      settle();
      const second = shownId(right, "Line");
      assert.equal(first < second, lower === "first");
      const neither = (copy: NativeScript) => {
        assert.deepEqual([copy.reader.tagGroup(shown), nativeMergedTagId(copy, shown)], [undefined, null]);
        assert.deepEqual([nativeMergedTagId(copy, first), nativeMergedTagId(copy, second)], [first, second]);
      };
      bothCopies(neither, left, right);
      const before = left.reader.document();
      for (const change of [
        { kind: "set", collection: "tags", ids: [shown], fields: { name: "Tow Rope" } },
        { kind: "set", collection: "tags", ids: [shown], fields: { name: "Case" } },
        { kind: "set", collection: "tags", ids: [shown], fields: { status: "have" } },
        { kind: "remove", collection: "tags", ids: [shown] }
      ] as NativeRegistryChange[]) {
        assert.notEqual(changeNativeRegistry(left, change).kind, "written", change.kind);
        assert.deepEqual(left.reader.document(), before);
      }
      assert.equal(undo.undo().kind, "written");
      settle();
      bothCopies(copy => {
        assert.notEqual(shownId(copy, "Rope"), first);
        assert.deepEqual(answers(copy, shown), [shownId(copy, "Rope"), shownId(copy, "Rope")]);
      }, left, right);
      assert.equal(undo.redo().kind, "written");
      settle();
      bothCopies(neither, left, right);
      written(rename(left, second, "Cord"));
      settle();
      bothCopies(copy => {
        const cord = shownId(copy, "Cord");
        assert.deepEqual(answers(copy, shown), [cord, cord]);
      }, left, right);
    } finally { undo.destroy(); }
  }, NO_RECORD[0][1], scriptSource(LATER_ROWS), true);
});

const shotProps = (copy: NativeScript) => (copy.reader.document().brollShots[0]?.props ?? []).map(prop => prop?.name);
const registry = (copy: NativeScript, change: NativeRegistryChange) => assert.equal(changeNativeRegistry(copy, change).kind, "written");
const addItem = (copy: NativeScript, name: string) => registry(copy, { kind: "create", collection: "tags", fields: { cat: "prop", name } });
const deleteItem = (copy: NativeScript, name: string) => registry(copy, { kind: "remove", collection: "tags", ids: [shownId(copy, name)] });

for (const [why, id] of [["has an id of its own", "t_lamp"], ["has the id its name gives", mintTagId("prop", "Lamp")]] as const) {
  for (const late of [false, true]) for (const used of [false, true]) {
    const when = (late ? "after" : "beside") + " the delete" + (used ? " and given a note" : "");
    for (const lower of [true, false]) test(`a shot keeps a renamed prop when its old name is added again, for an item that ${why}, tagged ${when}, renamed by the ${lower ? "lower" : "higher"} client`, TIMEOUT, () => {
      registryCopies((one, two, settle) => {
        const [left, right] = lower ? [one, two] : [two, one];
        const undo = openNativeUndo(left);
        const both = (name: string) => bothCopies(copy => {
          assert.deepEqual(copy.reader.document().brollShots[0]?.props, [{ id: shownId(copy, name), name }]);
        }, left, right);
        try {
          deleteItem(left, "Lamp");
          if (late) settle();
          assert.equal(edit(right, { beat: "R1", cell: "visual" }, 0, 0, cells(span("prop", "Lamp", "Lamp"))).kind, "written");
          settle();
          if (used) registry(right, { kind: "updateTags", tags: [{ cat: "prop", name: "Lamp" }], fields: { notes: "brass" } });
          settle();
          assert.deepEqual([shotProps(left), shotProps(right)], [["Lamp"], ["Lamp"]]);
          written(rename(left, shownId(left, "Lamp"), "Torch"));
          settle();
          both("Torch");
          addItem(right, "Lamp");
          settle();
          both("Torch");
          written(rename(right, shownId(right, "Lamp"), "Lantern"));
          settle();
          both("Torch");
          assert.equal(undo.undo().kind, "written");
          settle();
          assert.deepEqual([shotProps(left), shotProps(right)], [["Lamp"], ["Lamp"]]);
          assert.equal(undo.redo().kind, "written");
          settle();
          both("Torch");
        } finally { undo.destroy(); }
      }, undefined, registrySource({
        rows: [{ id: "R1", audioText: "Words", visualText: " on" }],
        productionTags: [{ id, name: "Lamp", cat: "prop" }],
        brollShots: [{ id: "bs1", name: "Wide", origin: "list", props: [{ id, name: "Lamp" }] }]
      }), true);
    });
  }
}

test("a deleted prop that an inner rename renames in the text keeps its new name when the old one is added again", TIMEOUT, () => {
  registryCopies((left, right, settle) => {
    deleteItem(left, "Lamp stand");
    settle();
    written(rename(left, shownId(left, "Lamp"), "Torch"));
    settle();
    assert.ok(names(right).includes("prop:Torch stand"));
    bothCopies(copy => { assert.deepEqual(shotProps(copy), ["Torch stand"]); }, left, right);
    addItem(right, "Lamp stand");
    settle();
    bothCopies(copy => { assert.deepEqual(shotProps(copy), ["Torch stand"]); }, left, right);
  }, undefined, registrySource({
    rows: [{ id: "R1", audioText: "", visualText: span("prop", "Lamp stand", span("prop", "Lamp", "Lamp") + " stand") }],
    productionTags: [{ id: "t_lamp", name: "Lamp", cat: "prop" }, { id: "t_stand", name: "Lamp stand", cat: "prop" }],
    brollShots: [{ id: "bs1", name: "Wide", origin: "list", props: [{ id: "t_stand", name: "Lamp stand" }] }]
  }));
});

for (const id of ["t_stand", mintTagId("prop", "Lamp stand")]) for (const lower of [true, false]) {
  test(`a shot stays on an outer tag renamed from inside when its old words are tagged again, for the id ${id}, renamed by the ${lower ? "lower" : "higher"} client`, TIMEOUT, () => {
    registryCopies((one, two, settle) => {
      const [left, right] = lower ? [one, two] : [two, one];
      const undo = openNativeUndo(left);
      const both = (name: string) => bothCopies(copy => {
        assert.deepEqual(copy.reader.document().brollShots[0]?.props, [{ id: shownId(copy, name), name }]);
      }, left, right);
      try {
        deleteItem(left, "Lamp stand");
        settle();
        written(rename(left, shownId(left, "Lamp"), "Torch"));
        settle();
        both("Torch stand");
        assert.equal(edit(right, { beat: "R2", cell: "visual" }, 0, 0, cells(span("prop", "Lamp stand", "Lamp stand"))).kind, "written");
        settle();
        both("Torch stand");
        registry(right, { kind: "updateTags", tags: [{ cat: "prop", name: "Lamp stand" }], fields: { notes: "brass" } });
        settle();
        both("Torch stand");
        assert.equal(undo.undo().kind, "written");
        settle();
        both("Lamp stand");
        assert.equal(undo.redo().kind, "written");
        settle();
        both("Torch stand");
        written(rename(right, shownId(right, "Torch stand"), "torch stand"));
        settle();
        both("torch stand");
      } finally { undo.destroy(); }
    }, undefined, registrySource({
      rows: [{ id: "R1", audioText: "", visualText: span("prop", "Lamp stand", span("prop", "Lamp", "Lamp") + " stand") }, { id: "R2", audioText: "", visualText: " on" }],
      productionTags: [{ id: "t_lamp", name: "Lamp", cat: "prop" }, { id, name: "Lamp stand", cat: "prop" }],
      brollShots: [{ id: "bs1", name: "Wide", origin: "list", props: [{ id, name: "Lamp stand" }] }]
    }), true);
  });
}

test("a shot stays on the renamed item when a co-writer undoes deleting the first one", TIMEOUT, () => {
  registryUndoCopies((left, right, settle) => {
    const undo = openNativeUndo(right);
    try {
      deleteItem(right, "Lamp");
      settle();
      addItem(left, "Lamp");
      written(rename(left, shownId(left, "Lamp"), "Torch"));
      settle();
      assert.equal(undo.undo().kind, "written");
      settle();
      bothCopies(copy => {
        assert.deepEqual(shotProps(copy), ["Torch"]);
        assert.ok(names(copy).includes("prop:Lamp") && names(copy).includes("prop:Torch"));
      }, left, right);
    } finally { undo.destroy(); }
  });
});

for (const lower of [true, false]) test("a rename that moves a shot to the item added again keeps the prop a co-writer removes at the same moment, renamed by the " + (lower ? "lower" : "higher") + " client", TIMEOUT, () => {
  registryCopies((one, two, settle) => {
    const [left, right] = lower ? [one, two] : [two, one];
    deleteItem(left, "Lamp");
    addItem(left, "Lamp");
    settle();
    written(rename(left, shownId(left, "Lamp"), "Torch"));
    registry(right, { kind: "removeProp", id: "bs1", prop: "t_lamp" });
    settle();
    bothCopies(copy => { assert.deepEqual(shotProps(copy), ["Torch"]); }, left, right);
    registry(right, { kind: "removeProp", id: "bs1", prop: shownId(right, "Torch") });
    settle();
    bothCopies(copy => { assert.deepEqual(shotProps(copy), []); }, left, right);
  });
});

test("a shot whose prop was deleted follows the new item of that name through a rename, beside what a co-writer does at once", TIMEOUT, () => {
  registryCopies((left, right, settle) => {
    const props = shotProps;
    const both = (expected: readonly string[]) => { for (const copy of [left, right]) assert.deepEqual(props(copy), expected); };
    const undo = openNativeUndo(left);
    try {
      assert.equal(changeNativeRegistry(left, { kind: "remove", collection: "tags", ids: ["t_lamp"] }).kind, "written");
      settle();
      assert.equal(changeNativeRegistry(right, { kind: "create", collection: "tags", fields: { cat: "prop", name: "Lamp" } }).kind, "written");
      settle();
      both(["Lamp"]);
      const again = left.reader.document().productionTags.find(tag => tag?.name === "Lamp")?.id;
      assert.ok(again && again !== "t_lamp");
      written(rename(left, again, "Desk lamp"));
      assert.equal(changeNativeRegistry(right, { kind: "addProp", id: "bs1", prop: "Rope" }).kind, "written");
      settle();
      both(["Desk lamp", "Rope"]);
      assert.equal(undo.undo().kind, "written");
      settle();
      both(["Lamp", "Rope"]);
      assert.equal(undo.redo().kind, "written");
      assert.equal(changeNativeRegistry(right, { kind: "removeProp", id: "bs1", prop: "t_rope" }).kind, "written");
      settle();
      both(["Desk lamp"]);
    } finally { undo.destroy(); }
  }, undefined, undefined, true);
});
