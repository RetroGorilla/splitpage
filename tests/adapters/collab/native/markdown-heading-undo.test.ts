import assert from "node:assert/strict";
import { after, test } from "node:test";
import { dom } from "../../../../src/test/_dom.mjs";
import type { ValidatedDocument } from "../../../../src/core/document/validated.ts";
import type { NativeScript } from "../../../../src/adapters/collab/native/script.ts";
import { insertNativeBeatAdjacent } from "../../../../src/adapters/collab/native/insert-commands.ts";
import { finalizeNativeHeading } from "../../../../src/adapters/collab/native/structure-commands.ts";
import { encodeNativeValue } from "../../../../src/adapters/collab/native/values.ts";
import { ScriptNet, convertedScript, edit, joinedScript, shown } from "./helpers.ts";
import { press, split, storedOf, structureScript, undoOf } from "./structure-harness.ts";

after(() => { dom.window.close(); });

interface Layout { readonly source: ValidatedDocument; readonly blanks: number; readonly inserted?: true }

const SCENE = [{ id: "S", name: "One", before: "B" }];
const LAYOUTS: Readonly<Record<string, Layout>> = {
  "the final beat": { source: structureScript({ A: "first", B: "# Scene" }), blanks: 1 },
  "a beat that heads its segment": { source: structureScript({ B: "# Scene" }), blanks: 1 },
  "the first beat of a scene": { source: structureScript({ A: "first", B: "# Scene" }, {}, SCENE), blanks: 2 },
  "an inserted beat heading its segment at the top of a scene": {
    source: structureScript({ A: "first", B: "next" }, {}, SCENE), blanks: 1, inserted: true
  }
};
const LETTERS = ["PQ", "XY", "JK", "WZ"];
type Peer = "none" | "type" | "type and split";

function copies(layout: Layout, clients: readonly number[]): { readonly net: ScriptNet; readonly all: NativeScript[]; readonly beat: string } {
  const seed = convertedScript(layout.source, 1);
  let beat = "B";
  if (layout.inserted) {
    const outcome = insertNativeBeatAdjacent(seed, "B", "above", undefined, false, "# Scene");
    assert.equal(outcome.kind, "written");
    beat = outcome.kind === "written" ? outcome.created : beat;
  } else seed.roots.beats.get(beat)?.set("paragraphStart", encodeNativeValue(true));
  const all = clients.map(client => joinedScript(seed, client));
  seed.close();
  return { net: new ScriptNet(all), all, beat };
}

function narrationOf(script: NativeScript): string {
  return script.reader.rows().map(row => row.narration.map(run => run.atom ? "" : run.text).join("")).join("|");
}

function keeps(script: NativeScript, letters: readonly string[], beats: readonly string[], when: string): void {
  const narration = narrationOf(script);
  for (const letter of letters.join("")) assert.ok(narration.includes(letter), `${when}: ${letter} is gone from ${narration}`);
  for (const beat of beats) assert.ok(script.reader.row(beat), `${when}: the peer's beat ${beat} is gone`);
}

function history(layout: Layout, clients: readonly number[], peer: Peer, seenBeforeUndo: boolean): void {
  const { net, all, beat } = copies(layout, clients), [creator, ...peers] = all;
  assert.ok(creator);
  const undo = undoOf(creator);
  try {
    const before = { stored: storedOf(creator), shown: shown(creator) }, old = new Set(creator.reader.rows().map(row => row.id));
    const outcome = finalizeNativeHeading(creator, beat, 7, true);
    assert.equal(outcome.kind, "written", JSON.stringify(outcome));
    creator.reader.refresh();
    const headed = shown(creator), blanks = creator.reader.rows().map(row => row.id).filter(id => !old.has(id));
    assert.ok(blanks.length === layout.blanks && headed.includes("# Scene"), headed.join("\n"));
    const letters: string[] = [], beats: string[] = [];
    for (const copy of peers) net.deliver(creator, copy);
    if (peer !== "none") peers.forEach((copy, at) => blanks.forEach((blank, index) => {
      const text = LETTERS[(at * blanks.length + index) % LETTERS.length] ?? "PQ";
      assert.equal(edit(copy, { beat: blank, cell: "narration" }, 0, 0, [{ text, marks: {} }]).kind, "written");
      copy.reader.refresh();
      letters.push(text);
      if (peer === "type and split") beats.push(split(copy, blank, 1));
    }));
    if (seenBeforeUndo) for (const copy of peers) net.deliver(copy, creator);
    press(undo, creator);
    net.settle();
    net.agree();
    if (peer === "none") {
      assert.equal(storedOf(creator), before.stored);
      assert.deepEqual(shown(creator), before.shown);
    } else keeps(creator, letters, beats, "after undo");
    press(undo, creator, true);
    net.settle();
    const redone = net.agree();
    assert.ok(redone.includes("# Scene"), redone.join("\n"));
    if (peer === "none") assert.deepEqual(redone, headed);
    else keeps(creator, letters, beats, "after redo");
  } finally {
    undo.destroy();
    for (const copy of all) copy.close();
  }
}

for (const seenBeforeUndo of [true, false]) {
  test(`undoing a Markdown heading keeps the text and the beat a peer wrote in its new blank beat (peer seen ${seenBeforeUndo ? "before" : "after"} the undo)`, () => {
    const { net, all: [a, b] } = copies(LAYOUTS["the final beat"] as Layout, [2, 3]);
    assert.ok(a && b);
    const undo = undoOf(a);
    try {
      const outcome = finalizeNativeHeading(a, "B", 7, true);
      assert.equal(outcome.kind, "written");
      const blank = outcome.kind === "written" ? outcome.beat : "";
      net.deliver(a, b);
      assert.equal(edit(b, { beat: blank, cell: "narration" }, 0, 0, [{ text: "PEER", marks: {} }]).kind, "written");
      b.reader.refresh();
      const peerBeat = split(b, blank, 2);
      if (seenBeforeUndo) net.deliver(b, a);
      press(undo, a);
      net.settle();
      net.agree();
      for (const copy of [a, b]) {
        const text = narrationOf(copy);
        assert.ok(text.includes("PE") && text.includes("ER") && text.includes("# Scene"), text);
        assert.ok(copy.reader.row(peerBeat), `copy ${copy.doc.clientID} lost the peer's beat`);
      }
    } finally {
      undo.destroy();
      a.close();
      b.close();
    }
  });
}

test("generated Markdown heading histories on two and three copies: the creator's undo and redo lose no peer text or beat", () => {
  let count = 0;
  for (const [name, layout] of Object.entries(LAYOUTS)) {
    for (const clients of [[2, 3], [3, 2], [2, 3, 4], [4, 3, 2]]) for (const peer of ["none", "type", "type and split"] as const) {
      for (const seenBeforeUndo of [true, false]) {
        const label = JSON.stringify({ layout: name, clients, peer, seenBeforeUndo });
        try { history(layout, clients, peer, seenBeforeUndo); } catch (error) {
          throw new Error(label + ": " + (error instanceof Error ? error.message : String(error)), { cause: error });
        }
        count++;
      }
    }
  }
  assert.equal(count, 96);
});
