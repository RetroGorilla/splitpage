import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";

window.Element.prototype.scrollBy = function () {};
window.Element.prototype.scrollIntoView = function () {};
const frames = new Map();
let lastFrame = 0;
window.requestAnimationFrame = globalThis.requestAnimationFrame = (fn) => { frames.set(++lastFrame, fn); return lastFrame; };
window.cancelAnimationFrame = globalThis.cancelAnimationFrame = (id) => { frames.delete(id); };
function nextFrame() {
  const due = [...frames.values()];
  frames.clear();
  for (const fn of due) fn(0);
}
await bootApp();

const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { loadTestDocument } = await import("./_document.mjs");
const { undoOwner } = await import("../bootstrap/wiring/undo.ts");
const { mountRowsEditingFeature, stopRowsEditingFeature } = await import("../bootstrap/wiring/editor.ts");

after(closeApp);

function scrollable(el) {
  const at = { scrollTop: 0, scrollLeft: 0, scrolls: [] };
  Object.defineProperty(el, "scrollTop", { configurable: true, get: () => at.scrollTop });
  Object.defineProperty(el, "scrollLeft", { configurable: true, get: () => at.scrollLeft });
  el.scrollBy = function (opts) { at.scrolls.push(opts); at.scrollTop += opts.top; };
  return at;
}

const page = document.scrollingElement || document.documentElement;
const view = scrollable(page);
const rows = document.getElementById("rows");
const inner = scrollable(rows);
Object.defineProperty(rows, "scrollHeight", { configurable: true, get: () => (inner.on ? 5000 : 0) });
Object.defineProperty(rows, "clientHeight", { configurable: true, get: () => (inner.on ? 600 : 0) });
function innerScroller(on) {
  inner.on = on;
  rows.style.overflowY = on ? "auto" : "";
}

const TOPBAR = 118;
const topbar = document.querySelector(".topbar");
assert.ok(topbar, "the page has a top bar");
topbar.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, right: 1024, top: 0, bottom: TOPBAR, width: 1024, height: TOPBAR });

const caretOnPage = { top: 0, bottom: 0 };
function caretRect() {
  const shift = view.scrollTop + inner.scrollTop;
  const top = caretOnPage.top - shift, bottom = caretOnPage.bottom - shift;
  return { x: 40, y: top, left: 40, right: 40, top, bottom, width: 0, height: bottom - top };
}
window.Range.prototype.getBoundingClientRect = caretRect;
window.Range.prototype.getClientRects = () => [caretRect()];

const CAST = '<span class="tag-anchor" data-tag-cat="cast" data-tag-name="Alice" contenteditable="false">Alice</span>';

function fixture(top) {
  nextFrame();
  innerScroller(false);
  for (const at of [view, inner]) { at.scrollTop = 0; at.scrollLeft = 0; }
  loadTestDocument(migrateRows({
    schema: 5, title: "Caret scroll",
    people: [{ id: "pSam", name: "Sam" }],
    productionTags: [{ id: "t_alice", cat: "cast", name: "Alice", owner: "", notes: "", status: "needed" }],
    rows: [{ id: "r1", visualText: "Hello ", audioText: "" }, { id: "r2", visualText: CAST + " waves", audioText: "" }]
  }));
  undoOwner().flush();
  const cell = document.querySelector('#rows .cell-editable[data-id="r1"][data-field="visualText"]');
  cell.focus();
  caretOnPage.top = top; caretOnPage.bottom = top + 18;
  view.scrolls.length = 0;
  inner.scrolls.length = 0;
  return cell;
}

function type(cell, text) {
  for (const ch of text) {
    let node = cell.lastChild;
    if (!node || node.nodeType !== 3) node = cell.appendChild(document.createTextNode(""));
    node.data += ch;
    window.getSelection().setBaseAndExtent(node, node.data.length, node, node.data.length);
    cell.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: ch }));
  }
}

const list = () => document.getElementById("tag-ghost");
const listOpen = () => list().classList.contains("is-visible");
const pageScrolled = () => { document.dispatchEvent(new window.Event("scroll", { bubbles: true })); };

test("typing @ places the name list at the scrolled caret before selectionchange", () => {
  const cell = fixture(400);
  view.scrollTop = 390;
  type(cell, "@");
  const names = document.getElementById("who-list");
  assert.equal(caretRect().top, TOPBAR + 32);
  assert.equal(names.hidden, false);
  assert.equal(names.style.top, (caretRect().bottom + 4) + "px");
});

test("typing inside the margins scrolls nothing", () => {
  const cell = fixture(400);
  type(cell, "^A");
  assert.deepEqual(view.scrolls, []);
  assert.equal(listOpen(), true);
});

test("typing ^A on a line just under the bottom margin scrolls only that far, and the list stays open at the caret", () => {
  const cell = fixture(730);
  type(cell, "^A");
  assert.deepEqual(view.scrolls, [{ top: 12, behavior: "instant" }], "the caret's bottom lands on the 32 px margin, at once");
  assert.equal(listOpen(), true);
  assert.equal(list().style.top, (748 - 12 + 4) + "px", "the list is placed under the caret where the scroll left it");
  pageScrolled();
  assert.equal(listOpen(), true, "the app's own scroll does not close the list");
  assert.equal(list().style.top, (748 - 12 + 4) + "px");
  view.scrollTop += 40;
  pageScrolled();
  assert.equal(listOpen(), false, "a scroll the person makes afterwards still closes it");
});

test("at the top of the page the caret comes out 32 px below the top bar, and the list stays open", () => {
  const cell = fixture(400);
  view.scrollTop = 390;
  type(cell, "^A");
  assert.deepEqual(view.scrolls, [{ top: 10 - TOPBAR - 32, behavior: "instant" }]);
  assert.equal(caretRect().top, TOPBAR + 32);
  assert.equal(listOpen(), true);
  pageScrolled();
  assert.equal(listOpen(), true);
});

test("a caret hidden under the top bar but inside the window's own margin now scrolls out from under it", () => {
  const cell = fixture(460);
  view.scrollTop = 400;
  type(cell, "^A");
  assert.deepEqual(view.scrolls, [{ top: 60 - TOPBAR - 32, behavior: "instant" }]);
});

test("an inner scroller keeps the window's own 32 px margins and leaves the page where it is", () => {
  const cell = fixture(400);
  innerScroller(true);
  inner.scrollTop = 390;
  type(cell, "^A");
  assert.deepEqual(inner.scrolls, [{ top: -22, behavior: "instant" }]);
  assert.deepEqual(view.scrolls, []);
  assert.equal(listOpen(), true);
  rows.dispatchEvent(new window.Event("scroll"));
  assert.equal(listOpen(), true, "its own scroll event does not close the list");
  inner.scrollTop += 30;
  rows.dispatchEvent(new window.Event("scroll"));
  assert.equal(listOpen(), false);
});

test("a scroll the person makes before the app's scroll is reported still closes the list", () => {
  const cell = fixture(730);
  type(cell, "^A");
  assert.equal(listOpen(), true);
  view.scrollTop += 100;
  pageScrolled();
  assert.equal(listOpen(), false);
});

test("a sideways scroll the person makes in the same frame still closes the list", () => {
  const cell = fixture(730);
  type(cell, "^A");
  assert.equal(listOpen(), true);
  view.scrollLeft += 30;
  pageScrolled();
  assert.equal(listOpen(), false);
});

test("a record whose scroll event never came ends with its frame", () => {
  const cell = fixture(730);
  type(cell, "^A");
  assert.equal(frames.size > 0, true);
  nextFrame();
  pageScrolled();
  assert.equal(listOpen(), false, "a later scroll ending at the same place is the person's");
});

test("taking the rows editor down forgets the record and its frame", () => {
  const cell = fixture(730);
  type(cell, "^A");
  const waiting = frames.size;
  stopRowsEditingFeature();
  mountRowsEditingFeature();
  assert.equal(frames.size, waiting - 1, "its frame is cancelled");
  assert.equal(listOpen(), true);
  pageScrolled();
  assert.equal(listOpen(), false);
});

test("a scroll of the page with no keep-in-view scroll before it closes the list, as before", () => {
  const cell = fixture(400);
  type(cell, "^A");
  assert.equal(listOpen(), true);
  pageScrolled();
  assert.equal(listOpen(), false);
});
