import "../../../src/test/_dom.mjs";
import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { withBeatSlide, withFoldMotion, withRowMotion } from "../../../src/features/rows/row-motion.ts";
import { endRowSlide } from "../../../src/features/rows/row-slide.ts";

interface Played {
  readonly node: Element;
  readonly frames: Keyframe[];
  readonly options: KeyframeAnimationOptions;
  readonly animation: { cancelled: boolean; onfinish: (() => void) | null };
}

const VIEW = 1000;

function setup(t: TestContext, reduced = false) {
  const played: Played[] = [], shadows: ShadowRoot[] = [], heights = new Map<Element, number>();
  let scroll = 0, reads = 0;
  const page = document.createElement("div");
  page.id = "root";
  page.innerHTML = '<div id="rows"></div><div class="add-row-bar"></div>';
  document.body.append(page);
  const rowsEl = page.querySelector("#rows") as HTMLElement, bar = page.querySelector(".add-row-bar") as HTMLElement;
  heights.set(bar, 50);
  const proto = Element.prototype as unknown as Record<string, unknown>;
  const saved = { animate: proto.animate, rect: proto.getBoundingClientRect, shadow: proto.attachShadow };
  proto.animate = function (this: Element, frames: Keyframe[], options: KeyframeAnimationOptions) {
    const animation = { cancelled: false, onfinish: null, playState: "running", cancel() { this.cancelled = true; } };
    played.push({ node: this, frames, options, animation });
    return animation;
  };
  proto.getBoundingClientRect = function (this: Element) {
    reads++;
    let top = 100 - scroll;
    for (const el of [...rowsEl.children, bar]) {
      if (el === this) break;
      top += heights.get(el) ?? 0;
    }
    const height = heights.get(this) ?? 0;
    return { top, bottom: top + height, left: 0, width: 800, height } as DOMRect;
  };
  proto.attachShadow = function (this: Element, init: ShadowRootInit) {
    assert.equal(init.mode, "closed");
    const shadow = (saved.shadow as Element["attachShadow"]).call(this, init);
    Object.defineProperty(shadow, "adoptedStyleSheets", { writable: true, value: [] });
    shadows.push(shadow);
    return shadow;
  };
  const sheets = globalThis as { CSSStyleSheet?: unknown };
  sheets.CSSStyleSheet = class { replaceSync(): void { return; } };
  const win = window as unknown as { matchMedia?: unknown; innerHeight: number; scrollY: number };
  win.matchMedia = () => ({ matches: reduced });
  Object.defineProperty(win, "innerHeight", { configurable: true, writable: true, value: VIEW });
  Object.defineProperty(win, "scrollY", { configurable: true, get: () => scroll });
  Object.defineProperty(document, "hidden", { configurable: true, value: false });
  t.after(() => {
    endRowSlide();
    if (saved.animate === undefined) delete proto.animate; else proto.animate = saved.animate;
    proto.getBoundingClientRect = saved.rect;
    proto.attachShadow = saved.shadow;
    delete sheets.CSSStyleSheet;
    delete win.matchMedia;
    delete (document as unknown as { hidden?: boolean }).hidden;
    page.remove();
  });
  const add = (kind: string, id: string, height: number): Element => {
    const el = document.createElement("div");
    el.className = kind === "scene" ? "section-header" : "row";
    el.setAttribute(kind === "scene" ? "data-section-id" : "data-id", id);
    if (kind === "beat") el.innerHTML = `<div class="cell-editable" id="cell-${id}" contenteditable="true" tabindex="0">${id}</div>`;
    heights.set(el, height);
    rowsEl.append(el);
    return el;
  };
  const steps = (node: Element | null) => played.filter(p => p.node === node).map(p => p.frames.map(f => f.transform ?? f.opacity));
  const layer = (): HTMLElement | null => page.querySelector(":scope > [inert]");
  return { rowsEl, bar, heights, played, shadows, add, steps, layer, page,
    scrollTo(y: number) { scroll = y; }, reads: () => reads, resetReads() { reads = 0; } };
}

function script(h: ReturnType<typeof setup>, beats = 3, height = 100) {
  const one = h.add("scene", "s1", 40);
  const inside = Array.from({ length: beats }, (_, i) => h.add("beat", "a" + (i + 1), height));
  const two = h.add("scene", "s2", 40), after = h.add("beat", "b1", height);
  const toggle = (): void => {
    withFoldMotion("s1", () => {
      withRowMotion(h.rowsEl, () => {
        if (inside[0]?.isConnected) for (const el of inside) el.remove(); else one.after(...inside);
      });
    });
  };
  return { one, inside, two, after, toggle };
}

test("folding a scene slides what follows along the edge that closes its beats", t => {
  const h = setup(t), s = script(h);
  s.toggle();
  assert.equal(h.rowsEl.querySelectorAll(".row").length, 1, "the beats are gone from the page at once");
  for (const el of [s.two, s.after, h.bar]) assert.deepEqual(h.steps(el), [["translateY(300px)", "translateY(0px)"]]);
  assert.deepEqual(h.steps(s.one), []);
  const frame = h.layer();
  assert.deepEqual([frame?.style.top, frame?.style.height, frame?.style.overflow], ["140px", "300px", "hidden"]);
  assert.deepEqual(h.steps(frame), [["translateY(0px)", "translateY(-300px)"]]);
  const content = h.shadows[0]?.querySelector("#rows > div") as Element;
  assert.deepEqual(h.steps(content), [["translateY(0px)", "translateY(300px)"]], "the closing beats keep their place");
  assert.equal(new Set(h.played.map(p => JSON.stringify(p.options))).size, 1);
  assert.equal(h.played[0]?.options.duration, 180);
});

test("the picture of the closing beats is out of reach and holds nothing to focus or edit", t => {
  const h = setup(t), s = script(h);
  document.documentElement.setAttribute("data-tag-icons", "");
  t.after(() => document.documentElement.removeAttribute("data-tag-icons"));
  s.toggle();
  assert.equal(h.shadows[0]?.querySelector("#root")?.hasAttribute("data-tag-icons"), true, "the page's settings reach the picture");
  const copies = h.shadows[0]?.querySelectorAll(".row") ?? [];
  assert.equal(copies.length, 3);
  assert.equal(h.layer()?.shadowRoot, null);
  assert.equal(h.layer()?.getAttribute("aria-hidden"), "true");
  assert.equal(h.shadows[0]?.querySelector("[tabindex], [contenteditable], [id^=cell]"), null);
  assert.equal((s.inside[0] as Element).querySelectorAll("[tabindex][contenteditable][id]").length, 1, "the beat itself is untouched");
});

test("unfolding is the reverse, and the real beats are in the page from the start", async t => {
  const h = setup(t), s = script(h);
  s.toggle();
  h.played.length = 0;
  s.toggle();
  assert.equal(h.rowsEl.querySelectorAll(".row").length, 4);
  for (const el of [s.two, s.after, h.bar]) assert.deepEqual(h.steps(el), [["translateY(-300px)", "translateY(0px)"]]);
  for (const el of s.inside) assert.deepEqual(h.steps(el), [[0, 0]]);
  assert.deepEqual(h.steps(h.layer()), [["translateY(-300px)", "translateY(0px)"]]);
  (s.inside[0] as Element).setAttribute("data-time", "0:16");
  await Promise.resolve();
  assert.equal(h.shadows[1]?.querySelector(".row")?.getAttribute("data-time"), "0:16", "what the paint adds later is in the picture");
});

test("a scene of 200 beats costs no more reads and copies than one of 12, and slides only across the screen", t => {
  const cost: number[][] = [];
  for (const beats of [12, 200]) {
    const h = setup(t), s = script(h, beats);
    h.resetReads();
    s.toggle();
    cost.push([h.reads(), h.shadows[0]?.querySelectorAll(".row").length ?? 0]);
    assert.deepEqual(h.steps(s.two), [["translateY(860px)", "translateY(0px)"]], "from the edge of the screen");
    h.played.length = 0; h.resetReads();
    s.toggle();
    cost.push([h.reads(), h.played.length]);
    assert.deepEqual(h.steps(s.two), [[`translateY(${-beats * 100}px)`, `translateY(${860 - beats * 100}px)`]]);
    endRowSlide();
    h.page.remove();
  }
  assert.deepEqual(cost[0], cost[2]);
  assert.deepEqual(cost[1], cost[3]);
});

test("a page that scrolls when the scene closes takes the scenes above along", t => {
  const h = setup(t), above = h.add("beat", "z1", 400), s = script(h);
  h.scrollTo(200);
  withFoldMotion("s1", () => {
    withRowMotion(h.rowsEl, () => { for (const el of s.inside) el.remove(); h.scrollTo(50); });
  });
  for (const el of [above, s.one]) assert.deepEqual(h.steps(el), [["translateY(-150px)", "translateY(0px)"]]);
  assert.deepEqual(h.steps(s.two), [["translateY(150px)", "translateY(0px)"]]);
});

for (const [name, act] of [
  ["a press", () => window.dispatchEvent(new window.Event("pointerdown"))],
  ["a key", () => window.dispatchEvent(new window.Event("keydown"))],
  ["typed text", () => window.dispatchEvent(new window.Event("beforeinput"))]
] as const) test("the slide ends at once on " + name, t => {
  const h = setup(t), s = script(h);
  s.toggle();
  act();
  assert.ok(h.played.every(p => p.animation.cancelled));
  assert.equal(h.layer(), null);
});

test("the slide ends on focus in a cell or a scroll, not on focus on the fold button or a scroll that changes nothing", t => {
  const h = setup(t), s = script(h);
  s.toggle();
  s.two.innerHTML = '<button class="section-fold"></button>';
  (s.two.firstElementChild as HTMLElement).focus();
  window.dispatchEvent(new window.Event("scroll"));
  assert.ok(h.layer());
  (s.after.querySelector(".cell-editable") as HTMLElement).focus();
  assert.equal(h.layer(), null);
  s.toggle();
  assert.ok(h.layer());
  h.scrollTo(40);
  window.dispatchEvent(new window.Event("scroll"));
  assert.equal(h.layer(), null);
});

test("a second fold, any repaint and a co-writer's repaint end the slide before they draw", t => {
  const h = setup(t), s = script(h);
  s.toggle();
  s.toggle();
  assert.equal(h.page.querySelectorAll(":scope > [inert]").length, 1);
  for (const peer of [false, true]) {
    if (!h.layer()) s.toggle();
    let shown = true;
    withRowMotion(h.rowsEl, () => { shown = !!h.layer(); }, peer);
    assert.equal(shown, false);
  }
});

test("the last animation to finish takes the picture away", t => {
  const h = setup(t), s = script(h);
  s.toggle();
  h.played.at(-1)?.animation.onfinish?.();
  assert.equal(h.layer(), null);
  assert.ok(h.played.every(p => p.animation.cancelled));
});

test("a scene off the screen and reduced motion fold without a slide", t => {
  const h = setup(t), s = script(h);
  h.scrollTo(2000);
  s.toggle();
  assert.equal(h.played.length, 0);
  const still = setup(t, true), other = script(still);
  other.toggle();
  assert.equal(still.rowsEl.querySelectorAll(".row").length, 1);
  withBeatSlide(still.rowsEl, () => { still.heights.set(other.one, 80); return null; });
  assert.equal(still.played.length, 0);
});

test("beats slide from their old places around the held one, and cover no text while they grow", t => {
  const h = setup(t);
  const beats = Array.from({ length: 6 }, (_, i) => h.add("beat", "a" + i, 100));
  const held = beats[2] as Element;
  h.scrollTo(100);
  const resize = (height: number, scroll: number) => (): Element => {
    for (const el of beats) h.heights.set(el, height);
    h.scrollTo(scroll);
    return held.firstElementChild as Element;
  };
  withBeatSlide(h.rowsEl, resize(60, 20));
  assert.deepEqual(h.steps(held), []);
  assert.deepEqual(beats.map(el => h.steps(el)[0]?.[0]), ["translateY(-80px)", "translateY(-40px)", undefined, "translateY(40px)", "translateY(80px)", "translateY(120px)"]);
  assert.ok(h.played.every(p => !("clipPath" in (p.frames[0] as Keyframe))));
  h.played.length = 0;
  withBeatSlide(h.rowsEl, resize(100, 100));
  const cut = (el: Element | undefined) => h.played.find(p => p.node === el)?.frames.map(f => f.clipPath);
  assert.deepEqual(cut(held), ["inset(-100vh -100vw 40px -100vw)", "inset(-100vh -100vw 0px -100vw)"], "the held beat gives way too, but does not move");
  assert.deepEqual(h.steps(held), [[undefined, undefined]]);
  assert.deepEqual(h.steps(beats[3] as Element), [["translateY(-40px)", "translateY(0px)"]]);
});

test("a beat that comes onto the screen moves with its neighbour, and a change of nothing plays nothing", t => {
  const h = setup(t);
  const beats = Array.from({ length: 30 }, (_, i) => h.add("beat", "a" + i, 100));
  h.resetReads();
  withBeatSlide(h.rowsEl, () => { for (const el of beats) h.heights.set(el, 50); return null; });
  assert.deepEqual(h.steps(beats[8] as Element), [["translateY(400px)", "translateY(0px)"]]);
  assert.deepEqual(h.steps(beats[15] as Element), [["translateY(400px)", "translateY(0px)"]]);
  assert.deepEqual(h.steps(beats[18] as Element), []);
  h.played.length = 0;
  withBeatSlide(h.rowsEl, () => null);
  assert.equal(h.played.length, 0);
});
