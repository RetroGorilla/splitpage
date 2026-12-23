import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import type { PresencePeer } from "../../../src/application/collaboration/presence.ts";
import { FLAG_SHOWN_MS, createPresenceFlags, typedAtCaret } from "../../../src/features/collaboration/presence-flags.ts";

const point = (clock: number) => ({ type: { client: 9, clock: 1 }, item: { client: 9, clock }, assoc: 0 }) as const;
const peer = (clientId: number, at: number): PresencePeer => ({
  clientId, name: "Bea", color: "#EF958E", view: "split", beat: "r1", side: "audioText", caret: { anchor: point(at), head: point(at) }
});

function flags(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const changes: number[] = [];
  const set = t.mock.method(globalThis, "setTimeout");
  const made = createPresenceFlags(id => { changes.push(id); });
  t.after(made.clear);
  return { ...made, changes, timers: () => set.mock.callCount(), tick: (ms: number) => t.mock.timers.tick(ms) };
}

test("a name shows when a person arrives, fades after the pause and returns on a move or typing", t => {
  const h = flags(t);
  h.moved([peer(1, 4)]);
  assert.equal(h.shown(1), true);
  h.tick(FLAG_SHOWN_MS - 1);
  assert.equal(h.shown(1), true);
  h.tick(1);
  assert.equal(h.shown(1), false);
  h.moved([{ ...peer(1, 4), away: true }]);
  assert.equal(h.shown(1), false, "news that moves nobody shows no name");
  h.moved([peer(1, 5)]);
  assert.equal(h.shown(1), true);
  h.tick(FLAG_SHOWN_MS);
  h.typed(1);
  assert.equal(h.shown(1), true);
  h.tick(FLAG_SHOWN_MS);
  assert.deepEqual(h.changes, [1, 1, 1, 1, 1, 1]);
});

test("steady typing keeps a name up on one timer, and nothing runs once every name has faded", t => {
  const h = flags(t);
  h.moved([peer(1, 4), peer(2, 4)]);
  for (let i = 0; i < 25; i++) { h.tick(100); h.typed(1); }
  assert.equal(h.timers(), 1);
  h.tick(500);
  assert.deepEqual([h.shown(1), h.shown(2)], [true, false], "each person fades alone");
  h.tick(FLAG_SHOWN_MS);
  assert.equal(h.shown(1), false);
  const settled = h.timers();
  h.tick(60000);
  assert.equal(h.timers(), settled);
});

test("a person who leaves or loses the caret is forgotten, and clearing stops the timer", t => {
  const h = flags(t);
  h.moved([peer(1, 4), peer(2, 4)]);
  h.moved([{ ...peer(1, 4), caret: null }]);
  assert.deepEqual([h.shown(1), h.shown(2)], [false, false]);
  h.typed(2);
  assert.equal(h.shown(2), false);
  h.moved([peer(1, 4)]);
  assert.equal(h.shown(1), true, "coming back shows the name again");
  const count = h.changes.length;
  h.clear();
  h.tick(2000);
  assert.equal(h.changes.length, count);
  h.moved([peer(1, 4)]);
  const timers = h.timers();
  h.tick(1000);
  assert.equal(h.timers(), timers, "the cleared timer does not fire into the next script");
  assert.equal(h.shown(1), true);
});

test("typing counts as the other person's only when the text changed at their caret and not at mine", () => {
  const read = (text: string, head: number, cell = "r1 audioText") => ({ cell, text, keys: [...text], head });
  const start = read("one two", 3);
  assert.equal(typedAtCaret(start, read("onex two", 4), null), true, "inserting");
  assert.equal(typedAtCaret(start, read("on two", 2), null), true, "Backspace");
  assert.equal(typedAtCaret(start, read("onetwo", 3), null), true, "Delete");
  assert.equal(typedAtCaret(read("aaaa", 2), read("aaaaa", 3), null), true, "a repeated letter");
  assert.equal(typedAtCaret(read("one", 3), read("ones", 4), null), true, "the end of the cell");
  assert.equal(typedAtCaret(start, read("xone two", 4), 1), false, "text before them");
  assert.equal(typedAtCaret(start, read("one twox", 3), 8), false, "text after them");
  assert.equal(typedAtCaret(start, read("onex two", 4), 4), false, "my own typing at the same spot");
  assert.equal(typedAtCaret(start, read("onex two", 4, "r2 audioText"), null), false, "another cell");
  assert.equal(typedAtCaret(start, start, null), false);
});
