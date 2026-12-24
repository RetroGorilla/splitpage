import test from "node:test";
import assert from "node:assert/strict";
import { jsdomWindow } from "../editing/jsdom.mjs";
import { createTagOccurrenceEditor } from "../../../src/features/tags/occurrence-editor.ts";

const win = jsdomWindow() as unknown as Window & typeof globalThis;
Object.assign(globalThis, { window: win, document: win.document });

function fixture() {
  document.body.innerHTML = '<div class="topbar"></div><div id="root"><div id="rows"><div class="cell-editable" contenteditable="true" tabindex="0">' +
    'before <span class="tag-anchor" data-tag-cat="prop" data-tag-name="Lamp" contenteditable="false">lamp</span> after</div></div></div>';
  const tag = document.querySelector(".tag-anchor") as HTMLElement;
  const place = { left: 800, top: 300 };
  const rect = () => new win.DOMRect(place.left, place.top, 40, 20);
  tag.getBoundingClientRect = rect;
  tag.getClientRects = () => [rect()] as unknown as DOMRectList;
  (document.querySelector(".topbar") as HTMLElement).getBoundingClientRect = () => new win.DOMRect(0, 0, 1000, 100);
  Object.defineProperty(win, "innerWidth", { configurable: true, value: 1000 });
  Object.defineProperty(win, "innerHeight", { configurable: true, value: 700 });

  const frames = new Map<number, FrameRequestCallback>();
  let serial = 0;
  win.requestAnimationFrame = callback => { frames.set(++serial, callback); return serial; };
  win.cancelAnimationFrame = id => { frames.delete(id); };
  const frame = () => { const due = [...frames.values()]; frames.clear(); due.forEach(callback => { callback(0); }); };
  const observed = new Set<Element>();
  let report = () => {};
  win.ResizeObserver = class implements ResizeObserver {
    constructor(callback: ResizeObserverCallback) { report = () => { callback([], this); }; }
    observe(target: Element): void { observed.add(target); }
    unobserve(target: Element): void { observed.delete(target); }
    disconnect(): void { observed.clear(); }
  };
  let running: Animation[] = [];
  document.getAnimations = () => running;
  const moving = (target: Element, endTime = 180) => {
    running = [{ playState: "running", effect: { target, getComputedTiming: () => ({ endTime }) } } as unknown as Animation];
  };

  const editor = createTagOccurrenceEditor({ choose: () => {}, settle: () => {} });
  const button = document.getElementById("tag-edit-action") as HTMLButtonElement;
  const mouse = (target: Element, type: string) => target.dispatchEvent(new win.MouseEvent(type, { bubbles: true, cancelable: true }));
  mouse(tag, "mousedown");
  mouse(tag, "mouseup");
  frame();
  return { tag, place, button, editor, frames, frame, observed, resize: () => { report(); }, moving, still: () => { running = []; }, mouse };
}

test("Edit tag moves with its tag when the cell or anything around it resizes", () => {
  const h = fixture();
  try {
    assert.equal(h.button.style.left, "800px");
    assert.ok([".cell-editable", "#rows", "#root", "body"].every(name => h.observed.has(document.querySelector(name) as Element)));
    h.place.left = 597;
    h.resize();
    assert.equal(h.button.style.left, "597px");
    h.place.top = 340;
    win.dispatchEvent(new win.Event("resize"));
    h.frame();
    assert.equal(h.button.style.top, "366px");
  } finally { h.editor.dispose(); }
  assert.equal(h.observed.size, 0);
  assert.equal(h.frames.size, 0);
});

test("Edit tag follows an ancestor's animation to its end, and no endless one", () => {
  const h = fixture();
  try {
    h.moving(document.getElementById("rows") as Element);
    document.dispatchEvent(new win.Event("scroll"));
    for (const top of [290, 270, 260]) {
      h.place.top = top;
      h.frame();
      assert.equal(h.button.style.top, top + 26 + "px");
    }
    h.still();
    h.frame();
    assert.equal(h.frames.size, 0);
    h.moving(document.getElementById("rows") as Element, Infinity);
    document.dispatchEvent(new win.Event("scroll"));
    h.frame();
    assert.equal(h.frames.size, 0);
  } finally { h.editor.dispose(); }
});

test("a press on Edit tag starts the edit though the tag moves before the release", () => {
  const h = fixture();
  try {
    h.mouse(h.button, "mousedown");
    h.place.left = 597;
    h.resize();
    win.getSelection()?.removeAllRanges();
    document.dispatchEvent(new win.Event("selectionchange"));
    assert.equal(h.button.hidden, false);
    assert.equal(h.button.style.left, "800px");
    h.mouse(h.button, "mouseup");
    h.mouse(h.button, "click");
    assert.equal(h.tag.hasAttribute("data-tag-editing"), true);
    assert.equal(h.button.textContent, "Done");
    assert.equal(h.button.style.left, "597px");
  } finally { h.editor.dispose(); }
});

test("nothing is watched or listened for once the edit is done", () => {
  const h = fixture();
  try {
    h.mouse(h.button, "click");
    assert.ok(h.observed.size > 0);
    h.editor.finish();
    assert.equal(h.button.hidden, true);
    assert.equal(h.observed.size, 0);
    document.dispatchEvent(new win.Event("scroll"));
    win.dispatchEvent(new win.Event("resize"));
    assert.equal(h.frames.size, 0);
  } finally { h.editor.dispose(); }
});

test("Edit tag goes out of sight with its tag and comes back with it", () => {
  const h = fixture();
  const scrollTo = (top: number) => { h.place.top = top; document.dispatchEvent(new win.Event("scroll")); h.frame(); };
  try {
    scrollTo(60);
    assert.equal(h.button.hasAttribute("data-tag-away"), true);
    scrollTo(720);
    assert.equal(h.button.hasAttribute("data-tag-away"), true);
    scrollTo(200);
    assert.equal(h.button.hasAttribute("data-tag-away"), false);
    assert.equal(h.button.hidden, false);
  } finally { h.editor.dispose(); }
});
