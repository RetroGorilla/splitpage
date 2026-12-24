import "../../../src/test/_dom.mjs";
import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { holdCards } from "../../../src/features/comments/list-repaint.ts";
import { holdTiles } from "../../../src/features/packaging/tile-motion.ts";

interface Played {
  readonly node: Element;
  readonly frames: Record<string, unknown>[];
}

const proto = Element.prototype as unknown as { animate?: unknown; getBoundingClientRect: () => DOMRect };
const win = window as unknown as { matchMedia?: unknown };
const frames: FrameRequestCallback[] = [];

function nextFrame(): void {
  for (const run of frames.splice(0)) run(0);
}

function setup(t: TestContext, reduced = false): Played[] {
  const played: Played[] = [];
  const animate = proto.animate, rect = proto.getBoundingClientRect;
  proto.animate = function (this: Element, frames: Record<string, unknown>[]) {
    played.push({ node: this, frames });
    return {};
  };
  proto.getBoundingClientRect = function (this: Element) {
    const at = this.parentElement ? Array.from(this.parentElement.children).indexOf(this) : 0;
    return { top: at * 100, left: 0, width: 100, height: 80 } as DOMRect;
  };
  win.matchMedia = (query: string) => ({ matches: reduced && query.includes("reduce") });
  Object.defineProperty(document, "hidden", { configurable: true, value: false });
  const frame = window.requestAnimationFrame;
  window.requestAnimationFrame = (run: FrameRequestCallback) => { frames.push(run); return 0; };
  t.after(() => {
    frames.length = 0;
    window.requestAnimationFrame = frame;
    delete (document as unknown as { hidden?: boolean }).hidden;
    if (animate === undefined) delete proto.animate;
    else proto.animate = animate;
    proto.getBoundingClientRect = rect;
    delete win.matchMedia;
    document.body.replaceChildren();
  });
  return played;
}

function card(id: string): string {
  return '<div class="comment-card" data-id="' + id + '"><button id="b-' + id + '" data-action="toggle-resolve">Resolve</button></div>';
}

function list(ids: readonly string[]): HTMLElement {
  const el = document.body.appendChild(document.createElement("div"));
  el.innerHTML = ids.map(card).join("");
  return el;
}

test("a resolved card fades as a layer with no hooks left and the next one slides up", (t) => {
  const played = setup(t);
  const el = list(["c1", "c2"]);
  const play = holdCards(window, el);
  el.innerHTML = card("c2");
  play([{ id: "c1", resolved: true }, { id: "c2", resolved: false }]);
  assert.equal(played.length, 0);
  holdCards(window, el)([{ id: "c1", resolved: true }, { id: "c2", resolved: false }]);
  nextFrame();
  const leaving = el.querySelector<HTMLElement>(".comment-leaving") as HTMLElement;
  assert.equal(leaving.inert, true);
  assert.equal(leaving.querySelector("[id], [data-action]"), null);
  assert.equal(leaving.hasAttribute("data-id"), false);
  assert.equal(el.querySelectorAll(".comment-card").length, 1);
  assert.deepEqual(played.map(p => p.node), [el.firstElementChild, leaving]);
  assert.equal(played[0]?.frames[0]?.transform, "translate(0px, 100px)");
  assert.deepEqual(played[1]?.frames.map(f => f.opacity), [1, 0]);
});

test("a deleted card leaves the same way; a card a filter hides does not", (t) => {
  const played = setup(t);
  const el = list(["c1", "c2"]);
  let play = holdCards(window, el);
  el.innerHTML = card("c2");
  play([{ id: "c1", resolved: false }, { id: "c2", resolved: false }]);
  nextFrame();
  assert.equal(played.length, 0);
  play = holdCards(window, el);
  el.innerHTML = "";
  play([{ id: "c1", resolved: false }]);
  nextFrame();
  assert.equal(el.querySelectorAll(".comment-leaving").length, 1);
});

test("no card moves with reduced motion", (t) => {
  const played = setup(t, true);
  const el = list(["c1", "c2"]);
  const play = holdCards(window, el);
  el.innerHTML = card("c2");
  play([{ id: "c2" }]);
  nextFrame();
  assert.equal(played.length, 0);
  assert.equal(el.children.length, 1);
});

function grid(ids: readonly string[]): HTMLElement {
  const el = document.body.appendChild(document.createElement("div"));
  el.innerHTML = ids.map(id => '<article class="pk-tile" data-id="' + id + '"><span class="pk-tile-letter"></span></article>').join("");
  return el;
}

test("reordered thumbnails slide and their slot letters are carried back; the dragged one does not move", (t) => {
  const played = setup(t);
  const el = grid(["a", "b", "c"]);
  const first = el.children[0] as HTMLElement;
  first.classList.add("is-dragging");
  const play = holdTiles(window, el);
  el.append(first);
  play();
  assert.deepEqual(played.map(p => p.node.closest("[data-id]")?.getAttribute("data-id")), ["b", "b", "c", "c"]);
  assert.equal(played[0]?.frames[0]?.transform, "translate(0px, 100px)");
  assert.equal(played[1]?.frames[0]?.transform, "translate(0px, -100px)");
});

test("a repaint that keeps the order, or adds or removes a thumbnail, moves nothing", (t) => {
  const played = setup(t);
  const el = grid(["a", "b"]);
  holdTiles(window, el)();
  const play = holdTiles(window, el);
  el.firstElementChild?.remove();
  play();
  assert.equal(played.length, 0);
});
