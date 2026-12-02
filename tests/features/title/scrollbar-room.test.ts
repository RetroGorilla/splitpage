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

test("mounting sets --scrollbar-size, a resize measures again, and dispose takes it away", (t) => {
  const h = viewHarness();
  t.after(() => { h.window.close(); });
  let width = 10;
  const seen = scrollbarOf(h, () => width);
  const root = h.document.documentElement;
  const mounted = mountScrollbarRoom(h.window);
  assert.equal(root.style.getPropertyValue("--scrollbar-size"), "10px");
  width = 12;
  h.window.dispatchEvent(new h.window.Event("resize"));
  assert.equal(root.style.getPropertyValue("--scrollbar-size"), "12px");
  mounted.dispose();
  mounted.dispose();
  assert.equal(root.style.getPropertyValue("--scrollbar-size"), "");
  const probes = seen.probes();
  h.window.dispatchEvent(new h.window.Event("resize"));
  assert.equal(seen.probes(), probes, "no measuring after dispose");
  assert.equal(root.style.getPropertyValue("--scrollbar-size"), "");
});
