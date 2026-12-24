import "../../../src/test/_dom.mjs";
import { test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { migrateRows } from "../../../src/core/migrate.ts";
import type { ValidatedDocument } from "../../../src/core/document/validated.ts";
import { productionReaders } from "../../../src/bootstrap/document-ports.ts";
import { cellOf } from "../../../src/bootstrap/richtext.ts";
import { paintTargetOverlay, startTarget, targetOverlayParts } from "../../../src/features/rundown/target.ts";
import { renderRundown, rundownLayout, startRundown } from "../../../src/features/rundown/rundown.ts";
import { rundownTicks } from "../../../src/features/rundown/ticks.ts";
import type { RundownPorts } from "../../../src/features/rundown/ports.ts";
import { fakeActions, fakeDocument, fakeEdits, fakeNotices, fakePreferenceChanges } from "../fakes.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";

Object.assign(globalThis, { requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} });

const SENTENCE = "The harbour was quiet when the first boat came in, and nobody on the quay said a word about it.";
const LABEL_PX = 60;
const WIDTHS = [900, 800, 700, 640, 520, 400, 300, 200, 400, 800];

function script(status: string, target?: number, repeat = 1): ValidatedDocument {
  const long = Array.from({ length: repeat }, () => SENTENCE).join(" ");
  return migrateRows({
    title: "Resize",
    targetSeconds: target,
    sections: [{ id: "s1", name: "Open", firstSceneId: "a" }, { id: "s2", name: "Harbour", firstSceneId: "c" }],
    rows: [
      { id: "a", audioText: long, status },
      { id: "b", audioText: long + " " + SENTENCE },
      { id: "c", audioText: long }
    ]
  }, fakeMigration().ports);
}

function setup(t: TestContext, doc: ValidatedDocument, labelShown = true) {
  document.body.innerHTML = '<div id="rundown"><div class="rundown-sections"></div><div class="rundown-ruler"></div>' +
    '<div class="rundown-track"><div class="rundown-blocks"></div><div id="rundown-overlay" class="rundown-overlay"></div><div class="rundown-playhead"></div></div></div>';
  const track = document.querySelector<HTMLElement>(".rundown-track") as HTMLElement;
  let width = 800;
  Object.defineProperty(track, "clientWidth", { configurable: true, get: () => width });
  const held = { labelShown };
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth");
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
    configurable: true,
    get(this: HTMLElement) { return this.classList.contains("rd-target-label") && held.labelShown ? LABEL_PX : 0; }
  });
  t.after(() => { if (original) Object.defineProperty(HTMLElement.prototype, "offsetWidth", original); else Reflect.deleteProperty(HTMLElement.prototype, "offsetWidth"); });
  const source = fakeDocument(doc);
  const ports: RundownPorts = {
    document: source.document,
    text: { cellOf, productionReaders, cacheSeal: ((value: unknown) => value) as RundownPorts["text"]["cacheSeal"] },
    rowDrag: { dragging: () => null, end: () => {} },
    cells: { moveRow: () => {} },
    actions: fakeActions().actions,
    minimized: { rundownMin: () => false, setRundownMin: () => {} },
    changes: fakePreferenceChanges().changes
  };
  const owner = startRundown(ports);
  const target = startTarget({ document: source.document, edits: fakeEdits().edits, notices: fakeNotices().notices, documentSetting: () => null });
  t.after(() => { target.dispose(); owner.dispose(); });
  const resize = (next: number): void => { width = next; renderRundown(); paintTargetOverlay(); };
  width = 333;
  renderRundown();
  const rebuild = (fresh: ValidatedDocument, other: ValidatedDocument): void => {
    source.replace(other);
    renderRundown();
    source.replace(fresh);
    renderRundown();
  };
  return { source, held, resize, rebuild };
}

const blocks = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(".rd-block")];
const marks = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(".rundown-ruler > *")];
const boxes = (els: readonly HTMLElement[]): string[] => els.map((el) => el.style.left + " " + el.style.width + " " + el.textContent);
const px = (el: HTMLElement | undefined, side: "left" | "width"): number => parseFloat(el?.style[side] ?? "NaN");

function expectedMarks(): string[] {
  const view = rundownLayout();
  return rundownTicks(view.spanSeconds, view.pxPerSecond, view.width, view.x).flatMap((tick) => [
    (tick.major ? "rd-tick is-major" : "rd-tick") + " " + tick.x + "px ",
    ...(tick.label ? ["rd-label " + (tick.x + 4) + "px " + tick.label] : [])
  ]);
}

const actualMarks = (): string[] => marks().map((el) => el.className + " " + el.style.left + " " + el.textContent);

test("rundown resize: blocks, scene labels and ruler marks are where a fresh build puts them at every width", (t) => {
  const { resize, rebuild } = setup(t, script("todo", undefined, 8));
  const tickCounts = new Set<number>();
  const labelCounts = new Set<number>();
  for (const width of WIDTHS) {
    resize(width);
    const movedBlocks = boxes(blocks());
    const movedSections = boxes([...document.querySelectorAll<HTMLElement>(".rd-section")]);
    const movedMarks = actualMarks();
    assert.equal(movedBlocks.length, 3);
    assert.deepEqual(movedMarks, expectedMarks());
    tickCounts.add(marks().filter((el) => el.classList.contains("rd-tick")).length);
    labelCounts.add(marks().filter((el) => el.classList.contains("rd-label")).length);
    const all = blocks();
    all.forEach((block, i) => {
      assert.ok(px(block, "width") > 0);
      const next = all[i + 1];
      if (next) assert.ok(Math.abs(px(next, "left") - px(block, "left") - px(block, "width") - 2) < 0.2);
    });
    const sections = [...document.querySelectorAll<HTMLElement>(".rd-section")];
    assert.equal(sections.length, 2);
    const span = (from: number, to: number): { left: number; width: number } => {
      const a = all[from] as HTMLElement;
      const b = all[to] as HTMLElement;
      return { left: px(a, "left"), width: Math.round((px(b, "left") + px(b, "width") - px(a, "left")) * 10) / 10 };
    };
    [span(0, 1), span(2, 2)].forEach((want, i) => {
      assert.equal(px(sections[i], "left"), want.left);
      assert.equal(Math.round(px(sections[i], "width") * 10) / 10, want.width);
    });
    rebuild(script("todo", undefined, 8), script("shot", undefined, 8));
    assert.deepEqual(boxes(blocks()), movedBlocks);
    assert.deepEqual(boxes([...document.querySelectorAll<HTMLElement>(".rd-section")]), movedSections);
  }
  assert.ok(tickCounts.size > 1, "the sweep crosses a tick threshold " + JSON.stringify([...tickCounts]));
  assert.ok(labelCounts.size > 1, "the sweep crosses a label threshold " + JSON.stringify([...labelCounts]));
});

test("rundown resize: narrowing the strip moves the beat blocks and ruler marks it already has", (t) => {
  const { resize } = setup(t, script("todo"));
  resize(800);
  const first = blocks();
  const firstMarks = marks();
  const lefts = first.map((block) => block.style.left);
  assert.equal(first.length, 3);
  assert.ok(firstMarks.length > 0);
  resize(790);
  const second = blocks();
  const secondMarks = marks();
  assert.equal(second.length, first.length);
  second.forEach((block, i) => assert.equal(block, first[i]));
  assert.equal(secondMarks.length, firstMarks.length);
  secondMarks.forEach((mark, i) => assert.equal(mark, firstMarks[i]));
  assert.notDeepEqual(second.map((block) => block.style.left), lefts);
});

test("rundown resize: a block keeps focus while the strip is resized", (t) => {
  const { resize } = setup(t, script("todo"));
  resize(800);
  const second = blocks()[1] as HTMLElement;
  second.focus();
  assert.equal(document.activeElement, second);
  resize(780);
  assert.equal(document.activeElement, second);
});

test("rundown resize: a change to what a block says still rebuilds it", (t) => {
  const { source, resize } = setup(t, script("todo"));
  resize(800);
  const before = blocks();
  assert.ok(!before[0]?.classList.contains("is-shot"));
  source.replace(script("shot"));
  resize(790);
  const after = blocks();
  assert.equal(after.length, before.length);
  assert.notEqual(after[0], before[0]);
  assert.ok(after[0]?.classList.contains("is-shot"));
});

test("rundown resize: the target line follows the strip to where its layout puts it, without being rebuilt", (t) => {
  const { resize } = setup(t, script("todo", 30, 3));
  resize(800);
  const line = document.querySelector<HTMLElement>(".rd-target-line");
  const label = document.querySelector<HTMLElement>(".rd-target-label");
  assert.ok(line && label);
  for (const width of [700, 520, 400, 600]) {
    resize(width);
    const view = rundownLayout();
    const parts = targetOverlayParts(view.totalSeconds, 30, view.x);
    assert.ok(parts);
    assert.equal(document.querySelector(".rd-target-line"), line);
    assert.equal(document.querySelector(".rd-target-label"), label);
    assert.equal(line.style.left, parts.lineX + "px");
    assert.equal(label.style.left, parts.lineX + "px");
    const hatch = document.querySelector<HTMLElement>(".rd-target-hatch");
    if (parts.hatch) {
      assert.equal(hatch?.style.left, parts.hatch.left + "px");
      assert.equal(hatch?.style.width, parts.hatch.width + "px");
    }
    assert.equal(label.classList.contains("is-right"), parts.lineX < LABEL_PX + 4);
  }
});

test("rundown resize: a target label first built while the strip is hidden is measured again once it is shown", (t) => {
  const { held, resize } = setup(t, script("todo", 2, 6), false);
  resize(800);
  const line = document.querySelector<HTMLElement>(".rd-target-line");
  const label = document.querySelector<HTMLElement>(".rd-target-label");
  assert.ok(line && label);
  held.labelShown = true;
  resize(700);
  assert.equal(document.querySelector(".rd-target-label"), label);
  assert.ok(parseFloat(label.style.left) < LABEL_PX + 4, "the target sits closer to the start than the label is wide " + label.style.left + " " + label.className + " hatch=" + String(!!document.querySelector(".rd-target-hatch")) + " total=" + rundownLayout().totalSeconds);
  assert.equal(label.classList.contains("is-right"), true);
});

function lensFixture(t: TestContext, doc?: ValidatedDocument, reducedMotion = true) {
  const make = (count: number): ValidatedDocument => migrateRows({ rows: Array.from({ length: count }, (_, i) => ({
    id: "lens" + i, audioText: "Beat " + i, lengthSeconds: i % 2 ? 180 : 2
  })) }, fakeMigration().ports);
  const frames: FrameRequestCallback[] = [];
  t.mock.method(globalThis, "requestAnimationFrame", (callback: FrameRequestCallback) => { frames.push(callback); return 1; });
  const previous = Object.getOwnPropertyDescriptor(window, "matchMedia");
  Object.defineProperty(window, "matchMedia", { configurable: true, value: (query: string) => ({ matches: reducedMotion && query.includes("reduced-motion") }) });
  t.after(() => { if (previous) Object.defineProperty(window, "matchMedia", previous); else Reflect.deleteProperty(window, "matchMedia"); });
  const env = setup(t, doc ?? make(30));
  let now = 1000;
  const draw = (check?: () => void): void => {
    for (let i = 0; frames.length && i < (reducedMotion ? 20 : 200); i++) { now += 16; frames.shift()?.(now); check?.(); }
    assert.equal(frames.length, 0);
  };
  const move = (x: number, check?: () => void): void => {
    document.querySelector(".rundown-track")?.dispatchEvent(new window.MouseEvent("pointermove", { bubbles: true, clientX: x }));
    draw(check);
  };
  env.resize(800);
  move(50);
  move(300);
  return { ...env, make, move, draw };
}

test("Index recomputes a stationary pointer's mapping when the strip is resized", (t) => {
  const { resize, move, draw } = lensFixture(t);
  resize(400);
  draw();
  const resized = boxes(blocks());
  move(300);
  assert.deepEqual(boxes(blocks()), resized, "an identical pointer event must not change the resized lens");
});

test("Index keeps the pointed beat and every remaining beat reachable after shrinking past the entry point", (t) => {
  const { resize, move, draw } = lensFixture(t);
  document.querySelector(".rundown-track")?.dispatchEvent(new window.Event("pointerleave"));
  draw();
  resize(1300);
  move(1000);
  move(300);
  const beatAt = (x: number): number => blocks().findIndex((b) => x >= px(b, "left") && x < px(b, "left") + px(b, "width"));
  const pointed = beatAt(300);
  assert.ok(pointed >= 0);
  resize(800);
  assert.equal(beatAt(300), pointed, "resize leaves the drawn beat under the pointer");
  draw();
  assert.equal(beatAt(300), pointed, "settling preserves the pointed beat");
  const reached = new Set<number>();
  for (let x = 300; x < 800; x++) { move(x); reached.add(beatAt(x)); }
  for (let i = pointed; i < 30; i++) assert.ok(reached.has(i), "beat " + i + " stays reachable before the right edge");
  move(300);
  resize(200);
  draw();
  reached.clear();
  for (let x = 0; x < 200; x++) { move(x); reached.add(beatAt(x)); }
  for (let i = 0; i < 30; i++) assert.ok(reached.has(i), "beat " + i + " stays reachable when resize clips the pointer");
});

test("Index pointer entry keeps the beat drawn by a keyboard-expanded lens", (t) => {
  const { move, draw } = lensFixture(t);
  document.querySelector(".rundown-track")?.dispatchEvent(new window.Event("pointerleave"));
  draw();
  const focused = blocks()[14] as HTMLElement;
  t.mock.method(focused, "matches", (selector: string) => selector === ":focus-visible");
  focused.dispatchEvent(new window.FocusEvent("focusin", { bubbles: true }));
  draw();
  const target = blocks()[16] as HTMLElement;
  const x = px(target, "left") + px(target, "width") / 2;
  assert.ok(x > 0 && x < 800, "the keyboard lens draws the target inside the strip");
  move(x);
  assert.ok(x >= px(target, "left") && x < px(target, "left") + px(target, "width"),
    "beat 16 stays under the pointer after the entry animation settles");
});

test("Index restarts hold-to-open after a beat-count repaint under a stationary pointer", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { source, make, draw } = lensFixture(t);
  source.replace(make(31));
  renderRundown();
  draw();
  t.mock.timers.tick(950);
  draw();
  assert.equal(document.getElementById("rundown")?.classList.contains("is-held"), true);
});

test("Index holds every block where the lens drew it when a beat's status changes under the pointer", (t) => {
  const make = (shotAt: number): ValidatedDocument => migrateRows({ rows: Array.from({ length: 30 }, (_, i) => ({
    id: "lens" + i, audioText: "Beat " + i, lengthSeconds: i % 2 ? 180 : 2, status: i === shotAt ? "shot" : "todo"
  })) }, fakeMigration().ports);
  const { source, draw } = lensFixture(t, make(-1));
  const places = (): string[] => blocks().map((el) => el.style.left + " " + el.style.width + " " + el.classList.contains("keep-num"));
  const before = places(), was = blocks();
  source.replace(make(9));
  renderRundown();
  assert.deepEqual(places(), before, "before the next frame");
  draw();
  assert.deepEqual(places(), before, "after the lens settles");
  assert.deepEqual(blocks().flatMap((el, i) => el === was[i] ? [] : [i]), [9], "only the changed beat's block is new");
});

test("Index keeps suite 102's beat 16 under a stationary pointer throughout the keyboard handoff", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const words = (n: number): string => Array.from({ length: n }, (_, i) => "word" + i % 7).join(" ");
  const doc = migrateRows({ rows: Array.from({ length: 80 }, (_, i) => ({
    id: "r" + i,
    visualText: i % 5 === 0 ? "B-roll: shot " + i + "<br>B-roll: another " + i : "Visual " + i,
    audioText: i === 40 ? "" : "Scene " + i + " opens " + words(i % 9 === 4 ? 4 : 10 + (i * 7) % 28),
    status: i % 4 === 0 ? "shot" : i % 4 === 1 ? "ready" : "todo"
  })) }, fakeMigration().ports);
  const { resize, draw, move } = lensFixture(t, doc, false);
  document.querySelector(".rundown-track")?.dispatchEvent(new window.Event("pointerleave"));
  draw();
  resize(1300);
  const preceding = blocks()[13] as HTMLElement;
  t.mock.method(preceding, "matches", (selector: string) => selector === ":focus-visible");
  preceding.dispatchEvent(new window.FocusEvent("focusin", { bubbles: true }));
  draw();
  const focused = blocks()[14] as HTMLElement;
  t.mock.method(focused, "matches", (selector: string) => selector === ":focus-visible");
  focused.dispatchEvent(new window.FocusEvent("focusin", { bubbles: true }));
  draw();
  const target = blocks()[16] as HTMLElement;
  const x = px(target, "left") + px(target, "width") / 2;
  assert.ok(x > 0 && x < 1300);
  const check = (): void => assert.ok(x >= px(target, "left") && x < px(target, "left") + px(target, "width"),
    "the stationary pointer must still click beat 16 on every frame");
  move(x, check);
  move(x);
  t.mock.timers.tick(950);
  draw(check);
});

test("Index keeps beat 6 under a stationary pointer after entering at 1297 and shrinking to 800", (t) => {
  const { resize, move, draw } = lensFixture(t, undefined, false);
  document.querySelector(".rundown-track")?.dispatchEvent(new window.Event("pointerleave"));
  draw();
  resize(1300);
  move(1297);
  move(300);
  const beatAt = (x: number): number => blocks().findIndex((b) => x >= px(b, "left") && x < px(b, "left") + px(b, "width"));
  assert.equal(beatAt(300), 6);
  resize(800);
  assert.equal(beatAt(300), 6, "the beat is unchanged before the resize animation");
  draw(() => assert.equal(beatAt(300), 6, "every settling frame must preserve the beat under the stationary pointer"));
  move(300);
  assert.equal(beatAt(300), 6, "a repeated pointer event must preserve the anchor");
});

test("a keyboard-focused block stays inside the track at either end of the strip (#1894 item 7)", (t) => {
  const doc = migrateRows({ rows: Array.from({ length: 20 }, (_, i) => ({
    id: "k" + i, audioText: "Beat " + i, lengthSeconds: i % 2 ? 180 : 2
  })) }, fakeMigration().ports);
  const { resize, draw } = lensFixture(t, doc);
  document.querySelector(".rundown-track")?.dispatchEvent(new window.Event("pointerleave"));
  draw();
  resize(1058);
  draw();
  const focus = (i: number): void => {
    const block = blocks()[i] as HTMLElement;
    t.mock.method(block, "matches", (selector: string) => selector === ":focus-visible");
    block.dispatchEvent(new window.FocusEvent("focusin", { bubbles: true }));
    draw();
  };
  for (const i of [10, 0, 1, 0, 19, 18, 19, 0, 19]) {
    focus(i);
    const block = blocks()[i] as HTMLElement;
    const left = px(block, "left"), right = left + px(block, "width");
    assert.ok(left >= 0 && right <= 1058, "block " + (i + 1) + " is drawn at [" + left + ", " + right + "] in a 1058px track");
    assert.ok(px(block, "width") >= 90, "block " + (i + 1) + " is still opened by the lens");
  }
});

test("only one block is a Tab stop after a re-render while a block has keyboard focus (#1894 item 8)", (t) => {
  const make = (shotAt: number): ValidatedDocument => migrateRows({ rows: Array.from({ length: 8 }, (_, i) => ({
    id: "t" + i, audioText: "Beat " + i, lengthSeconds: 20, status: i === shotAt ? "shot" : "todo"
  })) }, fakeMigration().ports);
  const { source, resize } = setup(t, make(-1));
  resize(800);
  const key = (key: string): void => {
    const at = document.activeElement as HTMLElement;
    at.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true }));
  };
  (blocks()[0] as HTMLElement).focus();
  key("ArrowRight");
  key("ArrowRight");
  key("ArrowRight");
  assert.equal(document.activeElement, blocks()[3]);
  source.replace(make(5));
  renderRundown();
  assert.equal(document.activeElement?.getAttribute("data-row"), "t3", "focus comes back to block 4");
  key("ArrowRight");
  assert.equal(document.activeElement?.getAttribute("data-row"), "t4");
  const stops = blocks().filter((b) => b.tabIndex === 0).map((b) => b.getAttribute("data-row"));
  assert.deepEqual(stops, ["t4"]);
});

test("Index keeps a held beat open while the pointer moves inside its expanded block", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { move, draw } = lensFixture(t);
  document.querySelector(".rundown-track")?.dispatchEvent(new window.Event("pointerleave"));
  draw();
  const target = blocks()[18] as HTMLElement;
  const x = px(target, "left") + px(target, "width") / 2;
  move(x);
  t.mock.timers.tick(950);
  draw();
  assert.equal(document.getElementById("rundown")?.classList.contains("is-held"), true);
  assert.ok(x + 20 < px(target, "left") + px(target, "width"));
  move(x + 20);
  assert.equal(document.getElementById("rundown")?.classList.contains("is-held"), true);
  assert.ok(x + 20 >= px(target, "left") && x + 20 < px(target, "left") + px(target, "width"));
});
