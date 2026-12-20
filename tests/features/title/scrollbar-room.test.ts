import { test } from "node:test";
import assert from "node:assert/strict";
import { measureScrollbar, mountScrollbarRoom } from "../../../src/features/title/scrollbar-room.ts";
import { viewHarness } from "../view-harness.ts";

function scrollbarOf(h: ReturnType<typeof viewHarness>, width: () => number): { probes: () => number } {
  let probes = 0;
  const proto = h.window.HTMLElement.prototype;
  Object.defineProperty(proto, "offsetWidth", { configurable: true, get(this: HTMLElement) { if (this.style.overflowY === "scroll") probes++; return this.style.overflowY === "scroll" ? 100 : 0; } });
  Object.defineProperty(proto, "clientWidth", { configurable: true, get(this: HTMLElement) { return this.style.overflowY === "scroll" ? 100 - width() : 0; } });
  return { probes: () => probes };
}

test("the scroll bar's width is read off a hidden probe that is removed again", (t) => {
  const h = viewHarness();
  t.after(() => { h.window.close(); });
  let width = 10;
  const seen = scrollbarOf(h, () => width);
  const children = h.document.body.children.length;
  assert.equal(measureScrollbar(h.document), 10);
  assert.equal(seen.probes(), 1);
  assert.equal(h.document.body.children.length, children, "the probe leaves nothing behind");
  width = 0;
  assert.equal(measureScrollbar(h.document), 0, "an overlay scroll bar takes no room");
  width = -3;
  assert.equal(measureScrollbar(h.document), 0);
});

test("mounting sets --scrollbar-size, a resize at a new pixel ratio measures again, and dispose takes it away", (t) => {
  const h = viewHarness();
  t.after(() => { h.window.close(); });
  let width = 10;
  const seen = scrollbarOf(h, () => width);
  const root = h.document.documentElement;
  const mounted = mountScrollbarRoom(h.window);
  assert.equal(root.style.getPropertyValue("--scrollbar-size"), "10px");
  width = 12;
  const settled = seen.probes();
  h.window.dispatchEvent(new h.window.Event("resize"));
  assert.equal(seen.probes(), settled, "a resize at the same pixel ratio adds no probe to the page");
  assert.equal(root.style.getPropertyValue("--scrollbar-size"), "10px");
  Object.defineProperty(h.window, "devicePixelRatio", { configurable: true, value: 1.25 });
  h.window.dispatchEvent(new h.window.Event("resize"));
  assert.equal(root.style.getPropertyValue("--scrollbar-size"), "12px", "zooming the page changes the bar's width");
  mounted.refresh();
  assert.equal(seen.probes(), settled + 2, "an explicit refresh always measures");
  mounted.dispose();
  mounted.dispose();
  assert.equal(root.style.getPropertyValue("--scrollbar-size"), "");
  const probes = seen.probes();
  h.window.dispatchEvent(new h.window.Event("resize"));
  assert.equal(seen.probes(), probes, "no measuring after dispose");
  assert.equal(root.style.getPropertyValue("--scrollbar-size"), "");
});

test("without a ResizeObserver, a resize reads the top bar's height", (t) => {
  const h = viewHarness();
  t.after(() => { h.window.close(); });
  scrollbarOf(h, () => 10);
  const topbar = h.document.querySelector<HTMLElement>(".topbar");
  assert.ok(topbar);
  let height = 144;
  Object.defineProperty(topbar, "offsetHeight", { configurable: true, get: () => height });
  (h.window as unknown as { ResizeObserver: unknown }).ResizeObserver = undefined;
  const mounted = mountScrollbarRoom(h.window);
  t.after(mounted.dispose);
  assert.equal(h.document.body.style.getPropertyValue("--topbar-height"), "144px");
  height = 76;
  h.window.dispatchEvent(new h.window.Event("resize"));
  assert.equal(h.document.body.style.getPropertyValue("--topbar-height"), "76px");
});

test("--topbar-height follows the top bar's height through its observer, not resizes, and dispose takes it away", (t) => {
  const h = viewHarness();
  t.after(() => { h.window.close(); });
  scrollbarOf(h, () => 10);
  const topbar = h.document.querySelector<HTMLElement>(".topbar");
  assert.ok(topbar);
  let height = 144;
  Object.defineProperty(topbar, "offsetHeight", { configurable: true, get: () => height });
  const observed: { callback: () => void; targets: Element[]; disconnected: boolean }[] = [];
  class FakeObserver {
    entry: { callback: () => void; targets: Element[]; disconnected: boolean };
    constructor(callback: () => void) { this.entry = { callback, targets: [], disconnected: false }; observed.push(this.entry); }
    observe(target: Element): void { this.entry.targets.push(target); }
    disconnect(): void { this.entry.disconnected = true; }
  }
  (h.window as unknown as { ResizeObserver: unknown }).ResizeObserver = FakeObserver;
  const mounted = mountScrollbarRoom(h.window);
  assert.equal(h.document.body.style.getPropertyValue("--topbar-height"), "144px");
  assert.equal(observed.length, 1);
  assert.deepEqual(observed[0]?.targets, [topbar]);
  height = 118;
  observed[0]?.callback();
  assert.equal(h.document.body.style.getPropertyValue("--topbar-height"), "118px", "condensing the top bar moves the scroll bar's start");
  height = 76;
  h.window.dispatchEvent(new h.window.Event("resize"));
  assert.equal(h.document.body.style.getPropertyValue("--topbar-height"), "118px", "a resize forces no read of the top bar's height");
  observed[0]?.callback();
  assert.equal(h.document.body.style.getPropertyValue("--topbar-height"), "76px");
  mounted.dispose();
  assert.equal(observed[0]?.disconnected, true);
  assert.equal(h.document.body.style.getPropertyValue("--topbar-height"), "");
  height = 144;
  observed[0]?.callback();
  assert.equal(h.document.body.style.getPropertyValue("--topbar-height"), "", "no measuring after dispose");
});
