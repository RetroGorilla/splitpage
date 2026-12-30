import assert from "node:assert/strict";
import { after, test } from "node:test";
import * as Y from "yjs";
import { dom } from "../../../../src/test/_dom.mjs";
import type { NativeTextRange } from "../../../../src/adapters/collab/native/text-commands.ts";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { sharedState } from "../native/helpers.ts";
import { anchor, written } from "../native/restore-harness.ts";
import { structureScript } from "../native/structure-harness.ts";
import { openLive } from "./fixtures.ts";

after(() => { dom.window.close(); });

type Session = ReturnType<typeof openLive>;

function pair(rows: Readonly<Record<string, string>>, run: (a: Session, b: Session, settle: () => void) => void): void {
  for (const [one, two] of [[4, 9], [9, 4]] as const) {
    const state = sharedState(structureScript(rows)), a = openLive(state, one), b = openLive(state, two);
    try {
      run(a, b, () => {
        const left = a.encodeState(), right = b.encodeState();
        Y.applyUpdate(a.ydoc, right, "peer");
        Y.applyUpdate(b.ydoc, left, "peer");
        assert.deepEqual(b.document(), a.document(), "copies agree");
        const late = openLive(a.encodeState(), 77);
        try { assert.deepEqual(late.document(), a.document(), "a later opening agrees"); } finally { late.close(); }
      });
    } finally { a.close(); b.close(); }
  }
}

const shown = (copy: Session) => copy.document().rows.map(row => row.id + ": " + row.audioText);

test("a caret at the start of a beat or the end of the script stays in that beat after another beat is removed and brought back", () => {
  pair({ R1: "Hello", R2: "World", R3: "Last" }, (a, b, settle) => {
    const start = anchor(a, 0, 0, "R2"), end = anchor(a, 4, 4, "R3");
    written(b.commands.removeRows(["R1"]));
    settle();
    written(a.commands.typeText(start, "?", {}));
    written(a.commands.typeText(end, "!", {}));
    settle();
    assert.deepEqual(shown(a), ["R2: ?World", "R3: Last!"]);
    written(b.commands.undo());
    settle();
    assert.deepEqual(shown(a), ["R1: Hello", "R2: ?World", "R3: Last!"]);
  });
});

for (const [rows, removed, offset, held, restored] of [
  [{ R1: "Hello", R2: "World", R3: "Last" }, ["R2"], 2, ["R1: Hello", "R2: x", "R3: Last"], ["R1: Hello", "R2: Worldx", "R3: Last"]],
  [{ R1: "Hello", R2: "World" }, ["R2"], 5, ["R1: Hello", "R2: x"], ["R1: Hello", "R2: Worldx"]],
  [{ R1: "World", R2: "Last" }, ["R1"], 2, ["R1: x", "R2: Last"], ["R1: Worldx", "R2: Last"]],
  [{ R1: "World" }, ["R1"], 5, ["R1: x"], ["R1: Worldx"]],
  [{ R1: "Hello", R2: "World", R3: "Last" }, ["R2", "R3"], 2, ["R1: Hello", "R2: x"], ["R1: Hello", "R2: Worldx", "R3: Last"]]
] as const) {
  test(`narration still on its way when ${removed.join(" and ")} of ${Object.keys(rows).join(", ")} are removed is kept, also after the removal is undone`, () => {
    pair(rows, (a, b, settle) => {
      const caret = a.commands.anchorText({ beat: removed[0], cell: "narration" }, offset, offset, "buffered-typing");
      assert.equal(caret.kind, "anchored");
      written(b.commands.removeRows(removed));
      settle();
      written(a.commands.typeText(caret.range, "x", {}));
      settle();
      assert.deepEqual(shown(a), held);
      written(b.commands.undo());
      settle();
      assert.deepEqual(shown(a), restored);
    });
  });
}

test("new shared beats start with a minute stamp", () => {
  const copy = openLive(sharedState(structureScript({})), 4), stamp = { by: "Writer", at: "2026-11-19T10:00:08.000Z" };
  try {
    const first = written(copy.commands.createFirstBeat("First", stamp));
    written(copy.commands.insertAdjacentBeat(first.created, "below", stamp));
    assert.deepEqual(copy.document().rows.map(row => [row.updatedBy, row.updatedAt]), Array(2).fill(["Writer", "2026-11-19T10:00:00.000Z"]));
  } finally { copy.close(); }
});

test("a split, a new scene and a scene rename refuse a position from elsewhere and leave the script untouched", () => {
  const copy = openLive(sharedState(migrateRows({
    schema: 2, title: "Commands", docId: "doc-refused-caret", rev: 0,
    rows: [{ id: "R1", audioText: "abcd", visualText: "vis" }], sections: [{ id: "H1", name: "Scene", firstSceneId: "R1" }],
    comments: [], people: [], productionTags: [], brollShots: []
  })), 4);
  try {
    const share = [...copy.ydoc.share.keys()].sort(), state = copy.encodeState();
    const caret = anchor(copy, 1, 1, "R1"), name = anchor(copy, 0, 2, "H1", "name");
    const rootNamed = (tname: string, assoc = 0) => Y.createRelativePositionFromJSON({ type: null, tname, item: null, assoc });
    for (const position of [
      rootNamed("rogue-root"), rootNamed(""), rootNamed("beats"),
      { type: caret.from.type, tname: "rogue-with-type", item: null, assoc: 0 } as unknown as Y.RelativePosition,
      Y.createRelativePositionFromJSON({ type: { client: 999999, clock: 99 }, tname: null, item: null, assoc: 0 }),
      Y.createRelativePositionFromJSON({ type: caret.from.type, tname: null, item: { client: 999999, clock: 99 }, assoc: 0 })
    ]) {
      const bad: NativeTextRange = { ...caret, from: position, to: position };
      assert.deepEqual(copy.commands.splitRow(bad), { kind: "refused", reason: "range" });
      assert.deepEqual(copy.commands.deleteAndSplit(bad), { kind: "refused", reason: "range" });
      assert.deepEqual(copy.commands.createHeading(bad, "H2", "Two"), { kind: "refused", reason: "range" });
      assert.deepEqual(copy.commands.renameHeading({ ...name, from: position, to: position }, "Other"), { kind: "refused", reason: "range" });
    }
    assert.deepEqual(copy.commands.renameHeading({ ...name, to: rootNamed("rogue-name", -1) }, "Other"), { kind: "refused", reason: "range" });
    assert.deepEqual([...copy.ydoc.share.keys()].sort(), share);
    assert.deepEqual(copy.encodeState(), state);
  } finally { copy.close(); }
});

test("Undo and Redo of bold cross a split the author has not seen", () => {
  pair({ A: "a", B: "b" }, (a, b, settle) => {
    written(a.commands.formatText(anchor(a, 0, 1), { kind: "plain", mark: "b", on: true }));
    settle();
    const lower = written(b.commands.splitRow(anchor(b, 0))).created;
    const words = () => b.document().rows.find(row => row.id === lower)?.audioText;
    assert.equal(words(), "<strong>a</strong>");
    written(a.commands.undo());
    Y.applyUpdate(b.ydoc, a.encodeState(), "peer");
    assert.equal(words(), "a");
    written(a.commands.redo());
    settle();
    assert.equal(words(), "<strong>a</strong>");
  });
});

test("Undo of a split keeps the beat a co-writer has given a Visual since", () => {
  pair({ A: "a", B: "b" }, (a, b, settle) => {
    const lower = written(a.commands.splitRow(anchor(a, 0))).created;
    settle();
    written(b.commands.replaceText(anchor(b, 0, 0, lower, "visual"), [{ text: "V", marks: {} }]));
    settle();
    written(a.commands.undo());
    settle();
    assert.deepEqual(a.document().rows.map(row => [row.id, row.audioText, row.visualText]), [["A", "a", ""], [lower, "", "V"], ["B", "b", ""]]);
  });
});
