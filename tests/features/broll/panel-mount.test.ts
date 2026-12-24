import { migrateRows } from "../../../src/core/migrate.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";
import { createBrollView } from "../../../src/application/preferences/broll-view.ts";
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { jsdomWindow } from "../editing/jsdom.mjs";
import { startBrollPanel, mountBrollPanel } from "../../../src/features/broll/panel.ts";
import type { BrollPanelPorts } from "../../../src/features/broll/ports.ts";
import type { BrollEntry } from "../../../src/core/production/broll.ts";
import type { RegistryEditor } from "../../../src/application/commands/registry-editor.ts";
import { fakeCapabilities, fakeDocument, fakeEdits, fakeNotices, fakeScreen, fakeStandaloneRecords } from "../fakes.ts";

const win = jsdomWindow() as unknown as Window & typeof globalThis;
const realm = globalThis as unknown as Record<string, unknown>;
realm.window = win;
realm.document = win.document;
const saved = new Map<string, string>();
const storage = { clear: () => saved.clear(), setItem: (key: string, value: string) => saved.set(key, value), getItem: (key: string) => saved.get(key) ?? null };
realm.localStorage = storage;

function fixture() {
  storage.clear();
  storage.setItem("splitpage-broll-view", JSON.stringify({ filter: "unshot", group: "flat", pageGroup: "person" }));
  win.document.body.innerHTML = '<button id="btn-broll"></button><div id="broll-panel" hidden>' +
    '<button id="filter" data-action="broll-filter" data-filter="flagged"></button></div>' +
    '<div id="broll-page" hidden><select id="broll-page-group"><option value="location">Location</option></select></div>';
  const calls: (string | null)[] = [];
  let open = false;
  const view = createBrollView({ read: () => storage.getItem("splitpage-broll-view"), write: (value) => { storage.setItem("splitpage-broll-view", value); } });
  const ports: BrollPanelPorts = {
    screen: fakeScreen().screen,
    view,
    preferences: { panelGrouping: () => null, setPanelGrouping: () => {} },
    changes: { onChange: () => () => {} },
    document: fakeDocument().document,
    edits: fakeEdits().edits,
    shared: fakeStandaloneRecords(),
    text: { productionReaders: { cellOf: () => [], tagsInField: () => [], cueNamesInField: () => [], brollInField: () => [], brollPropsInField: () => [], wordCount: () => 0, whoInField: () => ({ names: [], pairs: [] }) } },
    ids: { id: (prefix) => prefix + "test", docId: () => "test" },
    production: { entries: () => [] },
    shotHiding: { reveal: (id) => { calls.push("reveal:" + id); } },
    panels: {
      open: (id) => { calls.push("open:" + id); },
      close: (id) => { calls.push("close:" + id); },
      closeAll: () => { calls.push("closeAll"); },
      registerPanel: (id) => { calls.push("register:" + id); return () => { calls.push("unregister:" + id); }; },
      sync: () => { calls.push("sync"); }
    },
    flags: { brollPageOpen: () => open, setBrollPageOpen: (value) => { open = value; } },
    personColors: { personColor: () => "blue" },
    undo: { breakCoalescing: () => { calls.push("break"); } },
    actions: { invoke: (id) => { calls.push(id); return { kind: "ran", id }; } },
    notices: fakeNotices().notices,
    records: { brollEntries: () => [], brollNameFits: () => true, settledId: id => id, renameBrollInScript: () => ({ changed: false, held: false }), updateBrollBadge: () => {} },
    rows: { focusField: (id, field) => { calls.push(id + ":" + field); } }
  };
  return { ports, calls, view };
}

function click(id: string) {
  const el = win.document.getElementById(id);
  assert.ok(el);
  el.click();
}

test("B-roll disposes its preference subscription", () => {
  const h = fixture();
  let active = 0;
  const state = startBrollPanel({ ...h.ports, changes: { onChange: () => { active++; return () => { active--; }; } } });
  assert.equal(active, 1);
  state.dispose();
  state.dispose();
  assert.equal(active, 0);
});

test("B-roll mounts with fake ports, keeps live export scope and removes listeners on replacement and disposal", () => {
  const h = fixture();
  const state = startBrollPanel(h.ports);
  assert.deepEqual(h.view.printView(), { filter: "unshot", group: "person" });
  const first = mountBrollPanel({ exportAs: () => {} });
  click("btn-broll");
  assert.equal(h.calls.filter((c) => c === "panel-broll").length, 1);
  click("filter");
  assert.deepEqual(h.view.printView(), { filter: "flagged", group: "person" });
  const group = win.document.getElementById("broll-page-group") as HTMLSelectElement;
  group.value = "location";
  group.dispatchEvent(new win.Event("change", { bubbles: true }));
  assert.deepEqual(h.view.printView(), { filter: "flagged", group: "location" });
  assert.deepEqual(h.view.printView({ filter: "shot", group: "scene" }), { filter: "shot", group: "scene" });
  assert.deepEqual(h.view.printView(), { filter: "flagged", group: "location" });
  const second = mountBrollPanel({ exportAs: () => {} });
  first.dispose();
  click("btn-broll");
  assert.equal(h.calls.filter((c) => c === "panel-broll").length, 2);
  second.dispose();
  second.dispose();
  click("btn-broll");
  assert.equal(h.calls.filter((c) => c === "panel-broll").length, 2);
  state.dispose();
  state.dispose();
  assert.equal(h.calls.filter((c) => c === "unregister:broll-panel").length, 2);
  assert.equal(win.document.body.classList.contains("broll-page-open"), false);
});


test("retained B-roll state controls do nothing after disposal and cannot operate a replacement", () => {
  const first = fixture();
  const doc = migrateRows({ rows: [] }, fakeMigration().ports);
  const initial = startBrollPanel({ ...first.ports, document: fakeDocument(doc).document });
  initial.openBrollPanel();
  assert.deepEqual(first.calls, ["open:broll-panel"]);
  initial.dispose();
  assert.doesNotThrow(() => initial.openBrollPanel());
  assert.deepEqual(first.calls, ["open:broll-panel"]);
  const next = fixture();
  const replacement = startBrollPanel({ ...next.ports, document: fakeDocument(doc).document });
  initial.openBrollPanel();
  initial.dispose();
  assert.deepEqual(next.calls, []);
  replacement.openBrollPanel();
  assert.deepEqual(next.calls, ["open:broll-panel"]);
  next.view.setFilter("shot");
  next.view.setPageGroup("scene");
  replacement.dispose();
  replacement.openBrollPanel();
  assert.deepEqual(next.calls, ["open:broll-panel"]);
  assert.deepEqual(next.view.printView(), { filter: "shot", group: "scene" });
});

function makePropShot(id: string, name: string, ordinal: number, propNames: string[]): BrollEntry {
  return {
    id,
    name,
    desc: "",
    rowId: "r1",
    rowIndex: 0,
    ordinal,
    status: "unshot",
    reshoot: false,
    notes: "",
    owner: "",
    audioRef: "",
    location: "",
    beatNumber: "A.1",
    shotNumber: "A.1." + (ordinal + 1),
    shortShotNumber: String(ordinal + 1),
    rec: { id, name },
    orphaned: false,
    markerless: false,
    origin: "script",
    props: propNames.map(propName => ({
      key: "n:" + propName.toLowerCase(),
      id: "",
      name: propName,
      status: "",
      auto: false,
      hand: true,
      tracked: false,
      ref: propName
    }))
  };
}

test("saving a B-roll panel note on blur keeps the pressed Filmed button connected", { timeout: 5000 }, (t) => {
  const h = fixture();
  win.document.body.innerHTML = '<div id="broll-panel"><div id="broll-controls"></div><div id="broll-list"></div><div id="broll-bulk"></div></div>';
  const doc = migrateRows({ rows: [{ id: "r1" }], brollShots: [{ id: "s1", name: "Wide" }, { id: "s2", name: "Close" }] }, fakeMigration().ports);
  const entries = doc.brollShots.map((shot, ordinal) => makePropShot(shot.id, shot.name ?? "", ordinal, []));
  const state = startBrollPanel({
    ...h.ports,
    document: fakeDocument(doc).document,
    edits: {
      ...h.ports.edits,
      edit: command => {
        const plan = command.plan(doc, fakeCapabilities());
        if (!plan || "refused" in plan) return false;
        plan.apply(doc);
        return true;
      }
    },
    records: { ...h.ports.records, brollEntries: () => entries }
  });
  const mounted = mountBrollPanel({ exportAs: () => {} });
  t.after(() => { mounted.dispose(); state.dispose(); });
  state.openBrollPanel();
  const row = win.document.querySelector<HTMLElement>('.broll-row-main[data-id="s1"]');
  assert.ok(row);
  row.click();
  const note = win.document.querySelector<HTMLTextAreaElement>('.broll-notes-input[data-id="s1"]');
  const filmed = win.document.querySelector<HTMLElement>('.broll-check[data-id="s2"]');
  assert.ok(note && filmed);
  note.focus();
  note.value = "Bring the long lens";
  note.dispatchEvent(new win.Event("input", { bubbles: true }));
  filmed.dispatchEvent(new win.Event("pointerdown", { bubbles: true }));
  note.blur();
  assert.equal(doc.brollShots[0]?.notes, "Bring the long lens");
  assert.ok(filmed.isConnected);
  filmed.dispatchEvent(new win.Event("pointerup", { bubbles: true }));
  filmed.click();
  assert.equal(doc.brollShots[1]?.status, "shot");
});

test("the B-roll panel counts selected shots hidden by its filter", t => {
  const h = fixture();
  win.document.body.innerHTML = '<div id="broll-panel"><div id="broll-controls"></div><div id="broll-list"></div><div id="broll-bulk"></div></div>';
  const doc = migrateRows({ rows: [{ id: "r1" }] }, fakeMigration().ports);
  const entries = [makePropShot("s1", "Wide", 0, []), { ...makePropShot("s2", "Close", 1, []), status: "shot" as const }];
  h.view.setFilter("all");
  const state = startBrollPanel({ ...h.ports, document: fakeDocument(doc).document, records: { ...h.ports.records, brollEntries: () => entries } });
  const mounted = mountBrollPanel({ exportAs: () => {} });
  t.after(() => { mounted.dispose(); state.dispose(); });
  state.openBrollPanel();
  for (const id of ["s1", "s2"]) {
    win.document.querySelector('.broll-row-main[data-id="' + id + '"]')?.dispatchEvent(new win.MouseEvent("click", { bubbles: true, ctrlKey: true }));
  }
  win.document.querySelector<HTMLElement>('[data-filter="unshot"]')?.click();
  assert.equal(win.document.querySelector(".broll-bulk-n")?.textContent, "2 selected, 1 not shown");
});

test("renaming a multi-prop shot from its second group form saves the edited name", () => {
  const h = fixture();
  storage.setItem("splitpage-broll-view", JSON.stringify({ filter: "all", group: "prop", pageGroup: "prop" }));
  win.document.body.innerHTML = '<div id="broll-panel"><div id="broll-controls"></div><div id="broll-list"></div><div id="broll-bulk"></div></div>';
  const doc = migrateRows({ rows: [{ id: "r1" }] }, fakeMigration().ports);
  doc.broll = { s1: { name: "Old name", props: [] } };
  const renamed: [string, string][] = [];
  const shot = makePropShot("s1", "Old name", 0, ["Anchor", "Kettle"]);
  const state = startBrollPanel({
    ...h.ports,
    document: fakeDocument(doc).document,
    preferences: { panelGrouping: () => "prop", setPanelGrouping: () => {} },
    records: {
      brollEntries: () => [shot],
      brollNameFits: () => true,
      settledId: id => id,
      renameBrollInScript: (entry, name) => { renamed.push([entry.id, name]); return { changed: true, held: false }; },
      updateBrollBadge: () => {}
    }
  });
  const mounted = mountBrollPanel({ exportAs: () => {} });
  state.openBrollPanel();
  const rows = win.document.querySelectorAll<HTMLElement>('.broll-row-main[data-id="s1"]');
  assert.equal(rows.length, 2);
  rows[1]?.click();
  const menuBtns = win.document.querySelectorAll<HTMLButtonElement>('[data-action="broll-menu"][data-id="s1"]');
  assert.equal(menuBtns.length, 2);
  menuBtns[1]?.click();
  const renameBtns = win.document.querySelectorAll<HTMLButtonElement>('[data-action="broll-rename"][data-id="s1"]');
  assert.equal(renameBtns.length, 2);
  renameBtns[1]?.click();
  const inputs = win.document.querySelectorAll<HTMLInputElement>('.broll-rename-input[data-id="s1"]');
  const saveBtns = win.document.querySelectorAll<HTMLButtonElement>('[data-action="broll-rename-save"][data-id="s1"]');
  assert.equal(inputs.length, 2);
  assert.equal(saveBtns.length, 2);
  assert.equal(win.document.activeElement, inputs[1]);
  (inputs[1] as HTMLInputElement).value = "Edited in second group";
  state.openBrollPanel();
  const afterRedraw = win.document.querySelectorAll<HTMLInputElement>('.broll-rename-input[data-id="s1"]');
  assert.equal(win.document.activeElement, afterRedraw[1]);
  assert.equal(afterRedraw[1]?.value, "Edited in second group");
  const saveBtnsAfter = win.document.querySelectorAll<HTMLButtonElement>('[data-action="broll-rename-save"][data-id="s1"]');
  saveBtnsAfter[1]?.click();
  assert.deepEqual(renamed, [["s1", "Edited in second group"]]);
  mounted.dispose();
  state.dispose();
});

test("clearing a rename draft in the second prop group is not resurrected by the first copy, and held rename keeps focus on the second copy", () => {
  const h = fixture();
  storage.setItem("splitpage-broll-view", JSON.stringify({ filter: "all", group: "prop", pageGroup: "prop" }));
  win.document.body.innerHTML = '<div id="broll-panel"><div id="broll-controls"></div><div id="broll-list"></div><div id="broll-bulk"></div></div>';
  const doc = migrateRows({ rows: [{ id: "r1" }] }, fakeMigration().ports);
  doc.brollShots = [{ id: "s1", name: "Old name", props: [] }];
  const shot = makePropShot("s1", "Old name", 0, ["Anchor", "Kettle"]);
  const sharedLife = { shotUnmergedEdits: () => [] } as unknown as RegistryEditor;
  const shared: BrollPanelPorts["shared"] = { ...fakeStandaloneRecords(), native: () => sharedLife };
  const state = startBrollPanel({
    ...h.ports,
    document: fakeDocument(doc).document,
    shared,
    preferences: { panelGrouping: () => "prop", setPanelGrouping: () => {} },
    records: {
      brollEntries: () => [shot],
      brollNameFits: () => true,
      settledId: id => id,
      renameBrollInScript: () => ({ changed: false, held: true }),
      updateBrollBadge: () => {}
    }
  });
  const mounted = mountBrollPanel({ exportAs: () => {} });
  state.openBrollPanel();
  win.document.querySelectorAll<HTMLElement>('.broll-row-main[data-id="s1"]')[1]?.click();
  win.document.querySelectorAll<HTMLButtonElement>('[data-action="broll-menu"][data-id="s1"]')[1]?.click();
  win.document.querySelectorAll<HTMLButtonElement>('[data-action="broll-rename"][data-id="s1"]')[1]?.click();
  const initialInputs = win.document.querySelectorAll<HTMLInputElement>('.broll-rename-input[data-id="s1"]');
  (initialInputs[1] as HTMLInputElement).value = "Temporary draft";
  win.document.querySelectorAll<HTMLButtonElement>('[data-action="broll-rename-save"][data-id="s1"]')[1]?.click();
  const afterHeld = win.document.querySelectorAll<HTMLInputElement>('.broll-rename-input[data-id="s1"]');
  assert.equal(afterHeld[0]?.value, "Temporary draft");
  assert.equal(afterHeld[1]?.value, "Temporary draft");
  assert.equal(win.document.activeElement, afterHeld[1]);
  (afterHeld[1] as HTMLInputElement).value = "Old name";
  afterHeld[1]?.dispatchEvent(new win.Event("input", { bubbles: true }));
  win.document.querySelectorAll<HTMLButtonElement>('[data-action="broll-rename-save"][data-id="s1"]')[1]?.focus();
  state.openBrollPanel();
  const afterRestore = win.document.querySelectorAll<HTMLInputElement>('.broll-rename-input[data-id="s1"]');
  assert.equal(afterRestore[0]?.value, "Old name");
  assert.equal(afterRestore[1]?.value, "Old name");
  mounted.dispose();
  state.dispose();
});

test("a panel redraw keeps a box's selection and the end it was made from", t => {
  const h = fixture();
  win.document.body.innerHTML = '<div id="broll-panel"><div id="broll-controls"></div><input type="text" id="broll-add-input">' +
    '<div id="broll-list"></div><div id="broll-bulk"></div></div>';
  const doc = migrateRows({ rows: [{ id: "r1" }] }, fakeMigration().ports);
  const state = startBrollPanel({ ...h.ports, document: fakeDocument(doc).document });
  const mounted = mountBrollPanel({ exportAs: () => {} });
  t.after(() => { mounted.dispose(); state.dispose(); });
  state.openBrollPanel();
  const box = win.document.getElementById("broll-add-input") as HTMLInputElement;
  box.value = "Night shot";
  box.focus();
  for (const direction of ["backward", "forward"] as const) {
    box.setSelectionRange(6, 10, direction);
    state.openBrollPanel();
    assert.equal(win.document.activeElement, box);
    assert.deepEqual([box.selectionStart, box.selectionEnd, box.selectionDirection], [6, 10, direction]);
  }
});

test("shift-clicking across a duplicate shot in its second prop group selects only the visual range in that group", () => {
  const h = fixture();
  storage.setItem("splitpage-broll-view", JSON.stringify({ filter: "all", group: "prop", pageGroup: "prop" }));
  win.document.body.innerHTML = '<div id="broll-panel"><div id="broll-controls"></div><div id="broll-list"></div><div id="broll-bulk"></div></div>';
  const doc = migrateRows({ rows: [{ id: "r1" }] }, fakeMigration().ports);
  const entries = [
    makePropShot("s1", "s1", 0, ["Anchor", "Kettle"]),
    makePropShot("s2", "s2", 1, ["Anchor"]),
    makePropShot("s3", "s3", 2, ["Kettle"])
  ];
  const state = startBrollPanel({
    ...h.ports,
    document: fakeDocument(doc).document,
    preferences: { panelGrouping: () => "prop", setPanelGrouping: () => {} },
    records: {
      brollEntries: () => entries,
      brollNameFits: () => true,
      settledId: id => id,
      renameBrollInScript: () => ({ changed: false, held: false }),
      updateBrollBadge: () => {}
    }
  });
  const mounted = mountBrollPanel({ exportAs: () => {} });
  state.openBrollPanel();
  const s1Rows = win.document.querySelectorAll<HTMLElement>('.broll-row-main[data-id="s1"]');
  assert.equal(s1Rows.length, 2);
  s1Rows[1]?.dispatchEvent(new win.MouseEvent("click", { bubbles: true, metaKey: true }));
  const s3Row = win.document.querySelector<HTMLElement>('.broll-row-main[data-id="s3"]');
  assert.ok(s3Row);
  s3Row.dispatchEvent(new win.MouseEvent("click", { bubbles: true, shiftKey: true }));
  const selected = Array.from(win.document.querySelectorAll<HTMLElement>(".broll-row.is-selected"))
    .map(el => el.getAttribute("data-id"));
  assert.deepEqual([...new Set(selected)].sort(), ["s1", "s3"]);
  mounted.dispose();
  state.dispose();
});

function typedNote(t: TestContext, ports: (base: BrollPanelPorts) => Partial<BrollPanelPorts>) {
  const h = fixture();
  win.document.body.innerHTML = '<div id="broll-panel"><div id="broll-controls"></div><div id="broll-list"></div><div id="broll-bulk"></div></div>';
  const doc = migrateRows({ rows: [{ id: "r1" }], brollShots: [{ id: "s1", name: "Wide" }] }, fakeMigration().ports);
  const state = startBrollPanel({ ...h.ports, document: fakeDocument(doc).document,
    records: { ...h.ports.records, brollEntries: () => [makePropShot("s1", "Wide", 0, [])] }, ...ports(h.ports) });
  const mounted = mountBrollPanel({ exportAs: () => {} });
  t.after(() => { mounted.dispose(); state.dispose(); });
  state.openBrollPanel();
  win.document.querySelector<HTMLElement>('.broll-row-main[data-id="s1"]')?.click();
  const box = (): HTMLTextAreaElement => win.document.querySelector('.broll-notes-input[data-id="s1"]') as HTMLTextAreaElement;
  box().focus();
  box().value = "Bring the";
  box().dispatchEvent(new win.Event("input", { bubbles: true }));
  return { redraw: () => state.openBrollPanel(), box };
}

test("a redraw leaves a half-typed note in a shared script unsaved", t => {
  const writes: unknown[] = [];
  const native = {
    shotUnmergedEdits: () => [],
    setShots: (_ids: unknown, fields: unknown) => { writes.push(fields); return { held: false }; }
  } as unknown as RegistryEditor;
  const h = typedNote(t, () => ({ shared: { ...fakeStandaloneRecords(), native: () => native } }));
  h.redraw();
  assert.deepEqual([writes, h.box().value, win.document.activeElement === h.box()], [[], "Bring the", true]);
});

test("a redraw does not send a solo note that is already held a second time", t => {
  const writes: unknown[] = [];
  const native = {
    shotUnmergedEdits: () => [],
    setShots: (_ids: unknown, fields: unknown) => { writes.push(fields); return { held: true }; }
  } as unknown as RegistryEditor;
  const h = typedNote(t, () => ({ shared: { ...fakeStandaloneRecords(), standalone: () => true, native: () => native } }));
  h.redraw();
  assert.equal(writes.length, 1);
  h.redraw();
  assert.deepEqual([writes.length, h.box().value], [1, "Bring the"]);
});
