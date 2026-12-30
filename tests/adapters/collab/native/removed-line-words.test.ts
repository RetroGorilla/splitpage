import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { TestContext } from "node:test";
import { dom } from "../../../../src/test/_dom.mjs";
import { openFormat4LiveSession } from "../../../../src/adapters/collab/format4/live-session.ts";
import type { NativeTextTarget } from "../../../../src/adapters/collab/native/text-commands.ts";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { scriptCellOf } from "../../../../src/bootstrap/richtext.ts";
import { brollInCell, brollMarkerLines } from "../../../../src/core/production/broll.ts";
import { cellLength } from "../../../../src/core/text/runs.ts";
import type { NativeWriterEdit } from "../../../../src/adapters/collab/native/writer-edit.ts";
import { open as openStored, receive, seed, written } from "./restore-harness.ts";
import type { RestoreTestSession } from "./restore-harness.ts";

after(() => { dom.window.close(); });

const at = "2026-12-29T00:00:00.000Z", stamp = { by: "Ann", at };
const options = { actor: "Ann", sanitize: (value: unknown) => String(value), noticeJournal: true as const };
const line = (id: string, words: string) => `<span class="broll-key" data-broll-id="${id}" contenteditable="false">B-roll:</span> ${words}`;
const STORED = { id: "bs1", name: "drone", desc: "old words", origin: "script", status: "shot", notes: "Dawn", owner: "p1" };
const OTHER = { id: "bs2", name: "harbour", desc: "calm", origin: "script", status: "unshot", notes: "Dusk", owner: "" };
const source = {
  rows: [
    { id: "A", audioText: "alpha", visualText: `Wide<br>${line("bs1", "drone<br>old words")}` },
    { id: "B", audioText: "beta", visualText: line("bs2", "harbour<br>calm") },
    { id: "C", audioText: "charlie", visualText: "" }
  ],
  people: [{ id: "p1", name: "Jo" }], brollShots: [STORED, OTHER]
};
const LISTED = { ...source, brollShots: [{ ...STORED, origin: "list" }, { ...OTHER, origin: "list" }] };
const KEY = "Wide\n".length, NAME = KEY + " drone".length + 1, END = NAME + "\nold words".length;

type Session = RestoreTestSession;
type Mode = "solo" | "shared" | "shared, older storage";
const MODES: readonly Mode[] = ["solo", "shared", "shared, older storage"];

function start(t: TestContext, mode: Mode, fields: Record<string, unknown> = source): Session {
  const document = migrateRows({ schema: 2, title: "Shots", docId: "d" + "a".repeat(32), ...fields });
  const session = mode === "shared, older storage" ? openStored(seed(fields), 5001) : openFormat4LiveSession({ kind: "document", document,
    conversion: { cells: scriptCellOf, creation: mode, at, by: "Ann" } }, options, mode === "solo" ? () => undefined : undefined);
  t.after(session.close);
  return session;
}

function join(t: TestContext, session: Session, client: number): Session {
  const copy = openStored(session.encodeState(), client);
  t.after(copy.close);
  return copy;
}

function range(session: Session, from: number, to = from, beat = "A", cell: NativeTextTarget["cell"] = "visual") {
  const result = session.commands.anchorText({ beat, cell }, from, to);
  assert.equal(result.kind, "anchored", JSON.stringify(result));
  return result.range;
}

const shot = (session: Session, id = "bs1") => {
  // why: as in the B-roll list, a shot with a line shows the line's words and a leftover one its stored copy
  const found = session.document().brollShots.find(shot => shot.id === id), words = shownWords(session).get(id);
  return found && [...words ?? [found.name, found.desc], found.status, found.notes, found.owner];
};
const visual = (session: Session, beat = "A") => session.readRow(beat)?.visual ?? [];
const holds = (session: Session, id = "bs1") => session.document().rows.some(row => visual(session, row.id).some(run => run.atom === "broll" && run.id === id));
const describe = (session: Session, text = "new words", from = NAME + 1, to = END) =>
  written(session.commands.replaceText(range(session, from, to), [{ text, marks: {} }], stamp));
const NEW_END = NAME + "\nnew words".length;
const NEW = ["drone", "new words", "shot", "Dawn", "p1"];
const edit = (change: Partial<NativeWriterEdit>): NativeWriterEdit => ({
  splices: [], marks: [], removeBeats: [], removeHeadings: [], removeComments: [], create: [], order: [], paragraphs: [], stamped: [], ...change
});

const REMOVALS: Record<string, (session: Session) => void> = {
  "Delete over a selection": s => { written(s.commands.deleteText(range(s, KEY, NEW_END), stamp)); },
  "typing over a selection": s => { written(s.commands.typeText(range(s, KEY, NEW_END), "x", {}, stamp)); },
  "a selection ending inside the description": s => { written(s.commands.deleteText(range(s, KEY - 1, NAME + 4), stamp)); },
  "Delete before the label": s => { written(s.commands.deleteTextInRun(range(s, KEY, KEY + 1), 1, 1, stamp)); },
  "Backspace after the label": s => { written(s.commands.deleteTextInRun(range(s, KEY, KEY + 1), -1, 1, stamp)); },
  "pasting over the cell": s => { written(s.commands.replaceText(range(s, 0, NEW_END), [{ text: "Pasted", marks: {} }], stamp)); },
  "splitting the cell over a selection": s => {
    const shown = s.document().rows[0]?.visualText ?? "";
    written(s.commands.splitVisual("A", shown, KEY, NEW_END, stamp));
  },
  "deleting the beat": s => { written(s.commands.removeRows(["A"])); },
  "deleting two beats": s => { written(s.commands.removeRows(["A", "B"])); },
  "a cut in Write": s => {
    const cut = edit({ splices: [{ id: "A", name: false, visual: true, from: KEY, to: NEW_END, insert: [] }], stamped: ["A"] });
    assert.equal(s.commands.writerEdit(cut, stamp).kind, "written");
  },
  "deleting the beat in Write": s => { assert.equal(s.commands.writerEdit(edit({ removeBeats: ["A"] }), stamp).kind, "written"); }
};

for (const mode of MODES) {
  for (const [name, remove] of Object.entries(REMOVALS)) {
    test(`${mode}: ${name} leaves the shot the line's last description, and Undo and Redo agree`, t => {
      const session = start(t, mode), { commands } = session;
      describe(session);
      const text = session.document().rows;
      remove(session);
      assert.equal(holds(session), false);
      assert.deepEqual(shot(session), NEW);
      assert.deepEqual(shot(openAgain(t, session)), NEW);
      written(commands.undo());
      assert.deepEqual(session.document().rows, text, "one Undo brings the line back");
      assert.deepEqual(shot(session), NEW);
      written(commands.redo());
      assert.equal(holds(session), false);
      assert.deepEqual(shot(session), NEW);
      written(commands.undo());
      written(commands.undo());
      assert.deepEqual(shot(session), ["drone", "old words", "shot", "Dawn", "p1"]);
      assert.equal(commands.undo().kind, "unchanged");
    });
  }

  test(`${mode}: a new name reaches the leftover shot, and an untouched line writes nothing to its shot`, t => {
    const session = start(t, mode);
    written(session.commands.typeText(range(session, NAME), "s", {}, stamp));
    written(session.commands.deleteText(range(session, KEY, END + 1), stamp));
    assert.deepEqual(shot(session), ["drones", "old words", "shot", "Dawn", "p1"]);
    const before = JSON.stringify(session.ydoc.getMap("shots").toJSON()["bs2"]);
    written(session.commands.removeRows(["B"]));
    assert.equal(JSON.stringify(session.ydoc.getMap("shots").toJSON()["bs2"]), before);
  });

  test(`${mode}: a shot made in the list keeps its name when its line loses only the name before it goes`, t => {
    const session = start(t, mode, LISTED), { commands } = session;
    describe(session);
    const record = () => session.document().brollShots.find(shot => shot.id === "bs1");
    const stored = [record()?.name, record()?.desc];
    written(commands.deleteText(range(session, KEY + 1, NAME), stamp));
    written(commands.deleteText(range(session, KEY, NEW_END - " drone".length), stamp));
    assert.equal(holds(session), false);
    assert.deepEqual([record()?.name, record()?.desc], stored);
  });

  test(`${mode}: moving a line, or deleting its shot, writes no words`, t => {
    const session = start(t, mode);
    describe(session);
    const record = () => JSON.stringify(session.ydoc.getMap("shots").toJSON()["bs1"]);
    const before = record();
    written(session.commands.moveBlocks([{ kind: "beat", id: "A" }], null));
    written(session.commands.joinRow("A", "C", " "));
    assert.equal(holds(session), true);
    assert.equal(record(), before);
    written(session.commands.changeRegistry({ kind: "remove", collection: "shots", ids: ["bs1"] }));
    const removed = record();
    const row = session.document().rows.find(row => visual(session, row.id).some(run => run.atom === "broll" && run.id === "bs1"));
    assert.ok(row);
    written(session.commands.removeRows([row.id]));
    assert.equal(record(), removed);
  });

  test(`${mode}: taking back a paste of the line gives the leftover shot its own words again`, t => {
    const session = start(t, mode), { commands } = session;
    describe(session);
    const cut = visual(session).slice();
    written(commands.deleteText(range(session, 0, NEW_END), stamp));
    written(commands.changeRegistry({ kind: "set", collection: "shots", ids: ["bs1"], fields: { desc: "typed in the list" } }));
    written(commands.replaceText(range(session, 0, 0, "C"), cut, stamp));
    assert.equal(shot(session)?.[1], "new words");
    written(commands.undo());
    assert.equal(shot(session)?.[1], "typed in the list");
  });
}

function openAgain(t: TestContext, session: Session): Session {
  return join(t, session, 7001);
}

test("putting a beat in the archive keeps its shot's last words, and taking it out shows the line again", t => {
  for (const mode of ["solo", "shared"] as const) {
    const session = start(t, mode), target = { kind: "editor-beat", id: "A", field: "beatArchived" } as const;
    describe(session);
    written(session.commands.setField(target, true));
    assert.deepEqual(shot(session), NEW);
    written(session.commands.clearField(target));
    assert.deepEqual(shot(session), NEW);
    assert.equal(holds(session), true);
  }
});

const SHARED: readonly Mode[] = ["shared", "shared, older storage"];

function pair(t: TestContext, mode: Mode, clients: readonly [number, number], fields?: Record<string, unknown>) {
  const base = start(t, mode, fields);
  describe(base);
  return [join(t, base, clients[0]), join(t, base, clients[1])] as const;
}

function settle(first: Session, second: Session, firstLast: boolean) {
  const a = first.encodeState(), b = second.encodeState();
  const steps = [() => { receive(first, b); }, () => { receive(second, a); }];
  for (const step of firstLast ? steps.reverse() : steps) step();
  assert.deepEqual(first.document(), second.document(), "both copies are equal");
}

for (const mode of SHARED) for (const clients of [[5101, 5202], [5202, 5101]] as const) for (const order of [false, true]) {
  const name = `${mode}, remover ${clients[0] < clients[1] ? "sorts first" : "sorts last"}, ${order ? "remover" : "co-writer"} hears first`;

  test(`${name}: a removal crosses a co-writer's words, notes, status and owner`, t => {
    const [remover, other] = pair(t, mode, clients);
    written(other.commands.typeText(range(other, NEW_END), " and more", {}, stamp));
    written(other.commands.changeRegistry({ kind: "set", collection: "shots", ids: ["bs1"], fields: { notes: "Noon", status: "unshot", owner: "" } }));
    written(remover.commands.deleteText(range(remover, KEY, NEW_END), stamp));
    settle(remover, other, order);
    assert.equal(holds(remover), false);
    assert.deepEqual(shot(remover), ["drone", "new words", "unshot", "Noon", ""]);
    written(remover.commands.undo());
    settle(remover, other, order);
    assert.equal(holds(other), true);
    assert.deepEqual(shot(other), ["drone", "new words and more", "unshot", "Noon", ""]);
  });

  test(`${name}: a line a co-writer puts back keeps its words`, t => {
    const [remover, other] = pair(t, mode, clients);
    const cut = visual(other).slice();
    written(other.commands.deleteText(range(other, 0, NEW_END), stamp));
    written(other.commands.replaceText(range(other, 0, 0, "C"), cut, stamp));
    written(other.commands.replaceText(range(other, NAME + 1, NEW_END, "C"), [{ text: "moved words", marks: {} }], stamp));
    written(remover.commands.deleteText(range(remover, KEY, NEW_END), stamp));
    settle(remover, other, order);
    assert.equal(holds(remover), true);
    assert.deepEqual(shot(remover), ["drone", "moved words", "shot", "Dawn", "p1"]);
  });

  test(`${name}: a description typed after the removal arrived stays, through Undo and Redo of the removal`, t => {
    const [remover, other] = pair(t, mode, clients);
    written(remover.commands.deleteText(range(remover, KEY, NEW_END), stamp));
    settle(remover, other, order);
    written(other.commands.changeRegistry({ kind: "set", collection: "shots", ids: ["bs1"], fields: { desc: "better" } }));
    settle(remover, other, order);
    written(remover.commands.undo());
    written(remover.commands.redo());
    settle(remover, other, order);
    assert.equal(holds(remover), false);
    assert.equal(shot(remover)?.[1], "better");
  });

  // why: two writes of one stored field made apart cannot both stay; the stored format has one value for each field
  test(`${name}: two people who removed the line apart agree on one description, and other details stay`, t => {
    const [remover, other] = pair(t, mode, clients);
    written(remover.commands.deleteText(range(remover, KEY, NEW_END), stamp));
    written(other.commands.deleteText(range(other, KEY, NEW_END), stamp));
    written(other.commands.changeRegistry({ kind: "set", collection: "shots", ids: ["bs1"], fields: { desc: "better", notes: "Noon" } }));
    settle(remover, other, order);
    assert.deepEqual(shot(remover), ["drone", clients[0] < clients[1] ? "better" : "new words", "shot", "Noon", "p1"]);
  });

  test(`${name}: Redo of a removal takes the words a co-writer gave the line since`, t => {
    const [remover, other] = pair(t, mode, clients);
    written(remover.commands.removeRows(["A"]));
    written(remover.commands.undo());
    settle(remover, other, order);
    describe(other, "latest", NAME + 1, NEW_END);
    settle(remover, other, order);
    written(remover.commands.redo());
    settle(remover, other, order);
    assert.equal(holds(remover), false);
    assert.equal(shot(remover)?.[1], "latest");
  });
}

function numbers(state: number) {
  return (below: number) => {
    state = Math.imul(state ^ state >>> 15, 0x2c1b3c6d) + 0x9e3779b9 | 0;
    return ((state ^ state >>> 12) >>> 0) % below;
  };
}

const lineIds = (session: Session) =>
  new Set(session.document().rows.flatMap(row => visual(session, row.id).flatMap(run => run.atom === "broll" ? [run.id] : [])));

function shownWords(session: Session) {
  const names = new Map(session.document().brollShots.filter(shot => shot.origin === "script").map(shot => [shot.id, shot.name]));
  return new Map(session.document().rows.flatMap(row => brollInCell(visual(session, row.id), id => names.get(id)))
    .filter(found => found.id && found.name).map(found => [found.id, [found.name, found.desc]]));
}

for (const mode of MODES) test(`${mode}: generated edits leave every removed line's shot the words it had just before`, t => {
  let removed = 0, returned = 0, changed = 0, nameless = 0;
  for (let run = 0; run < 60; run++) {
    const pick = numbers(run * 7919 + 17), session = start(t, mode, run % 2 ? LISTED : source), { commands } = session;
    const first = new Map(session.document().brollShots.map(shot => [shot.id, [shot.name, shot.desc]]));
    for (let step = 0; step < 14; step++) {
      const rows = session.document().rows, row = rows[pick(rows.length)];
      if (!row) break;
      const length = cellLength(visual(session, row.id)), from = pick(length + 1), to = from + pick(length - from + 1);
      const before = shownWords(session), prior = new Map(session.document().brollShots.map(shot => [shot.id, [shot.name, shot.desc]]));
      const kind = pick(10), had = lineIds(session);
      if (kind < 3) commands.typeText(range(session, from, from, row.id), ["a", " b", "\n"][kind] ?? "", {}, stamp);
      else if (kind === 3) commands.deleteText(range(session, from, to, row.id), stamp);
      else if (kind === 4) commands.typeText(range(session, from, to, row.id), "z", {}, stamp);
      else if (kind === 5) commands.deleteTextInRun(range(session, Math.max(0, from - 1), from, row.id), -1, step, stamp);
      else if (kind === 6 && rows.length > 1) commands.removeRows([row.id]);
      else if (kind === 9) {
        const [found] = brollMarkerLines(visual(session, row.id));
        if (found?.marker.key) commands.deleteText(range(session, found.marker.key.pos + 1, found.line.end, row.id), stamp);
      } else if (kind === 7) commands.undo();
      else commands.redo();
      const now = shownWords(session), live = lineIds(session);
      const shots = new Map(session.document().brollShots.map(shot => [shot.id, [shot.name, shot.desc]]));
      for (const [id, words] of before) {
        if (live.has(id)) continue;
        removed++;
        if (words.join("\n") !== first.get(id)?.join("\n")) changed++;
        assert.deepEqual(shots.get(id), words, `run ${run}, step ${step}, kind ${kind}, ${id}`);
      }
      for (const id of now.keys()) if (!before.has(id)) returned++;
      for (const [id, words] of prior) if (!live.has(id) && !before.has(id) && kind !== 7 && kind !== 8) {
        if (had.has(id)) nameless++;
        assert.deepEqual(shots.get(id), words, "a shot without a named line stays as it is");
      }
    }
    session.close();
  }
  assert.ok(removed > 40 && changed > 20 && returned > 5 && nameless > 5, JSON.stringify({ removed, changed, returned, nameless }));
});

test("generated edits by two people end equal, and no note or status is lost", t => {
  for (let run = 0; run < 40; run++) {
    const pick = numbers(run * 104729 + 5), copies = pair(t, "shared", run % 2 ? [5101, 5202] : [5202, 5101], run % 4 < 2 ? source : LISTED);
    for (let round = 0; round < 4; round++) {
      for (const session of copies) for (let step = 0; step < 2; step++) {
        const rows = session.document().rows, row = rows[pick(rows.length)];
        if (!row) continue;
        const length = cellLength(visual(session, row.id)), from = pick(length + 1), to = from + pick(length - from + 1);
        if (pick(2)) session.commands.deleteText(range(session, from, to, row.id), stamp);
        else session.commands.typeText(range(session, from, from, row.id), "q", {}, stamp);
        if (!pick(4)) session.commands.undo();
      }
      settle(copies[0], copies[1], !!pick(2));
      for (const session of copies) assert.deepEqual(session.document().brollShots.map(({ id, notes, status }) => [id, notes, status]),
        [["bs1", "Dawn", "shot"], ["bs2", "Dusk", "unshot"]]);
    }
  }
});
