import "../../../src/test/_dom.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { migrateRows } from "../../../src/core/migrate.ts";
import type { WorkspaceScope } from "../../../src/features/common/workspace-scope.ts";
import type { RundownPorts, RundownScopePort } from "../../../src/features/rundown/ports.ts";
import { startRundown as mountRundown } from "../../../src/features/rundown/rundown.ts";
import { fakeActions, fakeDocument, fakePreferenceChanges } from "../fakes.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";

function setup(open: boolean) {
  document.body.innerHTML = '<div id="rows"><div class="row" data-id="r1"><div class="audio-cell"><div class="cell-editable" tabindex="0"></div></div></div></div>' +
    '<div id="rundown"><div class="rundown-sections"><span class="rd-section" data-start="0" data-end="2">A Intro</span>' +
    '<span class="rd-section" data-start="2" data-end="3">B Outro</span></div>' +
    '<div class="rundown-track"><div class="rundown-blocks">' +
    '<button type="button" class="rd-block" data-row="r1"></button><button type="button" class="rd-block" data-row="r2"></button>' +
    '<button type="button" class="rd-block" data-row="r3"></button></div><div class="rundown-ruler"></div></div></div>';
  const doc = migrateRows({ title: "Scoped", rows: [{ id: "r1", audioText: "One" }, { id: "r2", audioText: "Two" }, { id: "r3", audioText: "Three" }] }, fakeMigration().ports);
  const actions = fakeActions();
  const picks: string[] = [];
  const listeners = new Set<() => void>();
  const state = { open, selected: null as WorkspaceScope | null };
  const scope: RundownScopePort = {
    open: () => state.open,
    selectBeat: (rowId) => { if (!state.open) return false; picks.push("beat " + rowId); return true; },
    selectScene: (rowId) => { if (!state.open) return false; picks.push("scene " + rowId); return true; },
    selected: () => state.selected,
    onChange: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }
  };
  const ports: RundownPorts = {
    scope,
    document: fakeDocument(doc).document,
    text: {
      cellOf: () => Object.freeze([]),
      productionReaders: {} as RundownPorts["text"]["productionReaders"],
      cacheSeal: ((value: unknown) => value) as RundownPorts["text"]["cacheSeal"]
    },
    rowDrag: { dragging: () => null, end: () => {} },
    cells: { moveRow: () => {} },
    actions: actions.actions,
    minimized: { rundownMin: () => false, setRundownMin: () => {} },
    changes: fakePreferenceChanges().changes
  };
  const owner = mountRundown(ports);
  const row = document.querySelector<HTMLElement>("#rows .row");
  if (row) row.scrollIntoView = () => {};
  function change(next: Partial<typeof state>): void {
    Object.assign(state, next);
    for (const listener of [...listeners]) listener();
  }
  const block = (id: string): HTMLElement => document.querySelector<HTMLElement>('.rd-block[data-row="' + id + '"]') as HTMLElement;
  const section = (i: number): HTMLElement => document.querySelectorAll<HTMLElement>(".rd-section")[i] as HTMLElement;
  return { actions, picks, owner, change, block, section, listeners };
}

test("rundown scope: in Production or Post a beat click filters the workspace instead of jumping to Split", () => {
  const f = setup(true);
  f.block("r2").click();
  assert.deepEqual(f.picks, ["beat r2"]);
  assert.deepEqual(f.actions.calls, []);
  f.owner.dispose();
  assert.equal(f.listeners.size, 0);
});

test("rundown scope: in Split a beat click still reveals and focuses the beat", () => {
  const f = setup(false);
  f.block("r1").click();
  assert.deepEqual(f.picks, []);
  assert.deepEqual(f.actions.calls, [{ id: "reveal-row", source: "button", input: "r1" }]);
  assert.equal(document.activeElement, document.querySelector("#rows .cell-editable"));
  f.section(0).click();
  assert.deepEqual(f.picks, [], "scene labels do nothing in Split");
  f.owner.dispose();
});

test("rundown scope: a scene label click or Enter filters by the scene's first beat", () => {
  const f = setup(true);
  f.section(1).click();
  f.change({});
  f.section(0).dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  assert.deepEqual(f.picks, ["scene r3", "scene r1"]);
  assert.deepEqual(f.actions.calls, []);
  f.owner.dispose();
});

test("rundown scope: the filtered beats and scene are marked, and the marks go when the workspace closes", () => {
  const f = setup(true);
  f.change({ selected: { kind: "scene", id: "r1", label: "Scene A", rowIds: new Set(["r1", "r2"]) } });
  assert.deepEqual(["r1", "r2", "r3"].map(id => [f.block(id).classList.contains("is-filter"), f.block(id).getAttribute("aria-pressed")]),
    [[true, "true"], [true, "true"], [false, "false"]]);
  assert.deepEqual([0, 1].map(i => [f.section(i).classList.contains("is-filter"), f.section(i).getAttribute("role"), f.section(i).tabIndex]),
    [[true, "button", 0], [false, "button", 0]]);
  f.change({ selected: { kind: "beat", id: "r3", label: "Beat B.1", rowIds: new Set(["r3"]) } });
  assert.deepEqual(["r1", "r2", "r3"].map(id => f.block(id).classList.contains("is-filter")), [false, false, true]);
  assert.equal(f.section(1).classList.contains("is-filter"), false, "a beat filter does not mark its scene");
  f.change({ open: false, selected: null });
  assert.deepEqual(["r1", "r2", "r3"].map(id => [f.block(id).classList.contains("is-filter"), f.block(id).hasAttribute("aria-pressed")]),
    [[false, false], [false, false], [false, false]]);
  assert.equal(f.section(0).hasAttribute("role"), false);
  assert.equal(f.section(0).hasAttribute("tabindex"), false);
  f.owner.dispose();
});
