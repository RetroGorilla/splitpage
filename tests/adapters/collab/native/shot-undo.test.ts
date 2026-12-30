import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { TestContext } from "node:test";
import * as Y from "yjs";
import { dom } from "../../../../src/test/_dom.mjs";
import { prng } from "../../../../src/test/_paste-gen.mjs";
import { documentToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import { nativeBrollShotId } from "../../../../src/adapters/collab/native/broll-claims.ts";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { cells } from "./helpers.ts";
import { anchor, open, receive, seed, written } from "./restore-harness.ts";
import type { RestoreTestSession as Session } from "./restore-harness.ts";

after(() => { dom.window.close(); });

const FIELDS = {
  rows: [{ id: "A", audioText: "alpha" }, { id: "B", audioText: "beta" }],
  people: [{ id: "p1", name: "Jo" }, { id: "p2", name: "Al" }], productionTags: [{ id: "t_lamp", cat: "prop", name: "Lamp" }], brollShots: []
};
const STORAGE: Record<string, () => Uint8Array> = {
  "Format 4": () => documentToFormat4(migrateRows({ schema: 2, title: "Shots", docId: "shot-undo", ...FIELDS }), cells),
  "older storage": () => seed(FIELDS)
};
const IDS = [[2001, 3001], [3001, 2001]] as const;
const RUNS = 40;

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
const label = (session: Session) => session.readRow("A")?.visual.flatMap(run => run.atom === "broll" ? [run.id] : [])[0];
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

test("a line's next shot id sorts before the kept ones of that line, whatever other ids share its source", () => {
  const claim = { source: "7-c", state: "named" } as const;
  assert.equal(nativeBrollShotId("7-c", "k-0", new Map([["bs-1", claim]])), "bs-visual-7-c-k-0");
  const next = nativeBrollShotId("7-c", "k-0", new Map([["bs-1", claim], ["bs-visual-7-c-a-0", claim], ["bs-visual-7-c--a-0", claim]]));
  assert.ok(next < "bs-visual-7-c--a-0" && next.endsWith("-k-0"), next);
});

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

  test(`${storage}: two people close the same line offline and one adds details: undoing either close leaves them on the shot the label names`, t => {
    for (const [annId, benId] of IDS) for (const undoer of ["ann", "ben"] as const) {
      const both = people(t, state(), annId, benId), { ann, ben } = both;
      type(ben);
      meet(ann, ben);
      written(ben.commands.closeBroll("A"));
      written(ann.commands.closeBroll("A"));
      meet(ann, ben);
      set(both[undoer === "ann" ? "ben" : "ann"], { notes: "Dawn" });
      meet(ann, ben);
      written(both[undoer].commands.undo());
      meet(ann, ben);
      assert.deepEqual([label(ben), only(ben).notes], [only(ben).id, "Dawn"]);
    }
  });

  test(`${storage}: closing an undone line again, more than once, links the label to the shown shot with the details`, t => {
    for (const [annId, benId] of IDS) {
      const { ann, ben } = people(t, state(), annId, benId);
      addLine(ben);
      meet(ann, ben);
      set(ann, { notes: "Dawn" });
      meet(ann, ben);
      let last = ben;
      for (const closer of [ben, ann, ben]) {
        written(last.commands.undo());
        meet(ann, ben);
        assert.deepEqual([label(ben), only(ben).notes], [undefined, "Dawn"]);
        written(closer.commands.closeBroll("A"));
        closer.stopCapturing();
        meet(ann, ben);
        assert.deepEqual([label(ben), only(ben).notes], [only(ben).id, "Dawn"]);
        last = closer;
      }
      written(ann.commands.typeText(anchor(ann, " drone".length + 1, undefined, "A", "visual"), "s", {}));
      set(ann, { status: "shot" });
      meet(ann, ben);
      assert.deepEqual([label(ben), only(ben).status, only(ben).notes], [only(ben).id, "shot", "Dawn"]);
    }
  });

  const loseNames = (ann: Session, ben: Session) => {
    const { id } = only(ben);
    for (const [session, name] of [[ann, "pier"], [ben, "quay"]] as const) {
      written(session.commands.changeRegistry({ kind: "renameScriptShot", id, rowId: "A", previous: "drone", name }));
      session.stopCapturing();
    }
    meet(ann, ben);
    for (const session of [ann, ben]) { written(session.commands.undo()); meet(ann, ben); }
    assert.equal(ben.brollClaimState(id), "unnamed");
    return id;
  };

  test(`${storage}: undoing a line whose shot lost its stored name writes the line's words only on a shot that stays`, t => {
    for (const [annId, benId] of IDS) for (const noted of [true, false]) {
      const { ann, ben } = people(t, state(), annId, benId);
      addLine(ben);
      ben.stopCapturing();
      meet(ann, ben);
      const id = loseNames(ann, ben), name = words(ben).slice("[B-roll:] ".length);
      if (noted) set(ann, { notes: "Dawn" });
      meet(ann, ben);
      written(ben.commands.undo());
      meet(ann, ben);
      assert.equal(ben.brollClaimState(id), noted ? "named" : undefined);
      assert.deepEqual(shots(ben).map(shot => [shot.id, shot.name, shot.notes]), noted ? [[id, name, "Dawn"]] : []);
    }
  });

  test(`${storage}: when both closes of a line lost their stored names, undoing one leaves the other's shot to carry on`, t => {
    for (const [annId, benId] of IDS) for (const undoer of ["ann", "ben"] as const) {
      const both = people(t, state(), annId, benId), { ann, ben } = both, session = both[undoer];
      type(ben);
      meet(ann, ben);
      const mine: Record<string, string> = {};
      for (const who of ["ann", "ben"] as const) {
        written(both[who].commands.closeBroll("A"));
        both[who].stopCapturing();
        mine[who] = only(both[who]).id;
      }
      meet(ann, ben);
      loseNames(ann, ben);
      set(both[undoer === "ann" ? "ben" : "ann"], { notes: "Dawn" });
      meet(ann, ben);
      written(session.commands.undo());
      meet(ann, ben);
      const other = mine[undoer === "ann" ? "ben" : "ann"];
      assert.deepEqual([...session.ydoc.getMap("shots").keys()], [other]);
      assert.deepEqual([label(ben), only(ben).id, only(ben).notes], [other, other, "Dawn"]);
    }
  });

  test(`${storage}: details stay when the co-writer closed the same line before it had a name`, t => {
    for (const [annId, benId] of IDS) for (const annFirst of [true, false]) {
      const { ann, ben } = people(t, state(), annId, benId);
      type(ben, "B-roll: ");
      meet(ann, ben, annFirst);
      written(ann.commands.closeBroll("A"));
      type(ben, "drone", "B-roll: ".length);
      written(ben.commands.closeBroll("A"));
      ben.stopCapturing();
      meet(ann, ben, annFirst);
      set(ann, { status: "shot", notes: "Dawn" });
      meet(ann, ben, annFirst);
      written(ben.commands.undo());
      meet(ann, ben, annFirst);
      assert.deepEqual([only(ben).name, only(ben).status, only(ben).notes], ["drone", "shot", "Dawn"]);
    }
  });

  test(`${storage}: undoing a new person a co-writer has renamed leaves them too`, t => {
    const { ann, ben } = people(t, state());
    written(ben.commands.changeRegistry({ kind: "create", collection: "people", fields: { name: "Cy" } }));
    meet(ann, ben);
    const id = ann.document().people.find(person => person.name === "Cy")?.id;
    assert.ok(id);
    written(ann.commands.changeRegistry({ kind: "set", collection: "people", ids: [id], fields: { name: "Cyd" } }));
    meet(ann, ben);
    assert.deepEqual(ben.commands.undo(), { kind: "unchanged", spent: true });
    meet(ann, ben);
    assert.deepEqual(ben.document().people.map(person => person.name), ["Jo", "Al", "Cyd"]);
  });

  test(`${storage}: a co-writer's detail the undoer changed and brought back with Undo still keeps the shot`, t => {
    const cases: readonly (readonly [Record<string, unknown>, Record<string, unknown>])[] = [
      [{ notes: "Dawn" }, { notes: "Dusk" }], [{ status: "shot" }, { status: "unshot" }], [{ owner: "p1" }, { owner: "p2" }],
      [{ status: "shot", notes: "Dawn" }, { status: "unshot", notes: "Dusk" }]
    ];
    for (const [annId, benId] of IDS) for (const annFirst of [true, false]) for (const [theirs, mine] of cases) for (const retyped of [false, true]) {
      const { ann, ben } = people(t, state(), annId, benId);
      addLine(ben);
      ben.stopCapturing();
      meet(ann, ben, annFirst);
      set(ann, theirs);
      ann.stopCapturing();
      meet(ann, ben, annFirst);
      const kept = only(ben), fields = Object.entries(mine);
      for (const [field, value] of fields) {
        set(ben, { [field]: value });
        ben.stopCapturing();
      }
      meet(ann, ben, annFirst);
      for (let step = 0; step < fields.length; step++) written(ben.commands.undo());
      meet(ann, ben, annFirst);
      if (retyped) {
        set(ann, mine);
        meet(ann, ben, annFirst);
        written(ann.commands.undo());
        meet(ann, ben, annFirst);
      }
      assert.deepEqual([words(ben), only(ben)], ["[B-roll:] drone", kept]);
      written(ben.commands.undo());
      meet(ann, ben, annFirst);
      assert.deepEqual([words(ben), only(ben)], [LINE, kept], JSON.stringify([theirs, retyped]));
      if (retyped) continue;
      for (let step = 0; step <= fields.length; step++) written(ben.commands.redo());
      meet(ann, ben, annFirst);
      assert.deepEqual([words(ben), only(ben)], ["[B-roll:] drone", { ...kept, ...mine }]);
    }
  });

  test(`${storage}: Undo stops at an added shot that a co-writer's note keeps, and leaves older edits alone`, t => {
    for (const [annId, benId] of IDS) {
      const { ann, ben } = people(t, state(), annId, benId);
      const spoken = () => ben.document().rows[0]?.audioText;
      written(ben.commands.typeText(anchor(ben, 5), " more", {}));
      ben.stopCapturing();
      written(ben.commands.changeRegistry({ kind: "create", collection: "shots", fields: { name: "crane" } }));
      ben.stopCapturing();
      meet(ann, ben);
      set(ann, { notes: "Dawn" });
      meet(ann, ben);
      const before = ben.document();
      assert.deepEqual(ben.commands.undo(), { kind: "unchanged", spent: true });
      meet(ann, ben);
      assert.deepEqual([ben.document(), spoken()], [before, "alpha more"]);
      written(ben.commands.undo());
      meet(ann, ben);
      assert.deepEqual([spoken(), only(ben).name, only(ben).notes], ["alpha", "crane", "Dawn"]);
    }
  });

  test(`${storage}: a prop a co-writer added keeps the shot only until someone removes it`, t => {
    for (const remover of ["ann", "ben"] as const) {
      const both = people(t, state()), { ann, ben } = both;
      addLine(ben);
      ben.stopCapturing();
      meet(ann, ben);
      written(ann.commands.changeRegistry({ kind: "addProp", id: only(ann).id, prop: "Lamp" }));
      ann.stopCapturing();
      meet(ann, ben);
      written(both[remover].commands.changeRegistry({ kind: "removeProp", id: only(ann).id, prop: "t_lamp" }));
      both[remover].stopCapturing();
      meet(ann, ben);
      if (remover === "ben") {
        written(ben.commands.undo());
        assert.deepEqual(only(ben).props?.map(prop => prop?.name), ["Lamp"]);
        written(ben.commands.redo());
      }
      if (remover === "ann") {
        written(ben.commands.undo());
        meet(ann, ben);
        assert.deepEqual([words(ben), shots(ben)], [LINE, []]);
      } else {
        written(ben.commands.undo());
        written(ben.commands.undo());
        meet(ann, ben);
        assert.deepEqual([words(ben), only(ben).props?.map(prop => prop?.name)], [LINE, ["Lamp"]]);
      }
    }
  });

  test(`${storage}: in random turns of writing and undoing, a co-writer's detail always keeps the shot, and in step nothing else does until they undo`, t => {
    for (let run = 1; run <= RUNS; run++) {
      const rand = prng(run), pick = (count: number) => Math.floor(rand() * count);
      const [annId, benId] = IDS[run % 2] ?? IDS[0];
      const { ann, ben } = people(t, state(), annId, benId);
      addLine(ben);
      ben.stopCapturing();
      meet(ann, ben);
      let exact = !!pick(2);
      const inStep = exact, fields = ["notes", "location"] as const, trail: string[] = [];
      const undoAndCheck = () => {
        const before = only(ben), theirs = fields.some(field => before[field]?.startsWith("Ann"));
        const outcome = ben.commands.undo().kind;
        trail.push("ben undo " + outcome);
        if (words(ben) !== LINE) return true;
        if (theirs || exact || shots(ben).length) assert.deepEqual(shots(ben), theirs || !exact ? [before] : [], run + ": " + trail.join(", "));
        return false;
      };
      let going = true;
      for (let turn = 0; going && turn < 12; turn++) {
        const who = pick(2) ? ann : ben, name = who === ann ? "Ann" : "Ben";
        const field = fields[pick(2)] ?? "notes";
        if (pick(3)) {
          set(who, { [field]: `${name} ${turn}` });
          who.stopCapturing();
          trail.push(`${name} ${field}`);
        } else if (who === ben) going = undoAndCheck();
        else {
          trail.push("ann undo " + ann.commands.undo().kind);
          exact = false;
        }
        if (pick(4) || inStep) { meet(ann, ben, !!pick(2)); trail.push("meet"); }
      }
      for (let press = 0; going; press++) {
        assert.ok(press < 20, run + ": " + trail.join(", "));
        going = undoAndCheck();
      }
      meet(ann, ben);
      ann.close();
      ben.close();
    }
  });
}
