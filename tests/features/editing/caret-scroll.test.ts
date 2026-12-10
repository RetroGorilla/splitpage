import { test } from "node:test";
import assert from "node:assert/strict";
import { caretScrollAmount } from "../../../src/features/editing/caret-scroll.ts";

const VIEW = 800;
const caret = (top: number, bottom: number) => ({ top, bottom, width: 0, height: bottom - top });
const noCell = () => { throw new Error("the cell is measured only for a caret with no size"); };
const noChrome = () => 0;
const unread = () => { throw new Error("the chrome is read only when the caret can reach the upper half of the window"); };
const chrome = (bottom: number) => () => bottom;

test("caret scroll: a caret inside the 32 px margins does not scroll", () => {
  assert.equal(caretScrollAmount(caret(32, 50), noCell, VIEW, noChrome), 0);
  assert.equal(caretScrollAmount(caret(400, 418), noCell, VIEW, noChrome), 0);
  assert.equal(caretScrollAmount(caret(750, 768), noCell, VIEW, unread), 0);
});

test("caret scroll: just below the bottom margin scrolls down only until its bottom sits on the margin", () => {
  assert.equal(caretScrollAmount(caret(752, 770), noCell, VIEW, unread), 2);
});

test("caret scroll: just above the top margin scrolls up only until its top sits on the margin", () => {
  assert.equal(caretScrollAmount(caret(30, 48), noCell, VIEW, noChrome), -2);
});

test("caret scroll: far outside the window still moves only as far as the margin, not to the middle", () => {
  assert.equal(caretScrollAmount(caret(2000, 2018), noCell, VIEW, unread), 1250);
  assert.equal(caretScrollAmount(caret(-900, -882), noCell, VIEW, noChrome), -932);
});

test("caret scroll: a caret with no size is measured by its cell", () => {
  const empty = { top: 0, bottom: 0, width: 0, height: 0 };
  assert.equal(caretScrollAmount(empty, () => ({ top: 790, bottom: 820 }), VIEW, unread), 52);
  assert.equal(caretScrollAmount(empty, () => ({ top: 100, bottom: 130 }), VIEW, noChrome), 0);
  assert.equal(caretScrollAmount({ top: 790, bottom: 790, width: 1, height: 0 }, noCell, VIEW, unread), 22, "a caret with width but no height is its own");
});

test("caret scroll: a box taller than the room between the margins shows its near edge and then stays put", () => {
  const tall = 1000;
  const below = caretScrollAmount(caret(500, 500 + tall), noCell, VIEW, noChrome);
  assert.equal(below, 468, "coming in from below, its top lands on the top margin");
  assert.equal(caretScrollAmount(caret(500 - below, 500 + tall - below), noCell, VIEW, noChrome), 0, "and the next keystroke does not move it back");
  const above = caretScrollAmount(caret(-900, -900 + tall), noCell, VIEW, noChrome);
  assert.equal(above, -668, "coming in from above, its bottom lands on the bottom margin");
  assert.equal(caretScrollAmount(caret(-900 - above, -900 + tall - above), noCell, VIEW, noChrome), 0, "and the next keystroke does not move it back");
  assert.equal(caretScrollAmount(caret(-100, 900), noCell, VIEW, noChrome), 0, "a box covering the whole room is left where it is");
});

test("caret scroll: the top margin starts 32 px under the chrome over the top of the window", () => {
  assert.equal(caretScrollAmount(caret(150, 168), noCell, VIEW, chrome(118)), 0, "just under the chrome and its margin");
  assert.equal(caretScrollAmount(caret(149, 167), noCell, VIEW, chrome(118)), -1, "one pixel into the margin");
  assert.equal(caretScrollAmount(caret(32, 50), noCell, VIEW, chrome(118)), -118, "behind the chrome, it comes out below it");
  assert.equal(caretScrollAmount(caret(10, 28), noCell, VIEW, chrome(118)), -140);
  assert.equal(caretScrollAmount(caret(20, 38), noCell, VIEW, chrome(-50)), -12, "chrome scrolled out of the window counts as none");
});

test("caret scroll: a tall box under chrome shows its near edge against the margin below the chrome", () => {
  const tall = 700;
  const below = caretScrollAmount(caret(300, 300 + tall), noCell, VIEW, chrome(118));
  assert.equal(below, 150, "its top lands 32 px under the chrome");
  assert.equal(caretScrollAmount(caret(300 - below, 300 + tall - below), noCell, VIEW, chrome(118)), 0);
  assert.equal(caretScrollAmount(caret(-600, -600 + tall), noCell, VIEW, chrome(118)), -668, "from above, its bottom lands on the bottom margin");
});

test("caret scroll: chrome taller than half the window counts as half, so the caret is never pushed past the middle", () => {
  assert.equal(caretScrollAmount(caret(10, 28), noCell, VIEW, chrome(2000)), -390);
  assert.equal(caretScrollAmount(caret(400, 418), noCell, VIEW, chrome(2000)), 0);
  assert.equal(caretScrollAmount(caret(500, 518), noCell, VIEW, unread), 0, "a caret in the lower half never reads the chrome");
});
