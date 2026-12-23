import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { topFitting } from "../../../src/features/common/visible-view.ts";

const CHROME = 40;
const LIST = 260;

function placed(viewHeight: number, caretTop: number, windowHeight = 844) {
  const dom = new JSDOM('<!doctype html><div><ul class="tag-field-list"></ul></div>');
  const win = dom.window as unknown as Window;
  Object.defineProperty(win, "innerHeight", { configurable: true, value: windowHeight });
  Object.defineProperty(win, "visualViewport", { configurable: true, value: { height: viewHeight, offsetTop: 0, scale: 1 } });
  const root = dom.window.document.querySelector("div") as HTMLElement;
  const list = root.querySelector("ul") as HTMLElement;
  const shown = () => Math.min(LIST, parseFloat(list.style.maxHeight || String(LIST)));
  Object.defineProperty(list, "offsetHeight", { get: shown });
  Object.defineProperty(root, "offsetHeight", { get: () => CHROME + shown() });
  const top = topFitting(win, root, { top: caretTop, bottom: caretTop + 24 }, 4);
  return { top, height: root.offsetHeight, limit: list.style.maxHeight };
}

test("a list with room on one side keeps its full height", () => {
  assert.deepEqual(placed(508, 100), { top: 128, height: 300, limit: "" });
  assert.deepEqual(placed(508, 420), { top: 116, height: 300, limit: "" });
});

test("a list with room on neither side takes the larger one and scrolls inside it, clear of the words", () => {
  const below = placed(508, 200);
  assert.deepEqual(below, { top: 228, height: 272, limit: "232px" });
  assert.equal(below.top + below.height, 500);
  const above = placed(508, 290);
  assert.deepEqual(above, { top: 8, height: 278, limit: "238px" });
  assert.equal(above.top + above.height, 286);
});

test("with no keyboard the list is not limited", () => {
  assert.deepEqual(placed(844, 400, 844), { top: 428, height: 300, limit: "" });
  assert.deepEqual(placed(500, 200, 500), { top: 228, height: 300, limit: "" });
});
function shortened() {
  const dom = new JSDOM('<!doctype html><div><ul class="tag-field-list"><li class="is-on"></li></ul></div>');
  const win = dom.window as unknown as Window;
  Object.defineProperty(win, "innerHeight", { configurable: true, value: 844 });
  const view = { height: 844, offsetTop: 0, scale: 1 };
  Object.defineProperty(win, "visualViewport", { configurable: true, value: view });
  const root = dom.window.document.querySelector("div") as HTMLElement;
  const list = root.querySelector("ul") as HTMLElement;
  const row = root.querySelector("li") as HTMLElement;
  const natural = 296, rowTop = 290, rowBottom = 334;
  const shown = () => list.hidden ? 0 : Math.min(natural, parseFloat(list.style.maxHeight || String(natural)));
  Object.defineProperty(list, "offsetHeight", { get: shown });
  Object.defineProperty(root, "offsetHeight", { get: () => list.hidden ? 385 : 90 + shown() });
  row.scrollIntoView = () => {
    if (rowBottom > list.scrollTop + shown()) list.scrollTop = rowBottom - shown();
    else if (rowTop < list.scrollTop) list.scrollTop = rowTop;
  };
  const place = (viewHeight: number, caretTop: number) => {
    view.height = viewHeight;
    return topFitting(win, root, { top: caretTop, bottom: caretTop + 24 }, 4);
  };
  const rowInView = () => rowTop >= list.scrollTop && rowBottom <= list.scrollTop + shown();
  return { list, row, place, rowInView };
}

test("a field whose list is hidden is placed as a whole and stays on the screen", () => {
  const p = shortened();
  p.list.hidden = true;
  for (const top of [260, 300, 340]) assert.equal(p.place(508, top), top + 28);
  assert.equal(p.list.style.maxHeight, "");
});

test("with very little room above, the list keeps its least height and the field stays on the screen", () => {
  assert.equal(shortened().place(200, 130), 8);
});

test("a chosen row below the shortened list is brought into view when the field opens under a keyboard", () => {
  const p = shortened();
  p.list.scrollTop = 38;
  p.place(508, 250);
  assert.ok(p.rowInView(), "scrollTop " + p.list.scrollTop);
});

test("a chosen row is brought into view when the keyboard opens later, and a hand scroll is kept after that", () => {
  const p = shortened();
  p.list.scrollTop = 38;
  p.place(844, 250);
  assert.equal(p.list.style.maxHeight, "");
  p.place(508, 250);
  assert.ok(p.rowInView(), "scrollTop " + p.list.scrollTop);
  p.list.scrollTop = 12;
  p.place(508, 250);
  assert.equal(p.list.scrollTop, 12);
});