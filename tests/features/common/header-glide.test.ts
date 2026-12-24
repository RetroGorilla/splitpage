import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { jsdomWindow } from "../editing/jsdom.mjs";
import { glideHeader } from "../../../src/features/common/header-glide.ts";

function page(t: TestContext, reduced = false) {
  const window = jsdomWindow('<!doctype html><body><div class="topbar"></div><div id="rows"></div></body>') as unknown as Window & typeof globalThis;
  const previous = Object.getOwnPropertyDescriptor(globalThis, "Element");
  Object.defineProperty(globalThis, "Element", { configurable: true, writable: true, value: window.Element });
  t.after(() => { if (previous) Object.defineProperty(globalThis, "Element", previous); else Reflect.deleteProperty(globalThis, "Element"); });
  Object.defineProperty(window.document, "hidden", { value: false });
  window.matchMedia = (query: string) => ({ matches: reduced && query.includes("reduced-motion") }) as MediaQueryList;
  const topbar = window.document.querySelector(".topbar") as HTMLElement;
  const rows = window.document.getElementById("rows") as HTMLElement;
  const at = { top: 257 };
  rows.getBoundingClientRect = () => new window.DOMRect(0, at.top, 300, 80);
  const played: { target: Element; frames: Keyframe[]; animation: { id: string; cancelled: boolean } }[] = [];
  window.Element.prototype.animate = function (this: Element, frames: Keyframe[]) {
    const animation = { id: "", cancelled: false, cancel() { this.cancelled = true; } };
    played.push({ target: this, frames, animation });
    return animation as unknown as Animation;
  } as unknown as Element["animate"];
  rows.getAnimations = () => played.map(one => one.animation as unknown as Animation);
  return { topbar, rows, at, played };
}

test("glideHeader carries what is below the header from its old place, and a second change takes over", t => {
  const h = page(t);
  glideHeader(h.topbar, () => { h.at.top = 199; });
  assert.equal(h.played.length, 1);
  assert.equal(h.played[0]?.target, h.rows);
  assert.equal(h.played[0]?.frames[0]?.transform, "translate(0px, 58px) scale(1)");
  assert.equal(h.played[0]?.frames[1]?.transform, "none");
  glideHeader(h.topbar, () => { h.at.top = 257; });
  assert.equal(h.played[0]?.animation.cancelled, true);
  assert.equal(h.played[1]?.frames[0]?.transform, "translate(0px, -58px) scale(1)");
});

test("glideHeader makes the change at once with reduced motion or without a header", t => {
  const h = page(t, true);
  glideHeader(h.topbar, () => { h.at.top = 199; });
  glideHeader(null, () => { h.at.top = 257; });
  assert.equal(h.at.top, 257);
  assert.equal(h.played.length, 0);
});
