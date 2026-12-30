import assert from "node:assert/strict";
import { after, test } from "node:test";
import * as Y from "yjs";
import { dom } from "../../../../src/test/_dom.mjs";
import type { openFormat4LiveSession } from "../../../../src/adapters/collab/format4/live-session.ts";
import { upgradeNativeToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import { isTagRepeatName, registryKey } from "../../../../src/core/document/tags.ts";
import { withoutSpentPlaces } from "../../../../src/core/production/places.ts";
import { namedTagId, projection, tagNameOf, tagStack } from "../../../../src/core/text/runs.ts";
import { cells } from "../native/helpers.ts";
import { seed, written } from "../native/restore-harness.ts";
import { openLive } from "./fixtures.ts";

after(() => { dom.window.close(); });

type Session = ReturnType<typeof openFormat4LiveSession>;
const OLD = "Zoom in", STAMP = { by: "Ann", at: "2026-12-30T10:00:00.000Z" };

function source(cat: string, b = "cut to black", tags: readonly Readonly<Record<string, string>>[] = [{ id: "t_zoom", name: OLD, notes: "keep" }]): Uint8Array {
  const label = `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="${OLD}">zoom in fast</span>`;
  return upgradeNativeToFormat4(seed({
    rows: [{ id: "A", audioText: "one", visualText: `see ${label} now` }, { id: "B", audioText: "two", visualText: b.replace("LABEL", label) }],
    people: [{ id: "p1", name: "Ann" }], productionTags: tags.map(tag => ({ id: tag.id as string, name: tag.name as string, cat, ...tag }))
  }));
}

function label(session: Session, cat: string, row = "B", from = 7, to = 12) {
  const receipt = session.captureTagRanges([{ row, cell: "visual", from, to }], () => true);
  assert.ok(receipt);
  assert.equal(session.commands.tagRanges(receipt, cat, OLD, STAMP).kind, "written");
}

function places(session: Session, cat: string, beat: string) {
  const document = session.document(), out: { name: string; words: string }[] = [];
  for (const run of cells(String(document.rows.find(row => row.id === beat)?.visualText))) {
    for (const id of tagStack(run.marks)) {
      const tag = tagNameOf(id);
      if (tag?.cat === cat) out.push({ name: tag.name, words: projection([run]) });
    }
  }
  return out.map(({ name, words }) => {
    const item = document.productionTags.filter(tag => tag?.name === name);
    assert.equal(item.length, 1, "one item for " + name);
    const { status = "needed", owner = "", notes = "", path = "", unmergedEdits } = item[0] ?? {};
    return { name, words, status, owner, notes, path, unmergedEdits };
  });
}

function change(session: Session, cat: string, beat: string, fields: Readonly<Record<string, string>>) {
  const name = places(session, cat, beat)[0]?.name;
  assert.ok(name);
  written(session.commands.changeRegistry({ kind: "updatePlaces", places: [{ cat, name, rowId: beat, field: "visualText", ordinal: 0 }], tags: [], fields }));
}

function leftOver(session: Session, cat: string): string[] {
  const used = new Set(session.document().rows.flatMap(row => places(session, cat, row.id).map(place => place.name)));
  const items = session.document().productionTags.flatMap(tag => tag?.cat === cat
    ? [{ ...tag, key: registryKey(cat, tag.name), mentions: used.has(tag.name) ? [{}] : [] }] : []);
  return withoutSpentPlaces(items).filter(item => !item.mentions.length).map(item => item.name);
}

function race(state: Uint8Array, run: (ann: Session, ben: Session, settle: () => void) => void): void {
  for (const [one, two] of [[4, 9], [9, 4]] as const) {
    const ann = openLive(state, one), ben = openLive(state, two);
    try {
      run(ann, ben, () => {
        const a = ann.encodeState(), b = ben.encodeState();
        Y.applyUpdate(ann.ydoc, b, "peer");
        Y.applyUpdate(ben.ydoc, a, "peer");
        assert.deepEqual(ben.document(), ann.document(), "copies agree");
        const late = openLive(ann.encodeState(), 77);
        try { assert.deepEqual(late.document(), ann.document(), "a later join agrees"); } finally { late.close(); }
      });
    } finally { ann.close(); ben.close(); }
  }
}

for (const cat of ["vfx", "sound"]) {
  test(`${cat}: details set on the first beat never show on a repeat labelled at the same moment`, () => {
    race(source(cat), (ann, ben, settle) => {
      change(ann, cat, "A", { status: "have", path: "fx/first.mov" });
      label(ben, cat);
      change(ben, cat, "A", { notes: "Ben's note" });
      settle();
      const [first] = places(ann, cat, "A"), [second] = places(ann, cat, "B");
      assert.deepEqual([first?.status, first?.path, first?.notes], ["have", "fx/first.mov", "Ben's note"]);
      assert.deepEqual([second?.status, second?.path, second?.notes], ["needed", "", "keep"]);
      assert.deepEqual([first?.unmergedEdits, second?.unmergedEdits], [undefined, undefined]);
      assert.deepEqual(leftOver(ann, cat), []);
    });
  });

  test(`${cat}: two people labelling the same words give them one item, and each keeps the other's details`, () => {
    race(source(cat), (ann, ben, settle) => {
      label(ann, cat);
      label(ben, cat);
      change(ann, cat, "B", { notes: "Ann's note" });
      change(ben, cat, "B", { status: "have" });
      settle();
      const made = places(ann, cat, "B");
      assert.equal(made.length, 1);
      assert.deepEqual([made[0]?.words, made[0]?.status, made[0]?.notes, made[0]?.unmergedEdits], ["black", "have", "Ann's note", undefined]);
      assert.deepEqual(leftOver(ann, cat), []);
    });
  });

  test(`${cat}: Undo, Redo, removing the label and deleting the words leave no item behind`, () => {
    race(source(cat), (ann, _ben, settle) => {
      const before = ann.document().productionTags;
      label(ann, cat);
      settle();
      const made = places(ann, cat, "B")[0]?.name ?? "";
      assert.ok(isTagRepeatName(made));
      const after = ann.document().productionTags;
      written(ann.commands.undo());
      settle();
      assert.deepEqual(ann.document().productionTags, before);
      written(ann.commands.redo());
      settle();
      assert.deepEqual(ann.document().productionTags, after);
      const untag = () => ann.commands.changeRegistry({ kind: "untagPlace", place: { cat, name: made, rowId: "B", field: "visualText", ordinal: 0 } });
      written(untag());
      settle();
      assert.deepEqual([places(ann, cat, "B"), leftOver(ann, cat)], [[], []]);
      written(ann.commands.undo());
      assert.deepEqual(places(ann, cat, "B").map(place => place.name), [made]);
      written(untag());
      label(ann, cat);
      settle();
      assert.deepEqual(places(ann, cat, "B").map(place => place.name), [made], "the same words take their item back");
      change(ann, cat, "B", { notes: "Only here" });
      written(untag());
      settle();
      assert.deepEqual(leftOver(ann, cat), [made], "an item with a note of its own stays in the list");
    });
  });
}

test("labelling several words in one command gives each its own item", () => {
  race(source("vfx", "zoom and zoom and zoom"), (ann, _ben, settle) => {
    const receipt = ann.captureTagRanges([0, 9, 18].map(from => ({ row: "B", cell: "visual", from, to: from + 4 })), () => true);
    assert.ok(receipt);
    assert.equal(ann.commands.tagRanges(receipt, "vfx", OLD, STAMP).kind, "written");
    settle();
    const names = places(ann, "vfx", "B").map(place => place.name);
    assert.equal(names.filter(isTagRepeatName).length, 3);
    assert.equal(new Set(names).size, 3);
    const ids = ann.document().productionTags.map(tag => tag?.id);
    assert.equal(new Set(ids).size, 4);
    written(ann.commands.undo());
    settle();
    assert.equal(ann.document().productionTags.length, 1);
  });
});

test("the first mention of an unused effect takes its item, and one the script has never held keeps its plain name", () => {
  for (const tags of [[{ id: "t_zoom", name: "Zoom out", notes: "keep" }], []]) {
    race(source("vfx", "cut to black", tags), (ann, _ben, settle) => {
      const receipt = ann.captureTagRanges([{ row: "B", cell: "visual", from: 0, to: 3 }, { row: "B", cell: "visual", from: 7, to: 12 }], () => true);
      assert.ok(receipt);
      assert.equal(ann.commands.tagRanges(receipt, "vfx", "Zoom out", STAMP).kind, "written");
      settle();
      const [first, second] = places(ann, "vfx", "B");
      assert.equal(first?.name, "Zoom out");
      assert.ok(second && isTagRepeatName(second.name));
      assert.equal(first.notes, second.notes);
    });
  }
});

test("labelling words that already carry the effect starts no second item", () => {
  race(source("vfx"), (ann, _ben, settle) => {
    label(ann, "vfx");
    settle();
    const before = ann.document(), found = ann.commands.anchorText({ beat: "B", cell: "visual" }, 7, 12);
    assert.ok(found.kind === "anchored");
    written(ann.commands.labelVisual(found.range, { cat: "vfx", name: OLD, words: "black" }));
    settle();
    assert.deepEqual(ann.document(), before);
  });
});

test("changing another tag over a repeat of the effect joins that repeat", () => {
  const state = source("vfx", '<span class="tag-anchor" data-tag-cat="gear" data-tag-name="Lamp">LABEL</span>', [{ id: "t_zoom", name: OLD }]);
  race(state, (ann, _ben, settle) => {
    const count = ann.document().productionTags.length;
    const outcome = ann.commands.changeTag({ beat: "B", cell: "visual" }, { id: namedTagId("gear", "Lamp"), cat: "vfx", name: OLD, words: "zoom in fast", start: 0, end: 12, depth: 0 });
    settle();
    assert.ok(["written", "refused"].includes(outcome.kind));
    assert.equal(ann.document().productionTags.filter(tag => tag?.cat === "vfx").length, 1);
    assert.ok(ann.document().productionTags.length <= count);
    assert.deepEqual([...new Set(places(ann, "vfx", "B").map(place => place.name))], [OLD]);
  });
});

test("a script whose repeats share one item opens unchanged, and its next change gives only that place an item", () => {
  const state = source("vfx", "then LABEL end"), session = openLive(state, 4);
  try {
    assert.deepEqual(Y.encodeStateVector(session.ydoc), Y.encodeStateVectorFromUpdate(state));
    assert.deepEqual([places(session, "vfx", "A")[0]?.name, places(session, "vfx", "B")[0]?.name], [OLD, OLD]);
    assert.equal(session.document().productionTags.length, 1);
    change(session, "vfx", "B", { status: "have" });
    assert.deepEqual(places(session, "vfx", "A").map(({ name, status }) => [name, status]), [[OLD, "needed"]]);
    assert.equal(places(session, "vfx", "B")[0]?.status, "have");
    assert.equal(session.document().productionTags.length, 2);
  } finally { session.close(); }
});

test("joining a beat with a repeat to the beat before it, and Undo, keep the repeat's details", () => {
  race(source("vfx"), (ann, _ben, settle) => {
    label(ann, "vfx");
    change(ann, "vfx", "B", { status: "have" });
    const made = places(ann, "vfx", "B")[0]?.name;
    written(ann.commands.joinRow("B", "A", " "));
    settle();
    assert.deepEqual(places(ann, "vfx", "A").map(({ name, status }) => [name, status]), [[OLD, "needed"], [made, "have"]]);
    assert.deepEqual(leftOver(ann, "vfx"), []);
    written(ann.commands.undo());
    settle();
    assert.deepEqual(places(ann, "vfx", "B").map(({ name, status }) => [name, status]), [[made, "have"]]);
  });
});
