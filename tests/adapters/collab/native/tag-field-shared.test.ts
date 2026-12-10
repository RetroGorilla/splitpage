import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { formatNativeText, labelNativeVisual } from "../../../../src/adapters/collab/native/format-commands.ts";
import { scriptCellOf } from "../../../../src/bootstrap/richtext.ts";
import { replaceText, setMark } from "../../../../src/core/text/edits.ts";
import { toHtml } from "../../../../src/core/text/html.ts";
import { namedTagId } from "../../../../src/core/text/runs.ts";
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

const COMMENT = { id: "c1", body: "Check this", replies: [], resolved: false, kind: "anchor" };

function marked(visualText: string) {
  return registrySource({ rows: [{ id: "R1", audioText: "Narration", visualText }], comments: [COMMENT],
    productionTags: [...registrySource().productionTags, { id: "t_mug", name: "blue mug", cat: "prop" }] });
}

function shownHtml(script: NativeScript): string {
  return script.reader.document().rows[0]?.visualText ?? "";
}

function unsharedRewrite(visualText: string, from: number, to: number): string {
  const filled = replaceText(scriptCellOf(visualText), from, to, "blue mug");
  return toHtml(setMark(filled, from, from + "blue mug".length, "tag", namedTagId("prop", "blue mug")));
}

const MARKED_CASES: readonly [string, string][] = [
  ["a comment on the words", 'Grab the <span class="cmt-anchor" data-cmt="c1">mugs</span> here'],
  ["bold words", "Grab the <strong>mugs</strong> here"],
  ["a comment that ends just before the words", 'Grab <span class="cmt-anchor" data-cmt="c1">the </span>mugs here'],
  ["bold just before the words", "Grab the <strong>x</strong>mugs here"],
  ["bold on the first half of the words", "Grab the <strong>mu</strong>gs here"],
  ["bold on the second half of the words", "Grab the mu<strong>gs</strong> here"],
  ["a comment on part of the words", 'Grab the m<span class="cmt-anchor" data-cmt="c1">ug</span>s here']
];

for (const [name, visualText] of MARKED_CASES) {
  test("the rewrite of " + name + " gives the same text and marks as a script that is not shared, through Undo and Redo", TIMEOUT, () => {
    const from = projection(scriptCellOf(visualText)).indexOf("mugs");
    const expected = unsharedRewrite(visualText, from, from + 4);
    registryCopies((left, right, settle) => {
      const undo = openNativeUndo(left);
      try {
        assert.equal(label(left, from, from + 4, REWRITE)?.kind, "written");
        settle();
        for (const copy of [left, right]) assert.equal(shownHtml(copy), expected);
        assert.equal(undo.undo().kind, "written");
        settle();
        for (const copy of [left, right]) assert.equal(shownHtml(copy), toHtml(scriptCellOf(visualText)));
        assert.equal(undo.redo().kind, "written");
        settle();
        for (const copy of [left, right]) assert.equal(shownHtml(copy), expected);
      } finally { undo.destroy(); }
    }, undefined, marked(visualText), true);
  });
}

test("the comment anchor stays around the new name on every copy after a rewrite, Undo and Redo", TIMEOUT, () => {
  registryCopies((left, right, settle) => {
    const undo = openNativeUndo(left);
    try {
      const anchored = () => cellOf(left).flatMap(run => !run.atom && run.marks.cmt?.includes("c1") ? [run.text] : []).join("");
      assert.equal(label(left, 9, 13, REWRITE)?.kind, "written");
      settle();
      assert.equal(anchored(), "blue mug");
      assert.equal(undo.undo().kind, "written");
      settle();
      assert.equal(anchored(), "mugs");
      assert.equal(undo.redo().kind, "written");
      settle();
      assert.equal(anchored(), "blue mug");
      assert.equal(shownHtml(right), shownHtml(left));
    } finally { undo.destroy(); }
  }, undefined, marked('Grab the <span class="cmt-anchor" data-cmt="c1">mugs</span> here'), true);
});

for (const [name, from, to] of [["the words", 9, 13], ["part of the words", 10, 12]] as const) {
  test("a co-writer's comment on " + name + " that arrives while the field is open is treated as a script that is not shared treats it", TIMEOUT, () => {
    registryCopies((left, right, settle) => {
      const mine = anchorNativeText(left, { beat: "R1", cell: "visual" }, 9, 13);
      const theirs = anchorNativeText(right, { beat: "R1", cell: "visual" }, from, to);
      assert.equal(mine.kind, "anchored");
      assert.equal(theirs.kind, "anchored");
      if (mine.kind !== "anchored" || theirs.kind !== "anchored") return;
      assert.equal(formatNativeText(right, theirs.range, { kind: "comment", id: "c1", on: true }).kind, "written");
      settle();
      const commented = shownHtml(left);
      assert.equal(labelNativeVisual(left, mine.range, REWRITE).kind, "written");
      settle();
      for (const copy of [left, right]) assert.equal(shownHtml(copy), unsharedRewrite(commented, 9, 13));
    }, undefined, marked("Grab the mugs here"));
  });
}

test("a rewrite over words that hold a tag is refused and writes nothing", TIMEOUT, () => {
  const rows = [{ id: "R1", audioText: "Narration", visualText: 'Grab <span class="tag-anchor" data-tag-cat="vfx" data-tag-name="mugs">mugs</span> here' }];
  registryCopies(left => {
    const before = Y.encodeStateAsUpdate(left.doc);
    const result = label(left, 5, 9, REWRITE);
    assert.equal(result?.kind, "refused");
    assert.deepEqual(Y.encodeStateAsUpdate(left.doc), before);
  }, undefined, registrySource({ rows, productionTags: [...registrySource().productionTags, { id: "t_mug", name: "blue mug", cat: "prop" }] }));
});
