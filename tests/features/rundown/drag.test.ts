import "../../../src/test/_dom.mjs";
import { test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { migrateRows } from "../../../src/core/migrate.ts";
import type { ValidatedDocument } from "../../../src/core/document/validated.ts";
import { productionReaders } from "../../../src/bootstrap/document-ports.ts";
import { cellOf } from "../../../src/bootstrap/richtext.ts";
import { STRETCH_SETTLE_MS, renderRundown, rundownLayout, startRundown } from "../../../src/features/rundown/rundown.ts";
import { rundownTicks } from "../../../src/features/rundown/ticks.ts";
import { createRowDrag } from "../../../src/application/editing/row-drag.ts";
import type { RundownPorts } from "../../../src/features/rundown/ports.ts";
import { fakeActions, fakeDocument, fakePreferenceChanges } from "../fakes.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";

Object.assign(globalThis, { requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} });

function setup(t: TestContext, doc: ValidatedDocument, rowDrag: RundownPorts["rowDrag"] = { dragging: () => null, end: () => {} }) {
  document.body.innerHTML = '<div id="rundown"><div class="rundown-sections"></div><div class="rundown-ruler"></div>' +
    '<div class="rundown-track"><div class="rundown-blocks"></div><div class="rundown-playhead"></div></div></div>';
  let width = 333;
  Object.defineProperty(document.querySelector(".rundown-track"), "clientWidth", { configurable: true, get: () => width });
  const source = fakeDocument(doc);
  const ports: RundownPorts = {
    document: source.document,
    text: { cellOf, productionReaders, cacheSeal: ((value: unknown) => value) as RundownPorts["text"]["cacheSeal"] },
    rowDrag,
    cells: { moveRow: () => {} },
    actions: fakeActions().actions,
    minimized: { rundownMin: () => false, setRundownMin: () => {} },
    changes: fakePreferenceChanges().changes
  };
  const owner = startRundown(ports);
  t.after(() => { owner.dispose(); });
  renderRundown();
  const resize = (next: number): void => { width = next; renderRundown(); };
  const rebuild = (fresh: ValidatedDocument, other: ValidatedDocument): void => {
    source.replace(other);
    renderRundown();
    source.replace(fresh);
    renderRundown();
  };
  return { source, owner, resize, rebuild };
}

const blocks = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(".rd-block")];
const px = (el: HTMLElement, side: "left" | "width"): number => parseFloat(el.style[side]);
const actualMarks = (): string[] => [...document.querySelectorAll<HTMLElement>(".rundown-ruler > *")].map((el) => el.style.left + " " + el.textContent);

function expectedMarks(): string[] {
  const view = rundownLayout();
  return rundownTicks(view.spanSeconds, view.pxPerSecond, view.width, view.x).flatMap((tick) => [tick.x + "px ", ...(tick.label ? [(tick.x + 4) + "px " + tick.label] : [])]);
}

const shortScript = (): ValidatedDocument => migrateRows({ rows: [10, 20, 30].map((lengthSeconds, i) => ({ id: "s" + i, audioText: "Beat " + i, lengthSeconds })) }, fakeMigration().ports);
const longScript = (changed = -1): ValidatedDocument => migrateRows({ rows: Array.from({ length: 240 }, (_, i) => ({
  id: "d" + i, audioText: "Beat " + i, lengthSeconds: 3 + i % 7 * 5 + (i % 40 === 0 ? 90 : 0), status: i === changed ? "shot" : "todo"
})) }, fakeMigration().ports);

let now = 10_000;

function dragFixture(t: TestContext, doc: ValidatedDocument) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(performance, "now", () => now);
  const env = setup(t, doc);
  const wait = (ms: number): void => { now += ms; t.mock.timers.tick(ms); };
  const drag = (width: number, ms = 16): void => { wait(ms); env.resize(width); };
  wait(1000);
  return { ...env, wait, drag };
}

const resizing = (): boolean => document.body.classList.contains("is-window-resizing");

function mountRows(): HTMLElement {
  const root = document.createElement("div");
  root.id = "root";
  root.innerHTML = '<div id="rows">' + '<div class="row"></div>'.repeat(240) + '</div>';
  document.body.append(root);
  const rows = root.firstElementChild as HTMLElement;
  rows.getBoundingClientRect = () => new window.DOMRect(20, -12000, 974, 24000);
  Array.from(rows.children).forEach((child, i) => {
    child.getBoundingClientRect = () => new window.DOMRect(0, (i - 120) * 100, 1014, 100);
  });
  return rows;
}

test("rundown drag: only the viewport and its neighbours rewrap until the exact layout returns", (t) => {
  const { drag, wait } = dragFixture(t, longScript());
  const rows = mountRows();
  const cell = rows.children[120] as HTMLElement;
  cell.textContent = "Selected words";
  window.getSelection()?.selectAllChildren(cell);
  drag(1000);
  assert.equal(rows.style.getPropertyValue("--held-row-width"), "");
  drag(990);
  assert.equal(rows.style.getPropertyValue("--held-row-width"), "974px");
  assert.deepEqual([...rows.querySelectorAll(".resize-live")], [...rows.children].slice(112, 136));
  document.dispatchEvent(new window.Event("scroll"));
  assert.ok(cell.classList.contains("resize-live"), "a pending scroll from anchoring does not cancel the drag");
  drag(980);
  wait(STRETCH_SETTLE_MS);
  assert.equal(rows.style.getPropertyValue("--held-row-width"), "");
  assert.equal(rows.querySelector(".resize-live"), null);
  assert.equal(window.getSelection()?.toString(), "Selected words");
});

test("rundown drag: editing, scrolling and disposal restore distant rows immediately", (t) => {
  const { drag, wait, owner } = dragFixture(t, longScript());
  const rows = mountRows();
  for (const event of ["beforeinput", "pointerdown", "wheel", "dispose"]) {
    drag(1000);
    drag(990);
    assert.ok(rows.parentElement?.classList.contains("holds-distant-rows"));
    if (event === "dispose") owner.dispose();
    else rows.dispatchEvent(new window.Event(event, { bubbles: true }));
    assert.ok(!rows.parentElement?.classList.contains("holds-distant-rows"));
    assert.equal(rows.querySelector(".resize-live"), null);
    wait(STRETCH_SETTLE_MS);
  }
});

test("rundown drag: at the top, settling needs no anchor or gutter isolation", (t) => {
  const { drag, wait } = dragFixture(t, longScript());
  const rows = mountRows();
  const scroll = t.mock.method(window, "scrollBy", () => {});
  let reads = 0;
  Array.from(rows.children).forEach((child, i) => {
    child.getBoundingClientRect = () => {
      reads++;
      return new window.DOMRect(0, i * 100, 1014, 100);
    };
  });
  drag(1000);
  assert.equal(rows.querySelector(".resize-live"), null);
  drag(990);
  assert.ok(rows.querySelector(".resize-live"));
  assert.ok(!resizing());
  reads = 0;
  wait(STRETCH_SETTLE_MS);
  assert.equal(reads, 0);
  assert.equal(scroll.mock.callCount(), 0);
  assert.equal(rows.querySelector(".resize-live"), null);
});

test("rundown drag: settling compensates for rewrap above the viewport exactly once", (t) => {
  const { drag, wait } = dragFixture(t, longScript());
  const rows = mountRows();
  const scroll = t.mock.method(window, "scrollBy", () => {});
  drag(1000);
  drag(990);
  const anchor = rows.children[123] as HTMLElement;
  anchor.getBoundingClientRect = () => new window.DOMRect(0, anchor.classList.contains("resize-live") ? 300 : 2900, 1014, 100);
  wait(STRETCH_SETTLE_MS);
  assert.deepEqual(scroll.mock.calls.map(call => call.arguments), [[{ top: 2600, behavior: "instant" }]]);
});

test("rundown drag: wrapping nearby rows keeps the focused beat in view", (t) => {
  const { drag, wait } = dragFixture(t, longScript());
  const rows = mountRows();
  const focused = rows.children[122] as HTMLElement;
  focused.tabIndex = 0;
  focused.focus();
  const scroll = t.mock.method(window, "scrollBy", () => {});
  drag(1000);
  drag(990);
  focused.getBoundingClientRect = () => new window.DOMRect(0, 90, 1014, 100);
  window.dispatchEvent(new window.Event("resize"));
  wait(STRETCH_SETTLE_MS);
  window.dispatchEvent(new window.Event("resize"));
  assert.deepEqual(scroll.mock.calls.map(call => call.arguments), [[{ top: -110, behavior: "instant" }]]);
  assert.equal(document.activeElement, focused);
});

const places = (): string[] => blocks().map((el) => el.style.left + " " + el.style.width);
const inPixels = (): boolean => places().every((place) => /^-?[\d.]+px [\d.]+px$/.test(place));
const inShares = (): boolean => places().every((place) => /^[\d.]+% max\(2px, (calc\()?[\d.]+% - 2px\)?\)$/.test(place));

test("rundown drag: a long strip stretches with the window and settles on the pixels a fresh build gives", (t) => {
  const { wait, drag, rebuild } = dragFixture(t, longScript());
  drag(1000);
  assert.ok(inPixels() && !resizing(), "one resize is placed exactly at once");
  drag(992);
  assert.ok(inShares(), places()[0]);
  assert.ok(resizing(), "the page knows the drag is on");
  const shares = places(), kept = blocks();
  for (const width of [984, 930, 1100, 1040]) {
    drag(width);
    assert.deepEqual(places(), shares, "a further step writes no block");
    assert.deepEqual(actualMarks(), expectedMarks(), "the ruler is live");
  }
  const drawn = shares.map((place) => {
    const [left, share] = [...place.matchAll(/([\d.]+)%/g)].map((match) => Number(match[1]) / 100 * 1040) as [number, number];
    return [left, Math.max(2, share - 2)] as const;
  });
  wait(STRETCH_SETTLE_MS);
  assert.ok(inPixels() && !resizing(), "the rest of the drag puts the pixels back");
  blocks().forEach((el, i) => {
    assert.equal(el, kept[i]);
    const [left, width] = drawn[i] as readonly [number, number];
    assert.ok(Math.abs(px(el, "left") - left) < 0.06 && Math.abs(px(el, "width") - width) < 0.06, "block " + i + " was drawn at " + left + " " + width + " and rests at " + places()[i]);
  });
  const settled = places();
  rebuild(longScript(), longScript(3));
  assert.deepEqual(places(), settled);
});

test("rundown drag: steps further apart than the settling time, and short scripts, keep exact pixels", (t) => {
  const { drag, source } = dragFixture(t, longScript());
  for (const width of [1000, 990, 980]) { drag(width, STRETCH_SETTLE_MS); assert.ok(inPixels()); }
  source.replace(shortScript());
  for (const width of [900, 890, 880]) { drag(width); assert.equal(blocks().length, 3); assert.ok(inPixels() && !resizing()); }
});

test("rundown drag: a focused block keeps focus and its Tab stop through the drag", (t) => {
  const { drag, wait } = dragFixture(t, longScript());
  drag(1000);
  const block = blocks()[0] as HTMLElement;
  t.mock.method(block, "matches", () => false);
  block.focus();
  for (const width of [990, 980, 970]) drag(width);
  assert.ok(inShares());
  wait(STRETCH_SETTLE_MS);
  assert.equal(document.activeElement, block);
  assert.deepEqual(blocks().filter((el) => el.tabIndex === 0), [block]);
});

test("rundown drag: closing the timeline mid-drag leaves nothing behind", (t) => {
  const { drag, owner } = dragFixture(t, longScript());
  for (const width of [1000, 990]) drag(width);
  assert.ok(resizing());
  owner.dispose();
  assert.ok(!resizing());
});

test("rundown drag: a beat drag that ends while over the strip takes its marker and the lens away", (t) => {
  const frames: FrameRequestCallback[] = [];
  t.mock.method(globalThis, "requestAnimationFrame", (callback: FrameRequestCallback) => { frames.push(callback); return 1; });
  const settle = () => { for (let i = 1; frames.length && i < 300; i++) frames.shift()?.(i * 16); };
  const rowDrag = createRowDrag();
  const { owner } = setup(t, shortScript(), rowDrag);
  const strip = document.getElementById("rundown");
  const over = () => {
    const event = new window.MouseEvent("dragover", { bubbles: true, cancelable: true, clientX: 333 });
    document.querySelector(".rundown-track")?.dispatchEvent(event);
    settle();
    return event.defaultPrevented;
  };
  const shown = () => [document.querySelector<HTMLElement>(".rundown-drop")?.hidden === false, !!strip?.classList.contains("is-lensed")];
  rowDrag.start("s0");
  assert.equal(over(), true);
  assert.deepEqual(shown(), [true, true]);
  rowDrag.end();
  settle();
  assert.deepEqual(shown(), [false, false]);
  assert.equal(over(), false);
  owner.dispose();
  strip?.classList.add("is-lensed");
  rowDrag.end();
  settle();
  assert.deepEqual(shown(), [false, true], "a disposed rundown hears no more drags");
});

test("rundown drag: an edit, or an open lens, during the drag places every block in pixels", (t) => {
  const { drag, wait, source } = dragFixture(t, longScript());
  for (const width of [1000, 990, 980]) drag(width);
  assert.ok(inShares());
  source.replace(longScript(5));
  renderRundown();
  assert.ok(inPixels() && blocks()[5]?.classList.contains("is-shot"));
  for (const width of [970, 960]) drag(width);
  assert.ok(inShares());
  const frames: FrameRequestCallback[] = [];
  t.mock.method(globalThis, "requestAnimationFrame", (callback: FrameRequestCallback) => { frames.push(callback); return 1; });
  document.querySelector(".rundown-track")?.dispatchEvent(new window.MouseEvent("pointermove", { bubbles: true, clientX: 300 }));
  for (let i = 1; frames.length && i < 300; i++) frames.shift()?.(i * 16);
  assert.ok(inPixels());
  const lensed = places();
  wait(STRETCH_SETTLE_MS);
  assert.deepEqual(places(), lensed, "settling leaves an open lens alone");
  assert.ok(!resizing());
});
