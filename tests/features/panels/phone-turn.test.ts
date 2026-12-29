import test from "node:test";
import assert from "node:assert/strict";
import { mountScriptPlace } from "../../../src/features/panels/script-place.ts";
import { viewHarness } from "../view-harness.ts";

const TOPBAR = 100;
const PORTRAIT = { width: 390, height: 844, beat: 300 };
const LANDSCAPE = { width: 844, height: 390, beat: 120 };
type Screen = typeof PORTRAIT;

function setup({ touch = true, beats = 60 } = {}) {
  const h = viewHarness();
  const { window, document } = h;
  const frames = new Map<number, FrameRequestCallback>();
  let serial = 0;
  let screen: Screen = PORTRAIT;
  let keyboard = 0;
  let read = 0;
  const scroll = { page: 0, writer: 0 };
  const box = (top: number, height: number) => new window.DOMRect(0, top, screen.width, height);
  const define = (target: object, name: string, get: () => unknown) => {
    Object.defineProperty(target, name, { configurable: true, get });
  };
  window.requestAnimationFrame = run => { frames.set(++serial, run); return serial; };
  window.cancelAnimationFrame = id => { frames.delete(id); };
  window.matchMedia = query => ({ matches: touch && query === "(pointer: coarse)" }) as MediaQueryList;
  define(document.documentElement, "clientWidth", () => { read++; return screen.width; });
  define(window, "innerHeight", () => screen.height);
  define(window, "scrollY", () => scroll.page);
  define(window, "visualViewport", () => ({ scale: 1, offsetTop: 0, height: screen.height - keyboard }));
  window.scrollBy = ((_x: number, by: number) => { scroll.page += by; }) as typeof window.scrollBy;
  for (const el of document.querySelectorAll("#root, .topbar-row")) el.getAnimations = () => [];
  const at = (selector: string, rect: () => DOMRect) => {
    const el = document.querySelector<HTMLElement>(selector);
    assert.ok(el, selector);
    el.getBoundingClientRect = rect;
    return el;
  };
  at(".topbar", () => box(0, TOPBAR));
  at(".phone-bar", () => screen.width <= 760 ? box(screen.height - 72, 72) : box(0, 0));
  const scroller = at("#writer-scroll", () => box(TOPBAR, screen.height - TOPBAR));
  define(scroller, "scrollTop", () => scroll.writer);
  scroller.scrollBy = ((_x: number, by: number) => { scroll.writer += by; }) as typeof scroller.scrollBy;

  const fill = (list: HTMLElement, name: string, offset: () => number) => {
    list.replaceChildren(...Array.from({ length: beats }, (_, i) => {
      const beat = document.createElement("div");
      beat.className = name;
      beat.setAttribute("data-id", "b" + i);
      beat.innerHTML = '<div class="cell-editable" tabindex="0">Beat ' + i + "</div>";
      beat.getBoundingClientRect = () => { read++; return box(TOPBAR + i * screen.beat - offset(), screen.beat); };
      return beat;
    }));
  };
  fill(h.el("rows"), "row", () => scroll.page);
  h.el("writer-doc").tabIndex = 0;
  fill(h.el("writer-doc"), "wr-beat", () => scroll.writer);
  window.Range.prototype.getBoundingClientRect = function (this: Range) {
    const beat = this.startContainer.nodeType === 3 ? this.startContainer.parentElement?.closest("[data-id]") : null;
    return beat ? box(beat.getBoundingClientRect().top + 10, 20) : box(0, 0);
  };

  // why: this DOM lays nothing out, so a measured child says how far down its beat its line is
  window.Range.prototype.getClientRects = function (this: Range) {
    const child = this.startContainer.childNodes[this.startOffset];
    const down = child instanceof window.Element ? child.getAttribute("data-down") : null;
    const beat = child?.parentElement?.closest("[data-id]");
    return (down && beat ? [box(beat.getBoundingClientRect().top + Number(down) * screen.beat, 20)] : []) as unknown as DOMRectList;
  };

  const beatTop = (list: string, i: number) => document.querySelector("#" + list + ' [data-id="b' + i + '"]')?.getBoundingClientRect().top ?? NaN;
  const settle = () => {
    for (let i = 0; frames.size; i++) {
      assert.ok(i < 50, "the page comes to rest");
      const jobs = [...frames.values()];
      frames.clear();
      jobs.forEach(run => { run(0); });
    }
  };
  return { ...h, frames, scroll, settle, beatTop, owner: mountScriptPlace(window),
    reads: () => read,
    keyboard(height: number) { keyboard = height; },
    scrollTo(list: "page" | "writer", y: number) {
      scroll[list] = y;
      (list === "page" ? document : scroller).dispatchEvent(new window.Event("scroll"));
      settle();
    },
    write(i: number, list = "rows") {
      const cell = document.querySelector<HTMLElement>("#" + list + ' [data-id="b' + i + '"] .cell-editable');
      const text = cell?.firstChild;
      assert.ok(cell && text);
      (list === "rows" ? cell : h.el("writer-doc")).focus();
      window.getSelection()?.collapse(text, 2);
      h.fire(document, "selectionchange");
      settle();
    },
    turn(next: Screen) { screen = next; h.fire(window, "resize"); },
    end() { this.owner.dispose(); assert.equal(h.entries.length, 0); assert.equal(frames.size, 0); window.close(); }
  };
}

for (const list of ["page", "writer"] as const) {
  test("phone turn: Present scrolling does not remeasure the " + list + " or lose its place", () => {
    const h = setup({ beats: 800 });
    h.el("writer").hidden = list === "page";
    h.scrollTo(list, 600 * 300);
    const before = h.reads();
    for (let i = 0; i < 10; i++) {
      h.el("prompter-scroll").dispatchEvent(new h.window.Event("scroll"));
      h.settle();
    }
    assert.equal(h.reads() - before, 0);
    h.turn(LANDSCAPE);
    h.settle();
    assert.equal(h.scroll[list], 600 * 120);
    h.end();
  });
}

test("phone turn: the beat with the caret stays on screen both ways in Split", () => {
  const h = setup();
  h.scrollTo("page", 30 * 300 - 400);
  h.write(30);
  assert.equal(h.beatTop("rows", 30), 500);
  h.turn(LANDSCAPE);
  h.settle();
  assert.equal(h.beatTop("rows", 30) + 10, 390 - 32 - 20, "a line too low for the short screen comes up to its lower edge");
  h.turn(PORTRAIT);
  h.settle();
  assert.equal(h.beatTop("rows", 30) + 10, 338);
  h.end();
});

test("phone turn: Write keeps the caret's beat in its own scroller", () => {
  const h = setup();
  h.el("writer").hidden = false;
  h.scrollTo("writer", 30 * 300 - 400);
  h.write(30, "writer-doc");
  h.turn(LANDSCAPE);
  h.settle();
  assert.equal(h.beatTop("writer-doc", 30) + 10, 338);
  assert.equal(h.scroll.page, 0);
  h.turn(PORTRAIT);
  h.settle();
  assert.equal(h.beatTop("writer-doc", 30) + 10, 338);
  h.end();
});

for (const list of ["rows", "writer-doc"] as const) {
  for (const [where, html] of [
    ["right after a tag", 'words<span class="tag-anchor" data-down="0.6">Camera</span>words'],
    ["on a blank line", 'words<br data-down="0.5"><br data-down="0.6">words']
  ] as const) {
    test("phone turn: a caret " + where + " in a beat taller than the screen stays on screen, " + list, () => {
      const h = setup();
      const scroller = list === "rows" ? "page" : "writer";
      h.el("writer").hidden = list === "rows";
      h.turn({ ...PORTRAIT, beat: 3000 });
      const cell = h.document.querySelector<HTMLElement>("#" + list + ' [data-id="b30"] .cell-editable');
      assert.ok(cell);
      cell.innerHTML = html;
      h.scrollTo(scroller, 30 * 3000 + 1800 - 400);
      (list === "rows" ? cell : h.el("writer-doc")).focus();
      h.window.getSelection()?.collapse(cell, 2);
      h.fire(h.document, "selectionchange");
      h.settle();
      assert.equal(h.beatTop(list, 30) + 1800, 500);
      h.turn({ ...LANDSCAPE, beat: 1200 });
      h.settle();
      assert.equal(h.beatTop(list, 30) + 720, 390 - 32 - 20);
      h.turn({ ...PORTRAIT, beat: 3000 });
      h.settle();
      assert.equal(h.beatTop(list, 30) + 1800, 338);
      h.end();
    });
  }
}

test("phone turn: the caret lands above the on-screen keyboard", () => {
  const h = setup();
  h.keyboard(336);
  h.scrollTo("page", 30 * 300 - 200);
  h.write(30);
  h.keyboard(180);
  h.turn(LANDSCAPE);
  h.settle();
  const top = h.beatTop("rows", 30) + 10;
  assert.ok(top >= TOPBAR && top + 20 <= 210, String(top));
  h.end();
});

test("phone turn: with nothing focused, the beat being read stays at the top", () => {
  const h = setup();
  h.scrollTo("page", 20 * 300 + 30);
  h.turn(LANDSCAPE);
  h.settle();
  assert.equal(h.scroll.page, 20 * 120 + 12);
  h.turn(PORTRAIT);
  h.settle();
  assert.equal(h.scroll.page, 20 * 300 + 30);
  h.end();
});

test("phone turn: a caret that was scrolled away stays away", () => {
  const h = setup();
  h.scrollTo("page", 30 * 300);
  h.write(30);
  h.scrollTo("page", 10 * 300);
  h.turn(LANDSCAPE);
  h.settle();
  assert.equal(h.beatTop("rows", 10), TOPBAR);
  h.end();
});

test("phone turn: a page at its very top stays there", () => {
  const h = setup();
  h.scrollTo("page", 0);
  h.turn(LANDSCAPE);
  h.settle();
  assert.equal(h.scroll.page, 0);
  h.end();
});

test("phone turn: a changed height alone moves nothing and measures no beat", () => {
  const h = setup({ beats: 200 });
  h.scrollTo("page", 30 * 300);
  h.write(30);
  const before = h.reads();
  for (const height of [800, 760, 500, 844]) h.turn({ ...PORTRAIT, height });
  assert.equal(h.frames.size, 0);
  assert.equal(h.reads() - before, 4, "each event reads the page's width once");
  assert.equal(h.scroll.page, 30 * 300);
  h.end();
});

test("phone turn: a computer's window and a tablet's turn are left alone", () => {
  for (const [touch, from, to] of [[false, PORTRAIT, LANDSCAPE], [true, { ...PORTRAIT, width: 768 }, { ...LANDSCAPE, width: 1024 }]] as const) {
    const h = setup({ touch });
    h.turn(from);
    h.scrollTo("page", 30 * 300);
    h.write(30);
    const before = h.reads();
    h.turn(to);
    if (!touch) assert.equal(h.reads(), before, "nothing is measured with a mouse");
    h.settle();
    assert.equal(h.scroll.page, 30 * 300);
    h.end();
  }
});

test("phone turn: a finger ends the hold, and the next turn starts from where it left the page", () => {
  const h = setup();
  h.scrollTo("page", 20 * 300);
  h.turn(LANDSCAPE);
  h.fire(h.window, "touchmove");
  h.settle();
  assert.equal(h.scroll.page, 20 * 300);
  h.scrollTo("page", 40 * 120);
  h.turn(PORTRAIT);
  h.settle();
  assert.equal(h.scroll.page, 40 * 300);
  h.end();
});

test("phone turn: another change that holds its own line takes over, and the next turn still works", () => {
  const h = setup();
  h.scrollTo("page", 20 * 300);
  h.turn(LANDSCAPE);
  const el = h.document.querySelector('#rows [data-id="b30"]');
  assert.ok(el);
  h.owner.holdScriptPlace({ el, y: TOPBAR, frac: 0 });
  h.settle();
  assert.equal(h.scroll.page, 30 * 120);
  h.scrollTo("page", 40 * 120);
  h.turn(PORTRAIT);
  h.settle();
  assert.equal(h.scroll.page, 40 * 300);
  h.end();
});

test("phone turn: a repainted beat is found again by its id", () => {
  const h = setup();
  h.scrollTo("page", 20 * 300);
  const old = h.document.querySelector('#rows [data-id="b20"]');
  const fresh = old?.cloneNode(true) as HTMLElement;
  fresh.getBoundingClientRect = (old as Element).getBoundingClientRect;
  h.turn(LANDSCAPE);
  old?.replaceWith(fresh);
  h.settle();
  assert.equal(h.scroll.page, 20 * 120);
  h.end();
});
