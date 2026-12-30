import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { TestContext } from "node:test";
import * as Y from "yjs";
import { dom } from "../../../../src/test/_dom.mjs";
import { documentToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { cells } from "./helpers.ts";
import { anchor, open, receive, seed, written } from "./restore-harness.ts";
import type { RestoreTestSession as Session } from "./restore-harness.ts";

after(() => { dom.window.close(); });

const FIELDS = {
  rows: [{ id: "A", audioText: "alpha" }, { id: "B", audioText: "beta" }],
  people: [{ id: "p1", name: "Jo" }], productionTags: [{ id: "t_lamp", cat: "prop", name: "Lamp" }], brollShots: []
};
const STORAGE: Record<string, () => Uint8Array> = {
  "Format 4": () => documentToFormat4(migrateRows({ schema: 2, title: "Shots", docId: "shot-undo", ...FIELDS }), cells),
  "older storage": () => seed(FIELDS)
};
const IDS = [[2001, 3001], [3001, 2001]] as const;

function people(t: TestContext, state: Uint8Array, annId = 2001, benId = 3001) {
  const ann = open(state, annId), ben = open(state, benId);
  t.after(() => { ann.close(); ben.close(); });
  return { ann, ben };
}

function send(from: Session, to: Session) {
  let sent = 0;
  // why: Yjs itself deletes a format mark left without letters, and that deletion is an update with no new content
  const stop = to.subscribeLocalUpdates(update => { sent += Y.decodeUpdate(update).structs.length; });
  receive(to, from.encodeState());
  to.document();
  stop();
  assert.equal(sent, 0, "taking in a co-writer's change writes nothing back");
}
function meet(ann: Session, ben: Session, annFirst = true) {
  const [first, second] = annFirst ? [ann, ben] : [ben, ann];
  send(first, second);
  send(second, first);
  send(first, second);
  assert.deepEqual(ann.document(), ben.document());
  const fresh = open(ann.encodeState(), 9001);
  try { assert.deepEqual(fresh.document(), ann.document()); } finally { fresh.close(); }
}

const LINE = "B-roll: drone";
function type(session: Session, text = LINE, at = 0) {
  written(session.commands.typeText(anchor(session, at, at, "A", "visual"), text, {}));
  session.stopCapturing();
}
function addLine(session: Session, text = LINE) {
  type(session, text);
  written(session.commands.closeBroll("A"));
}
const shots = (session: Session) => session.document().brollShots;
const only = (session: Session) => {
  assert.equal(shots(session).length, 1, JSON.stringify(shots(session)));
  const [shot] = shots(session);
  assert.ok(shot);
  return shot;
};
const words = (session: Session) => (session.readRow("A")?.visual ?? []).map(run => run.atom === "broll" ? "[" + run.text + "]" : run.text).join("").trim();
const set = (session: Session, fields: Record<string, unknown>, ownerName?: string) =>
  written(session.commands.changeRegistry({ kind: "set", collection: "shots", ids: [only(session).id], fields, ...(ownerName && { ownerName }) }));

type Detail = readonly [string, (session: Session) => void, (shot: ReturnType<typeof only>) => unknown, unknown];
const DETAILS: readonly Detail[] = [
  ["Filmed and a note", s => { set(s, { status: "shot" }); set(s, { notes: "Dawn" }); }, shot => [shot.status, shot.notes], ["shot", "Dawn"]],
  ["an owner", s => { set(s, { owner: "p1" }); }, shot => shot.owner, "p1"],
  ["a prop", s => { written(s.commands.changeRegistry({ kind: "addProp", id: only(s).id, prop: "Lamp" })); },
    shot => shot.props?.map(prop => prop?.name), ["Lamp"]],
  ["reshoot and a location", s => { set(s, { reshoot: true, location: "Pier" }); }, shot => [shot.reshoot, shot.location], [true, "Pier"]]
];

for (const [storage, state] of Object.entries(STORAGE)) {
  for (const [what, change, read, wanted] of DETAILS) {
    test(`${storage}: undoing a B-roll line keeps ${what} a co-writer added, and Redo links the same shot`, t => {
      for (const [annId, benId] of IDS) for (const benFirst of [true, false]) {
        const { ann, ben } = people(t, state(), annId, benId);
        addLine(ben);
        meet(ann, ben);
        const { id } = only(ben);
        change(ann);
        meet(ann, ben, !benFirst);
        written(ben.commands.undo());
        meet(ann, ben, !benFirst);
        assert.equal(words(ben), LINE);
        assert.deepEqual([only(ben).id, only(ben).name, read(only(ben))], [id, "drone", wanted]);
        written(ben.commands.undo());
        meet(ann, ben, !benFirst);
        assert.equal(words(ben), "");
        assert.deepEqual([only(ben).id, only(ben).name, only(ben).origin, read(only(ben))], [id, "drone", "script", wanted]);
        written(ben.commands.redo());
        written(ben.commands.redo());
        meet(ann, ben, !benFirst);
        assert.equal(words(ben), "[B-roll:] drone");
        assert.deepEqual([only(ben).id, read(only(ben))], [id, wanted]);
        written(ben.commands.undo());
        assert.deepEqual(read(only(ben)), wanted, "a second Undo keeps them too");
        written(ann.commands.undo());
        meet(ann, ben, !benFirst);
      }
    });
  }

  test(`${storage}: a line nobody else wrote on goes with its shot, also when a co-writer took their details back`, t => {
    for (const takesBack of [false, true]) {
      const { ann, ben } = people(t, state());
      addLine(ben);
      meet(ann, ben);
      if (takesBack) {
        set(ann, { status: "shot" });
        ann.stopCapturing();
        meet(ann, ben);
        written(ann.commands.undo());
        meet(ann, ben);
        assert.equal(only(ben).status, "unshot");
      }
      set(ben, { notes: "mine" });
      written(ben.commands.undo());
      written(ben.commands.undo());
      meet(ann, ben);
      assert.deepEqual([words(ben), shots(ben)], [LINE, []]);
      written(ben.commands.redo());
      meet(ann, ben);
      assert.deepEqual([words(ben), only(ben).name, only(ben).status], ["[B-roll:] drone", "drone", "unshot"]);
    }
  });

  test(`${storage}: a shot brought back by Redo is kept by the next Undo once a co-writer has marked it`, t => {
    const { ann, ben } = people(t, state());
    addLine(ben);
    written(ben.commands.undo());
    written(ben.commands.redo());
    meet(ann, ben);
    set(ann, { status: "shot" });
    meet(ann, ben);
    written(ben.commands.undo());
    meet(ann, ben);
    assert.deepEqual([words(ben), only(ben).status], [LINE, "shot"]);
  });

  test(`${storage}: Undo of one's own detail still works on a shot a co-writer wrote on, and the co-writer's stays`, t => {
    const { ann, ben } = people(t, state());
    addLine(ben);
    ben.stopCapturing();
    meet(ann, ben);
    set(ben, { status: "shot" });
    ben.stopCapturing();
    set(ann, { notes: "Dawn" });
    meet(ann, ben);
    written(ben.commands.undo());
    assert.deepEqual([only(ben).status, only(ben).notes, words(ben)], ["unshot", "Dawn", "[B-roll:] drone"]);
    written(ben.commands.undo());
    meet(ann, ben);
    assert.deepEqual([only(ben).status, only(ben).notes, words(ben)], ["unshot", "Dawn", LINE]);
  });

  test(`${storage}: the kept shot holds the line's last name and description, and closing the line again shows one shot`, t => {
    const { ann, ben } = people(t, state());
    addLine(ben, LINE + "\nslow pan");
    meet(ann, ben);
    set(ann, { status: "shot" });
    written(ann.commands.typeText(anchor(ann, " drone\nslow pan".length + 1, undefined, "A", "visual"), " left", {}));
    meet(ann, ben);
    written(ben.commands.undo());
    meet(ann, ben);
    assert.deepEqual([only(ben).name, only(ben).desc, only(ben).status], ["drone", "slow pan left", "shot"]);
    ben.stopCapturing();
    written(ben.commands.closeBroll("A"));
    meet(ann, ben);
    assert.deepEqual([only(ben).name, only(ben).desc, only(ben).status], ["drone", "slow pan left", "shot"]);
  });

  test(`${storage}: details still on their way when the line is undone go with it, and the copies agree`, t => {
    for (const benFirst of [true, false]) {
      const { ann, ben } = people(t, state());
      addLine(ben);
      meet(ann, ben);
      set(ann, { status: "shot" });
      written(ben.commands.undo());
      meet(ann, ben, !benFirst);
      assert.deepEqual([words(ben), shots(ben)], [LINE, []]);
    }
  });

  test(`${storage}: two people close the same line offline, a third adds a note, and the first closer undoes: the note stays`, t => {
    for (const [annId, benId] of IDS) {
      const { ann, ben } = people(t, state(), annId, benId);
      type(ben);
      meet(ann, ben);
      written(ben.commands.closeBroll("A"));
      const cy = open(ben.encodeState(), 5001);
      t.after(cy.close);
      written(ann.commands.closeBroll("A"));
      set(cy, { notes: "Dawn" });
      meet(cy, ben);
      meet(ann, ben);
      written(ben.commands.undo());
      meet(ann, ben);
      assert.equal(only(ben).notes, "Dawn");
    }
  });

  test(`${storage}: undoing another record's creation is unchanged`, t => {
    const { ann, ben } = people(t, state());
    written(ben.commands.changeRegistry({ kind: "create", collection: "people", fields: { name: "Cy" } }));
    meet(ann, ben);
    const id = ann.document().people.find(person => person.name === "Cy")?.id;
    assert.ok(id);
    written(ann.commands.changeRegistry({ kind: "set", collection: "people", ids: [id], fields: { name: "Cyd" } }));
    meet(ann, ben);
    written(ben.commands.undo());
    meet(ann, ben);
    assert.deepEqual(ben.document().people.map(person => person.name), ["Jo"]);
  });
}
