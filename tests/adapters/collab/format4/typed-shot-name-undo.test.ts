import assert from "node:assert/strict";
import { after, test } from "node:test";
import * as Y from "yjs";
import { dom } from "../../../../src/test/_dom.mjs";
import { upgradeNativeToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import type { openFormat4LiveSession } from "../../../../src/adapters/collab/format4/live-session.ts";
import { nativeFieldKey } from "../../../../src/adapters/collab/native/values.ts";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { anchor, seed, written } from "../native/restore-harness.ts";
import { openLive } from "./fixtures.ts";

after(() => { dom.window.close(); });

type Session = ReturnType<typeof openFormat4LiveSession>;
type Document = ReturnType<Session["document"]>;

const CLIENTS = [[2000, 3000], [3000, 2000]] as const;
const DETAILS = { status: "shot", notes: "Keep it low", location: "Dock", reshoot: true };
const LISTED = { id: "list1", name: "Gulls", origin: "list", status: "shot", notes: "From the list" };
const words = (session: Session, beat = "A") => (session.readRow(beat)?.visual ?? []).map(run => run.atom ? "\ufffc" : run.text).join("");
const lines = (session: Session) => session.document().rows.flatMap(({ id }) => {
  const key = session.readRow(id)?.visual.find(run => run.atom === "broll");
  return key?.atom === "broll" ? [{ beat: id, id: key.id, name: words(session, id).slice(2).trim() }] : [];
});
const typed = (document: Document) => document.brollShots.filter(shot => shot.id !== LISTED.id);
const details = (document: Document) => typed(document).map(({ id, status, notes, location, reshoot }) => ({ id, status, notes, location, reshoot }));

function deliver(from: Session, to: Session): void {
  Y.applyUpdate(to.ydoc, Y.encodeStateAsUpdate(from.ydoc, Y.encodeStateVector(to.ydoc)), "peer");
}

function settle(left: Session, right: Session, rightFirst = false): void {
  if (rightFirst) { deliver(left, right); deliver(right, left); } else { deliver(right, left); deliver(left, right); }
  assert.deepEqual(right.document(), left.document(), "copies agree");
  const late = openLive(left.encodeState(), 77);
  try { assert.deepEqual(late.document(), left.document(), "a later join agrees"); } finally { late.close(); }
}

function reload(session: Session): Document {
  return migrateRows(JSON.parse(JSON.stringify(session.document()))) as Document;
}

function pair(run: (left: Session, right: Session, settled: () => void) => void, shots: readonly object[] = [LISTED]): void {
  const state = upgradeNativeToFormat4(seed({
    rows: [{ id: "A", audioText: "one", visualText: "" }, { id: "B", audioText: "two", visualText: "" }], brollShots: shots
  }));
  for (const [one, two] of CLIENTS) for (const rightFirst of [false, true]) {
    const left = openLive(state, one), right = openLive(state, two);
    try { run(left, right, () => { settle(left, right, rightFirst); }); } finally { left.close(); right.close(); }
  }
}

const type = (session: Session, text: string, at = 0, beat = "A") => written(session.commands.typeText(anchor(session, at, at, beat, "visual"), text, {}));
const setShot = (session: Session, id: string, fields: Record<string, unknown>) =>
  written(session.commands.changeRegistry({ kind: "set", collection: "shots", ids: [id], fields }));
const rename = (session: Session, id: string, previous: string, name: string) =>
  session.commands.changeRegistry({ kind: "renameScriptShot", id, rowId: "A", previous, name });

function typedShot(left: Session, settled: () => void): string {
  type(left, "B-roll: harbour");
  written(left.commands.closeBroll("A"));
  const id = typed(left.document())[0]?.id;
  assert.ok(id);
  setShot(left, id, DETAILS);
  settled();
  return id;
}

function loseName(left: Session, right: Session, settled: () => void, first: "left" | "right"): string {
  const id = typedShot(left, settled);
  written(rename(left, id, "harbour", "pier"));
  written(rename(right, id, "harbour", "lighthouse"));
  settled();
  for (const session of first === "left" ? [left, right] : [right, left]) {
    written(session.commands.undo());
    settled();
  }
  assert.equal(left.brollClaimState(id), "unnamed", "both Undos leave the stored shot no name");
  return id;
}

for (const first of ["left", "right"] as const) {
  test(`a typed shot two people renamed at once stays in the list and the file when ${first} presses Undo first`, () => {
    pair((left, right, settled) => {
      const id = loseName(left, right, settled, first), kept = [{ id, ...DETAILS }];
      const shown = () => {
        const [line] = lines(left), document = left.document();
        assert.ok(line?.name);
        assert.deepEqual([typed(document).map(shot => shot.name), details(document)], [[line.name], kept]);
        assert.deepEqual([typed(reload(left)).map(shot => shot.name), details(reload(left))], [[line.name], kept]);
        assert.deepEqual(document.brollShots.find(shot => shot.id === LISTED.id)?.notes, LISTED.notes);
      };
      shown();
      type(right, "s", words(right).length);
      settled();
      shown();
      written(right.commands.undo());
      settled();
      shown();
      written(right.commands.redo());
      settled();
      shown();
      setShot(right, id, { notes: "Noon" });
      settled();
      assert.equal(typed(left.document())[0]?.notes, "Noon");
      written(left.commands.closeBroll("A"));
      settled();
      assert.equal(right.brollClaimState(id), "named");
      assert.equal(typed(right.document()).length, 1);
    });
  });
}

test("a shot left without a stored name stays in the list when its line is deleted or its beat is archived", () => {
  const removals: Record<string, (session: Session) => void> = {
    delete: session => { written(session.commands.deleteText(anchor(session, 0, words(session).length, "A", "visual"))); },
    archive: session => { written(session.commands.setField({ kind: "editor-beat", id: "A", field: "beatArchived" }, true)); }
  };
  for (const remove of Object.values(removals)) pair((left, right, settled) => {
    const id = loseName(left, right, settled, "left"), name = lines(left)[0]?.name;
    remove(right);
    settled();
    assert.deepEqual(lines(left), []);
    assert.deepEqual([typed(left.document()).map(shot => shot.name), details(left.document())], [[name], [{ id, ...DETAILS }]]);
    written(right.commands.undo());
    settled();
    assert.deepEqual([lines(left), details(left.document())], [[{ beat: "A", id, name }], [{ id, ...DETAILS }]]);
    written(right.commands.redo());
    settled();
    assert.deepEqual([typed(left.document()).map(shot => shot.name), details(reload(left))], [[name], [{ id, ...DETAILS }]]);
  });
});

test("a label closed with no name after it adds no blank shot", () => {
  pair((left, _right, settled) => {
    type(left, "B-roll: ");
    written(left.commands.closeBroll("A"));
    settled();
    assert.equal(lines(left).length, 1);
    assert.deepEqual([typed(left.document()), typed(reload(left))], [[], []]);
  });
});

test("a line two people closed at once shows one shot with both people's details after its names are lost", () => {
  pair((left, right, settled) => {
    type(left, "B-roll: harbour");
    settled();
    for (const session of [left, right]) written(session.commands.closeBroll("A"));
    setShot(left, String(typed(left.document())[0]?.id), { notes: "Dawn" });
    setShot(right, String(typed(right.document())[0]?.id), { location: "Pier" });
    settled();
    const shot = typed(left.document())[0];
    assert.ok(shot);
    written(rename(left, shot.id, "harbour", "pier"));
    written(rename(right, shot.id, "harbour", "lighthouse"));
    settled();
    for (const session of [left, right]) { written(session.commands.undo()); settled(); }
    assert.equal(left.brollClaimState(shot.id), "unnamed");
    assert.deepEqual(typed(left.document()).map(({ id, name, notes, location }) => [id, name, notes, location]),
      [[shot.id, lines(left)[0]?.name, "Dawn", "Pier"]]);
    setShot(right, shot.id, { notes: "Noon" });
    settled();
    assert.deepEqual(typed(reload(left)).map(({ notes, location }) => [notes, location]), [["Noon", "Pier"]]);
  });
});

test("a line undone while a co-writer changes its words keeps their note in a file, and closing it again joins line and shot", () => {
  pair((left, right, settled) => {
    type(left, "B-roll: harbour");
    left.stopCapturing();
    written(left.commands.closeBroll("A"));
    settled();
    const id = String(typed(left.document())[0]?.id);
    setShot(right, id, { notes: "Dawn" });
    settled();
    written(left.commands.undo());
    type(right, "s", words(right).length);
    settled();
    const shown = (document: Document) => typed(document).map(({ name, notes }) => [name, notes]);
    assert.deepEqual([lines(left), words(left)], [[], "B-roll: harbours"]);
    assert.deepEqual(shown(left.document()), [["harbour", "Dawn"]]);
    const file = reload(left);
    assert.deepEqual(shown(file), [["harbour", "Dawn"], ["harbours", ""]]);
    assert.equal(typed(file)[0]?.id, id);
    assert.equal(file.rows[0]?.visualText?.replace(/<[^>]*>/g, "").trim(), "B-roll: harbours");
    written(right.commands.closeBroll("A"));
    settled();
    for (const document of [left.document(), reload(left)]) {
      assert.deepEqual(shown(document), [["harbours", "Dawn"]]);
      assert.equal(typed(document)[0]?.id, lines(left)[0]?.id);
    }
  });
});

test("a shot without a stored name keeps its details when another shot's name holds a broken character", () => {
  const key = '<span class="broll-key" data-broll-id="bs1" contenteditable="false">B-roll:</span> ';
  const state = upgradeNativeToFormat4(seed({
    rows: [{ id: "A", audioText: "one", visualText: key + "harbour" }],
    brollShots: [{ id: "bs1", name: "harbour", origin: "script", ...DETAILS }, LISTED]
  }));
  const session = openLive(state, 2000);
  try {
    const shots = session.ydoc.getMap<Y.Map<unknown>>("shots"), name = nativeFieldKey("name");
    session.ydoc.transact(() => {
      shots.get("bs1")?.delete(name);
      shots.get(LISTED.id)?.set(name, JSON.stringify("Gulls " + String.fromCharCode(0xd83d)));
    }, "peer");
    assert.deepEqual(details(session.document()), [{ id: "bs1", ...DETAILS }]);
    assert.deepEqual(typed(session.document()).map(shot => shot.name), ["harbour"]);
  } finally { session.close(); }
});

function random(seedValue: number): (below: number) => number {
  let state = seedValue + 1;
  return below => {
    state = Math.imul(state ^ state >>> 15, 0x2c1b3c6d) + 0x9e3779b9 | 0;
    return ((state ^ state >>> 13) >>> 0) % below;
  };
}

test("random renames, typing, closing, Undo and Redo with delayed syncing always leave each named line its one shot", () => {
  const state = upgradeNativeToFormat4(seed({
    rows: [{ id: "A", audioText: "one", visualText: "" }, { id: "B", audioText: "two", visualText: "" }], brollShots: [LISTED]
  }));
  let lost = 0;
  for (let run = 0; run < 250; run++) {
    const next = random(run), [one, two] = CLIENTS[run % 2] as readonly [number, number];
    const sessions = [openLive(state, one), openLive(state, two)] as const, [left, right] = sessions;
    try {
      const id = typedShot(left, () => { settle(left, right); });
      if (next(2)) {
        for (const session of sessions) written(rename(session, id, "harbour", ["pier", "quay"][next(2)] + String(next(9))));
        settle(left, right);
      }
      for (let step = 0; step < 10; step++) {
        const session = sessions[next(2)] as Session, line = lines(session).find(line => line.beat === "A"), end = words(session).length;
        const act = next(12);
        if (act < 3 && line?.name) {
          const shown = session.document().brollShots.find(shot => shot.id === line.id);
          if (shown) rename(session, line.id, String(shown.name), ["pier", "quay", "boat"][next(3)] + String(step));
        } else if (act === 3 && line) type(session, "x", end);
        else if (act === 4) session.commands.closeBroll("A");
        else if (act < 9) session.commands.undo();
        else if (act === 9) session.commands.redo();
        else if (line && session.document().brollShots.some(shot => shot.id === line.id)) setShot(session, line.id, { notes: "note " + step });
        if (!next(3)) deliver(...(next(2) ? [left, right] : [right, left]) as [Session, Session]);
      }
      settle(left, right, !!(run & 2));
      const [kept] = typed(left.document()), plain = lines(left).length ? "" : words(left).trim();
      // why: a shot Undo kept for a co-writer's details has the line's words from then, and a file finds it by its name
      const parted = !!kept && plain.startsWith("B-roll:") && plain.slice("B-roll:".length).trim() !== kept.name;
      for (const document of [left.document(), reload(left)]) {
        const about = `run ${run}: ${JSON.stringify(document.brollShots)}`;
        assert.ok(document.brollShots.every(shot => shot.name), about);
        assert.deepEqual(document.brollShots.find(shot => shot.id === LISTED.id)?.notes, LISTED.notes, about);
        for (const line of lines(left)) if (line.name) assert.deepEqual(typed(document).map(shot => shot.id), [line.id], about);
        const beside = parted ? typed(document).filter(shot => shot.id !== kept.id) : [];
        assert.ok(typed(document).length - beside.length <= 1, about);
        assert.ok(beside.every(shot => shot.name === plain.slice("B-roll:".length).trim()) && beside.length <= (document === left.document() ? 0 : 1), about);
      }
      // why: loading a file gives a shot to a line whose label Undo made plain text again
      if (kept) assert.deepEqual(details(reload(left)).filter(shot => !parted || shot.id === kept.id), details(left.document()), `run ${run}`);
      if (left.brollClaimState(id) === "unnamed" && lines(left).some(line => line.name)) {
        lost++;
        const note = left.ydoc.getMap<Y.Map<unknown>>("shots").get(id)?.get(nativeFieldKey("notes"));
        if (typeof note === "string") assert.equal(typed(left.document())[0]?.notes, JSON.parse(note), `run ${run}`);
      }
    } finally { left.close(); right.close(); }
  }
  assert.ok(lost > 10, `${lost} histories lose the stored name`);
});
