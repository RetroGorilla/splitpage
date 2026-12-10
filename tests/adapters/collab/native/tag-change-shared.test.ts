import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { changeNativeTag, formatNativeText } from "../../../../src/adapters/collab/native/format-commands.ts";
import type { NativeTagChange } from "../../../../src/adapters/collab/native/format-commands.ts";
import type { NativeScript } from "../../../../src/adapters/collab/native/script.ts";
import { anchorNativeText, deleteNativeText, typeNativeText } from "../../../../src/adapters/collab/native/text-commands.ts";
import { openNativeUndo } from "../../../../src/adapters/collab/native/undo-commands.ts";
import { scriptCellOf } from "../../../../src/bootstrap/richtext.ts";
import { isRuledTagCategory } from "../../../../src/core/document/tags.ts";
import { foldedName } from "../../../../src/core/production/tags.ts";
import { changeTaggedSpan, taggedSpanCovering } from "../../../../src/core/production/tag-word.ts";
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

function change(script: NativeScript, from: number, to: number, value: NativeTagChange, cell: Cell = "visual") {
  const anchored = anchorNativeText(script, { beat: "R1", cell }, from, to);
  assert.equal(anchored.kind, "anchored");
  return anchored.kind === "anchored" ? changeNativeTag(script, anchored.range, value) : null;
}

function unshared(html: string, from: number, to: number, value: NativeTagChange): string {
  const runs = scriptCellOf(html), span = taggedSpanCovering(runs, from, to);
  assert.ok(span);
  const next = changeTaggedSpan(runs, span, namedTagId(value.cat, value.name), value.completion ?? null);
  assert.ok(next);
  return toHtml(next);
}

function ruledTagsReadTheirNames(script: NativeScript, cell: Cell = "visual"): void {
  for (const [words, path] of labels(script, cell)) {
    const id = path.split(" > ").at(-1) ?? "", named = tagNameOf(id);
    if (named && isRuledTagCategory(named.cat)) assert.equal(foldedName(words), foldedName(named.name), `${id} reads ${words}`);
  }
}

const LAMP = tag("prop", "Lamp", "Lamp");
const TO_GEAR: NativeTagChange = { from: namedTagId("prop", "Lamp"), cat: "gear", name: "Lamp", words: "Lamp" };
const RAIN = tag("sound", "rain on umbrella", "<em>Rain</em>");
const RAIN_TO_PROP: NativeTagChange = { from: namedTagId("sound", "rain on umbrella"), cat: "prop", name: "rain on umbrella", words: "Rain", completion: "rain on umbrella" };

for (const cell of ["visual", "narration"] as const) {
  for (const [name, html, from, to, value] of [
    ["a ruled tag to another category", "Bring " + LAMP + " here", 6, 10, TO_GEAR],
    ["a Music/SFX tag to Prop, rewriting its words", "hear " + RAIN + " fall", 5, 9, RAIN_TO_PROP],
    ["a tag inside a comment and bold", 'see <span class="cmt-anchor" data-cmt="c1">' + tag("gear", "Pentax K1000", "<strong>Pentax</strong> K1000") + "</span> now", 4, 16,
      { from: namedTagId("gear", "Pentax K1000"), cat: "prop", name: "Pentax K1000", words: "Pentax K1000" }],
    ["a rewrite inside a comment that runs past the tag", 'hear <span class="cmt-anchor" data-cmt="c1">the ' + tag("sound", "rain on umbrella", "Rain") + " falls</span> now", 9, 13, RAIN_TO_PROP],
    ["the tag inside another tag", "see " + tag("vfx", "red lamp", "red " + LAMP) + " now", 8, 12, TO_GEAR],
    ["the tag around another tag, keeping the words", "see " + tag("vfx", "red lamp", "red " + LAMP) + " now", 4, 12,
      { from: namedTagId("vfx", "red lamp"), cat: "sound", name: "red lamp", words: "red Lamp" }]
  ] as const) {
    test(`changing ${name} in the ${cell} cell gives every copy the unshared result in one step only its author can undo`, TIMEOUT, () => {
      const expected = unshared(html, from, to, value), original = toHtml(scriptCellOf(html));
      registryCopies((left, right, settle) => {
        const mine = openNativeUndo(left), theirs = openNativeUndo(right);
        try {
          const before = names(left);
          assert.equal(shown(left, cell), original);
          assert.equal(change(left, from, to, value, cell)?.kind, "written");
          settle();
          for (const copy of [left, right]) assert.equal(shown(copy, cell), expected);
          assert.ok(names(left).includes(value.cat + ":" + value.name));
          assert.equal(theirs.undo().kind, "unchanged");
          settle();
          assert.equal(mine.undo().kind, "written");
          settle();
          for (const copy of [left, right]) assert.equal(shown(copy, cell), original);
          assert.deepEqual(names(left), [...new Set([...before, value.cat + ":" + value.name])].sort(), "Undo keeps the Production entries");
          assert.equal(mine.redo().kind, "written");
          settle();
          for (const copy of [left, right]) assert.equal(shown(copy, cell), expected);
        } finally { mine.destroy(); theirs.destroy(); }
      }, undefined, source(html, cell), true);
    });
  }
}

test("a change that the tag rules block, a range that is not one whole tag, or a stale tag id writes nothing", TIMEOUT, () => {
  const html = "see " + tag("prop", "hat", "hat") + tag("sound", "hat", "hat") + " and " + LAMP;
  registryCopies(left => {
    const before = Y.encodeStateAsUpdate(left.doc);
    for (const [from, to, value] of [
      [7, 10, { from: namedTagId("sound", "hat"), cat: "prop", name: "hat", words: "hat" }],
      [15, 18, { ...TO_GEAR, words: "Lam" }],
      [16, 19, { ...TO_GEAR, words: "amp" }],
      [15, 19, { ...TO_GEAR, from: namedTagId("prop", "Lantern") }],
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

const ANN: NativeTagChange = { ...TO_GEAR, cat: "cast", name: "Ann", completion: "Ann" };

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
        typeAt(typing, 8, withTagStack({}, [TO_GEAR.from]));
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
      assert.equal(theirs.kind === "anchored" && formatNativeText(right, theirs.range, { kind: "tag", id: TO_GEAR.from, on: false }).kind, "written");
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
