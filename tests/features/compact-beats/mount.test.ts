import test from "node:test";
import assert from "node:assert/strict";
import { jsdomWindow } from "../editing/jsdom.mjs";
import { createActionRegistry, registerAll } from "../../../src/application/actions.ts";
import { createPreferences } from "../../../src/application/preferences/preferences.ts";
import { compactBeatsActions } from "../../../src/features/compact-beats/actions.ts";
import { createCompactBeats } from "../../../src/features/compact-beats/compact-beats.ts";
import type { CompactBeatsMount } from "../../../src/features/compact-beats/compact-beats.ts";
import type { CompactBeatsPorts } from "../../../src/features/compact-beats/ports.ts";
import type { ScriptPlace } from "../../../src/features/common/keep-place.ts";
import { fakePreferenceChanges, fakeScreen } from "../fakes.ts";

const KEY = "splitpage-compact-beats";

function setup(stored: Record<string, string> = {}, working = true) {
  const window = jsdomWindow() as unknown as Window;
  const document = window.document;
  document.body.innerHTML = '<div class="topbar"></div><div id="root" class="kept"><div id="rows"><div class="row"><div class="cell-editable" tabindex="0">One line</div></div></div></div>';
  const storage = new Map(Object.entries(stored));
  const notices = fakePreferenceChanges();
  const preferences = createPreferences({
    storage: () => working ? { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => { storage.set(key, value); }, removeItem: (key) => { storage.delete(key); } } : null,
    announce: ({ key, value }) => {
      const name = preferences.nameOf(key);
      if (name) notices.emit({ name, value, elsewhere: false });
    }
  });
  const held: { line: ScriptPlace | null; compact: boolean }[] = [];
  const slides: [boolean, boolean, number][] = [];
  const root = document.getElementById("root") as HTMLElement;
  const compact = (): boolean => root.classList.contains("is-compact-beats");
  const ports: CompactBeatsPorts = { preferences, changes: notices.changes, holdPlace: (line) => { held.push({ line, compact: compact() }); },
    slide: (paint) => { const before = compact(); paint(); slides.push([before, compact(), held.length]); } };
  return { document, storage, notices, ports, held, slides, root, compact };
}

test("compact beats start off, and the toggle paints, stores and takes back one class", () => {
  const h = setup();
  const owner = createCompactBeats(h.document, h.ports);
  assert.deepEqual([owner.on(), h.compact()], [false, false]);
  owner.toggle();
  assert.deepEqual([owner.on(), h.compact(), h.storage.get(KEY)], [true, true, "1"]);
  owner.toggle();
  assert.deepEqual([owner.on(), h.compact(), h.storage.has(KEY)], [false, false, false]);
  assert.equal(h.root.className, "kept");
});

test("a stored setting is painted at the start without moving the page", () => {
  const h = setup({ [KEY]: "1" });
  const owner = createCompactBeats(h.document, h.ports);
  assert.deepEqual([owner.on(), h.compact(), h.held.length], [true, true, 0]);
});

test("another window's change is followed from the stored value, and a repeated notice does nothing", () => {
  const h = setup();
  createCompactBeats(h.document, h.ports);
  h.storage.set(KEY, "1");
  h.notices.emit({ name: "compactBeats", value: null, elsewhere: true });
  assert.equal(h.compact(), true);
  h.notices.emit({ name: "compactBeats", value: "1", elsewhere: true });
  h.notices.emit({ name: "rundownMin", value: "1", elsewhere: false });
  assert.equal(h.held.length, 1);
});

test("each switch is painted inside one slide, after the place is held, and a stored setting starts without one", () => {
  const h = setup({ [KEY]: "1" });
  const owner = createCompactBeats(h.document, h.ports);
  assert.deepEqual(h.slides, []);
  owner.toggle();
  owner.toggle();
  assert.deepEqual(h.slides, [[true, false, 1], [false, true, 2]]);
});

test("the switch still works for this visit when nothing can be stored", () => {
  const h = setup({}, false);
  const owner = createCompactBeats(h.document, h.ports);
  owner.toggle();
  assert.equal(h.compact(), true);
  owner.toggle();
  assert.equal(h.compact(), false);
});

test("the place is held before the beats change height: at the caret when it is on screen, otherwise left to the script", () => {
  const h = setup();
  const owner = createCompactBeats(h.document, h.ports);
  const cell = h.document.querySelector(".cell-editable") as HTMLElement;
  let top = 300;
  cell.getBoundingClientRect = () => ({ top, bottom: top + 100, height: 100 } as DOMRect);
  owner.toggle();
  assert.deepEqual([...h.held], [{ line: null, compact: false }]);
  const real = h.document.createRange.bind(h.document);
  h.document.createRange = () => Object.assign(real(), { getBoundingClientRect: () => ({ top: top + 40, bottom: top + 60, height: 20 } as DOMRect) });
  cell.focus();
  h.document.getSelection()?.collapse(cell.firstChild, 3);
  owner.toggle();
  const measureY = h.held[1]?.line?.measureY;
  assert.ok(measureY);
  assert.deepEqual(h.held[1], { line: { el: cell, y: 350, frac: 0.5, measureY }, compact: true });
  assert.equal(measureY(), 350);
  top = 5000;
  assert.equal(measureY(), 5050);
  owner.toggle();
  assert.equal(h.held[2]?.line, null);
});

test("a focused cell without a selection keeps its midpoint", () => {
  const h = setup();
  const owner = createCompactBeats(h.document, h.ports);
  const cell = h.document.querySelector(".cell-editable") as HTMLElement;
  cell.getBoundingClientRect = () => ({ top: 300, bottom: 400, height: 100 } as DOMRect);
  cell.focus();
  h.document.getSelection()?.removeAllRanges();
  owner.toggle();
  assert.deepEqual(h.held, [{ line: { el: cell, y: 350, frac: 0.5 }, compact: false }]);
});

test("disposal stops following the setting", () => {
  const h = setup();
  const owner = createCompactBeats(h.document, h.ports);
  assert.equal(h.notices.listenerCount(), 1);
  owner.dispose();
  assert.equal(h.notices.listenerCount(), 0);
});

test("the command runs from the command menu and the desktop menu, shows its state, and has no shortcut", () => {
  const h = setup();
  const registry = createActionRegistry();
  const view = fakeScreen();
  let owner: CompactBeatsMount | null = null;
  registerAll(registry, compactBeatsActions(() => owner, view.screen));
  assert.equal(registry.invoke("toggle-compact-beats", "command-menu").kind, "unavailable");
  owner = createCompactBeats(h.document, h.ports);
  assert.equal(registry.view("toggle-compact-beats", "command-menu")?.checked, false);
  assert.deepEqual(registry.view("toggle-compact-beats", "command-menu")?.keys, []);
  assert.equal(registry.invoke("toggle-compact-beats", "command-menu").kind, "ran");
  assert.equal(registry.view("toggle-compact-beats", "command-menu")?.checked, true);
  assert.equal(registry.invoke("toggle-compact-beats", "native-menu").kind, "ran");
  assert.equal(h.compact(), false);
  view.state.loading = true;
  assert.equal(registry.invoke("toggle-compact-beats", "native-menu").kind, "unavailable");
});
