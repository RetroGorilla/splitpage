import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { removeNativeComment } from "../../../../src/adapters/collab/native/comment-commands.ts";
import { changeNativeTag, completeNativeTypedTag, formatNativeText } from "../../../../src/adapters/collab/native/format-commands.ts";
import type { NativeTagChange } from "../../../../src/adapters/collab/native/format-commands.ts";
import type { NativeScript } from "../../../../src/adapters/collab/native/script.ts";
import { insertNativeBeatAdjacent } from "../../../../src/adapters/collab/native/insert-commands.ts";
import { moveNativeBlocks } from "../../../../src/adapters/collab/native/move-commands.ts";
import { joinNativeRow } from "../../../../src/adapters/collab/native/structure-commands.ts";
import { anchorNativeText, deleteNativeText, replaceNativeText, typeNativeText } from "../../../../src/adapters/collab/native/text-commands.ts";
import { openNativeUndo } from "../../../../src/adapters/collab/native/undo-commands.ts";
import { scriptCellOf } from "../../../../src/bootstrap/richtext.ts";
import { isRuledTagCategory } from "../../../../src/core/document/tags.ts";
import { foldedName } from "../../../../src/core/production/tags.ts";
import { changeTaggedSpan } from "../../../../src/core/production/tag-word.ts";
import { sliceCell } from "../../../../src/core/text/edits.ts";
import { toHtml } from "../../../../src/core/text/html.ts";
import { namedTagId, projection, tagNameOf, tagStack, withTagStack } from "../../../../src/core/text/runs.ts";
import type { Marks, Run } from "../../../../src/core/text/runs.ts";
import { convertedScript, joinedScript } from "./helpers.ts";
import { registryCopies, registrySource } from "./registry-harness.ts";

const TIMEOUT = { timeout: 20000 };
type Cell = "visual" | "narration";

const tag = (cat: string, name: string, inner: string) => `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="${name}">${inner}</span>`;

function source(html: string, cell: Cell = "visual") {
  const row = cell === "visual" ? { id: "R1", audioText: "Narration", visualText: html } : { id: "R1", audioText: html, visualText: "Shot" };
  return registrySource({ rows: [row], comments: [{ id: "c1", body: "Check", replies: [], resolved: false, kind: "anchor" }] });
}

function cellOf(script: NativeScript, cell: Cell = "visual"): readonly Run[] {
  const row = script.reader.row("R1");
  return (cell === "visual" ? row?.visual : row?.narration) ?? [];
}

function shown(script: NativeScript, cell: Cell = "visual"): string {
  return toHtml(cellOf(script, cell));
}

function labels(script: NativeScript, cell: Cell = "visual"): [string, string][] {
  return cellOf(script, cell).flatMap(run => run.atom || !run.marks.tag ? [] : [[run.text, tagStack(run.marks).join(" > ")] as [string, string]]);
}

function names(script: NativeScript): string[] {
  return script.reader.document().productionTags.flatMap(entry => entry ? [entry.cat + ":" + entry.name] : []).sort();
}

type TagPick = Omit<NativeTagChange, "start" | "end" | "depth"> & { readonly depth?: number };

function depthIn(runs: readonly Run[], from: number, value: TagPick): number {
  return value.depth ?? Math.max(0, tagStack(sliceCell(runs, from, from + 1)[0]?.marks ?? {}).indexOf(value.id));
}

function change(script: NativeScript, from: number, to: number, value: TagPick, cell: Cell = "visual") {
  return changeNativeTag(script, { beat: "R1", cell }, { ...value, start: from, end: to, depth: depthIn(cellOf(script, cell), from, value) });
}

function unsharedRuns(runs: readonly Run[], from: number, to: number, value: TagPick): string {
  const next = changeTaggedSpan(runs, { from, to, depth: depthIn(runs, from, value), id: value.id }, namedTagId(value.cat, value.name), value.completion ?? null);
  assert.ok(next);
  return toHtml(next);
}

function unshared(html: string, from: number, to: number, value: TagPick): string {
  return unsharedRuns(scriptCellOf(html), from, to, value);
}

function reading(runs: readonly Run[]): string[] {
  const letters = runs.flatMap(run => run.atom ? [] : Array.from(run.text, ch => ({ ch, plain: toHtml([{ text: "x", marks: withTagStack(run.marks, []) }]), stack: tagStack(run.marks) })));
  const extent = (at: number, id: string) => {
    let from = at, to = at + 1;
    while (from > 0 && letters[from - 1]?.stack.includes(id)) from--;
    while (to < letters.length && letters[to]?.stack.includes(id)) to++;
    return from + ":" + to;
  };
  return letters.map(({ ch, plain, stack }, at) => {
    const groups: string[][] = [];
    stack.forEach((id, depth) => {
      if (depth > 0 && extent(at, id) === extent(at, stack[depth - 1] as string)) groups.at(-1)?.push(id); else groups.push([id]);
    });
    return ch + plain + JSON.stringify(groups.map(group => group.sort()));
  });
}

function ruledTagsReadTheirNames(script: NativeScript, cell: Cell = "visual"): void {
  for (const [words, path] of labels(script, cell)) {
    const id = path.split(" > ").at(-1) ?? "", named = tagNameOf(id);
    if (named && isRuledTagCategory(named.cat)) assert.equal(foldedName(words), foldedName(named.name), `${id} reads ${words}`);
  }
}

const LAMP = tag("prop", "Lamp", "Lamp");
const TO_GEAR: TagPick = { id: namedTagId("prop", "Lamp"), cat: "gear", name: "Lamp", words: "Lamp" };
test("Edit tag accepts a span with a deleted comment anchor", () => {
  const script = convertedScript(source('<span class="cmt-anchor" data-cmt="c1">' + LAMP + "</span>"), 5);
  try {
    assert.equal(removeNativeComment(script, { comment: "c1" }).kind, "written");
    assert.equal(change(script, 0, 4, TO_GEAR).kind, "written");
    assert.deepEqual(labels(script), [["Lamp", namedTagId("gear", "Lamp")]]);
    assert.deepEqual(script.reader.commentAnchor("c1"), { rowId: "R1", field: "visualText" });
  } finally { script.doc.destroy(); }
});

const RAIN = tag("sound", "rain on umbrella", "<em>Rain</em>");
const RAIN_TO_PROP: TagPick = { id: namedTagId("sound", "rain on umbrella"), cat: "prop", name: "rain on umbrella", words: "Rain", completion: "rain on umbrella" };
const VFX_LAMP = tag("vfx", "red lamp", LAMP);
const PROP_AROUND_VFX = tag("prop", "Lamp", tag("vfx", "red lamp", "Lamp"));
const THREE_LEVELS = tag("vfx", "red lamp", tag("prop", "Lamp", tag("sound", "click", "Lamp")));
const VFX_TO_SOUND: TagPick = { id: namedTagId("vfx", "red lamp"), cat: "sound", name: "red lamp", words: "Lamp" };
const PICTURE: Run = { atom: "image", ref: { sha256: "ab".repeat(32), width: 10, height: 10, mime: "image/png" }, text: "", marks: {} };
const VIDEO: Run = { atom: "video", href: "https://youtu.be/abc", host: "youtu.be", text: "", marks: {} };
const CLICK_TO_VFX: TagPick = { id: namedTagId("sound", "click"), cat: "vfx", name: "click", words: "Lamp" };

for (const cell of ["visual", "narration"] as const) {
  for (const [name, html, from, to, value] of [
    ["a ruled tag to another category", "Bring " + LAMP + " here", 6, 10, TO_GEAR],
    ["a Music/SFX tag to Prop, rewriting its words", "hear " + RAIN + " fall", 5, 9, RAIN_TO_PROP],
    ["a tag inside a comment and bold", 'see <span class="cmt-anchor" data-cmt="c1">' + tag("gear", "Pentax K1000", "<strong>Pentax</strong> K1000") + "</span> now", 4, 16,
      { id: namedTagId("gear", "Pentax K1000"), cat: "prop", name: "Pentax K1000", words: "Pentax K1000" }],
    ["a rewrite inside a comment that runs past the tag", 'hear <span class="cmt-anchor" data-cmt="c1">the ' + tag("sound", "rain on umbrella", "Rain") + " falls</span> now", 9, 13, RAIN_TO_PROP],
    ["the tag inside another tag", "see " + tag("vfx", "red lamp", "red " + LAMP) + " now", 8, 12, TO_GEAR],
    ["the tag around another tag, keeping the words", "see " + tag("vfx", "red lamp", "red " + LAMP) + " now", 4, 12,
      { id: namedTagId("vfx", "red lamp"), cat: "sound", name: "red lamp", words: "red Lamp" }],
    ["the inner of two tags on the same letters", "see " + VFX_LAMP + " now", 4, 8, TO_GEAR],
    ["the outer of two tags on the same letters", "see " + VFX_LAMP + " now", 4, 8, VFX_TO_SOUND],
    ["the outer of two tags on the same letters, nested the other way", "see " + PROP_AROUND_VFX + " now", 4, 8, TO_GEAR],
    ["the inner of two tags on the same letters, nested the other way", "see " + PROP_AROUND_VFX + " now", 4, 8, VFX_TO_SOUND],
    ["the outer of three tags on the same letters", "see " + THREE_LEVELS + " now", 4, 8, VFX_TO_SOUND],
    ["the middle of three tags on the same letters", "see " + THREE_LEVELS + " now", 4, 8, TO_GEAR],
    ["the inner of three tags on the same letters", "see " + THREE_LEVELS + " now", 4, 8, CLICK_TO_VFX],
    ["a rewrite inside another tag on the same letters", "hear " + tag("vfx", "red lamp", tag("sound", "rain on umbrella", "Rain")) + " fall", 5, 9, RAIN_TO_PROP]
  ] as const) {
    test(`changing ${name} in the ${cell} cell gives every copy the unshared result in one step only its author can undo`, TIMEOUT, () => {
      const expected = unshared(html, from, to, value), original = toHtml(scriptCellOf(html));
      // why: tags on exactly the same letters may nest either way in a shared script; text and tags on each letter match
      const same = name.includes("same letters") ? (copy: NativeScript) => assert.deepEqual(reading(cellOf(copy, cell)), reading(scriptCellOf(expected)))
        : (copy: NativeScript) => assert.equal(shown(copy, cell), expected);
      registryCopies((left, right, settle) => {
        const mine = openNativeUndo(left), theirs = openNativeUndo(right);
        try {
          const before = names(left);
          assert.equal(shown(left, cell), original);
          assert.equal(change(left, from, to, value, cell)?.kind, "written");
          settle();
          for (const copy of [left, right]) same(copy);
          assert.ok(names(left).includes(value.cat + ":" + value.name));
          assert.equal(theirs.undo().kind, "unchanged");
          settle();
          assert.equal(mine.undo().kind, "written");
          settle();
          for (const copy of [left, right]) assert.equal(shown(copy, cell), original);
          assert.deepEqual(names(left), [...new Set([...before, value.cat + ":" + value.name])].sort(), "Undo keeps the Production entries");
          assert.equal(mine.redo().kind, "written");
          settle();
          for (const copy of [left, right]) same(copy);
        } finally { mine.destroy(); theirs.destroy(); }
      }, undefined, source(html, cell), true);
    });
  }
}

// why: a load moves a box's pictures and videos into comments, so a box holds one only after a live edit, and its
// copies are compared with each other, not with a reload
function mediaCopies(run: (left: NativeScript, right: NativeScript, settle: () => void) => void, html: string, at: number, media: Run, cell: Cell = "visual"): void {
  for (const reverse of [false, true]) {
    const seed = convertedScript(source(html, cell));
    const range = anchorNativeText(seed, { beat: "R1", cell }, at);
    assert.equal(range.kind === "anchored" && replaceNativeText(seed, range.range, [media]).kind, "written");
    const left = joinedScript(seed, 4), right = joinedScript(seed, 9);
    try {
      run(left, right, () => {
        const one = Y.encodeStateAsUpdate(left.doc), two = Y.encodeStateAsUpdate(right.doc);
        for (const update of reverse ? [two, one] : [one, two]) for (const copy of [left, right]) Y.applyUpdate(copy.doc, update, "peer");
        assert.deepEqual(right.reader.document(), left.reader.document());
      });
    } finally { for (const copy of [seed, left, right]) copy.doc.destroy(); }
  }
}

const mediaOf = (runs: readonly Run[]) => runs.flatMap((run, at) => run.atom === "image" || run.atom === "video" ? [[at, toHtml([run])]] : []);

for (const cell of ["visual", "narration"] as const) {
  for (const [kind, media] of [["picture", PICTURE], ["video", VIDEO]] as const) {
    for (const [name, html, mediaAt, from, to, value] of [
      ["a ruled tag", "Bring " + LAMP + " here", 0, 7, 11, TO_GEAR],
      ["a Music/SFX tag, rewriting its words", "hear " + RAIN + " fall", 9, 5, 9, RAIN_TO_PROP]
    ] as const) {
      test(`changing ${name} in a ${cell} box with a ${kind} gives every copy the unshared result, the ${kind} untouched, in one undo step`, TIMEOUT, () => {
        mediaCopies((left, right, settle) => {
          const mine = openNativeUndo(left), theirs = openNativeUndo(right);
          try {
            const original = shown(left, cell), held = mediaOf(cellOf(left, cell));
            assert.equal(held.length, 1, "the box holds the " + kind);
            const expected = unsharedRuns(cellOf(left, cell), from, to, value), before = names(left);
            assert.equal(change(left, from, to, value, cell)?.kind, "written");
            settle();
            for (const copy of [left, right]) {
              assert.equal(shown(copy, cell), expected);
              assert.deepEqual(mediaOf(cellOf(copy, cell)), held, "the " + kind + " keeps its place");
            }
            assert.ok(names(left).includes(value.cat + ":" + value.name));
            assert.equal(theirs.undo().kind, "unchanged");
            assert.equal(mine.undo().kind, "written");
            settle();
            for (const copy of [left, right]) {
              assert.equal(shown(copy, cell), original);
              assert.deepEqual(mediaOf(cellOf(copy, cell)), held);
            }
            assert.deepEqual(names(left), [...new Set([...before, value.cat + ":" + value.name])].sort(), "Undo keeps the Production entries");
            assert.equal(mine.redo().kind, "written");
            settle();
            for (const copy of [left, right]) {
              assert.equal(shown(copy, cell), expected);
              assert.deepEqual(mediaOf(cellOf(copy, cell)), held);
            }
          } finally { mine.destroy(); theirs.destroy(); }
        }, html, mediaAt, media, cell);
      });
    }
  }
}

test("a tag that runs on past a picture is refused in a shared script and every copy keeps the picture and the tag", TIMEOUT, () => {
  mediaCopies((left, right, settle) => {
    const original = shown(left);
    assert.equal(mediaOf(cellOf(left)).length, 1);
    const result = change(left, 4, 6, { id: namedTagId("prop", "cup"), cat: "sound", name: "cup", words: "cu" });
    assert.deepEqual(result, { kind: "refused", reason: "range" });
    settle();
    for (const copy of [left, right]) assert.equal(shown(copy), original);
  }, "see " + tag("prop", "cup", "cup") + " now", 6, PICTURE);
});

for (const [name, value] of [["the tag a co-writer's tag is on", TO_GEAR], ["the co-writer's tag on the same letters", VFX_TO_SOUND]] as const) {
  test(`changing ${name} gives both copies the unshared text and tags on every letter, whichever writer is first in client order`, TIMEOUT, () => {
    for (const changer of ["left", "right"] as const) {
      registryCopies((left, right, settle) => {
        const [changing, tagging] = changer === "left" ? [left, right] : [right, left];
        const around = anchorNativeText(tagging, { beat: "R1", cell: "visual" }, 6, 10);
        assert.equal(around.kind === "anchored" && formatNativeText(tagging, around.range, { kind: "tag", id: VFX_TO_SOUND.id, on: true }).kind, "written");
        settle();
        const expected = reading(scriptCellOf(unsharedRuns(cellOf(changing), 6, 10, value)));
        assert.equal(change(changing, 6, 10, value)?.kind, "written");
        settle();
        for (const copy of [left, right]) assert.deepEqual(reading(cellOf(copy)), expected);
      }, undefined, source("Bring " + LAMP + " here"));
    }
  });
}

function tagOuter(script: NativeScript, on: boolean): void {
  const outer = anchorNativeText(script, { beat: "R1", cell: "visual" }, 4, 8);
  assert.equal(outer.kind === "anchored" && formatNativeText(script, outer.range, { kind: "tag", id: VFX_TO_SOUND.id, on }).kind, "written");
}

const sortedLabels = (script: NativeScript) => labels(script).map(([words, path]) => [words, path.split(" > ").sort().join(" > ")]);

test("a co-writer's Undo of the outer tag they added still removes it after the inner tag on the same letters changes", TIMEOUT, () => {
  registryCopies((left, right, settle) => {
    const theirs = openNativeUndo(right);
    try {
      tagOuter(right, true);
      settle();
      assert.deepEqual(sortedLabels(left), [["Lamp", "t:prop:Lamp > t:vfx:red lamp"]]);
      assert.equal(change(left, 4, 8, TO_GEAR)?.kind, "written");
      settle();
      assert.deepEqual(sortedLabels(left), [["Lamp", "t:gear:Lamp > t:vfx:red lamp"]]);
      assert.equal(theirs.undo().kind, "written");
      settle();
      for (const copy of [left, right]) assert.deepEqual(labels(copy), [["Lamp", "t:gear:Lamp"]]);
    } finally { theirs.destroy(); }
  }, undefined, source("see " + LAMP + " now"), true);
});

test("race: a co-writer removes the outer of two tags on the same letters while the inner one changes; the removal takes effect", TIMEOUT, () => {
  for (const changer of ["left", "right"] as const) {
    registryCopies((left, right, settle) => {
      const [changing, removing] = changer === "left" ? [left, right] : [right, left];
      assert.equal(change(changing, 4, 8, TO_GEAR)?.kind, "written");
      tagOuter(removing, false);
      settle();
      assert.deepEqual(labels(left), [["Lamp", "t:gear:Lamp"]]);
    }, undefined, source("see " + VFX_LAMP + " now"));
  }
});

test("race: one copy changes the outer and the other the inner of two tags on the same letters; the word ends with exactly two tags", TIMEOUT, () => {
  registryCopies((left, right, settle) => {
    assert.equal(change(left, 4, 8, VFX_TO_SOUND)?.kind, "written");
    assert.equal(change(right, 4, 8, TO_GEAR)?.kind, "written");
    settle();
    assert.deepEqual(sortedLabels(left), [["Lamp", "t:gear:Lamp > t:sound:red lamp"]]);
  }, undefined, source("see " + VFX_LAMP + " now"));
});

for (const layout of ["two", "three", "mixed"]) {
  test(`Writer completes a tag in reordered joined narration without deleting a boundary (${layout})`, TIMEOUT, () => {
    const first = { id: "R1", audioText: layout === "two" ? "Near [Ca" : "Near [C", visualText: "" };
    const last = { id: "R3", audioText: "m tail", visualText: "" };
    const middle = { id: "R2", audioText: "a", visualText: "" };
    const rows = layout === "three" ? [last, middle, first] : [last, first];
    registryCopies((left, right, settle) => {
      const mine = openNativeUndo(left);
      const before = left.reader.row("R1")?.members;
      assert.equal(shown(left, "narration"), "Near [Cam tail");
      assert.equal(completeNativeTypedTag(left, "R1", "narration", 5, 9, { cat: "prop", name: "Camera", words: "[Cam" }).kind, "written");
      const check = (html: string) => {
        settle();
        for (const copy of [left, right]) {
          assert.equal(shown(copy, "narration"), html);
          assert.deepEqual(copy.reader.row("R1")?.members, before);
          assert.ok(!copy.reader.problems().some(problem => problem.kind === "join-not-read"));
        }
      };
      const completed = 'Near <span class="tag-anchor" data-tag-cat="prop" data-tag-name="Camera" contenteditable="false">Camera</span> tail';
      check(completed);
      assert.equal(mine.undo().kind, "written");
      check("Near [Cam tail");
      assert.equal(mine.redo().kind, "written");
      check(completed);
    }, seed => {
      const move = (id: string) => moveNativeBlocks(seed, [{ kind: "beat", id }], { kind: "beat", id: "R3" });
      assert.equal(move("R1").kind, "written");
      let into = "R1";
      if (layout === "three") {
        assert.equal(move("R2").kind, "written");
        into = "R2";
      } else if (layout === "mixed") {
        const result = insertNativeBeatAdjacent(seed, "R1", "below", undefined, false, "a");
        assert.equal(result.kind, "written");
        into = result.created;
      }
      assert.equal(joinNativeRow(seed, "R3", into, "").kind, "written");
      if (into !== "R1") assert.equal(joinNativeRow(seed, into, "R1", "").kind, "written");
    }, registrySource({ rows }), true);
  });
}

test("Writer refuses a stale typed tag across a join before adding a Production entry", TIMEOUT, () => {
  registryCopies((left, right, settle) => {
    const range = anchorNativeText(right, { beat: "R2", cell: "narration" }, 0, 1);
    assert.equal(range.kind === "anchored" && typeNativeText(right, range.range, "t", {}).kind, "written");
    settle();
    assert.equal(shown(left, "narration"), "Near [Cat");
    const before = Y.encodeStateAsUpdate(left.doc);
    assert.deepEqual(completeNativeTypedTag(left, "R1", "narration", 5, 9, { cat: "prop", name: "Camera", words: "[Cam" }),
      { kind: "refused", reason: "range" });
    assert.deepEqual(Y.encodeStateAsUpdate(left.doc), before);
    settle();
  }, seed => { assert.equal(joinNativeRow(seed, "R2", "R1", "").kind, "written"); }, registrySource({ rows: [
    { id: "R1", audioText: "Near [Ca", visualText: "A" },
    { id: "R2", audioText: "m", visualText: "B" }
  ] }));
});

test("a joined Audio tag with another tag inside only its second piece changes, keeping its words and the inner tag", TIMEOUT, () => {
  const html = (inner: string) => registrySource({ rows: [
    { id: "R1", audioText: "hear " + tag("sound", "footstep", "Step "), visualText: "A" },
    { id: "R2", audioText: tag("sound", "footstep", inner) + " now", visualText: "B" }
  ], comments: [] });
  registryCopies((left, right, settle) => {
    const mine = openNativeUndo(left);
    try {
      assert.equal(joinNativeRow(left, "R2", "R1", "").kind, "written");
      mine.clear();
      settle();
      const original = shown(left, "narration"), expected = unsharedRuns(cellOf(left, "narration"), 5, 14, STEP);
      assert.equal(change(left, 5, 14, STEP, "narration")?.kind, "written");
      settle();
      for (const copy of [left, right]) assert.equal(shown(copy, "narration"), expected);
      assert.deepEqual(labels(left, "narration"), [["Step ", "t:vfx:footstep"], ["Step", "t:vfx:footstep > t:vfx:echo"]]);
      assert.equal(mine.undo().kind, "written");
      settle();
      for (const copy of [left, right]) assert.equal(shown(copy, "narration"), original);
    } finally { mine.destroy(); }
  }, undefined, html(tag("vfx", "echo", "Step")), true);
});

const STEPS = registrySource({ rows: [
  { id: "R1", audioText: "hear " + tag("sound", "footstep", "Step "), visualText: "see " + tag("sound", "footstep", "Step ") },
  { id: "R2", audioText: tag("sound", "footstep", "Step") + " now", visualText: tag("sound", "footstep", "Step") + " now" }
], comments: [] });
const STEP: TagPick = { id: namedTagId("sound", "footstep"), cat: "vfx", name: "footstep", words: "Step Step" };

for (const [cell, at, words] of [["narration", 5, "Step Step"], ["visual", 10, "Step"]] as const) {
  for (const value of [{ ...STEP, words }, { ...STEP, words, cat: "prop", name: "Torch", completion: "Torch" }] as const) {
    test(`a tag ending in the joined row of the ${cell} cell changes to ${value.cat} as one tag in one step`, TIMEOUT, () => {
      registryCopies((left, right, settle) => {
        const mine = openNativeUndo(left);
        try {
          assert.equal(joinNativeRow(left, "R2", "R1", "").kind, "written");
          mine.clear();
          settle();
          const original = shown(left, cell), expected = unsharedRuns(cellOf(left, cell), at, at + words.length, value);
          assert.deepEqual(labels(left, cell).at(-1), [words, "t:sound:footstep"]);
          assert.equal(change(left, at, at + words.length, value, cell)?.kind, "written");
          settle();
          for (const copy of [left, right]) assert.equal(shown(copy, cell), expected);
          assert.deepEqual(labels(left, cell).at(-1), [value.completion ?? words, "t:" + value.cat + ":" + value.name]);
          assert.equal(mine.undo().kind, "written");
          settle();
          for (const copy of [left, right]) assert.equal(shown(copy, cell), original);
          assert.ok(names(left).includes(value.cat + ":" + value.name), "Undo keeps the Production entry");
        } finally { mine.destroy(); }
      }, undefined, STEPS, true);
    });
  }
}

function tagWords(script: NativeScript, from: number, to: number, id: string): void {
  const range = anchorNativeText(script, { beat: "R1", cell: "visual" }, from, to);
  assert.equal(range.kind === "anchored" && formatNativeText(script, range.range, { kind: "tag", id, on: true }).kind, "written");
}

const RIGHT_TO_SOUND: TagPick = { id: namedTagId("vfx", "right"), cat: "sound", name: "right", words: " THREE" };

for (const changer of ["left", "right"] as const) {
  test(`a tag whose stored range reaches under a crossing tag changes from the ${changer} copy, and its author's Undo brings it back`, TIMEOUT, () => {
    registryCopies((left, right, settle) => {
      tagWords(left, 0, 7, namedTagId("sound", "left"));
      tagWords(right, 4, 13, RIGHT_TO_SOUND.id);
      settle();
      const [changing, other] = changer === "left" ? [left, right] : [right, left];
      const original = shown(changing), originalLabels = labels(changing);
      assert.deepEqual(originalLabels, [["ONE TWO", "t:sound:left"], [" THREE", "t:vfx:right"]]);
      const expected = unsharedRuns(cellOf(changing), 7, 13, RIGHT_TO_SOUND);
      const mine = openNativeUndo(changing);
      try {
        assert.equal(change(changing, 7, 13, RIGHT_TO_SOUND)?.kind, "written");
        settle();
        for (const copy of [left, right]) assert.equal(shown(copy), expected);
        assert.deepEqual(labels(left), [["ONE TWO", "t:sound:left"], [" THREE", "t:sound:right"]]);
        typeAt(other, 13);
        settle();
        assert.equal(mine.undo().kind, "written");
        settle();
        for (const copy of [left, right]) {
          assert.equal(projection(cellOf(copy)), "ONE TWO THREEX");
          assert.deepEqual(labels(copy), originalLabels);
        }
        assert.equal(original, shown(changing).replace("X", ""));
      } finally { mine.destroy(); }
    }, undefined, source("ONE TWO THREE"), true);
  });
}

test("a tag inside a tag that runs across joined Audio rows keeps the unshared nesting after its change, or is refused, whichever writer changes it", TIMEOUT, () => {
  const document = registrySource({ rows: [
    { id: "R1", audioText: "hear " + tag("sound", "footstep", "Step "), visualText: "A" },
    { id: "R2", audioText: tag("sound", "footstep", tag("vfx", "echo", "Step")) + " now", visualText: "B" }
  ], comments: [] });
  const ECHO: TagPick = { id: namedTagId("vfx", "echo"), cat: "sound", name: "echo", words: "Step" };
  for (const [client, outcome] of [[4, "refused"], [30, "written"]] as const) {
    const seed = convertedScript(document, 20);
    const joiner = joinedScript(seed, 9), changing = joinedScript(seed, client);
    const sync = () => {
      const one = Y.encodeStateAsUpdate(joiner.doc), two = Y.encodeStateAsUpdate(changing.doc);
      Y.applyUpdate(changing.doc, one, "peer");
      Y.applyUpdate(joiner.doc, two, "peer");
      assert.deepEqual(changing.reader.document(), joiner.reader.document());
    };
    try {
      assert.equal(joinNativeRow(joiner, "R2", "R1", "").kind, "written");
      sync();
      const original = shown(changing, "narration"), expected = unsharedRuns(cellOf(changing, "narration"), 10, 14, ECHO);
      assert.deepEqual(labels(changing, "narration"), [["Step ", "t:sound:footstep"], ["Step", "t:sound:footstep > t:vfx:echo"]]);
      const before = Y.encodeStateAsUpdate(changing.doc);
      assert.equal(change(changing, 10, 14, ECHO, "narration")?.kind, outcome, `writer ${client}`);
      sync();
      if (outcome === "refused") assert.deepEqual(Y.encodeStateAsUpdate(changing.doc), before);
      for (const copy of [joiner, changing]) assert.equal(shown(copy, "narration"), outcome === "written" ? expected : original, `writer ${client}`);
    } finally { for (const copy of [seed, joiner, changing]) copy.doc.destroy(); }
  }
});

for (const value of [TO_GEAR, { ...TO_GEAR, cat: "cast", name: "Ann", completion: "Ann" }] as const) {
  test(`a change to a new ${value.cat} item reaches a co-writer as one update that holds both the entry and the tag`, TIMEOUT, () => {
    registryCopies((left, right) => {
      assert.ok(!names(left).includes(value.cat + ":" + value.name));
      const updates: Uint8Array[] = [];
      const listen = (update: Uint8Array) => { updates.push(update); };
      left.doc.on("update", listen);
      assert.equal(change(left, 6, 10, value)?.kind, "written");
      left.doc.off("update", listen);
      assert.equal(updates.length, 1);
      Y.applyUpdate(right.doc, updates[0] as Uint8Array, "peer");
      assert.ok(names(right).includes(value.cat + ":" + value.name));
      assert.deepEqual(labels(right), [[value.completion ?? "Lamp", "t:" + value.cat + ":" + value.name]]);
      assert.equal(shown(right), shown(left));
    }, undefined, source("Bring " + LAMP + " here"));
  });
}

test("a change that the tag rules block, a range that is not one whole tag, or a stale tag id writes nothing", TIMEOUT, () => {
  const html = "see " + tag("prop", "hat", "hat") + tag("sound", "hat", "hat") + " and " + LAMP;
  registryCopies(left => {
    const before = Y.encodeStateAsUpdate(left.doc);
    for (const [from, to, value] of [
      [7, 10, { id: namedTagId("sound", "hat"), cat: "prop", name: "hat", words: "hat" }],
      [15, 18, { ...TO_GEAR, words: "Lam" }],
      [16, 19, { ...TO_GEAR, words: "amp" }],
      [15, 19, { ...TO_GEAR, id: namedTagId("prop", "Lantern") }],
      [15, 19, { ...TO_GEAR, depth: 1 }],
      [15, 19, { ...TO_GEAR, cat: "prop" }],
      [15, 19, { ...TO_GEAR, cat: "cast", name: "Ann", completion: null }]
    ] as const) {
      assert.equal(change(left, from, to, value)?.kind, "refused", JSON.stringify(value));
    }
    assert.deepEqual(Y.encodeStateAsUpdate(left.doc), before);
  }, undefined, source(html));
});

function typeAt(script: NativeScript, at: number, marks: Marks = {}): void {
  const caret = anchorNativeText(script, { beat: "R1", cell: "visual" }, at);
  assert.equal(caret.kind, "anchored");
  assert.equal(caret.kind === "anchored" && typeNativeText(script, caret.range, "X", marks).kind, "written");
}

const ANN: TagPick = { ...TO_GEAR, cat: "cast", name: "Ann", completion: "Ann" };

for (const [name, at] of [["before", 6], ["after", 10]] as const) {
  test(`race: a co-writer types ${name} the tag while it is rewritten; the copies agree, the letter stays outside and the tag reads its name`, TIMEOUT, () => {
    for (const changer of ["left", "right"] as const) {
      registryCopies((left, right, settle) => {
        const [changing, typing] = changer === "left" ? [left, right] : [right, left];
        typeAt(typing, at);
        assert.equal(change(changing, 6, 10, ANN)?.kind, "written");
        settle();
        const text = projection(cellOf(left));
        assert.ok(text === "Bring AnnX here" || name === "before" && text === "Bring XAnn here", text);
        assert.deepEqual(labels(left), [["Ann", "t:cast:Ann"]]);
      }, undefined, source("Bring " + LAMP + " here"));
    }
  });

  test(`race, as built: a co-writer types ${name} the tag while it changes category keeping its words; the copies agree and the letter stays`, TIMEOUT, () => {
    const readings = new Set<string>();
    for (const changer of ["left", "right"] as const) {
      registryCopies((left, right, settle) => {
        const [changing, typing] = changer === "left" ? [left, right] : [right, left];
        typeAt(typing, at);
        assert.equal(change(changing, 6, 10, TO_GEAR)?.kind, "written");
        settle();
        assert.equal(projection(cellOf(left)), name === "before" ? "Bring XLamp here" : "Bring LampX here");
        const [label, ...rest] = labels(left);
        assert.deepEqual(rest, []);
        assert.equal(label?.[1], "t:gear:Lamp");
        readings.add(label?.[0] ?? "");
      }, undefined, source("Bring " + LAMP + " here"));
    }
    // why: as with any shared format, a letter typed unseen at the edge takes the new mark in one client order (design E4)
    assert.deepEqual([...readings].sort(), ["Lamp", name === "before" ? "XLamp" : "LampX"]);
  });
}

for (const value of [TO_GEAR, ANN]) {
  test(`race, as built: a letter typed inside the tag while it changes to ${value.cat} stays, and the copies agree`, TIMEOUT, () => {
    for (const changer of ["left", "right"] as const) {
      registryCopies((left, right, settle) => {
        const [changing, typing] = changer === "left" ? [left, right] : [right, left];
        typeAt(typing, 8, withTagStack({}, [TO_GEAR.id]));
        assert.equal(change(changing, 6, 10, value)?.kind, "written");
        settle();
        // why: kept words take the peer's letter into the tag as typing into it would; a rewrite leaves the letter plain
        assert.deepEqual(labels(left), value.completion ? [["Ann", "t:cast:Ann"]] : [["LaXmp", "t:gear:Lamp"]]);
        assert.equal(projection(cellOf(left)), value.completion ? "Bring AnnX here" : "Bring LaXmp here");
      }, undefined, source("Bring " + LAMP + " here"));
    }
  });
}

test("race: both copies change the same tag to different categories; both items keep the words and the copies agree", TIMEOUT, () => {
  registryCopies((left, right, settle) => {
    assert.equal(change(left, 6, 10, TO_GEAR)?.kind, "written");
    assert.equal(change(right, 6, 10, { ...TO_GEAR, cat: "location" })?.kind, "written");
    settle();
    assert.equal(projection(cellOf(left)), "Bring Lamp here");
    assert.deepEqual(labels(left).map(([words, path]) => [words, path.split(" > ").sort().join(" > ")]),
      [["Lamp", "t:gear:Lamp > t:location:Lamp"]]);
    ruledTagsReadTheirNames(left);
  }, undefined, source("Bring " + LAMP + " here"));
});

test("race: both copies rewrite the same tag to different ruled items; both names stay, each tagged, and the copies agree", TIMEOUT, () => {
  registryCopies((left, right, settle) => {
    assert.equal(change(left, 5, 9, RAIN_TO_PROP)?.kind, "written");
    assert.equal(change(right, 5, 9, { ...RAIN_TO_PROP, cat: "cast", name: "Ann", completion: "Ann" })?.kind, "written");
    settle();
    const text = projection(cellOf(left));
    assert.ok(text === "hear rain on umbrellaAnn fall" || text === "hear Annrain on umbrella fall", text);
    assert.deepEqual(labels(left).map(([, path]) => path).sort(), ["t:cast:Ann", "t:prop:rain on umbrella"]);
    ruledTagsReadTheirNames(left);
  }, undefined, source("hear " + RAIN + " fall"));
});

for (const value of [TO_GEAR, { ...TO_GEAR, cat: "cast", name: "Ann", completion: "Ann" }] as const) {
  test(`race: one copy changes the tag to ${value.cat} while the other removes it; the change stays and the copies agree`, TIMEOUT, () => {
    registryCopies((left, right, settle) => {
      assert.equal(change(left, 6, 10, value)?.kind, "written");
      const theirs = anchorNativeText(right, { beat: "R1", cell: "visual" }, 6, 10);
      assert.equal(theirs.kind, "anchored");
      assert.equal(theirs.kind === "anchored" && formatNativeText(right, theirs.range, { kind: "tag", id: TO_GEAR.id, on: false }).kind, "written");
      settle();
      const words = value.completion ?? "Lamp";
      assert.equal(projection(cellOf(left)), "Bring " + words + " here");
      assert.deepEqual(labels(left), [[words, "t:" + value.cat + ":" + value.name]]);
    }, undefined, source("Bring " + LAMP + " here"));
  });

  test(`race: one copy changes the tag to ${value.cat} while the other deletes its words; the copies agree`, TIMEOUT, () => {
    for (const reverse of [false, true]) {
      const seed = convertedScript(source("Bring " + LAMP + " here"));
      const left = joinedScript(seed, 4), right = joinedScript(seed, 9);
      try {
        assert.equal(change(left, 6, 10, value)?.kind, "written");
        const theirs = anchorNativeText(right, { beat: "R1", cell: "visual" }, 6, 10);
        assert.equal(theirs.kind, "anchored");
        assert.equal(theirs.kind === "anchored" && deleteNativeText(right, theirs.range).kind, "written");
        // why: stock Yjs removes leftover format items on the receiving copy; a second exchange carries the removals
        for (let round = 0; round < 2; round++) {
          const one = Y.encodeStateAsUpdate(left.doc), two = Y.encodeStateAsUpdate(right.doc);
          for (const [copy, update] of reverse ? [[left, two], [right, one]] as const : [[right, one], [left, two]] as const) Y.applyUpdate(copy.doc, update, "peer");
          assert.deepEqual(right.reader.document(), left.reader.document());
        }
        assert.deepEqual(Y.encodeStateAsUpdate(right.doc), Y.encodeStateAsUpdate(left.doc));
        assert.equal(projection(cellOf(left)), value.completion ? "Bring Ann here" : "Bring  here");
        ruledTagsReadTheirNames(left);
      } finally { for (const copy of [seed, left, right]) copy.doc.destroy(); }
    }
  });
}
