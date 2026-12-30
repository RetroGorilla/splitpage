import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { TestContext } from "node:test";
import type * as Y from "yjs";
import { dom } from "../../../../src/test/_dom.mjs";
import { prng } from "../../../../src/test/_paste-gen.mjs";
import { documentToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { cells } from "./helpers.ts";
import { open, receive, seed, written } from "./restore-harness.ts";
import type { RestoreTestSession as Session } from "./restore-harness.ts";

after(() => { dom.window.close(); });

const START = {
  rows: [{ id: "A", audioText: "alpha", lengthSeconds: 10 }, { id: "B", audioText: "beta", paragraphStart: true }],
  sections: [{ id: "s1", name: "Kitchen", firstSceneId: "B" }]
};
const STORAGE: Record<string, () => Uint8Array> = {
  "Format 4": () => documentToFormat4(migrateRows({ schema: 2, title: "Lengths", docId: "cleared-undo", ...START }), cells),
  "older storage": () => seed(START)
};
const IDS = [[2001, 3001], [3001, 2001]] as const;
const RUNS = 40;

const lengthOf = (id: string) => ({ kind: "beat", id, field: "lengthSeconds" }) as const;
const setLength = (s: Session, id: string, value: number | null) => {
  const { kind } = value === null ? s.commands.clearField(lengthOf(id)) : s.commands.setField(lengthOf(id), value);
  s.stopCapturing();
  return kind;
};
const archive = (s: Session, id: string, on: boolean) => {
  const target = { kind: "editor-beat", id, field: "beatArchived" } as const;
  const { kind } = on ? s.commands.setField(target, true) : s.commands.clearField(target);
  s.stopCapturing();
  return kind;
};
const lengths = (s: Session) => s.document().rows.map(row => [row.id, row.lengthSeconds]);
const view = (s: Session) => { const { rows, archivedBeats } = s.document(); return structuredClone({ rows, archivedBeats }); };

function opened(t: TestContext, state: Uint8Array, client = 2001): Session {
  const session = open(state, client);
  t.after(() => { session.close(); });
  return session;
}
function meet(ann: Session, ben: Session, annFirst: boolean): void {
  const [first, second] = annFirst ? [ann, ben] : [ben, ann];
  receive(second, first.encodeState());
  receive(first, second.encodeState());
  assert.deepEqual(ann.document(), ben.document());
}

for (const [storage, state] of Object.entries(STORAGE)) {
  test(`${storage}: a cleared length comes back after another length, its Undo and one more edit`, t => {
    const s = opened(t, state()), before = view(s);
    assert.equal(setLength(s, "A", null), "written");
    assert.equal(setLength(s, "A", 5), "written");
    written(s.commands.undo());
    assert.equal(archive(s, "B", true), "written");
    for (const expected of [undefined, 10]) {
      assert.equal(written(s.commands.undo()).spent, undefined);
      assert.equal(lengths(s)[0]?.[1], expected);
    }
    assert.deepEqual(view(s), before);
    assert.deepEqual(s.commands.undo(), { kind: "unchanged" });
    for (const expected of [undefined, undefined]) {
      written(s.commands.redo());
      assert.equal(lengths(s)[0]?.[1], expected);
    }
    assert.deepEqual(s.commands.redo(), { kind: "unchanged" });
  });

  test(`${storage}: a cleared length reads as one that was never set, and clearing it again changes nothing`, t => {
    const s = opened(t, state());
    assert.equal(setLength(s, "A", null), "written");
    const row = s.document().rows[0];
    assert.ok(row && !Object.hasOwn(row, "lengthSeconds"));
    assert.ok(!Object.hasOwn(s.readRow("A")?.fields ?? {}, "lengthSeconds"));
    assert.equal(s.isStoredScript(), true);
    assert.equal(setLength(s, "A", null), "unchanged");
    assert.equal(setLength(s, "B", null), "unchanged");
    const copy = opened(t, s.encodeState(), 9001);
    assert.deepEqual(copy.document(), s.document());
    assert.equal(copy.isStoredScript(), true);
  });

  test(`${storage}: a removed scene heading comes back after it was put back, removed and undone`, t => {
    const s = opened(t, state()), names = () => ((s.document().sections ?? []) as { name: string }[]).map(({ name }) => name);
    written(s.commands.removeHeading("s1"));
    s.stopCapturing();
    written(s.commands.restoreHeading("s1"));
    s.stopCapturing();
    written(s.commands.removeHeading("s1"));
    s.stopCapturing();
    written(s.commands.undo());
    assert.equal(setLength(s, "A", 7), "written");
    for (const expected of [["Kitchen"], [], ["Kitchen"]]) {
      assert.equal(written(s.commands.undo()).spent, undefined);
      assert.deepEqual(names(), expected);
    }
  });

  test(`${storage}: in random turns of setting, clearing, archiving, Undo and Redo, undoing everything returns to the start`, t => {
    for (let run = 1; run <= RUNS; run++) {
      const rand = prng(run), pick = (count: number) => Math.floor(rand() * count), s = opened(t, state());
      const start = view(s), trail: string[] = [];
      for (let turn = 0; turn < 14; turn++) {
        const act = pick(8), id = pick(2) ? "A" : "B";
        trail.push(act + id);
        if (act < 2) setLength(s, id, null);
        else if (act < 4) setLength(s, id, 1 + turn);
        else if (act === 4) archive(s, id, !!pick(2));
        else if (act < 7) s.commands.undo();
        else s.commands.redo();
      }
      const end = view(s);
      let presses = 0;
      while (s.commands.undo().kind === "written") presses++;
      assert.deepEqual(view(s).rows.map(row => ({ ...row, updatedAt: "", updatedBy: "" })), start.rows.map(row => ({ ...row, updatedAt: "", updatedBy: "" })), run + ": " + trail.join(" "));
      while (presses--) written(s.commands.redo());
      assert.deepEqual(view(s).rows.map(row => row.lengthSeconds), end.rows.map(row => row.lengthSeconds), run + ": redo " + trail.join(" "));
      s.close();
    }
  });

  test(`${storage}: with two people setting and clearing lengths, the copies agree and one person alone in a beat gets it back`, t => {
    for (let run = 1; run <= RUNS; run++) {
      const rand = prng(run), pick = (count: number) => Math.floor(rand() * count), [annId, benId] = IDS[run % 2] ?? IDS[0];
      const base = state(), ann = opened(t, base, annId), ben = opened(t, base, benId);
      for (let turn = 0; turn < 16; turn++) {
        const [who, id] = pick(2) ? [ann, "A"] as const : [ben, "B"] as const, act = pick(6);
        if (act < 2) setLength(who, id, null);
        else if (act < 4) setLength(who, id, 1 + turn);
        else if (act === 4) who.commands.undo();
        else who.commands.redo();
        if (pick(3)) meet(ann, ben, !!pick(2));
      }
      meet(ann, ben, true);
      for (const who of [ann, ben]) while (who.commands.undo().kind === "written");
      meet(ann, ben, false);
      assert.deepEqual(lengths(ben), [["A", 10], ["B", undefined]], "run " + run);
      ann.close();
      ben.close();
    }
  });
}

test("the stored form of no length is the one 0.9.2 reads as no length", t => {
  const now = opened(t, STORAGE["Format 4"]?.() ?? new Uint8Array()), older = opened(t, STORAGE["older storage"]?.() ?? new Uint8Array());
  setLength(now, "A", null);
  setLength(older, "A", null);
  const fields = now.ydoc.getMap("fields"), beat = older.ydoc.getMap("beats").get("A") as Y.Map<unknown>;
  assert.deepEqual([fields.has("b:A/duration"), fields.get("b:A/duration")], [true, undefined]);
  assert.equal(beat.get("lengthSeconds"), "null");
});
