import assert from "node:assert/strict";
import { after, test } from "node:test";
import * as Y from "yjs";
import { dom } from "../../../../src/test/_dom.mjs";
import { renameRewrites } from "../../../../src/application/commands/tag-rewrites.ts";
import type { TagRenameOccurrence } from "../../../../src/application/commands/tag-rewrites.ts";
import { text } from "../../../../src/bootstrap/wiring/ports/text.ts";
import { changeTaggedSpan } from "../../../../src/core/production/tag-word.ts";
import { toHtml } from "../../../../src/core/text/html.ts";
import { namedTagId, projection, tagStack } from "../../../../src/core/text/runs.ts";
import type { Run } from "../../../../src/core/text/runs.ts";
import { cells, sharedState } from "../native/helpers.ts";
import { registryReload, registrySource, span } from "../native/registry-harness.ts";
import { anchor, written } from "../native/restore-harness.ts";
import { openLive } from "./fixtures.ts";

after(() => { dom.window.close(); });

type Session = ReturnType<typeof openLive>;
type Column = "visual" | "narration";
type Row = { readonly id: string; readonly audioText: string; readonly visualText: string };

const EXTRA = [{ id: "t_hat", name: "Hat", cat: "prop", owner: "p2", notes: "Felt" }, { id: "t_rain", name: "Rain", cat: "sound" },
  { id: "t_foot", name: "footstep", cat: "sound" }, { id: "t_echo", name: "echo", cat: "vfx" }];

function source(rows: readonly Row[]): Uint8Array {
  return sharedState(registrySource({ rows, comments: [], productionTags: [...registrySource().productionTags, ...EXTRA] }));
}

function cell(copy: Session, id: string, column: Column = "narration"): readonly Run[] {
  const row = copy.document().rows.find(item => item.id === id);
  return cells(String((column === "visual" ? row?.visualText : row?.audioText) ?? ""));
}

const shown = (copy: Session, id: string, column: Column = "narration") => toHtml(cell(copy, id, column));
const words = (copy: Session, id: string, column: Column = "narration") => projection(cell(copy, id, column));
const labels = (copy: Session, id: string, column: Column = "narration") => cell(copy, id, column)
  .flatMap(run => run.atom || !run.marks.tag ? [] : [[run.text, tagStack(run.marks).join(" > ")]]);
const names = (copy: Session) => copy.document().productionTags.map(tag => tag?.cat + ":" + tag?.name);

function pair(rows: readonly Row[], prepare: (seed: Session) => void, run: (left: Session, right: Session, settle: () => void) => void): void {
  for (const [one, two] of [[4, 9], [9, 4]] as const) {
    const seed = openLive(source(rows), 2);
    prepare(seed);
    const state = seed.encodeState();
    seed.close();
    const left = openLive(state, one), right = openLive(state, two);
    try {
      run(left, right, () => {
        const a = left.encodeState(), b = right.encodeState();
        Y.applyUpdate(left.ydoc, b, "peer");
        Y.applyUpdate(right.ydoc, a, "peer");
        assert.deepEqual(right.document(), left.document(), "copies agree");
        const late = openLive(left.encodeState(), 77);
        try { assert.deepEqual(late.document(), left.document(), "a later opening agrees"); } finally { late.close(); }
      });
    } finally { left.close(); right.close(); }
  }
}

const row = (id: string, audioText: string, visualText = ""): Row => ({ id, audioText, visualText });
const joinTo = (lower: string, upper: string, glue: string) => (seed: Session) => { written(seed.commands.joinRow(lower, upper, glue)); };

const move = (id: string, before: string) => (seed: Session) => {
  written(seed.commands.moveBlocks([{ kind: "beat", id }], { kind: "beat", id: before }));
};

for (const [layout, rows, prepare] of [
  ["two beats", [row("R3", "m tail"), row("R1", "Near [Ca")], [move("R1", "R3"), joinTo("R3", "R1", "")]],
  ["three beats", [row("R3", "m tail"), row("R2", "a"), row("R1", "Near [C")],
    [move("R1", "R3"), move("R2", "R3"), joinTo("R3", "R2", ""), joinTo("R2", "R1", "")]]
] as const) {
  test(`Writer completes a tag typed across reordered joined narration, in one Undo step (${layout})`, () => {
    pair(rows, seed => { for (const step of prepare) step(seed); }, (left, right, settle) => {
      assert.equal(shown(left, "R1"), "Near [Cam tail");
      written(left.commands.completeTypedTag("R1", "narration", 5, 9, { cat: "prop", name: "Camera", words: "[Cam" }));
      const completed = toHtml(cells("Near " + span("prop", "Camera", "Camera") + " tail"));
      const check = (html: string) => { settle(); for (const copy of [left, right]) assert.equal(shown(copy, "R1"), html); };
      check(completed);
      written(left.commands.undo());
      check("Near [Cam tail");
      written(left.commands.redo());
      check(completed);
    });
  });
}

test("Writer refuses a stale typed tag across a join before adding a Production entry", () => {
  pair([row("R1", "Near [Ca", "A"), row("R2", "m", "B")], joinTo("R2", "R1", ""), (left, right, settle) => {
    written(right.commands.replaceText(anchor(right, 8, 9, "R1"), [{ text: "t", marks: {} }]));
    settle();
    assert.equal(shown(left, "R1"), "Near [Cat");
    const before = left.encodeState();
    assert.deepEqual(left.commands.completeTypedTag("R1", "narration", 5, 9, { cat: "prop", name: "Camera", words: "[Cam" }),
      { kind: "refused", reason: "range" });
    assert.deepEqual(left.encodeState(), before);
  });
});

const STEP = { id: namedTagId("sound", "footstep"), cat: "vfx" as const, name: "footstep", words: "Step Step" };
const stepRows = (inner: string): Row[] => [
  row("R1", "hear " + span("sound", "footstep", "Step "), "see " + span("sound", "footstep", "Step ")),
  row("R2", span("sound", "footstep", inner) + " now", span("sound", "footstep", inner) + " now")
];

for (const [column, inner, at, tagged, value] of [
  ["narration", "Step", 5, "Step Step", STEP],
  ["narration", "Step", 5, "Step Step", { ...STEP, cat: "prop", name: "Torch", completion: "Torch" }],
  ["narration", span("vfx", "echo", "Step"), 5, "Step Step", STEP],
  ["visual", "Step", 10, "Step", { ...STEP, words: "Step" }],
  ["visual", "Step", 10, "Step", { ...STEP, words: "Step", cat: "prop", name: "Torch", completion: "Torch" }]
] as const) {
  test(`a tag in the joined ${column} of two beats changes to ${value.cat} as one tag in one step${inner === "Step" ? "" : ", keeping the tag inside its second part"}`, () => {
    pair(stepRows(inner), joinTo("R2", "R1", ""), (left, right, settle) => {
      const original = shown(left, "R1", column), change = { ...value, start: at, end: at + tagged.length, depth: 0 };
      const next = changeTaggedSpan(cell(left, "R1", column), { from: change.start, to: change.end, depth: 0, id: value.id },
        namedTagId(value.cat, value.name), "completion" in value ? value.completion : null);
      assert.ok(next);
      const expected = toHtml(next);
      assert.notEqual(expected, original);
      written(left.commands.changeTag({ beat: "R1", cell: column }, change));
      settle();
      for (const copy of [left, right]) assert.equal(shown(copy, "R1", column), expected);
      written(left.commands.undo());
      settle();
      for (const copy of [left, right]) assert.equal(shown(copy, "R1", column), original);
      assert.ok(names(left).includes(value.cat + ":" + value.name), "Undo keeps the Production entry");
    });
  });
}

const hat = (part = "Hat") => span("prop", "Hat", part);

function occurrence(field: "visualText" | "audioText", ordinal: number, edited: readonly Run[]): TagRenameOccurrence {
  return { rowId: "A", field, ordinal, before: [{ text: "Hat", marks: {} }], edited };
}

const original = (copy: Session, field: "visualText" | "audioText") => String(copy.document().rows.find(item => item.id === "A")?.[field] ?? "");
const finish = (copy: Session, occurred: TagRenameOccurrence) =>
  copy.commands.changeRegistry({ kind: "set", collection: "tags", ids: ["t_hat"], fields: { name: "Cap" }, occurrence: occurred });
const keep = (copy: Session, occurred: TagRenameOccurrence) =>
  copy.commands.changeRegistry({ kind: "occurrence", cat: "prop", name: "Hat", occurrence: occurred });

test("a mention edited while its beat was joined is refused before anything changes", () => {
  pair([row("A", hat()), row("B", hat())], () => undefined, left => {
    const apart = original(left, "audioText"), cap: Run[] = [{ text: "Cap", marks: {} }];
    written(left.commands.joinRow("B", "A", " "));
    const before = left.encodeState(), draft = { ...occurrence("audioText", 0, cap), original: apart };
    assert.deepEqual(finish(left, draft), { kind: "refused", reason: "range" });
    assert.deepEqual(keep(left, draft), { kind: "refused", reason: "range" });
    assert.deepEqual(left.encodeState(), before);
  });
});

test("finishing a mention that runs across joined narration keeps its own styling and matches the standalone rename", () => {
  pair([row("A", hat() + " and " + hat("Ha")), row("B", hat("t") + " here")], joinTo("B", "A", ""), (left, right, settle) => {
    const before = left.document();
    const draft = { ...occurrence("audioText", 1, [{ text: "Cap", marks: { i: true } }]), original: original(left, "audioText") };
    const plan = renameRewrites(text, { cat: "prop", name: "Hat" }, "Cap", draft)(registryReload(before));
    assert.equal(plan.blocked, null);
    const expected = toHtml(cells(String(plan.rewrites.find(rewrite => rewrite.rowId === "A")?.html)));
    written(finish(left, draft));
    settle();
    assert.equal(shown(right, "A"), expected);
    written(left.commands.undo());
    settle();
    assert.deepEqual(right.document(), before);
    written(left.commands.redo());
    settle();
    assert.equal(shown(right, "A"), expected);
  });
});

for (const ordinal of [0, 1, 2]) {
  test("clearing mention " + ordinal + " of a joined beat keeps the separators around it", () => {
    pair(["A", "B", "C"].map(id => row(id, hat())), seed => { joinTo("B", "A", " / ")(seed); joinTo("C", "A", " + ")(seed); }, (left, right, settle) => {
      const before = original(left, "audioText");
      written(keep(left, { ...occurrence("audioText", ordinal, []), original: before }));
      settle();
      assert.equal(words(right, "A"), [" / Hat + Hat", "Hat /  + Hat", "Hat / Hat + "][ordinal]);
      written(left.commands.undo());
      settle();
      assert.equal(original(right, "audioText"), before);
    });
  });
}

for (const column of ["narration", "visual"] as const) {
  test("two people clearing mentions of a joined " + column + " cell at once leave the separator exactly once", () => {
    const field = column === "visual" ? "visualText" : "audioText", gap = column === "visual" ? "\n" : " / ";
    for (const a of [0, 1]) for (const b of [0, 1]) {
      pair([row("A", hat(), hat()), row("B", hat(), hat())], joinTo("B", "A", " / "), (left, right, settle) => {
        const clear = (copy: Session, ordinal: number) => { written(keep(copy, { ...occurrence(field, ordinal, []), original: original(copy, field) })); };
        const result = (first: boolean, last: boolean) => {
          settle();
          assert.equal(words(right, "A", column), (first ? "Hat" : "") + gap + (last ? "Hat" : ""));
          assert.equal(words(right, "A", column === "visual" ? "narration" : "visual"), column === "visual" ? "Hat / Hat" : "Hat\nHat");
        };
        clear(left, a);
        clear(right, b);
        result(a !== 0 && b !== 0, a !== 1 && b !== 1);
        written(left.commands.undo());
        result(a === b || a === 0, a === b || a === 1);
        if (a !== b) {
          written(right.commands.undo());
          result(true, true);
          written(right.commands.redo());
          result(a === 0, a === 1);
        }
        written(left.commands.redo());
        result(a !== 0 && b !== 0, a !== 1 && b !== 1);
      });
    }
  });
}

const rope = (part: string) => span("prop", "Rope", part);

for (const [how, rows, glue, before, after] of [
  ["rejoined after a split", [row("R1", "Hold " + rope("Rope") + " tight")], "", "Hold Rope tight", "Hold Blue cord tight"],
  ["joined after a move", [row("R2", rope("pe") + " tight"), row("R1", "Hold " + rope("Ro"))], "", "Hold Rope tight", "Hold Blue cord tight"],
  ["split and joined with a space", [row("R1", "Hold " + rope("Rope") + " tight")], " ", "Hold Ro pe tight", "Hold Blue cord Blue cord tight"]
] as const) {
  test("renaming an item counts the mentions people see in a beat that was " + how, () => {
    pair(rows, seed => {
      let lower = "R2";
      if (rows.length > 1) move("R1", "R2")(seed); else lower = written(seed.commands.splitRow(anchor(seed, 7, 7, "R1"))).created;
      joinTo(lower, "R1", glue)(seed);
    }, (left, right, settle) => {
      assert.equal(words(left, "R1"), before);
      const count = glue ? 2 : 1;
      const result = left.commands.changeRegistry({ kind: "set", collection: "tags", ids: ["t_rope"], fields: { name: "Blue cord" } });
      written(result);
      settle();
      assert.deepEqual("renamed" in result && result.renamed, { updated: count, steps: [] });
      assert.equal(words(right, "R1"), after);
      assert.deepEqual(labels(right, "R1"), Array(count).fill(["Blue cord", "t:prop:Blue cord"]));
      written(left.commands.undo());
      settle();
      assert.equal(words(right, "R1"), before);
      written(left.commands.redo());
      settle();
      assert.equal(words(right, "R1"), after);
    });
  });
}

test("renaming a tag that was split and rejoined around an inner label uses the nesting shown across both parts", () => {
  pair([row("R1", span("prop", "Rope", "Ro" + span("sound", "Rain", "pe")))], seed => {
    joinTo(written(seed.commands.splitRow(anchor(seed, 2, 2, "R1"))).created, "R1", "")(seed);
  }, (left, right, settle) => {
    const before = shown(left, "R1");
    const result = left.commands.changeRegistry({ kind: "set", collection: "tags", ids: ["t_rope"], fields: { name: "Long pe" } });
    written(result);
    settle();
    const expected = [["Long ", "t:prop:Long pe"], ["pe", "t:prop:Long pe > t:sound:Rain"]];
    assert.deepEqual(labels(right, "R1"), expected);
    assert.deepEqual("renamed" in result && result.renamed, { updated: 1, steps: [] });
    written(left.commands.undo());
    settle();
    assert.equal(shown(right, "R1"), before);
    written(left.commands.redo());
    settle();
    assert.deepEqual(labels(right, "R1"), expected);
  });
});
