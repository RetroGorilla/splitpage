import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { TestContext } from "node:test";
import * as Y from "yjs";
import { dom } from "../../../../src/test/_dom.mjs";
import { openFormat4LiveSession } from "../../../../src/adapters/collab/format4/live-session.ts";
import { nativeBrollLineHeld } from "../../../../src/adapters/collab/native/broll-claims.ts";
import type { NativeDeltaItem } from "../../../../src/adapters/collab/native/inline.ts";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { scriptCellOf } from "../../../../src/bootstrap/richtext.ts";
import { brollMarkerLines } from "../../../../src/core/production/broll.ts";
import { cellLength } from "../../../../src/core/text/runs.ts";
import { open, receive, seed, written } from "./restore-harness.ts";
import type { RestoreTestSession } from "./restore-harness.ts";

after(() => { dom.window.close(); });

const at = "2026-12-30T00:00:00.000Z", stamp = { by: "Ann", at };
const options = { actor: "Ann", sanitize: (value: unknown) => String(value), noticeJournal: true as const };

type Session = RestoreTestSession;
const STORAGES = ["shared", "shared, older storage"] as const;
type Storage = typeof STORAGES[number];

function base(t: TestContext, storage: Storage, line: string, solo = false): Session {
  const fields = { rows: [{ id: "A", audioText: "alpha", visualText: "" }, { id: "C", audioText: "charlie", visualText: "" }], people: [], brollShots: [] };
  const document = migrateRows({ schema: 2, title: "Shots", docId: "d" + "a".repeat(32), ...fields });
  const session = storage === "shared" ? openFormat4LiveSession({ kind: "document", document,
    conversion: { cells: scriptCellOf, creation: "seed", at, by: "Ann" } }, options, solo ? () => {} : undefined) : open(seed(fields), 5001);
  t.after(session.close);
  written(session.commands.typeText(range(session, 0), "Wide\n" + line, {}, stamp));
  return session;
}

function copies(t: TestContext, storage: Storage, clients: readonly number[], line = "B-roll: drone\nold words"): Session[] {
  const state = base(t, storage, line).encodeState();
  return clients.map(client => {
    const copy = open(state, client);
    t.after(copy.close);
    return copy;
  });
}

const visual = (session: Session, beat = "A") => session.readRow(beat)?.visual ?? [];
const text = (session: Session, beat = "A") => session.document().rows.find(row => row.id === beat)?.visualText ?? "";
const labels = (session: Session) => session.document().rows.flatMap(row => visual(session, row.id).flatMap(run => run.atom === "broll" ? [run.id] : []));
const shots = (session: Session) => session.document().brollShots.map(({ name, desc, notes }) => [name, desc, notes]);
const link = (session: Session) => written(session.commands.closeBroll("A"));

function range(session: Session, from: number, to = from, beat = "A") {
  const result = session.commands.anchorText({ beat, cell: "visual" }, from, to);
  assert.equal(result.kind, "anchored", JSON.stringify(result));
  return result.range;
}

function lineOf(session: Session) {
  const line = brollMarkerLines(visual(session)).find(({ marker }) => marker.key)?.line;
  assert.ok(line);
  return { ...line, last: cellLength(visual(session)) };
}

function describe(session: Session, words: string): void {
  const { end, last } = lineOf(session);
  written(session.commands.replaceText(range(session, end + 1, last), [{ text: words, marks: {} }], stamp));
}

const REMOVALS: Record<string, { left: string; remove: (session: Session) => void }> = {
  "deleting the line": { left: "Wide<br>", remove: s => { const { start, last } = lineOf(s); written(s.commands.deleteText(range(s, start, last), stamp)); } },
  "typing over the line": { left: "Wide<br>x", remove: s => { const { start, last } = lineOf(s); written(s.commands.typeText(range(s, start, last), "x", {}, stamp)); } },
  "clearing the cell": { left: "", remove: s => { written(s.commands.deleteText(range(s, 0, lineOf(s).last), stamp)); } }
};

function sync(sessions: readonly Session[], reversed = false): void {
  const states = sessions.map(session => session.encodeState());
  for (const session of reversed ? sessions.toReversed() : sessions) for (const state of reversed ? states.toReversed() : states) receive(session, state);
  for (const session of sessions) assert.deepEqual(session.document(), sessions[0]?.document(), "all copies are equal");
}

for (const storage of STORAGES) for (const clients of [[5101, 5202], [5202, 5101]] as const) for (const reversed of [false, true]) {
  const name = `${storage}, remover ${clients[0] < clients[1] ? "sorts first" : "sorts last"}${reversed ? ", hears last" : ""}`;
  const pair = (t: TestContext, line?: string) => copies(t, storage, clients, line) as [Session, Session];

  for (const [route, { left, remove }] of Object.entries(REMOVALS)) for (const seen of [true, false]) {
    test(`${name}: ${route} takes both labels of a line two people linked, ${seen ? "after" : "before"} hearing of the other`, t => {
      const [remover, other] = pair(t);
      link(remover);
      link(other);
      if (seen) sync([remover, other], reversed);
      describe(remover, "new words");
      remove(remover);
      sync([remover, other], reversed);
      assert.deepEqual(labels(remover), []);
      assert.equal(text(remover), left);
      assert.deepEqual(shots(remover), [["drone", "new words", ""]]);
      assert.equal(remover.shotAlternatives()?.size ?? 0, 0);
      const again = open(remover.encodeState(), 7001);
      t.after(again.close);
      assert.deepEqual(again.document(), remover.document());

      written(remover.commands.undo());
      sync([remover, other], reversed);
      assert.equal(labels(remover).length, 1);
      assert.match(text(other), /<\/span> drone<br>new words$/);
      written(remover.commands.redo());
      sync([remover, other], reversed);
      assert.equal(text(remover), left);
      assert.deepEqual(shots(remover), [["drone", "new words", ""]]);
    });
  }

  for (const seen of [true, false]) test(`${name}: a line without a space after its marker leaves no label or gap behind, ${seen ? "after" : "before"} hearing`, t => {
    const [remover, other] = pair(t, "B-roll:drone\nold words");
    link(remover);
    link(other);
    if (seen) sync([remover, other], reversed);
    REMOVALS["deleting the line"]?.remove(remover);
    sync([remover, other], reversed);
    assert.equal(text(remover), "Wide<br>");
    assert.deepEqual(shots(remover), [["drone", "old words", ""]]);
    written(remover.commands.typeText(range(remover, 5), "x", {}, stamp));
    sync([remover, other], reversed);
    assert.equal(text(other), "Wide<br>x");
  });

  test(`${name}: a note the other person puts on the shot stays, and a later description wins`, t => {
    const [remover, other] = pair(t);
    link(remover);
    link(other);
    const id = other.document().brollShots[0]?.id ?? "";
    written(other.commands.changeRegistry({ kind: "set", collection: "shots", ids: [id], fields: { notes: "Dawn" } }));
    describe(remover, "new words");
    REMOVALS["deleting the line"]?.remove(remover);
    sync([remover, other], reversed);
    assert.deepEqual(shots(remover), [["drone", "new words", "Dawn"]]);
    const left = other.document().brollShots[0]?.id ?? "";
    written(other.commands.changeRegistry({ kind: "set", collection: "shots", ids: [left], fields: { desc: "better" } }));
    sync([remover, other], reversed);
    assert.deepEqual(shots(remover), [["drone", "better", "Dawn"]]);
  });

  test(`${name}: words the other person typed on the line meanwhile stay as text`, t => {
    const [remover, other] = pair(t);
    link(remover);
    link(other);
    written(other.commands.typeText(range(other, lineOf(other).last), " at dawn", {}, stamp));
    REMOVALS["deleting the line"]?.remove(remover);
    sync([remover, other], reversed);
    assert.deepEqual(labels(remover), []);
    assert.equal(text(remover), "Wide<br> at dawn");
  });

  test(`${name}: both people removing the line, and each undoing, agree`, t => {
    const [remover, other] = pair(t);
    link(remover);
    link(other);
    REMOVALS["deleting the line"]?.remove(remover);
    REMOVALS["deleting the line"]?.remove(other);
    sync([remover, other], reversed);
    assert.equal(text(remover), "Wide<br>");
    assert.deepEqual(shots(remover), [["drone", "old words", ""]]);
    written(remover.commands.undo());
    sync([remover, other], reversed);
    assert.equal(labels(remover).length, 1);
    written(other.commands.undo());
    sync([remover, other], reversed);
    assert.equal(labels(remover).length, 1);
  });

  for (const first of [0, 1] as const) for (const apart of [false, true]) for (const space of [" ", ""]) {
    const title = `${name}: words the other person restored keep their label when person ${first + 1} presses Redo ${apart ? "before hearing of it" : "after"}`;
    test(title + (space ? "" : ", no space after the marker"), t => {
      const both = pair(t, `B-roll:${space}drone\nold words`), redoes = both[first], stays = both[first ? 0 : 1];
      for (const copy of both) link(copy);
      for (const copy of both) REMOVALS["deleting the line"]?.remove(copy);
      sync(both, reversed);
      written(redoes.commands.undo());
      if (!apart) sync(both, reversed);
      written(stays.commands.undo());
      if (!apart) sync(both, reversed);
      written(redoes.commands.redo());
      sync(both, reversed);
      assert.equal(labels(redoes).length, 1);
      assert.match(text(redoes), /^Wide<br><span[^>]*>[^<]*<\/span> drone<br>old words$/);
      assert.deepEqual(shots(redoes), [["drone", "old words", ""]]);

      written(redoes.commands.undo());
      sync(both, reversed);
      assert.equal(labels(redoes).length, 1);
      written(redoes.commands.redo());
      sync(both, reversed);
      assert.match(text(redoes), /^Wide<br><span[^>]*>[^<]*<\/span> drone<br>old words$/);
      written(stays.commands.redo());
      sync(both, reversed);
      assert.equal(text(stays), "Wide<br>");
      assert.deepEqual(shots(stays), [["drone", "old words", ""]]);
    });
  }

  for (const heard of [true, false]) for (const presser of [0, 1] as const) {
    test(`${name}: a label that Undo brought back goes with the line when person ${presser + 1} deletes it later, link heard ${heard ? "before" : "after"}`, t => {
      const both = pair(t), [remover] = both;
      for (const copy of both) link(copy);
      if (heard) sync(both, reversed);
      REMOVALS["deleting the line"]?.remove(remover);
      written(remover.commands.undo());
      sync(both, reversed);
      assert.equal(labels(remover).length, 1);
      const deleter = both[presser];
      REMOVALS["deleting the line"]?.remove(deleter);
      sync(both, reversed);
      assert.equal(text(remover), "Wide<br>");
      written(deleter.commands.undo());
      sync(both, reversed);
      assert.match(text(remover), /^Wide<br><span[^>]*>[^<]*<\/span> drone<br>old words$/);
      written(deleter.commands.redo());
      sync(both, reversed);
      assert.equal(text(remover), "Wide<br>");
    });
  }

  for (const way of ["moves the line to a new beat", "deletes the line too and presses Undo"] as const) {
    // why: in older storage a split keeps one shared text, so the other person's deletion takes the moved words as well
    if (storage !== "shared" && way === "moves the line to a new beat") continue;
    test(`${name}: a label stays with its line, note and status when its writer ${way} while the other deletes the line`, t => {
      const [writer, other] = pair(t);
      link(writer);
      link(other);
      const id = writer.document().brollShots[0]?.id ?? "";
      written(writer.commands.changeRegistry({ kind: "set", collection: "shots", ids: [id], fields: { notes: "Dawn", status: "shot" } }));
      const moves = way === "moves the line to a new beat";
      if (moves) written(writer.commands.splitVisual("A", text(writer), 5, 5, stamp));
      else {
        REMOVALS["deleting the line"]?.remove(writer);
        written(writer.commands.undo());
      }
      REMOVALS["deleting the line"]?.remove(other);
      sync([writer, other], reversed);
      const cells = writer.document().rows.map(row => row.visualText ?? "").filter(Boolean);
      assert.match(cells.at(-1) ?? "", /<span[^>]*>[^<]*<\/span> drone<br>old words$/);
      assert.equal(labels(writer).length, 1);
      const shown = writer.document().brollShots.find(shot => shot.id === labels(writer)[0]);
      assert.deepEqual([shown?.name, shown?.notes, shown?.status], ["drone", "Dawn", "shot"]);
      written(other.commands.undo());
      sync([writer, other], reversed);
      assert.ok(labels(writer).length);
    });
  }

  test(`${name}: undoing only the link keeps the other person's label, and the line can be linked again after a removal`, t => {
    const [remover, other] = pair(t);
    link(remover);
    link(other);
    written(remover.commands.undo());
    sync([remover, other], reversed);
    assert.equal(labels(remover).length, 1);
    REMOVALS["deleting the line"]?.remove(other);
    sync([remover, other], reversed);
    assert.deepEqual(labels(remover), []);
    written(remover.commands.replaceText(range(remover, 0, cellLength(visual(remover))), [{ text: "B-roll: crane", marks: {} }], stamp));
    link(remover);
    sync([remover, other], reversed);
    assert.equal(labels(other).length, 1);
    assert.ok(shots(other).some(([name]) => name === "crane"));
  });
}

const FIRST_LETTERS = { "an emoji": "\u{1F31E}sun", "a joined emoji": "\u{1F469}\u200D\u{1F680}crew", "an emoji with a skin tone": "\u{1F44B}\u{1F3FD}wave", "a flag": "\u{1F1E9}\u{1F1F0}coast",
  "a letter with a combining mark": "e\u0301clair", "an emoji alone": "\u{1F31E}" };

for (const storage of ["solo", ...STORAGES] as const) for (const [title, name] of Object.entries(FIRST_LETTERS)) {
  test(`${storage}: linking a line that starts with ${title}, with no space, keeps every character`, t => {
    const solo = storage === "solo", session = base(t, solo ? "shared" : storage, "B-roll:" + name + "\nold words", solo);
    link(session);
    const shown = () => [text(session).replace(/<span[^>]*>[^<]*<\/span> /, "[label] "), session.document().brollShots.map(shot => shot.name)];
    assert.deepEqual(shown(), [`Wide<br>[label] ${name}<br>old words`, [name]]);
    REMOVALS["deleting the line"]?.remove(session);
    assert.equal(text(session), "Wide<br>");
    written(session.commands.undo());
    assert.deepEqual(shown(), [`Wide<br>[label] ${name}<br>old words`, [name]]);
    if (solo) return;
    const again = open(session.encodeState(), 7001);
    t.after(again.close);
    assert.deepEqual(again.document(), session.document());
  });
}

for (const storage of STORAGES) for (const line of ["B-roll: drone", "B-roll:drone"]) test(`${storage}: deleting ${line} letter by letter from the end takes both labels`, t => {
  const [remover, other] = copies(t, storage, [5101, 5202], line) as [Session, Session];
  link(remover);
  link(other);
  sync([remover, other]);
  for (let { start, last } = lineOf(remover); last > start; last--) written(remover.commands.deleteText(range(remover, last - 1, last), stamp));
  sync([remover, other]);
  assert.deepEqual(labels(other), []);
  assert.equal(text(other), "Wide<br>");
});

function storedItems(session: Session): NativeDeltaItem[] {
  const text = session.ydoc.getMap("visuals").get("A");
  assert.ok(text instanceof Y.Text);
  return text.toDelta() as NativeDeltaItem[];
}

function linesWithLabel(session: Session, step: string): number {
  const items = storedItems(session), shown = labels(session), stored = new Set(items.flatMap(({ insert }) => typeof insert === "string" ? [] : [insert.brollSource]));
  // why: the generated steps type no space, so one behind the marker is the line's own and not a co-writer's plain text
  const own = items.filter(({ insert, attributes }) => typeof insert === "string" && insert.startsWith(" ") && !attributes?.brollGap);
  const lines = [...stored].filter(source => typeof source === "string" && nativeBrollLineHeld(own, source));
  for (const source of lines) assert.ok(items.some(({ insert }) => typeof insert !== "string" && insert.brollSource === source && shown.includes(String(insert.k))), step + ": a line with its words shows a label");
  return lines.length;
}

function numbers(state: number) {
  return (below: number) => {
    state = Math.imul(state ^ state >>> 15, 0x2c1b3c6d) + 0x9e3779b9 | 0;
    return ((state ^ state >>> 12) >>> 0) % below;
  };
}

for (const storage of STORAGES) test(`${storage}: generated links, removals, Undo and Redo by three people leave equal copies, and a fresh copy reads the same`, t => {
  let hidden = 0, returned = 0, held = 0;
  for (let run = 0; run < 150; run++) {
    const pick = numbers(run * 7919 + 3), all = copies(t, storage, run % 2 ? [5101, 5202, 5303] : [5303, 5101, 5202], run % 3 ? undefined : "B-roll:drone\nold words");
    for (let step = 0; step < 18; step++) {
      const session = all[pick(3)] as Session, length = cellLength(visual(session)), from = pick(length + 1), kind = pick(9);
      const found = brollMarkerLines(visual(session)).find(({ marker }) => marker.key)?.line;
      if (kind < 3) session.commands.closeBroll("A");
      else if (kind === 3 && found) session.commands.deleteText(range(session, found.start, length), stamp);
      else if (kind === 4) session.commands.deleteText(range(session, from, from + pick(length - from + 1)), stamp);
      else if (kind === 5) session.commands.typeText(range(session, from), "qz\n"[pick(3)] ?? "", {}, stamp);
      else if (kind === 6) session.commands.undo();
      else if (kind === 7) session.commands.redo();
      else {
        sync(all, !!pick(2));
        held += linesWithLabel(session, `run ${run}, step ${step}`);
      }
    }
    sync(all, !!pick(2));
    const [session] = all as [Session], fresh = open(session.encodeState(), 7001);
    assert.deepEqual(fresh.document(), session.document(), `run ${run}: a fresh copy reads the same`);
    assert.deepEqual(fresh.shotAlternatives(), session.shotAlternatives());
    fresh.close();
    held += linesWithLabel(session, `run ${run}`);
    const removed = Object.values(session.ydoc.getMap("shots").toJSON() as Record<string, { brollLineRemoved?: boolean }>).some(shot => shot.brollLineRemoved);
    if (removed && !labels(session).length) hidden++;
    if (!removed && labels(session).length) returned++;
  }
  assert.ok(hidden > 5 && returned > 5 && held > 60, JSON.stringify({ hidden, returned, held }));
});

for (const storage of STORAGES) for (const order of [[0, 1, 2], [2, 1, 0], [1, 2, 0]]) for (const clients of [[5101, 5202, 5303], [5303, 5202, 5101]]) {
  test(`${storage}: a third copy that linked the line apart shows no label either, order ${order.join("")}, clients ${clients.join()}`, t => {
    const all = copies(t, storage, clients), [remover, other] = all as [Session, Session, Session];
    for (const copy of all) link(copy);
    sync([remover, other]);
    describe(remover, "new words");
    REMOVALS["deleting the line"]?.remove(remover);
    const states = all.map(copy => copy.encodeState());
    for (const copy of all) for (const from of order) receive(copy, states[from] as Uint8Array);
    for (const copy of all) {
      assert.deepEqual(copy.document(), remover.document());
      assert.equal(text(copy), "Wide<br>");
      assert.deepEqual(shots(copy), [["drone", "new words", ""]]);
    }
  });
}
