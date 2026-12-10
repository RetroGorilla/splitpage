import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";

window.Element.prototype.scrollBy = function () {};
window.Element.prototype.scrollIntoView = function () {};
await bootApp();

const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { loadTestDocument } = await import("./_document.mjs");
const { undoOwner } = await import("../bootstrap/wiring/undo.ts");

after(closeApp);

const page = document.scrollingElement || document.documentElement;
const view = { scrollTop: 0, scrolls: [] };
Object.defineProperty(page, "scrollTop", { configurable: true, get: () => view.scrollTop });
page.scrollBy = function (opts) { view.scrolls.push(opts); view.scrollTop += opts.top; };

const caretOnPage = { top: 0, bottom: 0 };
function caretRect() {
  const top = caretOnPage.top - view.scrollTop, bottom = caretOnPage.bottom - view.scrollTop;
  return { x: 40, y: top, left: 40, right: 40, top, bottom, width: 0, height: bottom - top };
}
window.Range.prototype.getBoundingClientRect = caretRect;
window.Range.prototype.getClientRects = () => [caretRect()];

const CAST = '<span class="tag-anchor" data-tag-cat="cast" data-tag-name="Alice" contenteditable="false">Alice</span>';

function fixture() {
  view.scrollTop = 0;
  loadTestDocument(migrateRows({
    schema: 5, title: "Caret scroll",
    productionTags: [{ id: "t_alice", cat: "cast", name: "Alice", owner: "", notes: "", status: "needed" }],
    rows: [{ id: "r1", visualText: "Hello ", audioText: "" }, { id: "r2", visualText: CAST + " waves", audioText: "" }]
  }));
  undoOwner().flush();
  const cell = document.querySelector('#rows .cell-editable[data-id="r1"][data-field="visualText"]');
  cell.focus();
  view.scrolls.length = 0;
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

test("typing inside the margins scrolls nothing", () => {
  const cell = fixture();
  caretOnPage.top = 400; caretOnPage.bottom = 418;
  type(cell, "^A");
  assert.deepEqual(view.scrolls, []);
  assert.equal(listOpen(), true);
});

test("typing ^A on a line just under the bottom margin scrolls only that far, and the list stays open at the caret", () => {
  const cell = fixture();
  caretOnPage.top = 730; caretOnPage.bottom = 748;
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

test("a scroll the person makes before the app's scroll is reported still closes the list", () => {
  const cell = fixture();
  caretOnPage.top = 730; caretOnPage.bottom = 748;
  type(cell, "^A");
  assert.equal(listOpen(), true);
  view.scrollTop += 100;
  pageScrolled();
  assert.equal(listOpen(), false);
});

test("a scroll of the page with no keep-in-view scroll before it closes the list, as before", () => {
  const cell = fixture();
  caretOnPage.top = 400; caretOnPage.bottom = 418;
  type(cell, "^A");
  assert.equal(listOpen(), true);
  pageScrolled();
  assert.equal(listOpen(), false);
});
