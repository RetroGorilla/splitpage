import test from "node:test";
import assert from "node:assert/strict";
import { mountScriptPlace } from "../../../src/features/panels/script-place.ts";
import { viewHarness } from "../view-harness.ts";

function setup() {
  const h = viewHarness();
  const frames = new Map<number, FrameRequestCallback>();
  let serial = 0;
  h.window.requestAnimationFrame = (run: FrameRequestCallback) => { frames.set(++serial, run); return serial; };
  h.window.cancelAnimationFrame = (id) => { frames.delete(id); };
  Object.defineProperty(h.window, "scrollY", { value: 200 });
  h.window.scrollBy = h.log("scroll");
  for (const el of h.document.querySelectorAll("#root, .topbar-row")) el.getAnimations = () => [];
  const row = h.document.createElement("div");
  row.className = "row";
  h.el("rows").replaceChildren(row);
  let top = 0;
  row.getBoundingClientRect = () => ({ top, bottom: top + 100, height: 100 } as DOMRect);
  return { ...h, frames, shift: () => { top += 20; }, mount: () => mountScriptPlace(h.window),
    advance: () => { const jobs = [...frames.values()]; frames.clear(); jobs.forEach((run) => run(0)); }
  };
}

test("script place: registers the same routes once per mount and removes them on dispose", () => {
  const h = setup();
  h.assertRemount(() => [h.mount()], [
    ["window", "wheel", "B", true],
    ["window", "touchmove", "B", true],
    ["window", "keydown", "C"],
    ["window", "resize"],
    ["document", "scroll", "C", true],
    ["document", "selectionchange"],
    ["document", "focusin"]
  ]);
  h.window.close();
});

for (const event of ["wheel", "touchmove", "keydown"]) {
  test("script place: " + event + " releases an active hold", () => {
    const h = setup();
    const owner = h.mount();
    owner.holdScriptPlace();
    assert.equal(h.frames.size, 1);
    h.shift();
    h.advance();
    assert.deepEqual(h.calls, [{ name: "scroll", args: [0, 20] }]);
    assert.equal(h.frames.size, 1);
    h.fire(h.window, event);
    h.shift();
    h.advance();
    assert.deepEqual(h.calls, [{ name: "scroll", args: [0, 20] }]);
    assert.equal(h.frames.size, 0);
    owner.dispose();
    assert.equal(h.entries.length, 0);
    h.window.close();
  });
}

test("script place: a held place can be put back at once and names the beat it keeps", () => {
  const h = setup();
  const owner = h.mount();
  assert.equal(owner.putScriptPlace(), null);
  owner.holdScriptPlace();
  h.shift();
  assert.equal(owner.putScriptPlace(), h.el("rows").firstElementChild);
  assert.deepEqual(h.calls, [{ name: "scroll", args: [0, 20] }]);
  owner.dispose();
  h.window.close();
});

test("script place: remeasure the line on each frame and fall back to the cell fraction without a line", () => {
  const h = setup();
  const owner = h.mount();
  const el = h.el("rows").firstElementChild;
  assert.ok(el);
  let y: number | null = 15;
  owner.holdScriptPlace({ el, y: 50, frac: 0.5, measureY: () => y });
  assert.equal(owner.putScriptPlace(), el);
  y = 55;
  h.advance();
  y = null;
  h.shift();
  h.advance();
  assert.deepEqual(h.calls, [
    { name: "scroll", args: [0, -35] },
    { name: "scroll", args: [0, 5] },
    { name: "scroll", args: [0, 20] }
  ]);
  owner.dispose();
  h.window.close();
});

test("script place: opening records the gutter and dispose cancels an active animation", () => {
  const h = setup();
  const owner = h.mount();
  owner.sidePanelOpening(true);
  assert.equal(h.document.documentElement.style.getPropertyValue("--page-gutter"), h.window.innerWidth + "px");
  assert.equal(h.frames.size, 1);
  owner.dispose();
  owner.dispose();
  assert.equal(h.frames.size, 0);
  assert.equal(h.entries.length, 0);
  h.shift();
  h.advance();
  assert.deepEqual(h.calls, []);
  h.window.close();
});
