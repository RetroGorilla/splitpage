import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { labelNativeVisual } from "../../../../src/adapters/collab/native/format-commands.ts";
import type { NativeVisualLabel } from "../../../../src/adapters/collab/native/format-commands.ts";
import type { NativeScript } from "../../../../src/adapters/collab/native/script.ts";
import { anchorNativeText, typeNativeText } from "../../../../src/adapters/collab/native/text-commands.ts";
import { openNativeUndo } from "../../../../src/adapters/collab/native/undo-commands.ts";
import { projection, tagStack } from "../../../../src/core/text/runs.ts";
import type { Run } from "../../../../src/core/text/runs.ts";
import { registryCopies, registrySource } from "./registry-harness.ts";

const TIMEOUT = { timeout: 20000 };
const ROWS = [{ id: "R1", audioText: "Narration", visualText: "Grab the mugs here" }];

function source() {
  return registrySource({ rows: ROWS, productionTags: [...registrySource().productionTags, { id: "t_mug", name: "blue mug", cat: "prop" }] });
}

function cellOf(script: NativeScript): readonly Run[] {
  return script.reader.row("R1")?.visual ?? [];
}

function words(script: NativeScript): string {
  return projection(cellOf(script));
}

function labels(script: NativeScript): [string, string][] {
  return cellOf(script).flatMap(run => run.atom || !run.marks.tag ? [] : [[run.text, tagStack(run.marks).join(" > ")] as [string, string]]);
}

function names(script: NativeScript): string[] {
  return script.reader.document().productionTags.flatMap(tag => tag ? [tag.cat + ":" + tag.name] : []).sort();
}

function label(script: NativeScript, from: number, to: number, value: NativeVisualLabel) {
  const anchored = anchorNativeText(script, { beat: "R1", cell: "visual" }, from, to);
  assert.equal(anchored.kind, "anchored");
  return anchored.kind === "anchored" ? labelNativeVisual(script, anchored.range, value) : null;
}

const REWRITE: NativeVisualLabel = { cat: "prop", name: "blue mug", words: "mugs", completion: "blue mug" };

test("the tag field's rewrite writes the item's name in place of the selected words, tagged, on every copy", TIMEOUT, () => {
  registryCopies((left, right, settle) => {
    assert.equal(label(left, 9, 13, REWRITE)?.kind, "written");
    settle();
    for (const copy of [left, right]) {
      assert.equal(words(copy), "Grab the blue mug here");
      assert.deepEqual(labels(copy), [["blue mug", "t:prop:blue mug"]]);
      assert.deepEqual(names(copy).filter(name => name.includes("mug")), ["prop:blue mug"]);
    }
  }, undefined, source());
});

test("one Undo by the author gives the words back and keeps the item; Redo writes the name again; the co-writer's Undo changes nothing", TIMEOUT, () => {
  registryCopies((left, right, settle) => {
    const mine = openNativeUndo(left), theirs = openNativeUndo(right);
    try {
      const before = names(left);
      assert.equal(label(left, 9, 13, REWRITE)?.kind, "written");
      settle();
      assert.equal(theirs.undo().kind, "unchanged");
      settle();
      assert.equal(words(right), "Grab the blue mug here");
      assert.equal(mine.undo().kind, "written");
      settle();
      for (const copy of [left, right]) {
        assert.equal(words(copy), "Grab the mugs here");
        assert.deepEqual(labels(copy), []);
        assert.deepEqual(names(copy), before);
      }
      assert.equal(mine.redo().kind, "written");
      settle();
      for (const copy of [left, right]) {
        assert.equal(words(copy), "Grab the blue mug here");
        assert.deepEqual(labels(copy), [["blue mug", "t:prop:blue mug"]]);
      }
    } finally { mine.destroy(); theirs.destroy(); }
  }, undefined, source(), true);
});

test("a new item named after the words is made and tagged without changing a letter, and Undo keeps the item", TIMEOUT, () => {
  registryCopies((left, right, settle) => {
    const undo = openNativeUndo(left);
    try {
      assert.equal(label(left, 9, 13, { cat: "prop", name: "mugs", words: "mugs" })?.kind, "written");
      settle();
      for (const copy of [left, right]) {
        assert.equal(words(copy), "Grab the mugs here");
        assert.deepEqual(labels(copy), [["mugs", "t:prop:mugs"]]);
      }
      assert.equal(undo.undo().kind, "written");
      settle();
      for (const copy of [left, right]) {
        assert.deepEqual(labels(copy), []);
        assert.ok(names(copy).includes("prop:mugs"));
      }
    } finally { undo.destroy(); }
  }, undefined, source(), true);
});

test("race: a co-writer types inside the words while the rewrite is applied; every copy agrees and the co-writer's letter stays", TIMEOUT, () => {
  registryCopies((left, right, settle) => {
    const at = anchorNativeText(right, { beat: "R1", cell: "visual" }, 11);
    assert.equal(at.kind, "anchored");
    assert.equal(at.kind === "anchored" && typeNativeText(right, at.range, "X", {}).kind, "written");
    assert.equal(label(left, 9, 13, REWRITE)?.kind, "written");
    settle();
    const shown = words(left);
    assert.equal(words(right), shown);
    assert.ok(shown.includes("X"), shown);
    assert.ok(shown.includes("blue mug"), shown);
    assert.ok(!shown.includes("mugs"), shown);
  }, undefined, source());
});

test("race: both copies apply the rewrite to the same words at once; both names stay side by side, tagged, and the copies agree", TIMEOUT, () => {
  registryCopies((left, right, settle) => {
    assert.equal(label(left, 9, 13, REWRITE)?.kind, "written");
    assert.equal(label(right, 9, 13, REWRITE)?.kind, "written");
    settle();
    for (const copy of [left, right]) {
      assert.equal(words(copy), "Grab the blue mugblue mug here");
      assert.deepEqual(labels(copy).map(([, id]) => id), ["t:prop:blue mug"]);
      assert.deepEqual(names(copy).filter(name => name.includes("mug")), ["prop:blue mug"]);
    }
  }, undefined, source());
});

test("race: one copy rewrites while the other tags the same words as they are; no word is lost and the copies agree", TIMEOUT, () => {
  registryCopies((left, right, settle) => {
    assert.equal(label(left, 9, 13, REWRITE)?.kind, "written");
    assert.equal(label(right, 9, 13, { cat: "gear", name: "mugs", words: "mugs" })?.kind, "written");
    settle();
    for (const copy of [left, right]) {
      assert.equal(words(copy), "Grab the blue mug here");
      assert.deepEqual(labels(copy), [["blue mug", "t:prop:blue mug"]]);
      assert.ok(names(copy).includes("gear:mugs"));
    }
  }, undefined, source());
});

test("a rewrite over words that hold a tag is refused and writes nothing", TIMEOUT, () => {
  const rows = [{ id: "R1", audioText: "Narration", visualText: 'Grab <span class="tag-anchor" data-tag-cat="vfx" data-tag-name="mugs">mugs</span> here' }];
  registryCopies(left => {
    const before = Y.encodeStateAsUpdate(left.doc);
    const result = label(left, 5, 9, REWRITE);
    assert.equal(result?.kind, "refused");
    assert.deepEqual(Y.encodeStateAsUpdate(left.doc), before);
  }, undefined, registrySource({ rows, productionTags: [...registrySource().productionTags, { id: "t_mug", name: "blue mug", cat: "prop" }] }));
});
