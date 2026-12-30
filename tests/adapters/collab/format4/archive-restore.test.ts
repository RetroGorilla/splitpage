import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { TestContext } from "node:test";
import * as Y from "yjs";
import { dom } from "../../../../src/test/_dom.mjs";
import { documentToFormat4, format4ToDocument, upgradeNativeToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import { createFormat4Session } from "../../../../src/adapters/collab/format4/session.ts";
import { diffNativeSnapshots } from "../../../../src/adapters/collab/native/history-diff.ts";
import { declareNativeRoots } from "../../../../src/adapters/collab/native/roots.ts";
import { archivedBeats } from "../../../../src/core/document/archive.ts";
import { cells } from "../native/helpers.ts";
import { anchor, receive, seed, written } from "../native/restore-harness.ts";
import { openLive } from "./fixtures.ts";

after(() => { dom.window.close(); });

type Session = ReturnType<typeof openLive>;
const beat = (id: string) => ({ kind: "editor-beat", id, field: "beatArchived" }) as const;
const archive = (s: Session, id: string) => s.commands.setField(beat(id), true);
const restore = (s: Session, id: string) => s.commands.clearField(beat(id));
const stored = (s: Session, id: string) => s.ydoc.getMap("fields").get("b:" + id + "/archived");
const read = (s: Session) => {
  const document = s.document();
  return { rows: document.rows, archived: archivedBeats(document), sections: document.sections };
};
const shown = (s: Session) => [s.document().rows.map(row => row.id).join(""), archivedBeats(s.document()).map(row => row.id).join("")];

const plain = upgradeNativeToFormat4(seed());
const holding = upgradeNativeToFormat4(seed({
  rows: [{ id: "B", audioText: "bravo" }, { id: "C", audioText: "charlie" }],
  archivedBeats: [{ id: "A", audioText: "alpha", archivePosition: { before: "B" } }]
}));

function opened(t: TestContext, state: Uint8Array, client = 2000): Session {
  const session = openLive(state, client);
  t.after(session.close);
  return session;
}

test("undoing everything puts a beat that was archived from the start back in the archive", t => {
  const s = opened(t, holding), before = read(s);
  written(restore(s, "A"));
  written(archive(s, "A"));
  written(s.commands.undo());
  written(archive(s, "B"));
  for (const expected of [["BCA", ""], ["BC", "A"]]) {
    const step = written(s.commands.undo());
    assert.equal(step.spent, undefined);
    assert.deepEqual(shown(s), expected);
  }
  assert.deepEqual(read(s), before);
  assert.deepEqual(s.commands.undo(), { kind: "unchanged" });
});

test("no Undo press is used up after archive, restore, archive, Undo and another archive", t => {
  const s = opened(t, plain), before = read(s);
  written(archive(s, "A"));
  written(restore(s, "A"));
  written(archive(s, "A"));
  written(s.commands.undo());
  written(archive(s, "B"));
  for (const expected of [["ABC", ""], ["BC", "A"], ["ABC", ""]]) {
    const step = written(s.commands.undo());
    assert.equal(step.spent, undefined);
    assert.deepEqual(shown(s), expected);
  }
  assert.deepEqual(read(s), before);
  for (const expected of [["BC", "A"], ["ABC", ""], ["AC", "B"]]) {
    written(s.commands.redo());
    assert.deepEqual(shown(s), expected);
  }
});

const acts: readonly ((s: Session) => { kind: string })[] = [
  s => archive(s, "A"), s => archive(s, "B"), s => restore(s, "A"), s => restore(s, "B"),
  s => s.commands.removeRows(["A"]), s => s.commands.removeRows(["B"]),
  s => s.document().rows.some(row => row.id === "C") ? s.commands.splitRow(anchor(s, 0, 0, "C")) : { kind: "unchanged" },
  s => s.commands.undo(), s => s.commands.redo()
];

for (const [name, state] of [["nothing", plain], ["one beat", holding]] as const) {
  test(`random histories undo back to the start with ${name} archived at first`, () => {
    let value = 12345, archived = 0, restored = 0;
    const next = (n: number) => { value = Math.imul(value, 1103515245) + 12345 | 0; return (value >>> 12) % n; };
    for (let run = 0; run < 500; run++) {
      const s = openLive(state, 2000), before = read(s), steps: number[] = [];
      try {
        for (let left = 4 + next(10); left > 0; left--) {
          const at = next(acts.length);
          steps.push(at);
          const { kind } = (acts[at] as typeof acts[number])(s);
          if (kind === "written" && at < 2) archived++;
          if (kind === "written" && (at === 2 || at === 3)) restored++;
        }
        for (let presses = 0; ; presses++) {
          assert.ok(presses < 40);
          const step = s.commands.undo();
          assert.equal("spent" in step && step.spent, false, steps.join());
          if (step.kind === "unchanged") break;
          written(step);
        }
        assert.deepEqual(read(s), before, steps.join());
      } finally { s.close(); }
    }
    assert.ok(archived > 100 && restored > 100, `${archived} ${restored}`);
  });
}

test("only a restore writes the key, and a restored beat reads as one that was never archived", t => {
  const s = opened(t, plain), untouched = s.encodeState(), before = s.document(), start = Y.snapshot(s.ydoc);
  assert.deepEqual(untouched, plain);
  assert.deepEqual(restore(s, "A"), { kind: "unchanged" });
  assert.deepEqual(s.commands.setField(beat("A"), false), { kind: "unchanged" });
  assert.deepEqual(s.encodeState(), untouched);
  assert.equal(stored(s, "A"), undefined);
  written(archive(s, "A"));
  written(restore(s, "A"));
  assert.equal(stored(s, "A"), false);
  const kept = s.encodeState();
  assert.deepEqual(restore(s, "A"), { kind: "unchanged" });
  assert.deepEqual(s.encodeState(), kept);
  assert.deepEqual(s.document(), before);

  const copy = opened(t, kept, 2001);
  assert.deepEqual(copy.document(), before);
  assert.deepEqual(copy.encodeState(), kept);

  const versions = [start, Y.snapshot(s.ydoc)].map(marker => {
    const doc = new Y.Doc({ gc: false });
    declareNativeRoots(doc);
    return Y.createDocFromSnapshot(s.ydoc, marker, doc);
  }) as [Y.Doc, Y.Doc];
  const same = diffNativeSnapshots(versions[0], versions[0], { source: s.ydoc, before: start, after: start }).diff;
  assert.deepEqual(diffNativeSnapshots(...versions, { source: s.ydoc, before: start, after: Y.snapshot(s.ydoc) }).diff, same);
  versions.forEach(doc => { doc.destroy(); });

  const engine = createFormat4Session(kept, 2002), again = createFormat4Session(documentToFormat4(s.document(), cells), 2003);
  try {
    assert.deepEqual(format4ToDocument(engine).rows.map(row => row.id), ["A", "B", "C"]);
    assert.equal(format4ToDocument(engine).archivedBeats, undefined);
    assert.equal(again.roots.fields.has("b:A/archived"), false);
  } finally { engine.doc.destroy(); again.doc.destroy(); }
});

test("the offline review lists nothing for a beat restored while a co-writer edited it", t => {
  const [ann, ben] = [opened(t, plain, 11), opened(t, plain, 22)];
  written(archive(ann, "A"));
  written(restore(ann, "A"));
  written(ben.commands.setField({ kind: "editor-beat", id: "A", field: "status" }, "shot"));
  assert.ok(ann.pendingEdits?.hasPending());
  receive(ann, ben.encodeState());
  receive(ben, ann.encodeState());
  assert.deepEqual(ann.document(), ben.document());
  assert.deepEqual(ann.document().rows.map(row => row.status), ["shot", "todo", "todo"]);
  assert.deepEqual(ann.offlineNotice("returning"), []);
  assert.deepEqual(ann.offlineNotice("restored"), []);
});

test("editing a beat gives it no archive key", t => {
  const s = opened(t, plain);
  written(s.commands.typeText(anchor(s, 5), "!", {}));
  written(s.commands.setField({ kind: "editor-beat", id: "A", field: "status" }, "shot"));
  assert.equal(s.ydoc.getMap("fields").has("b:A/archived"), false);
});

for (const clients of [[11, 22], [22, 11]] as const) for (const order of ["mine first", "theirs first"] as const) {
  test(`copies agree when one restores a beat the other archives again or edits, ${clients.join()} ${order}`, t => {
    const [a, b, c] = [opened(t, holding, clients[0]), opened(t, holding, clients[1]), opened(t, holding, 33)];
    written(restore(a, "A"));
    // why: 0.9.2 restores a beat by deleting the key, and both kinds of restore can meet
    b.ydoc.transact(() => { b.ydoc.getMap("fields").delete("b:A/archived"); }, "other version");
    written(archive(b, "A"));
    written(archive(b, "B"));
    const [mine, theirs] = [a.encodeState(), b.encodeState()];
    receive(a, theirs);
    receive(b, mine);
    for (const update of order === "mine first" ? [mine, theirs] : [theirs, mine]) receive(c, update);
    assert.deepEqual(b.document(), a.document());
    assert.deepEqual(c.document(), a.document());
    assert.deepEqual(archivedBeats(a.document()).map(row => row.id).includes("B"), true);
    written(b.commands.undo());
    receive(a, b.encodeState());
    receive(c, b.encodeState());
    assert.deepEqual(a.document(), b.document());
    assert.deepEqual(c.document(), b.document());
    assert.equal(b.document().rows.some(row => row.id === "B"), true);
  });
}
