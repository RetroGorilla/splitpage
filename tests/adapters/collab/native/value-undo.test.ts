import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { TestContext } from "node:test";
import * as Y from "yjs";
import { dom } from "../../../../src/test/_dom.mjs";
import { prng } from "../../../../src/test/_paste-gen.mjs";
import { documentToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { nativeFieldKey } from "../../../../src/adapters/collab/native/values.ts";
import { cells } from "./helpers.ts";
import { commentInput, replyInput } from "./record-harness.ts";
import { anchor, open, receive, written } from "./restore-harness.ts";
import type { RestoreTestSession as Session } from "./restore-harness.ts";

after(() => { dom.window.close(); });

const PEOPLE = Array.from({ length: 6 }, (_, at) => ({ id: "p" + at, name: "Person " + at }));
const START = {
  rows: [{ id: "A", audioText: "alpha" }, { id: "B", audioText: "beta" }], people: PEOPLE,
  productionTags: [{ id: "t_lamp", cat: "prop", name: "Lamp", notes: "old", owner: "p0" }, { id: "t_mug", cat: "prop", name: "Mug" }],
  brollShots: [{ id: "bs1", name: "crane", notes: "old", owner: "p0" }, { id: "bs2", name: "pier" }]
};
const STATE = documentToFormat4(migrateRows({ schema: 2, title: "Values", docId: "value-undo", ...START }), cells);
const IDS = [[2001, 3001], [3001, 2001]] as const;
const RUNS = 40;

type Place = readonly [collection: "shots" | "tags", id: string, field: "notes" | "owner"];
const PLACES: readonly Place[] = (["bs1", "bs2", "t_lamp", "t_mug"] as const).flatMap(id =>
  (["notes", "owner"] as const).map((field): Place => [id.startsWith("t_") ? "tags" : "shots", id, field]));

function read(session: Session, [collection, id, field]: Place): unknown {
  const { brollShots, productionTags } = session.document();
  return (collection === "shots" ? brollShots : productionTags).find(record => record?.id === id)?.[field];
}
const readAll = (session: Session) => PLACES.map(place => read(session, place));
const valueOf = ([, , field]: Place, at: number) => field === "owner" ? "p" + (1 + at % 5) : "note " + at;
function set(session: Session, [collection, id, field]: Place, value: unknown): void {
  written(session.commands.changeRegistry({ kind: "set", collection, ids: [id], fields: { [field]: value } }));
  session.stopCapturing();
}

function people(t: TestContext, [annId, benId]: readonly [number, number] = IDS[0]) {
  const ann = open(STATE, annId), ben = open(STATE, benId);
  t.after(() => { ann.close(); ben.close(); });
  return { ann, ben };
}
function meet(ann: Session, ben: Session, annFirst = true): void {
  const [first, second] = annFirst ? [ann, ben] : [ben, ann];
  receive(second, first.encodeState());
  receive(first, second.encodeState());
  assert.deepEqual(ann.document(), ben.document());
  const fresh = open(ann.encodeState(), 9001);
  try { assert.deepEqual(fresh.document(), ann.document()); } finally { fresh.close(); }
}

for (const place of PLACES) {
  test(`Undo keeps a co-writer's ${place[2]} of ${place[1]} written between two of one's own, and Redo works`, t => {
    for (const ids of IDS) for (const annFirst of [true, false]) {
      const { ann, ben } = people(t, ids), [first, theirs, last] = [1, 2, 3].map(at => valueOf(place, at));
      set(ben, place, first);
      meet(ann, ben, annFirst);
      set(ann, place, theirs);
      meet(ann, ben, annFirst);
      set(ben, place, last);
      meet(ann, ben, annFirst);
      for (let round = 0; round < 2; round++) {
        written(ben.commands.undo());
        meet(ann, ben, annFirst);
        assert.equal(read(ben, place), theirs);
        assert.deepEqual(ben.commands.undo(), round ? { kind: "unchanged" } : { kind: "unchanged", spent: true });
        meet(ann, ben, annFirst);
        assert.equal(read(ben, place), theirs, "the second press leaves it");
        written(ben.commands.redo());
        meet(ann, ben, annFirst);
        assert.equal(read(ben, place), last);
      }
    }
  });
}

test("a co-writer's beat status and length stay in the same way", t => {
  for (const ids of IDS) for (const [field, values] of [["status", ["ready", "shot", "todo"]], ["lengthSeconds", [5, 6, 7]]] as const) {
    const { ann, ben } = people(t, ids), stored = () => ben.document().rows[0]?.[field];
    for (const [at, value] of values.entries()) {
      const who = at === 1 ? ann : ben;
      written(who.commands.setField({ kind: "beat", id: "A", field }, value));
      who.stopCapturing();
      meet(ann, ben);
    }
    written(ben.commands.undo());
    ben.commands.undo();
    meet(ann, ben);
    assert.equal(stored(), values[1]);
  }
});

test("a step that holds two values takes back only the one a co-writer has not replaced", t => {
  for (const ids of IDS) {
    const { ann, ben } = people(t, ids), note: Place = ["shots", "bs1", "notes"];
    written(ben.commands.changeRegistry({ kind: "set", collection: "shots", ids: ["bs1"], fields: { notes: "mine", location: "Pier" } }));
    ben.stopCapturing();
    meet(ann, ben);
    set(ann, note, "theirs");
    meet(ann, ben);
    set(ben, note, "mine again");
    written(ben.commands.undo());
    written(ben.commands.undo());
    meet(ann, ben);
    const [shot] = ben.document().brollShots;
    assert.deepEqual([shot?.notes, shot?.location || ""], ["theirs", ""]);
  }
});

for (const [older, begin, add, read] of [
  ["comment holding a co-writer's reply",
    (ben: Session) => written(ben.commands.createComment({ ...commentInput("c1"), quotedText: "a", range: anchor(ben, 0, 1) })).created,
    (ann: Session, id: string) => { written(ann.commands.createReply(id, { ...replyInput("r1", "keep me"), author: "Ann" })); },
    (session: Session) => session.document().comments.map(comment => comment.replies?.map(reply => reply.body))],
  ["beat holding a co-writer's Visual text",
    (ben: Session) => { written(ben.commands.splitRow(anchor(ben, 1))); return ben.document().rows[1]?.id ?? ""; },
    (ann: Session, id: string) => { written(ann.commands.typeText(anchor(ann, 0, 0, id, "visual"), "keep me", {})); },
    (session: Session) => session.document().rows.map(row => session.readRow(row.id)?.visual.map(part => part.text))]
] as const) {
  test(`a press that leaves a co-writer's value ends there, and an older ${older} stays`, t => {
    for (const ids of IDS) {
      const { ann, ben } = people(t, ids), note: Place = ["shots", "bs1", "notes"], id = begin(ben);
      ben.stopCapturing();
      set(ben, note, "mine");
      meet(ann, ben);
      add(ann, id);
      ann.stopCapturing();
      set(ann, note, "theirs");
      meet(ann, ben);
      const held = read(ben);
      assert.match(JSON.stringify(held), /keep me/);
      set(ben, note, "mine again");
      written(ben.commands.undo());
      assert.deepEqual(ben.commands.undo(), { kind: "unchanged", spent: true });
      meet(ann, ben);
      assert.deepEqual([read(ann), ann.document().brollShots[0]?.notes], [held, "theirs"]);
      written(ben.commands.redo());
      meet(ann, ben);
      assert.deepEqual([read(ann), ann.document().brollShots[0]?.notes], [held, "mine again"]);
    }
  });
}

test("a press whose values cannot be read leaves its step alone, and the session goes on", t => {
  const { ann, ben } = people(t), note: Place = ["shots", "bs1", "notes"], words = () => ben.document().rows[0]?.audioText;
  written(ben.commands.typeText(anchor(ben, 5), "s", {}));
  ben.stopCapturing();
  set(ben, note, "mine");
  const stored = ben.ydoc.getMap<Y.Map<unknown>>("shots").get("bs1")?._map.get(nativeFieldKey("notes"));
  assert.ok(stored);
  stored.redone = Y.createID(987_654, 3);
  assert.deepEqual(ben.commands.undo(), { kind: "unchanged", spent: true });
  assert.deepEqual([read(ben, note), words()], ["mine", "alphas"]);
  written(ben.commands.typeText(anchor(ben, 6), "!", {}));
  meet(ann, ben);
  assert.equal(words(), "alphas!");
  written(ben.commands.undo());
  assert.equal(words(), "alphas");
});

test("working alone, undoing everything returns to the start and redoing everything to the end", t => {
  for (let run = 1; run <= RUNS; run++) {
    const rand = prng(run), pick = (count: number) => Math.floor(rand() * count), session = open(STATE, 2001);
    t.after(() => { session.close(); });
    const start = readAll(session);
    for (let turn = 0; turn < 14; turn++) {
      const act = pick(6), place = PLACES[pick(4)] as Place, value = valueOf(place, turn);
      if (act === 0) session.commands.redo();
      else if (act < 3) session.commands.undo();
      else if (read(session, place) !== value) set(session, place, value);
    }
    while (session.commands.redo().kind === "written");
    const end = readAll(session);
    while (session.commands.undo().kind === "written");
    assert.deepEqual(readAll(session), start, "run " + run);
    while (session.commands.redo().kind === "written");
    assert.deepEqual(readAll(session), end, "run " + run);
    session.close();
  }
});

test("in random turns, Undo never replaces a value a co-writer wrote last, and Redo takes the press back", t => {
  for (let run = 1; run <= RUNS; run++) {
    const rand = prng(run), pick = (count: number) => Math.floor(rand() * count);
    const { ann, ben } = people(t, IDS[run % 2]);
    const start = readAll(ben), writer = new Map<unknown, Session>(), trail: string[] = [];
    const places = [PLACES[0], PLACES[1], PLACES[4]] as Place[];
    const press = (who: Session) => {
      const before = readAll(who), outcome = who.commands.undo(), between = readAll(who);
      trail.push((who === ann ? "Ann" : "Ben") + " undo " + outcome.kind);
      for (const [at, value] of before.entries()) {
        const by = writer.get(at + ":" + String(value));
        if (by && by !== who) assert.equal(between[at], value, run + ": " + trail.join(", "));
      }
      if (outcome.kind !== "written") return false;
      written(who.commands.redo());
      assert.deepEqual(readAll(who), before, run + ": redo after " + trail.join(", "));
      written(who.commands.undo());
      assert.deepEqual(readAll(who), between, run + ": undo again after " + trail.join(", "));
      return true;
    };
    for (let turn = 0; turn < 16; turn++) {
      const who = pick(2) ? ann : ben, place = places[pick(3)] as Place, at = PLACES.indexOf(place);
      const value = place[2] === "owner" ? PEOPLE[1 + turn % 5]?.id : "note " + turn;
      if (!pick(3)) press(who);
      else if (read(who, place) !== value) {
        set(who, place, value);
        writer.set(at + ":" + String(value), who);
        trail.push((who === ann ? "Ann " : "Ben ") + place.join("/") + "=" + String(value));
      }
      if (pick(4)) { meet(ann, ben, !!pick(2)); trail.push("meet"); }
    }
    meet(ann, ben);
    while (press(ben));
    meet(ann, ben);
    for (const [at, value] of readAll(ben).entries()) {
      const by = writer.get(at + ":" + String(value));
      assert.ok(by !== undefined || value === start[at] || value === undefined || value === "" || value === null, run + ": " + trail.join(", "));
    }
    ann.close();
    ben.close();
  }
});
