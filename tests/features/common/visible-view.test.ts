import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { revealInside, topFitting } from "../../../src/features/common/visible-view.ts";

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
function shortened(shownPart: "tag-field-list" | "tag-field-cats" = "tag-field-list", natural = 296) {
  const other = shownPart === "tag-field-list" ? "tag-field-cats" : "tag-field-list";
  const dom = new JSDOM('<!doctype html><div id="field"><div class="' + other + '" hidden></div><div class="' + shownPart + '"></div></div>');
  const win = dom.window as unknown as Window;
  Object.defineProperty(win, "innerHeight", { configurable: true, value: 844 });
  const view = { height: 844, offsetTop: 0, scale: 1 };
  Object.defineProperty(win, "visualViewport", { configurable: true, value: view });
  const root = dom.window.document.getElementById("field") as HTMLElement;
  const part = root.querySelector("." + shownPart) as HTMLElement;
  const shown = () => Math.min(natural, parseFloat(part.style.maxHeight || String(natural)));
  Object.defineProperty(part, "offsetHeight", { get: shown });
  Object.defineProperty(root, "offsetHeight", { get: () => 90 + shown() });
  part.getBoundingClientRect = () => ({ top: 100, bottom: 100 + shown() }) as DOMRect;
  let chosen = { top: 290, bottom: 334 };
  const fill = () => {
    const row = dom.window.document.createElement("div") as HTMLElement;
    row.className = "is-on";
    row.getBoundingClientRect = () => ({ top: 100 + chosen.top - part.scrollTop, bottom: 100 + chosen.bottom - part.scrollTop }) as DOMRect;
    row.scrollIntoView = () => assert.fail("scrollIntoView pans a phone's visual viewport");
    part.replaceChildren(row);
  };
  fill();
  const place = (viewHeight: number, wordsTop: number) => {
    view.height = viewHeight;
    return topFitting(win, root, { top: wordsTop, bottom: wordsTop + 24 }, 4);
  };
  const rowInView = () => chosen.top >= part.scrollTop && chosen.bottom <= part.scrollTop + shown();
  const rebuild = (top: number) => { chosen = { top, bottom: top + 44 }; fill(); };
  return { part, root, place, rowInView, rebuild };
}

test("category buttons give way like the list, and the whole field stays above the keyboard", () => {
  for (const words of [260, 300, 340]) {
    const p = shortened("tag-field-cats", 260);
    const top = p.place(508, words);
    assert.equal(top, 8, "words at " + words);
    assert.ok(top + p.root.offsetHeight <= 500, "words at " + words);
  }
});

test("with very little room the part keeps its least height and the field is clamped into the view", () => {
  const above = shortened();
  assert.equal(above.place(200, 130), 8);
  const below = shortened();
  const top = below.place(200, 80);
  assert.equal(below.part.style.maxHeight, "44px");
  assert.equal(top + below.root.offsetHeight, 192);
});

test("a chosen row below the shortened list is brought into view when the field opens under a keyboard", () => {
  const p = shortened();
  p.part.scrollTop = 38;
  p.place(508, 250);
  assert.ok(p.rowInView(), "scrollTop " + p.part.scrollTop);
});

test("a chosen row is brought into view when the keyboard opens later or the list is built again", () => {
  const p = shortened();
  p.part.scrollTop = 38;
  p.place(844, 250);
  assert.equal(p.part.style.maxHeight, "");
  assert.equal(p.part.scrollTop, 38, "with no keyboard nothing is scrolled");
  p.place(508, 250);
  assert.ok(p.rowInView(), "scrollTop " + p.part.scrollTop);
  p.rebuild(10);
  p.place(508, 250);
  assert.ok(p.rowInView(), "scrollTop " + p.part.scrollTop);
});

test("a list hidden while the keyboard closes gets its full height back", () => {
  const p = shortened();
  p.place(508, 250);
  assert.notEqual(p.part.style.maxHeight, "");
  p.part.hidden = true;
  p.place(844, 250);
  assert.equal(p.part.style.maxHeight, "");
});

test("a row above the part is brought down to the inside of its border", () => {
  const p = shortened();
  Object.defineProperty(p.part, "clientTop", { value: 1 });
  p.rebuild(1);
  p.part.scrollTop = 101;
  revealInside(p.part, p.part.firstElementChild as Element);
  assert.equal(p.part.scrollTop, 0);
});

test("a hand scroll is kept when a page scroll moves the words and leaves less room", () => {
  const p = shortened();
  p.place(508, 250);
  p.part.scrollTop = 12;
  p.place(508, 250);
  p.place(508, 265);
  assert.equal(p.part.scrollTop, 12);
});
