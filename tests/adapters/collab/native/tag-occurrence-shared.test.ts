import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { changeNativeRegistry } from "../../../../src/adapters/collab/native/registry-commands.ts";
import type { NativeScript } from "../../../../src/adapters/collab/native/script.ts";
import { declareNativeRoots } from "../../../../src/adapters/collab/native/roots.ts";
import { joinNativeRow } from "../../../../src/adapters/collab/native/structure-commands.ts";
import { openNativeUndo } from "../../../../src/adapters/collab/native/undo-commands.ts";
import { renameRewrites } from "../../../../src/application/commands/tag-rewrites.ts";
import type { TagRenameOccurrence } from "../../../../src/application/commands/tag-rewrites.ts";
import { text } from "../../../../src/bootstrap/wiring/ports/text.ts";
import type { DocumentShape, ValidatedDocument } from "../../../../src/core/document/validated.ts";
import { toHtml } from "../../../../src/core/text/html.ts";
import { namedTagId, projection, tagStack } from "../../../../src/core/text/runs.ts";
import type { Run } from "../../../../src/core/text/runs.ts";
import { cells, edit, joinedScript } from "./helpers.ts";
import { registryCopies, registryReload, registrySource } from "./registry-harness.ts";

const TIMEOUT = { timeout: 20000 };

function span(cat: string, name: string, words: string): string {
  return `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="${name}">${words}</span>`;
}

const HAT_ROWS = [
  { id: "H1", audioText: "Wear " + span("prop", "Hat", "Hat") + " now",
    visualText: "Bring " + span("prop", "Hat", "Hat") + " and " + span("prop", "Hat", "hat") + " here" },
  { id: "H2", audioText: "Plain words", visualText: span("prop", "Hat", "HAT") + " on " + span("prop", "Lamp", "Lamp") }
];

const EXTRA_TAGS = [
  { id: "t_hat", name: "Hat", cat: "prop", owner: "p2", notes: "Felt", status: "have" }, { id: "t_rain", name: "Rain", cat: "sound" },
  { id: "t_maya", name: "Maya", cat: "cast" }, { id: "t_kitchen", name: "Maya's kitchen", cat: "location" }
];

function source(rows: readonly Record<string, string>[] = HAT_ROWS): ValidatedDocument {
  const base = registrySource();
  return registrySource({ rows, productionTags: [...base.productionTags, ...EXTRA_TAGS] });
}

function occurrence(rowId: string, field: "visualText" | "audioText", ordinal: number, before: string, edited: readonly Run[]): TagRenameOccurrence {
  return { rowId, field, ordinal, before: [{ text: before, marks: {} }], edited };
}

function plain(words: string): readonly Run[] {
  return [{ text: words, marks: {} }];
}

function finish(script: NativeScript, id: string, name: string, occurred: TagRenameOccurrence) {
  return changeNativeRegistry(script, { kind: "set", collection: "tags", ids: [id], fields: { name }, occurrence: occurred });
}

function keep(script: NativeScript, cat: string, name: string, occurred: TagRenameOccurrence) {
  return changeNativeRegistry(script, { kind: "occurrence", cat, name, occurrence: occurred });
}

function written(result: { readonly kind: string }): void {
  assert.equal(result.kind, "written", JSON.stringify(result));
}

function cellOf(script: NativeScript, row: string, visual = true): readonly Run[] {
  const read = script.reader.row(row);
  return (visual ? read?.visual : read?.narration) ?? [];
}

function words(script: NativeScript, row: string, visual = true): string {
  return projection(cellOf(script, row, visual));
}

function labels(script: NativeScript, row: string, visual = true): [string, string][] {
  return cellOf(script, row, visual).flatMap(run => run.atom || !run.marks.tag ? [] : [[run.text, tagStack(run.marks).join(" > ")] as [string, string]]);
}

function item(script: NativeScript, id: string) {
  const tag = script.reader.document().productionTags.find(entry => entry?.id === id);
  return tag ? { name: tag.name, owner: tag.owner, notes: tag.notes, status: tag.status } : undefined;
}

function fieldsHtml(document: DocumentShape): string[] {
  return document.rows.flatMap(row => [toHtml(cells(String(row.visualText))), toHtml(cells(String(row.audioText)))]);
}

function singleUser(document: DocumentShape, cat: string, name: string, to: string, occurred: TagRenameOccurrence): string[] {
  const plan = renameRewrites(text, { cat, name }, to, occurred)(registryReload(document));
  assert.equal(plan.blocked, null);
  return document.rows.flatMap(row => (["visualText", "audioText"] as const).map(field =>
    toHtml(cells(plan.rewrites.find(rewrite => rewrite.rowId === row.id && rewrite.field === field)?.html ?? String(row[field])))));
}

test("finishing a changed mention renames the item and every mention, keeping the edited one as typed, as the single-user rename does", TIMEOUT, () => {
  for (const [field, ordinal, before, edited] of [
    ["visualText", 1, "hat", [{ text: "Cap", marks: { b: true } }]],
    ["visualText", 0, "Hat", plain("Wool cap")],
    ["audioText", 0, "Hat", [{ text: "Wool ", marks: {} }, { text: "cap", marks: { i: true } }]]
  ] as const) {
    const to = projection(edited);
    registryCopies((left, right, settle) => {
      const occurred = occurrence("H1", field, ordinal, before, edited);
      const expected = singleUser(left.reader.document(), "prop", "Hat", to, occurred);
      assert.notDeepEqual(expected, fieldsHtml(left.reader.document()));
      const result = finish(left, "t_hat", to, occurred);
      written(result);
      assert.deepEqual("renamed" in result && result.renamed, { updated: 4, steps: [] });
      settle();
      for (const copy of [left, right]) {
        assert.deepEqual(fieldsHtml(copy.reader.document()), expected, field + " " + to);
        assert.deepEqual(item(copy, "t_hat"), { name: to, owner: "p2", notes: "Felt", status: "have" });
      }
    }, undefined, source());
  }
});

test("the author's one Undo restores the words, labels and item exactly on every copy, and Redo reapplies the finish", TIMEOUT, () => {
  registryCopies((left, right, settle) => {
    const undo = openNativeUndo(left);
    try {
      const before = left.reader.document();
      written(finish(left, "t_hat", "Cap", occurrence("H1", "visualText", 1, "hat", [{ text: "Cap", marks: { b: true } }])));
      settle();
      assert.deepEqual(cellOf(right, "H1").map(run => !!run.marks.b), [false, false, false, true, false]);
      const after = left.reader.document();
      assert.equal(undo.undo().kind, "written");
      settle();
      for (const copy of [left, right]) assert.deepEqual(copy.reader.document(), before);
      assert.equal(undo.redo().kind, "written");
      settle();
      for (const copy of [left, right]) assert.deepEqual(copy.reader.document(), after);
    } finally { undo.destroy(); }
  }, undefined, source(), true);
});

test("finishing without a rename writes only that mention: a case-only change keeps its spelling, formatting is kept, and emptying removes it", TIMEOUT, () => {
  for (const [edited, visual, shown] of [
    [plain("HAT"), "Bring HAT and hat here", [["HAT", "t:prop:Hat"], ["hat", "t:prop:Hat"]]],
    [[{ text: "Hat", marks: { b: true } }], "Bring Hat and hat here", [["Hat", "t:prop:Hat"], ["hat", "t:prop:Hat"]]],
    [[], "Bring  and hat here", [["hat", "t:prop:Hat"]]]
  ] as const) {
    registryCopies((left, right, settle) => {
      const undo = openNativeUndo(left);
      try {
        const before = left.reader.document();
        written(keep(left, "prop", "Hat", occurrence("H1", "visualText", 0, "Hat", edited)));
        settle();
        for (const copy of [left, right]) {
          assert.equal(words(copy, "H1"), visual);
          assert.deepEqual(labels(copy, "H1"), shown);
          assert.equal(words(copy, "H2"), "HAT on Lamp");
          assert.deepEqual(item(copy, "t_hat"), { name: "Hat", owner: "p2", notes: "Felt", status: "have" });
        }
        if (edited.length === 1 && "b" in (edited[0] as Run).marks) {
          assert.equal(cellOf(right, "H1").find(run => run.text === "Hat")?.marks.b, true);
        }
        assert.equal(undo.undo().kind, "written");
        settle();
        for (const copy of [left, right]) assert.deepEqual(copy.reader.document(), before);
      } finally { undo.destroy(); }
    }, undefined, source(), true);
  }
});

const NOTE = { id: "c1", author: "Ann", createdAt: "2026-11-13T10:00:00.000Z", rowId: "W1", field: "audioText", anchorId: "c1", body: "note",
  quotedText: "Hat", resolved: false, resolvedAt: null, resolvedBy: null, replies: [] };
const WRAPS = [
  ["comment", '<span class="cmt-anchor" data-cmt="c1">', "</span>"],
  ["link", '<a href="https://example.com/" target="_blank" rel="noopener">', "</a>"],
  ["direction", '<span class="stage-dir">', "</span>"]
] as const;

test("a case-only or formatting-only finish keeps the comment, link or direction around the mention, as the single-user finish does", TIMEOUT, () => {
  for (const [kind, open, close] of WRAPS) {
    for (const [edited, inner] of [
      [plain("HAT"), "HAT"],
      [[{ text: "Hat", marks: { b: true } }], "<strong>Hat</strong>"],
      [[{ text: "hAt", marks: { i: true } }], "<em>hAt</em>"]
    ] as const) {
      const rows = [{ id: "W1", visualText: "Shot", audioText: "Say " + open + span("prop", "Hat", "Hat") + close + " to " + span("prop", "Hat", "Hat") }];
      const expected = toHtml(cells("Say " + open + span("prop", "Hat", inner) + close + " to " + span("prop", "Hat", "Hat")));
      registryCopies((left, right, settle) => {
        const undo = openNativeUndo(left);
        try {
          const before = left.reader.document();
          written(keep(left, "prop", "Hat", occurrence("W1", "audioText", 0, "Hat", edited)));
          settle();
          for (const copy of [left, right]) assert.equal(toHtml(cellOf(copy, "W1", false)), expected, kind + " " + inner);
          assert.equal(undo.undo().kind, "written");
          settle();
          for (const copy of [left, right]) assert.deepEqual(copy.reader.document(), before);
        } finally { undo.destroy(); }
      }, undefined, registrySource({ rows, comments: [NOTE], productionTags: [...registrySource().productionTags, ...EXTRA_TAGS] }), true);
    }
  }
});

test("a joined edit without a current field and the same selected words refuses before renaming or changing text", TIMEOUT, () => {
  const hat = span("prop", "Hat", "Hat");
  registryCopies(left => {
    const original = left.reader.row("A")?.audioText ?? "";
    written(joinNativeRow(left, "B", "A", " "));
    const joined = left.reader.row("A")?.audioText ?? "";
    for (const draft of [
      { ...occurrence("A", "audioText", 0, "Hat", plain("Cap")), original },
      { ...occurrence("A", "audioText", 1, "hat", plain("Cap")), original: joined },
      { ...occurrence("A", "audioText", 2, "Hat", plain("Cap")), original: joined }
    ]) {
      const before = Y.encodeStateAsUpdate(left.doc);
      assert.deepEqual(finish(left, "t_hat", "Cap", draft), { kind: "refused", reason: "range" });
      assert.deepEqual(keep(left, "prop", "Hat", draft), { kind: "refused", reason: "range" });
      assert.deepEqual(Y.encodeStateAsUpdate(left.doc), before);
    }
  }, undefined, source([{ id: "A", audioText: hat, visualText: "" }, { id: "B", audioText: hat, visualText: "" }]));
});

test("finishing a mention across joined narration edits its own styling and matches the standalone rename", TIMEOUT, () => {
  const hat = (words: string) => span("prop", "Hat", words);
  registryCopies((left, right, settle) => {
    const undo = openNativeUndo(left);
    try {
      const before = left.reader.document();
      const draft = { ...occurrence("A", "audioText", 1, "Hat", [{ text: "Cap", marks: { i: true } }]),
        original: left.reader.row("A")?.audioText ?? "" };
      const expected = singleUser(before, "prop", "Hat", "Cap", draft);
      written(finish(left, "t_hat", "Cap", draft));
      settle();
      assert.deepEqual(fieldsHtml(right.reader.document()), expected);
      assert.equal(undo.undo().kind, "written");
      settle();
      assert.deepEqual(right.reader.document(), before);
      assert.equal(undo.redo().kind, "written");
      settle();
      assert.deepEqual(fieldsHtml(right.reader.document()), expected);
    } finally { undo.destroy(); }
  }, seed => written(joinNativeRow(seed, "B", "A", "")), source([
    { id: "A", audioText: hat("Hat") + " and " + hat("Ha"), visualText: "" },
    { id: "B", audioText: hat("t") + " here", visualText: "" }
  ]), true);
});

for (const ordinal of [0, 1, 2]) {
  test("clearing joined mention " + ordinal + " retains its surrounding separators", TIMEOUT, () => {
    const hat = span("prop", "Hat", "Hat");
    registryCopies((left, right, settle) => {
      const undo = openNativeUndo(left);
      try {
        const original = left.reader.row("A")?.audioText ?? "";
        written(keep(left, "prop", "Hat", { ...occurrence("A", "audioText", ordinal, "Hat", []), original }));
        settle();
        assert.equal(words(right, "A", false), [" / Hat + Hat", "Hat /  + Hat", "Hat / Hat + "][ordinal]);
        assert.equal(undo.undo().kind, "written");
        settle();
        assert.equal(right.reader.row("A")?.audioText, original);
      } finally { undo.destroy(); }
    }, seed => {
      written(joinNativeRow(seed, "B", "A", " / "));
      written(joinNativeRow(seed, "C", "B", " + "));
    }, source(["A", "B", "C"].map(id => ({ id, audioText: hat, visualText: "" }))), true);
  });
}

for (const visual of [false, true]) {
  test("concurrent clears in joined " + (visual ? "Visual" : "Audio") + " leave the original separator exactly once", TIMEOUT, () => {
    for (const a of [0, 1]) for (const b of [0, 1]) for (const reverse of [false, true]) {
      const hat = span("prop", "Hat", "Hat"), gap = visual ? "\n" : " / ";
      const field = visual ? "visualText" : "audioText";
      const rows = ["A", "B"].map(id => ({ id, audioText: hat, visualText: hat }));
      registryCopies((left, right, settle) => {
        const one = openNativeUndo(left), two = openNativeUndo(right);
        const clear = (script: NativeScript, ordinal: number) => written(keep(script, "prop", "Hat", {
          ...occurrence("A", field, ordinal, "Hat", []), original: script.reader.row("A")?.[field] ?? ""
        }));
        const result = (first: boolean, last: boolean) => {
          settle();
          assert.equal(words(right, "A", visual), (first ? "Hat" : "") + gap + (last ? "Hat" : ""));
          const start = first ? 3 : 0, end = start + gap.length;
          assert.deepEqual(right.reader.projectedSeams("A", visual), [{ member: "B", glue: gap, start, end }]);
          assert.deepEqual(right.reader.projectedCaret("A", start, visual), { beat: "A", offset: start });
          assert.deepEqual(right.reader.projectedCaret("A", end, visual), { beat: "B", offset: 0 });
          assert.equal(words(right, "A", !visual), visual ? "Hat / Hat" : "Hat\nHat");
        };
        try {
          clear(left, a);
          clear(right, b);
          result(a !== 0 && b !== 0, a !== 1 && b !== 1);
          const [first, second, position] = reverse ? [two, one, b] as const : [one, two, a] as const;
          written(first.undo());
          result(a === b || position === 0, a === b || position === 1);
          if (a !== b) {
            written(second.undo());
            result(true, true);
            written(second.redo());
            result(position === 0, position === 1);
          }
          written(first.redo());
          result(a !== 0 && b !== 0, a !== 1 && b !== 1);
        } finally { one.destroy(); two.destroy(); }
      }, seed => written(joinNativeRow(seed, "B", "A", " / ")), source(rows), true);
    }
  });
}

test("Audio caret positions include a retained separator before a later join", TIMEOUT, () => {
  const hat = span("prop", "Hat", "Hat");
  registryCopies((left, right, settle) => {
    const clear = (copy: NativeScript, ordinal: number) => written(keep(copy, "prop", "Hat", {
      ...occurrence("A", "audioText", ordinal, "Hat", []), original: copy.reader.row("A")?.audioText ?? ""
    }));
    clear(left, 0);
    clear(right, 1);
    settle();
    written(joinNativeRow(left, "C", "B", " + "));
    settle();
    const reopened = joinedScript(right, 18);
    try {
      for (const copy of [left, right, reopened]) {
        assert.equal(words(copy, "A", false), " /  + Cat");
        for (let offset = 0; offset <= 3; offset++) {
          assert.deepEqual(copy.reader.narrationCaret("A", 6 + offset), { beat: "C", offset });
        }
        for (const retain of [false, true]) {
          const paint = copy.reader.narrationPaint("A", retain);
          for (const at of [0, 3, 6, 7, 8, 9]) {
            const relative = paint(at, 0);
            assert.ok(relative, "offset " + at);
            const position = Y.createAbsolutePositionFromRelativePosition(relative, copy.doc);
            assert.ok(position);
            assert.equal(copy.reader.narrationOffset("A", position), at);
          }
        }
      }
    } finally { reopened.doc.destroy(); }
  }, seed => written(joinNativeRow(seed, "B", "A", " / ")), source([
    { id: "A", audioText: hat, visualText: "" }, { id: "B", audioText: hat, visualText: "" }, { id: "C", audioText: "Cat", visualText: "" }
  ]));
});

test("in a row with joined beats a finish is refused and writes nothing, so it never changes a mention the author did not choose", TIMEOUT, () => {
  const hat = span("prop", "Hat", "Hat");
  for (const [glue, a, b, finishes] of [
    [" ", "x " + hat, hat + " y " + hat, [
      ["keep", 1, plain("HAT")], ["rename", 1, [{ text: "Cap", marks: { b: true } }]], ["rename", 2, [{ text: "Cap", marks: { b: true } }]]
    ]],
    ["", "x " + span("prop", "Hat", "Ha"), span("prop", "Hat", "t") + " y", [["rename", 0, [{ text: "Cap", marks: { b: true } }]]]]
  ] as const) {
    const rows = [{ id: "A", visualText: a, audioText: "One" }, { id: "B", visualText: b, audioText: "Two" }];
    registryCopies(left => {
      declareNativeRoots(left.doc).beats.get("B")?.set("joined", { into: "A", glue });
      assert.equal(left.reader.rowMembers("A").length, 2);
      for (const [how, ordinal, edited] of finishes) {
        const before = Y.encodeStateAsUpdate(left.doc), occurred = occurrence("A", "visualText", ordinal, "Hat", edited);
        const result = how === "keep" ? keep(left, "prop", "Hat", occurred) : finish(left, "t_hat", "Cap", occurred);
        assert.deepEqual(result, { kind: "refused", reason: "range" }, how + " " + ordinal + " " + JSON.stringify(glue));
        assert.deepEqual(Y.encodeStateAsUpdate(left.doc), before);
      }
    }, undefined, registrySource({ rows, productionTags: [...registrySource().productionTags, ...EXTRA_TAGS] }));
  }
});

test("an unchanged finish writes nothing", TIMEOUT, () => {
  registryCopies(left => {
    const before = Y.encodeStateAsUpdate(left.doc);
    assert.equal(keep(left, "prop", "Hat", occurrence("H1", "visualText", 1, "hat", plain("hat"))).kind, "unchanged");
    assert.deepEqual(Y.encodeStateAsUpdate(left.doc), before);
  }, undefined, source());
});

test("refused finishes write nothing: a merge, a new label inside, a free category, a missing mention and a blocked nested rename", TIMEOUT, () => {
  const nested = [{ id: "K1", audioText: "Scene", visualText: "In " + span("location", "Maya's kitchen", span("cast", "Maya", "Maya") + "'s kitchen") + " today" }];
  registryCopies(left => {
    const before = Y.encodeStateAsUpdate(left.doc);
    const labelled = [{ text: "Cap", marks: { tag: namedTagId("cast", "Maya") } }];
    assert.deepEqual(finish(left, "t_hat", "Lamp", occurrence("H1", "visualText", 0, "Hat", plain("Lamp"))), { kind: "refused", reason: "value" });
    assert.deepEqual(finish(left, "t_hat", "Cap", occurrence("H1", "visualText", 0, "Hat", labelled)), { kind: "refused", reason: "text" });
    assert.deepEqual(keep(left, "prop", "Hat", occurrence("H1", "visualText", 0, "Hat", labelled)), { kind: "refused", reason: "text" });
    assert.deepEqual(finish(left, "t_rain", "Storm", occurrence("H1", "visualText", 0, "Rain", plain("Storm"))), { kind: "refused", reason: "value" });
    assert.deepEqual(keep(left, "sound", "Rain", occurrence("H1", "visualText", 0, "Rain", plain("RAIN"))), { kind: "refused", reason: "value" });
    assert.deepEqual(keep(left, "prop", "Hat", occurrence("H1", "visualText", 2, "Hat", plain("HAT"))), { kind: "refused", reason: "range" });
    assert.deepEqual(keep(left, "prop", "Hat", { ...occurrence("H1", "visualText", 0, "Hat", plain("HAT")), ordinal: -1 }), { kind: "refused", reason: "value" });
    assert.deepEqual(Y.encodeStateAsUpdate(left.doc), before);
  }, undefined, source());
  registryCopies(left => {
    const occurred = occurrence("K1", "visualText", 0, "Maya's kitchen", plain("The kitchen"));
    const single = renameRewrites(text, { cat: "location", name: "Maya's kitchen" }, "The kitchen", occurred)(registryReload(left.reader.document())).blocked;
    assert.equal(single?.why, "inner");
    const before = Y.encodeStateAsUpdate(left.doc), refused = finish(left, "t_kitchen", "The kitchen", occurred);
    assert.deepEqual("blocked" in refused && refused.blocked, single);
    assert.deepEqual(Y.encodeStateAsUpdate(left.doc), before);
  }, undefined, source(nested));
});

test("race: a co-writer types beside the mention while the author finishes it; both land and the typing survives the author's Undo", TIMEOUT, () => {
  registryCopies((left, right, settle) => {
    const undo = openNativeUndo(left);
    try {
      written(edit(right, { beat: "H1", cell: "visual" }, 9, 9, plain("!")));
      written(finish(left, "t_hat", "Cap", occurrence("H1", "visualText", 0, "Hat", [{ text: "Cap", marks: { u: true } }])));
      settle();
      for (const copy of [left, right]) {
        assert.equal(words(copy, "H1"), "Bring Cap! and Cap here");
        assert.deepEqual(labels(copy, "H1"), [["Cap", "t:prop:Cap"], ["Cap", "t:prop:Cap"]]);
        assert.deepEqual(cellOf(copy, "H1").map(run => [run.text, !!run.marks.u]), [["Bring ", false], ["Cap", true], ["! and ", false], ["Cap", false], [" here", false]]);
      }
      assert.equal(undo.undo().kind, "written");
      settle();
      for (const copy of [left, right]) {
        assert.equal(words(copy, "H1"), "Bring Hat! and hat here");
        assert.equal(item(copy, "t_hat")?.name, "Hat");
      }
    } finally { undo.destroy(); }
  }, undefined, source(), true);
});
