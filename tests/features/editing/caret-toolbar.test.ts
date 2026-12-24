import { test } from "node:test";
import assert from "node:assert/strict";
import { mountCaretToolbar, toolbarSpot, typingAfter } from "../../../src/features/editing/caret-toolbar.ts";
import { jsdomWindow } from "./jsdom.mjs";

type Realm = Window & typeof globalThis;

const ROOM = { left: 0, top: 60, right: 1200, bottom: 800 };

const box = (top: number, bottom: number, left = 300) => ({ left, top, right: left + 500, bottom });
const line = (top: number, bottom = top + 20) => ({ left: 400, top, bottom });

test("caret toolbar: it sits on the box, starting at the box's left edge, on whichever line the caret is", () => {
  for (const top of [308, 340, 372]) {
    assert.deepEqual(toolbarSpot(line(top), box(300, 400), 200, 36, ROOM), { left: 300, top: 264, below: false });
  }
  assert.deepEqual(toolbarSpot(line(112), box(104, 200), 200, 36, ROOM), { left: 300, top: 68, below: false }, "exactly enough room stays above");
});

test("caret toolbar: with no room over the box it waits under the sticky headers while the caret is far enough down", () => {
  assert.deepEqual(toolbarSpot(line(400), box(20, 900), 200, 36, ROOM), { left: 300, top: 68, below: false }, "a tall cell scrolled past its top");
  assert.deepEqual(toolbarSpot(line(112), box(103, 400), 200, 36, ROOM), { left: 300, top: 68, below: false }, "8 px clear of the caret line");
});

test("caret toolbar: with no room over the box and the caret near the headers it goes below the box", () => {
  assert.deepEqual(toolbarSpot(line(111), box(103, 400), 200, 36, ROOM), { left: 300, top: 408, below: true });
  assert.deepEqual(toolbarSpot(line(90), box(70, 200), 200, 36, ROOM), { left: 300, top: 208, below: true });
});

test("caret toolbar: when the box also runs off the bottom it goes below the caret, never over its line", () => {
  assert.deepEqual(toolbarSpot(line(90), box(70, 900), 200, 36, ROOM), { left: 300, top: 118, below: true });
  assert.deepEqual(toolbarSpot(line(90, 780), box(70, 900), 200, 36, ROOM), { left: 300, top: 68, below: false }, "a selection filling the window");
});

test("caret toolbar: it is clamped inside the window on the left and the right", () => {
  assert.equal(toolbarSpot(line(400), box(300, 500, 2), 200, 36, ROOM).left, 8);
  assert.equal(toolbarSpot(line(400), box(300, 500, 1150), 200, 36, ROOM).left, 992);
  assert.equal(toolbarSpot(line(400), box(300, 500, 500), 1300, 36, ROOM).left, 8, "wider than the window keeps its start in view");
});

test("caret toolbar: typing hides it until a click, a navigation key, a selection or another cell", () => {
  const a = "r1\nvisualText";
  const typed = typingAfter<string>(null, { kind: "typed", cell: a });
  assert.equal(typed, a);
  assert.equal(typingAfter(typed, { kind: "selection", cell: a, collapsed: true }), a, "the caret moving with the letters keeps it hidden");
  assert.equal(typingAfter(typed, { kind: "key", key: "a" }), a);
  assert.equal(typingAfter(typed, { kind: "key", key: "Enter" }), a);
  assert.equal(typingAfter(typed, { kind: "key", key: "Shift" }), a);
  for (const key of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]) {
    assert.equal(typingAfter(typed, { kind: "key", key }), null, key);
  }
  assert.equal(typingAfter(typed, { kind: "pointer" }), null);
  assert.equal(typingAfter(typed, { kind: "selection", cell: a, collapsed: false }), null);
  assert.equal(typingAfter(typed, { kind: "selection", cell: "r2\nvisualText", collapsed: true }), null);
  assert.equal(typingAfter(typed, { kind: "selection", cell: null, collapsed: true }), null);
  assert.equal(typingAfter<string>(null, { kind: "selection", cell: a, collapsed: true }), null);
});

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return { x: left, y: top, left, top, width, height, right: left + width, bottom: top + height, toJSON() { return this; } } as DOMRect;
}

function page(options: { narrow?: boolean } = {}) {
  const win = jsdomWindow() as unknown as Realm;
  const doc = win.document;
  doc.body.innerHTML = '<div class="topbar"></div><div id="rows">' +
    '<div class="field-wrap" id="wrap1"><div class="mini-toolbar" id="bar1"><button data-cmd="bold">B</button></div>' +
    '<div class="cell-editable" contenteditable="true" data-id="r1" data-field="visualText" id="cell1">Cable tray and power strip.</div></div>' +
    '<div class="field-wrap" id="wrap2"><div class="mini-toolbar" id="bar2"></div>' +
    '<div class="cell-editable" contenteditable="true" data-id="r2" data-field="visualText" id="cell2">Second</div></div></div>';
  const byId = (id: string): HTMLElement => doc.getElementById(id) as HTMLElement;
  const frames: FrameRequestCallback[] = [];
  win.requestAnimationFrame = (run: FrameRequestCallback): number => { frames.push(run); return frames.length; };
  win.cancelAnimationFrame = (): void => { frames.length = 0; };
  Object.defineProperty(win, "innerHeight", { configurable: true, value: 800 });
  Object.defineProperty(doc.documentElement, "clientWidth", { configurable: true, value: 1200 });
  let reads = 0;
  let boxAt: readonly [number, number] = [300, 80];
  byId("wrap1").getBoundingClientRect = () => { reads++; return rect(100, boxAt[0], 500, boxAt[1]); };
  byId("cell1").getBoundingClientRect = () => { reads++; return rect(100, 340, 500, 40); };
  Object.defineProperty(byId("bar1"), "offsetWidth", { configurable: true, value: 200 });
  Object.defineProperty(byId("bar1"), "offsetHeight", { configurable: true, value: 36 });
  let lineTop = 340;
  win.Range.prototype.getClientRects = function () { reads++; return [rect(250, lineTop, 0, 20)] as unknown as DOMRectList; };
  win.Range.prototype.getBoundingClientRect = function () { reads++; return rect(250, lineTop, 0, 20); };
  let listOpen = false;
  const dispose = mountCaretToolbar({
    window: win,
    rows: byId("rows"),
    ports: { chromeBottom: () => 60, scriptRight: () => win.document.documentElement.clientWidth, narrow: () => !!options.narrow, typedListOpen: () => listOpen, comment: () => ({ allowed: true }) }
  });
  function caret(id: string, at: number): void {
    const cell = byId(id);
    cell.focus();
    const range = doc.createRange();
    range.setStart(cell.firstChild as Node, at);
    range.collapse(true);
    const selection = win.getSelection() as Selection;
    selection.removeAllRanges();
    selection.addRange(range);
    doc.dispatchEvent(new win.Event("selectionchange"));
  }
  function select(id: string, from: number, to: number): void {
    const cell = byId(id);
    const range = doc.createRange();
    range.setStart(cell.firstChild as Node, from);
    range.setEnd(cell.firstChild as Node, to);
    const selection = win.getSelection() as Selection;
    selection.removeAllRanges();
    selection.addRange(range);
    doc.dispatchEvent(new win.Event("selectionchange"));
  }
  function type(id: string): void {
    byId(id).dispatchEvent(new win.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: "x" }));
    doc.dispatchEvent(new win.Event("selectionchange"));
  }
  function runFrames(): number {
    const before = reads;
    frames.splice(0).forEach(run => { run(0); });
    return reads - before;
  }
  return {
    win, doc, byId, frames, dispose, caret, select, type, runFrames,
    reads: () => reads,
    moveLine: (top: number) => { lineTop = top; },
    moveBox: (top: number, height: number) => { boxAt = [top, height]; },
    openList: (open: boolean) => { listOpen = open; }
  };
}

test("caret toolbar mount: a selection change places the toolbar over the box at once, relative to its field", () => {
  const p = page();
  p.caret("cell1", 5);
  assert.equal(p.frames.length, 0, "a selection change does not wait for a frame");
  const bar = p.byId("bar1");
  assert.equal(bar.style.getPropertyValue("--caret-x"), "0px");
  assert.equal(bar.style.getPropertyValue("--caret-y"), "-36px");
  assert.equal(bar.hasAttribute("data-caret-placed"), true);
  assert.equal(bar.hasAttribute("data-caret-below"), false);
  p.dispose();
});

test("caret toolbar mount: a newly focused field keeps its toolbar hidden until the next frame places it", () => {
  const p = page();
  const bar = p.byId("bar1");
  p.moveBox(70, 900);
  for (const [top, placed] of [[400, "-2px"], [90, "48px"]] as const) {
    p.byId("cell1").focus();
    assert.equal(bar.hasAttribute("data-caret-pending"), true);
    p.moveLine(top);
    const range = p.doc.createRange();
    range.setStart(p.byId("cell1").firstChild as Node, 5);
    range.collapse(true);
    (p.win.getSelection() as Selection).removeAllRanges();
    (p.win.getSelection() as Selection).addRange(range);
    assert.ok(p.runFrames() > 0, "the frame places it without waiting for selectionchange");
    assert.equal(bar.hasAttribute("data-caret-pending"), false);
    assert.equal(bar.style.getPropertyValue("--caret-y"), placed);
    p.byId("cell1").blur();
  }
  p.dispose();
});

test("caret toolbar mount: focus with no caret in the field shows the toolbar after a frame", () => {
  const p = page();
  (p.win.getSelection() as Selection).removeAllRanges();
  p.byId("cell1").dispatchEvent(new p.win.FocusEvent("focusin", { bubbles: true }));
  assert.equal(p.byId("bar1").hasAttribute("data-caret-pending"), true);
  p.runFrames();
  assert.equal(p.byId("bar1").hasAttribute("data-caret-pending"), false);
  p.dispose();
});

test("caret toolbar mount: focus coming back from the toolbar, and focus on a phone, hide nothing", () => {
  const p = page();
  p.byId("cell1").dispatchEvent(new p.win.FocusEvent("focusin", { bubbles: true, relatedTarget: p.byId("bar1").querySelector("button") }));
  assert.equal(p.byId("bar1").hasAttribute("data-caret-pending"), false);
  p.dispose();
  const phone = page({ narrow: true });
  phone.byId("cell1").focus();
  assert.equal(phone.byId("bar1").hasAttribute("data-caret-pending"), false);
  phone.dispose();
});

test("caret toolbar mount: a cell redrawn under the typing keeps its new toolbar hidden", () => {
  const p = page();
  p.caret("cell1", 5);
  p.type("cell1");
  const bar = p.byId("bar1");
  const fresh = bar.cloneNode(true) as HTMLElement;
  fresh.removeAttribute("data-typing");
  bar.replaceWith(fresh);
  p.byId("cell1").dispatchEvent(new p.win.FocusEvent("focusin", { bubbles: true }));
  assert.equal(fresh.hasAttribute("data-typing"), true);
  p.dispose();
});

test("caret toolbar mount: scrolls and resizes within a frame place once", () => {
  const p = page();
  p.caret("cell1", 5);
  const bar = p.byId("bar1");
  assert.equal(bar.style.getPropertyValue("--caret-max-height"), "724px");
  p.win.dispatchEvent(new p.win.Event("scroll"));
  p.win.dispatchEvent(new p.win.Event("scroll"));
  Object.defineProperty(p.win, "innerHeight", { configurable: true, value: 430 });
  p.win.dispatchEvent(new p.win.Event("resize"));
  assert.equal(p.frames.length, 1);
  assert.ok(p.runFrames() > 0);
  assert.equal(bar.style.getPropertyValue("--caret-max-height"), "354px");
  p.dispose();
});

test("caret toolbar mount: a navigation key places it in the frame that draws the caret, and the selectionchange after that frame adds no second placement", () => {
  const p = page();
  p.moveBox(70, 900);
  p.caret("cell1", 5);
  const bar = p.byId("bar1");
  const cell = p.byId("cell1");
  cell.dispatchEvent(new p.win.KeyboardEvent("keydown", { key: "a", bubbles: true }));
  assert.equal(p.frames.length, 0, "a key that is not navigation schedules nothing");
  const before = p.reads();
  cell.dispatchEvent(new p.win.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  assert.equal(p.frames.length, 1);
  assert.equal(p.reads(), before, "nothing is read before the browser moves the caret");
  p.moveLine(90);
  const range = p.doc.createRange();
  range.setStart(cell.firstChild as Node, 9);
  range.collapse(true);
  (p.win.getSelection() as Selection).removeAllRanges();
  (p.win.getSelection() as Selection).addRange(range);
  assert.ok(p.runFrames() > 0);
  assert.equal(bar.style.getPropertyValue("--caret-y"), "48px", "the frame places it for the moved caret");
  const placed = p.reads();
  p.doc.dispatchEvent(new p.win.Event("selectionchange"));
  assert.equal(p.reads(), placed, "the selectionchange for that same caret places nothing");
  p.doc.dispatchEvent(new p.win.Event("selectionchange"));
  assert.ok(p.reads() > placed, "a later selectionchange places it again");
  p.dispose();
});

test("caret toolbar mount: after a scroll frame a selectionchange still places it at once", () => {
  const p = page();
  p.caret("cell1", 5);
  p.win.dispatchEvent(new p.win.Event("scroll"));
  p.runFrames();
  const before = p.reads();
  p.doc.dispatchEvent(new p.win.Event("selectionchange"));
  assert.ok(p.reads() > before);
  p.dispose();
});

test("caret toolbar mount: near the top bar it goes below the box and says so for the category strip", () => {
  const p = page();
  p.moveBox(70, 80);
  p.moveLine(80);
  p.caret("cell1", 3);
  p.runFrames();
  const bar = p.byId("bar1");
  assert.equal(bar.style.getPropertyValue("--caret-y"), "88px");
  assert.equal(bar.hasAttribute("data-caret-below"), true);
  p.moveBox(300, 80);
  p.moveLine(310);
  p.win.dispatchEvent(new p.win.Event("scroll"));
  p.runFrames();
  assert.equal(bar.hasAttribute("data-caret-below"), false, "a scroll places it again");
  p.dispose();
});

test("caret toolbar mount: typing hides it and reads no layout; a click, an arrow key or a selection brings it back", () => {
  const p = page();
  p.caret("cell1", 5);
  p.runFrames();
  const bar = p.byId("bar1");
  const before = p.reads();
  for (let i = 0; i < 5; i++) p.type("cell1");
  p.win.dispatchEvent(new p.win.Event("scroll"));
  p.win.dispatchEvent(new p.win.Event("resize"));
  assert.equal(bar.hasAttribute("data-typing"), true);
  assert.equal(p.frames.length, 0, "no placement is scheduled while typing");
  assert.equal(p.reads(), before, "typing reads no layout");
  p.byId("cell1").dispatchEvent(new p.win.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
  assert.equal(bar.hasAttribute("data-typing"), false);
  assert.ok(p.reads() > before, "coming back places it at once, where the caret now is");
  p.type("cell1");
  p.moveBox(70, 900);
  p.moveLine(90);
  p.byId("cell1").dispatchEvent(new p.win.MouseEvent("mousedown", { bubbles: true }));
  assert.equal(bar.hasAttribute("data-typing"), false, "a click");
  assert.equal(bar.style.getPropertyValue("--caret-y"), "48px");
  p.type("cell1");
  p.select("cell1", 0, 5);
  assert.equal(bar.hasAttribute("data-typing"), false, "a selection");
  p.type("cell1");
  p.caret("cell2", 2);
  assert.equal(bar.hasAttribute("data-typing"), false, "another cell");
  p.dispose();
});

test("caret toolbar mount: arrow keys that choose in a typed tag's list leave it hidden", () => {
  const p = page();
  p.caret("cell1", 5);
  p.type("cell1");
  const bar = p.byId("bar1");
  p.openList(true);
  for (const key of ["ArrowDown", "ArrowUp"]) p.byId("cell1").dispatchEvent(new p.win.KeyboardEvent("keydown", { key, bubbles: true }));
  assert.equal(bar.hasAttribute("data-typing"), true);
  p.byId("cell1").dispatchEvent(new p.win.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
  assert.equal(bar.hasAttribute("data-typing"), false, "a key the list does not take brings it back as before");
  p.type("cell1");
  assert.equal(bar.hasAttribute("data-typing"), true);
  p.openList(false);
  p.byId("cell1").dispatchEvent(new p.win.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  assert.equal(bar.hasAttribute("data-typing"), false, "with the list closed an arrow key brings it back");
  p.dispose();
});

test("caret toolbar mount: an open category strip keeps its toolbar where it is", () => {
  const p = page();
  p.caret("cell1", 5);
  p.runFrames();
  const bar = p.byId("bar1");
  bar.setAttribute("data-tags-open", "true");
  p.moveBox(70, 900);
  p.win.dispatchEvent(new p.win.Event("resize"));
  assert.equal(p.runFrames(), 0);
  assert.equal(bar.style.getPropertyValue("--caret-y"), "-36px");
  p.dispose();
});

test("caret toolbar mount: phones keep the strip above the box", () => {
  const p = page({ narrow: true });
  p.byId("bar1").setAttribute("data-caret-below", "");
  const before = p.reads();
  p.caret("cell1", 5);
  p.win.dispatchEvent(new p.win.Event("resize"));
  p.runFrames();
  assert.equal(p.reads(), before, "nothing is measured");
  assert.equal(p.byId("bar1").hasAttribute("data-caret-placed"), false);
  assert.equal(p.byId("bar1").hasAttribute("data-caret-below"), false);
  p.dispose();
});

test("caret toolbar mount: beforeinput stopped during document capture still hides the toolbar with no layout reads", () => {
  const p = page();
  p.caret("cell1", 5);
  const block = (event: Event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  p.doc.addEventListener("beforeinput", block, true);
  try {
    const before = p.reads();
    p.type("cell1");
    p.type("cell1");
    assert.equal(p.byId("bar1").hasAttribute("data-typing"), true);
    assert.equal(p.reads(), before);
  } finally {
    p.doc.removeEventListener("beforeinput", block, true);
    p.dispose();
  }
});

test("caret toolbar mount: dispose removes its listeners, its frame and the typing mark", () => {
  const p = page();
  p.caret("cell1", 5);
  p.type("cell1");
  assert.equal(p.byId("bar1").hasAttribute("data-typing"), true);
  p.dispose();
  p.dispose();
  assert.equal(p.byId("bar1").hasAttribute("data-typing"), false);
  p.caret("cell1", 3);
  p.type("cell1");
  assert.equal(p.frames.length, 0);
  assert.equal(p.byId("bar1").hasAttribute("data-typing"), false);
});
