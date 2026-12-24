import { test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { jsdomWindow } from "../features/editing/jsdom.mjs";
import { followTypedCaret, keepCaretInView } from "../../src/bootstrap/wiring/follow-typed-caret.ts";

const WINDOW = 800;

async function page(t: TestContext) {
  const win = jsdomWindow('<!doctype html><div class="topbar"></div><div id="rows"><div class="cell-editable" tabindex="0">words</div></div><input id="other">') as unknown as Window & typeof globalThis;
  const names = ["window", "document", "Element", "getComputedStyle"] as const;
  const before = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
  names.forEach((name) => Object.defineProperty(globalThis, name, {
    configurable: true, writable: true,
    value: name === "window" ? win : name === "getComputedStyle" ? win.getComputedStyle.bind(win) : win[name]
  }));
  const view = Object.assign(new win.EventTarget(), { height: WINDOW, offsetTop: 0, scale: 1 });
  Object.defineProperty(win, "innerHeight", { configurable: true, value: WINDOW });
  Object.defineProperty(win, "visualViewport", { configurable: true, value: view });
  const frames: FrameRequestCallback[] = [];
  win.requestAnimationFrame = (run) => frames.push(run);
  win.cancelAnimationFrame = () => {};
  const cell = win.document.querySelector<HTMLElement>(".cell-editable") as HTMLElement;
  const scrolled: number[] = [];
  Object.defineProperty(win.document.documentElement, "scrollBy", {
    configurable: true, value: (to: ScrollToOptions) => { scrolled.push(to.top as number); }
  });
  const at = { top: 640, bottom: 664 };
  win.document.createRange().constructor.prototype.getBoundingClientRect = () => ({ ...at, width: 1, height: at.bottom - at.top });
  cell.focus();
  win.document.getSelection()?.collapse(cell.firstChild, 2);
  const stop = followTypedCaret(win);
  await Promise.resolve();
  t.after(() => {
    stop();
    names.forEach((name, i) => {
      const was = before[i];
      if (was) Object.defineProperty(globalThis, name, was);
      else Reflect.deleteProperty(globalThis, name);
    });
    win.close();
  });
  const resize = (height: number) => {
    view.height = height;
    view.dispatchEvent(new win.Event("resize"));
    for (const run of frames.splice(0)) run(0);
  };
  return { win, view, cell, at, scrolled, resize };
}

test("a caret behind the on-screen keyboard is scrolled above it", async (t) => {
  const p = await page(t);
  p.view.height = 508;
  keepCaretInView(p.cell);
  assert.deepEqual(p.scrolled, [188]);
});

test("a visual viewport the browser has moved down is measured from where it starts", async (t) => {
  const p = await page(t);
  p.view.height = 508;
  p.view.offsetTop = 100;
  keepCaretInView(p.cell);
  assert.deepEqual(p.scrolled, [88]);
});

test("a pinch-zoomed page is measured by the window, as before", async (t) => {
  const p = await page(t);
  p.view.height = 400;
  p.view.scale = 2;
  keepCaretInView(p.cell);
  assert.deepEqual(p.scrolled, []);
});

test("the keyboard opening over an editing box brings the caret above it", async (t) => {
  const p = await page(t);
  p.resize(508);
  assert.deepEqual(p.scrolled, [188]);
});

test("a viewport that grows again, or equals the window, moves nothing", async (t) => {
  const p = await page(t);
  p.at.top = 900;
  p.at.bottom = 924;
  p.resize(WINDOW);
  p.resize(508);
  assert.deepEqual(p.scrolled, [448]);
  p.resize(600);
  p.resize(WINDOW);
  assert.deepEqual(p.scrolled, [448]);
});

const pinch = (p: Awaited<ReturnType<typeof page>>, height: number, scale: number) => {
  p.view.scale = scale;
  p.resize(height / scale);
};

test("pinching in and out with no keyboard moves nothing", async (t) => {
  const p = await page(t);
  p.at.top = 900;
  p.at.bottom = 924;
  for (const scale of [1.005, 1.5, 2, 1.005, 1]) pinch(p, WINDOW, scale);
  assert.deepEqual(p.scrolled, []);
});

test("pinching in and out with the keyboard open does not bring a scrolled-away page back to the caret", async (t) => {
  const p = await page(t);
  p.resize(508);
  p.scrolled.length = 0;
  p.at.top = 900;
  p.at.bottom = 924;
  for (const scale of [1.005, 1.5, 2, 1.01, 1]) pinch(p, 508, scale);
  assert.deepEqual(p.scrolled, []);
});

test("the keyboard opening for another field leaves the script where it is", async (t) => {
  const p = await page(t);
  p.win.document.getElementById("other")?.focus();
  p.resize(508);
  assert.deepEqual(p.scrolled, []);
});
