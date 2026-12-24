import { test } from "node:test";
import assert from "node:assert/strict";
import { createOpenBoxes, wordsLeftNotice } from "../../../src/application/editing/open-boxes.ts";

function harness() {
  const log: string[] = [];
  const timers = new Map<number, { run: () => void; ms: number }>();
  let next = 0;
  const boxes = createOpenBoxes({
    timers: {
      start: (run, ms) => { timers.set(++next, { run, ms }); return next; },
      stop: timer => { timers.delete(timer as number); }
    },
    timing: () => ({ idle: 2000, max: 15000 }),
    changed: () => { log.push("changed"); },
    paused: () => { log.push("save"); },
    report: error => { log.push("report " + (error as Error).message); }
  });
  function group(name: string, options: { readonly notes?: boolean; readonly refuses?: boolean; readonly throws?: boolean } = {}) {
    const state = { words: false };
    const write = (how: string) => (): void => {
      log.push(name + " " + how);
      if (options.throws) throw new Error(name);
      if (!options.refuses) state.words = false;
    };
    const stop = boxes.add({ open: () => state.words, names: () => [name], commit: write("commit"), ...(options.notes ? { pause: write("pause") } : {}) });
    return { type: () => { state.words = true; boxes.typed(); }, state, stop };
  }
  const due = (ms: number) => { for (const [id, timer] of [...timers]) if (timer.ms === ms) { timers.delete(id); timer.run(); } };
  const waiting = () => [...timers.values()].map(timer => timer.ms).sort((a, b) => a - b);
  return { boxes, log, group, due, waiting };
}

test("open boxes: the first letter and the write are told once each, and letters in between are not", () => {
  const h = harness();
  const note = h.group("note");
  assert.deepEqual([h.boxes.open(), h.boxes.shown()], [false, false]);
  note.type();
  note.type();
  assert.deepEqual(h.log, ["changed"]);
  assert.deepEqual([h.boxes.open(), h.boxes.shown()], [true, true]);
  h.boxes.commit();
  assert.deepEqual(h.log, ["changed", "note commit", "changed"]);
  assert.deepEqual([h.boxes.open(), h.boxes.shown(), h.waiting()], [false, false, []]);
  h.boxes.commit();
  assert.deepEqual(h.log, ["changed", "note commit", "changed"], "a box with nothing typed is left alone");
});

test("open boxes: a pause writes notes only, then lets autosave run, and a name stays held", () => {
  const h = harness();
  const note = h.group("note", { notes: true }), name = h.group("name");
  name.type();
  note.type();
  h.due(2000);
  assert.deepEqual(h.log, ["changed", "note pause", "save"]);
  assert.deepEqual([note.state.words, name.state.words, h.boxes.shown()], [false, true, true]);
  assert.deepEqual(h.waiting(), [], "a held name starts no timer of its own");
});

test("open boxes: each letter puts the pause off, and typing without a pause is written all the same", () => {
  const h = harness();
  const note = h.group("note", { notes: true });
  note.type();
  note.type();
  note.type();
  assert.deepEqual(h.waiting(), [2000, 15000]);
  h.due(15000);
  assert.deepEqual(h.log, ["changed", "note pause", "changed", "save"]);
  assert.deepEqual(h.waiting(), []);
  note.type();
  h.boxes.rest();
  assert.deepEqual([h.waiting(), h.boxes.open()], [[], true], "a rest stops the timers and keeps the words");
});

test("open boxes: a box emptied or cancelled by its writer ends the wait at the next check", () => {
  const h = harness();
  const note = h.group("note", { notes: true });
  note.type();
  note.state.words = false;
  h.boxes.check();
  assert.deepEqual([h.log, h.waiting(), h.boxes.shown()], [["changed", "changed"], [], false]);
});

test("open boxes: one box that throws or refuses does not stop the others, and its words still count", () => {
  const h = harness();
  const first = h.group("first", { throws: true }), second = h.group("second", { refuses: true }), third = h.group("third");
  for (const group of [first, second, third]) group.type();
  h.boxes.commit();
  assert.deepEqual(h.log, ["changed", "first commit", "report first", "second commit", "third commit"]);
  assert.deepEqual([first.state.words, second.state.words, third.state.words, h.boxes.shown()], [true, true, false, true]);
});

test("open boxes: a save asked for while boxes are being written starts no second round", () => {
  const h = harness();
  const words = { left: 1 };
  h.boxes.add({ open: () => words.left > 0, names: () => [], commit: () => { h.log.push("write"); h.boxes.commit(); words.left--; } });
  h.boxes.typed();
  h.boxes.commit();
  assert.deepEqual(h.log, ["changed", "write", "changed"]);
});

test("open boxes: a part of the screen that is gone is not asked again", () => {
  const h = harness();
  const note = h.group("note");
  note.type();
  note.stop();
  assert.equal(h.boxes.open(), false);
  h.boxes.commit();
  assert.deepEqual(h.log, ["changed", "changed"]);
});

test("open boxes: the boxes that still hold words are named once each, and the notice says which they are", () => {
  const h = harness();
  assert.deepEqual(h.boxes.names(), []);
  const first = h.group("the note", { refuses: true });
  h.group("the note", { refuses: true }).type();
  h.group("the title");
  first.type();
  h.boxes.commit();
  assert.deepEqual(h.boxes.names(), ["the note"]);
  assert.equal(wordsLeftNotice(["the note"]), "Some words you typed could not be written into the script: the note. Finish or clear that box, then try again.");
  assert.equal(wordsLeftNotice(["a", "b", "c", "d", "e"]),
    "Some words you typed could not be written into the script: a; b; c; and 2 more. Finish or clear those boxes, then try again.");
  assert.equal(wordsLeftNotice([]), "Some words you typed are still in a box and could not be written into the script. Finish or clear that box, then try again.");
});

test("open boxes: a group with something to do at a commit is asked even when nothing in it counts as unsaved", () => {
  const h = harness();
  let edit = true;
  h.boxes.add({ open: () => false, names: () => [], pending: () => edit, commit: () => { h.log.push("ended"); edit = false; } });
  h.boxes.commit();
  h.boxes.commit();
  assert.deepEqual([h.log, h.boxes.open()], [["ended"], false]);
});
