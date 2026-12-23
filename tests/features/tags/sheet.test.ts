import test from "node:test";
import assert from "node:assert/strict";
import { createProductionPrepState } from "../../../src/application/production/prep-state.ts";
import { createDeleteConfirm } from "../../../src/application/editing/delete-confirm.ts";
import { createProductionSelection } from "../../../src/application/editing/production-selection.ts";
import { createProductionIndex } from "../../../src/application/production/production-index.ts";
import { createSessionCapabilities } from "../../../src/application/session/capabilities.ts";
import { deepFreeze } from "../../../src/core/document/freeze.ts";
import { tagKey } from "../../../src/core/document/tags.ts";
import type { ValidatedDocument } from "../../../src/core/document/validated.ts";
import { migrateRows } from "../../../src/core/migrate.ts";
import type { WorkspaceView } from "../../../src/features/workspace/ports.ts";
import { startTagPanels } from "../../../src/features/tags/panels.ts";
import type { TagPanelPorts } from "../../../src/features/tags/ports.ts";
import { PRODUCTION_SHEET_COLUMNS, createProductionSheetViews } from "../../../src/features/tags/sheet.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";
import { jsdomWindow } from "../editing/jsdom.mjs";
import { fakeDocument, fakeEdits, fakeNotices, fakeSharedCommands, fakeStandaloneRecords } from "../fakes.ts";
import { beatScope, click, rowKeys, sheetFixture } from "./sheet-support.ts";

function views(h: ReturnType<typeof sheetFixture>) {
  const set = createProductionSheetViews(h.ports);
  const byId = (id: string) => {
    const view = set.views.find(item => item.id === id);
    if (!view) throw new Error("missing view " + id);
    return view;
  };
  return { set, byId };
}

test("production views are the six workspace views, Overview first, and fit the workspace contract", () => {
  const h = sheetFixture();
  const { set } = views(h);
  const asWorkspace: readonly WorkspaceView[] = set.views;
  assert.deepEqual(asWorkspace.map(view => [view.id, view.label]),
    [["overview", "Overview"], ["items", "Items"], ["prep", "Prep"], ["shoot", "Shoot"], ["people", "People"], ["packing", "Packing"]]);
  set.dispose();
});

test("Items lists only on-set categories, grouped by category, with the movable prod columns", () => {
  const h = sheetFixture();
  const { set, byId } = views(h);
  const items = byId("items");
  items.render(h.list, h.ctx);
  const keys = rowKeys(h.list);
  assert.deepEqual(keys, [tagKey("prop", "Hat"), tagKey("location", "Beach"), tagKey("cast", "Ada"), tagKey("gear", "Drone"), tagKey("gear", "Tripod")]);
  assert.ok(!keys.some(key => key.startsWith("vfx ") || key.startsWith("sound ")));
  assert.equal(items.count?.(), 5);
  const heads = [...h.list.querySelectorAll<HTMLElement>("th[data-col-tbl]")];
  assert.deepEqual(heads.map(th => [th.dataset["colTbl"], th.dataset["colId"]]), PRODUCTION_SHEET_COLUMNS.map(def => ["prod", def.id]));
  assert.ok(heads.every(th => th.draggable && th.querySelector(".col-resizer")));
  assert.deepEqual([...h.list.querySelectorAll("tr.sgrp")].map(row => row.textContent),
    ["Props & set dressing (1 · 1 to prep)", "Locations & shots (1 · 1 to prep)", "Cast & wardrobe (1 · 1 to prep)", "Gear (2 · 2 to prep)"]);
  assert.equal(h.list.querySelector('[data-note-cell="prop hat"]')?.textContent, "Felt https://example.com/hat");
  set.dispose();
});

test("search narrows the rows and a row click opens the inspector, while the status button only cycles", () => {
  const h = sheetFixture();
  const { set, byId } = views(h);
  h.shell.query = "ada";
  byId("items").render(h.list, h.ctx);
  assert.deepEqual(rowKeys(h.list), [tagKey("prop", "Hat"), tagKey("cast", "Ada")]);
  click(h.list.querySelector('tr.srow[data-key="cast ada"] [data-status-key]'));
  assert.deepEqual(h.calls, [["status", "cast ada", null]]);
  assert.deepEqual(h.shell.opened, []);
  click(h.list.querySelector('tr.srow[data-key="cast ada"] td'));
  assert.deepEqual(h.shell.opened, ["cast ada"]);
  set.dispose();
});

test("column moves and resizes are stored under prod, and resetCols clears them", () => {
  const h = sheetFixture();
  const { set, byId } = views(h);
  const items = byId("items");
  items.render(h.list, h.ctx);
  assert.equal(items.isColsCustom?.(), false);
  const W = h.win as Window & typeof globalThis;
  h.list.querySelector('th[data-col-id="owner"]')?.dispatchEvent(new W.MouseEvent("dragstart", { bubbles: true }));
  h.list.querySelector('th[data-col-id="item"]')?.dispatchEvent(new W.MouseEvent("drop", { bubbles: true, cancelable: true, clientX: 0 }));
  assert.equal(h.shell.renders, 1);
  assert.equal(items.isColsCustom?.(), true);
  items.render(h.list, h.ctx);
  assert.deepEqual([...h.list.querySelectorAll<HTMLElement>("th[data-col-tbl]")].map(th => th.dataset["colId"]),
    ["item", "owner", "status", "beats", "notes"]);
  assert.deepEqual([...h.list.querySelectorAll<HTMLElement>('tr.srow[data-key="prop hat"] td')].map(td => td.dataset["col"]),
    ["item", "owner", "status", "beats", "notes"]);
  h.list.querySelector('th[data-col-id="notes"] .col-resizer')?.dispatchEvent(new W.MouseEvent("dblclick", { bubbles: true }));
  assert.equal(h.shell.renders, 2);
  items.resetCols?.();
  assert.equal(items.isColsCustom?.(), false);
  assert.equal(h.storage.map.size, 0);
  set.dispose();
});

test("select mode toggles rows, the bulk bar marks them, and leaving select clears the picks", () => {
  const h = sheetFixture();
  const { set, byId } = views(h);
  const items = byId("items");
  assert.equal(items.supportsSelect, true);
  h.shell.selectMode = true;
  items.render(h.list, h.ctx);
  click(h.list.querySelector('[data-select-key="prop hat"]'));
  click(h.list.querySelector('tr.srow[data-key="gear drone"] td'));
  assert.deepEqual(h.shell.opened, []);
  items.render(h.list, h.ctx);
  assert.equal(h.list.querySelector('[data-select-key="prop hat"]')?.getAttribute("aria-checked"), "true");
  let exited = 0;
  items.renderBulkBar?.(h.bulkHost, { exitSelect: () => { exited++; } });
  assert.match(h.bulkHost.textContent ?? "", /2 selected/);
  click(h.bulkHost.querySelector('[data-bulk="have"]'));
  assert.deepEqual(h.calls.at(-1), ["status-of", ["prop hat", "gear drone"], "have"]);
  click(h.bulkHost.querySelector('[data-bulk="needed"]'));
  assert.deepEqual(h.calls.at(-1), ["status-of", ["prop hat", "gear drone"], "needed"]);
  click(h.bulkHost.querySelector('[data-bulk="done"]'));
  assert.equal(exited, 1);
  items.onExitSelect?.();
  h.bulkHost.replaceChildren();
  items.renderBulkBar?.(h.bulkHost, { exitSelect: () => {} });
  assert.match(h.bulkHost.textContent ?? "", /0 selected/);
  set.dispose();
});

function bulkCount(h: ReturnType<typeof sheetFixture>, view: ReturnType<ReturnType<typeof views>["byId"]>): string {
  view.render(h.list, h.ctx);
  h.bulkHost.replaceChildren();
  view.renderBulkBar?.(h.bulkHost, { exitSelect: () => {} });
  return h.bulkHost.querySelector(".sheet-bulk strong")?.textContent ?? "";
}

test("a pick the search hides is counted as not shown in the bar, and the bulk action still marks it", () => {
  const h = sheetFixture();
  const { set, byId } = views(h);
  const items = byId("items");
  h.shell.selectMode = true;
  items.render(h.list, h.ctx);
  click(h.list.querySelector('[data-select-key="prop hat"]'));
  click(h.list.querySelector('[data-select-key="gear drone"]'));
  h.shell.query = "drone";
  assert.equal(bulkCount(h, items), "2 selected, 1 not shown");
  assert.deepEqual(rowKeys(h.list), [tagKey("gear", "Drone")]);
  click(h.bulkHost.querySelector('[data-bulk="have"]'));
  assert.deepEqual(h.calls.at(-1), ["status-of", ["prop hat", "gear drone"], "have"]);
  assert.deepEqual(h.notShown, [1]);
  h.shell.query = "";
  assert.equal(bulkCount(h, items), "2 selected");
  click(h.bulkHost.querySelector('[data-bulk="needed"]'));
  assert.deepEqual(h.calls.at(-1), ["status-of", ["prop hat", "gear drone"], "needed"]);
  assert.deepEqual(h.notShown, [1, 0]);
  set.dispose();
});

test("picks that are all on screen give the bar exactly as before", () => {
  const h = sheetFixture();
  const { set, byId } = views(h);
  const items = byId("items");
  h.shell.selectMode = true;
  h.shell.query = "a";
  items.render(h.list, h.ctx);
  click(h.list.querySelector('[data-select-key="prop hat"]'));
  click(h.list.querySelector('[data-select-key="cast ada"]'));
  bulkCount(h, items);
  assert.equal(h.bulkHost.querySelector(".sheet-bulk")?.innerHTML,
    '<strong>2 selected</strong><span class="sheet-spacer"></span>' +
    '<button type="button" class="sheet-button" data-bulk="have">Mark Have it</button>' +
    '<button type="button" class="sheet-button" data-bulk="needed">Needed</button>' +
    '<button type="button" class="sheet-button" data-bulk="done">Done</button>');
  set.dispose();
});

test("the not-shown count follows the picks, and a beat filter hiding a pick counts it too", () => {
  const h = sheetFixture();
  const { set, byId } = views(h);
  const items = byId("items");
  h.shell.selectMode = true;
  items.render(h.list, h.ctx);
  click(h.list.querySelector('[data-select-key="prop hat"]'));
  click(h.list.querySelector('[data-select-key="cast ada"]'));
  click(h.list.querySelector('[data-select-key="gear drone"]'));
  h.shell.scope = beatScope("Beat A.2", "r2");
  assert.equal(bulkCount(h, items), "3 selected, 2 not shown");
  click(h.list.querySelector('[data-select-key="cast ada"]'));
  assert.equal(bulkCount(h, items), "2 selected, 2 not shown");
  h.shell.scope = null;
  assert.equal(bulkCount(h, items), "2 selected");
  set.dispose();
});

for (const [id, picks, query] of [
  ["people", ["prop hat", "cast ada"], "hat"],
  ["packing", ["gear drone", "gear tripod"], "tripod"]
] as const) {
  test(`${id} counts a pick the search hides as not shown`, () => {
    const h = sheetFixture();
    const { set, byId } = views(h);
    const view = byId(id);
    h.shell.selectMode = true;
    view.render(h.list, h.ctx);
    for (const key of picks) click(h.list.querySelector('[data-select-key="' + key + '"]'));
    h.shell.query = query;
    assert.equal(bulkCount(h, view), "2 selected, 1 not shown");
    click(h.bulkHost.querySelector('[data-bulk="have"]'));
    assert.deepEqual(h.calls.at(-1), ["status-of", [...picks], "have"]);
    assert.deepEqual(h.notShown, [1]);
    h.shell.query = "";
    assert.equal(bulkCount(h, view), "2 selected");
    set.dispose();
  });
}

for (const [id, name, write] of [
  ["people", "New crew member", ["person", "New crew member"]],
  ["packing", "Spare battery", ["add", "gear", "Spare battery", ""]]
] as const) {
  test(`${id} keeps an unsubmitted name when its rows repaint`, { timeout: 5000 }, (t) => {
    const h = sheetFixture();
    const { set, byId } = views(h);
    t.after(() => { set.dispose(); h.win.close(); });
    const view = byId(id);
    const render = () => view.render(h.list, h.ctx);
    const field = () => h.list.querySelector<HTMLInputElement>('[data-add-form] input[name="name"]');
    render();
    click(h.list.querySelector('[data-add="start"]'));
    render();
    const input = field();
    assert.ok(input);
    input.value = name;
    input.dispatchEvent(new h.win.Event("input", { bubbles: true }));
    click(h.list.querySelector("[data-status-key]"));
    render();
    assert.equal(field()?.value, name);
    field()?.form?.dispatchEvent(new h.win.Event("submit", { bubbles: true, cancelable: true }));
    assert.deepEqual(h.calls.at(-1), write);
    render();
    assert.equal(field(), null);
  });
}

test("People groups by crew member then Unassigned and adds a person inline", () => {
  const h = sheetFixture();
  const { set, byId } = views(h);
  const people = byId("people");
  people.render(h.list, h.ctx);
  assert.deepEqual([...h.list.querySelectorAll("tr.sgrp")].map(row => row.textContent),
    ["Ada Crew (1 · 1 to prep)", "Unassigned (4 · 4 to prep)"]);
  click(h.list.querySelector('[data-add="start"]'));
  people.render(h.list, h.ctx);
  const form = h.list.querySelector<HTMLFormElement>("form[data-add-form]");
  (form?.elements.namedItem("name") as HTMLInputElement).value = "Bo";
  form?.dispatchEvent(new (h.win as Window & typeof globalThis).Event("submit", { bubbles: true, cancelable: true }));
  assert.deepEqual(h.calls.at(-1), ["person", "Bo"]);
  set.dispose();
});

test("Packing splits gear into from-script and off-script and adds off-script gear", () => {
  const h = sheetFixture();
  const { set, byId } = views(h);
  const packing = byId("packing");
  packing.render(h.list, h.ctx);
  assert.deepEqual([...h.list.querySelectorAll("tr.sgrp")].map(row => row.textContent), ["From script (1)", "Off-script packing (1)"]);
  assert.deepEqual(rowKeys(h.list), ["gear drone", "gear tripod"]);
  click(h.list.querySelector('[data-add="start"]'));
  packing.render(h.list, h.ctx);
  const form = h.list.querySelector<HTMLFormElement>("form[data-add-form]");
  (form?.elements.namedItem("name") as HTMLInputElement).value = "Gaffer tape";
  form?.dispatchEvent(new (h.win as Window & typeof globalThis).Event("submit", { bubbles: true, cancelable: true }));
  assert.deepEqual(h.calls.at(-1), ["add", "gear", "Gaffer tape", ""]);
  set.dispose();
});

test("People lists a crew member who has no assigned items", () => {
  const h = sheetFixture();
  h.document.replace({ ...h.doc, people: [...h.doc.people, { id: "p2", name: "Carol" }] });
  const set = createProductionSheetViews(h.ports);
  try {
    set.views.find(view => view.id === "people")?.render(h.list, h.ctx);
    assert.ok([...h.list.querySelectorAll(".sgrp")].some(group => group.textContent === "Carol (0)"));
  } finally { set.dispose(); h.win.close(); }
});

test("Prep folds filmed beats, expands a beat and opens its items", () => {
  const h = sheetFixture();
  const { set, byId } = views(h);
  const prep = byId("prep");
  assert.equal(prep.count?.(), 4, "the unmentioned Tripod is not counted");
  prep.render(h.list, h.ctx);
  assert.equal(h.list.querySelectorAll(".prep-beat").length, 2);
  click(h.list.querySelector("[data-fold]"));
  prep.render(h.list, h.ctx);
  assert.equal(h.list.querySelectorAll(".prep-beat").length, 3);
  assert.equal(h.list.querySelector("[data-fold]")?.textContent, "Hide filmed");
  click(h.list.querySelector('[data-beat-toggle="r2"]'));
  prep.render(h.list, h.ctx);
  const opened = [...h.list.querySelectorAll<HTMLElement>(".prep-beat.is-open [data-open-key]")].map(el => el.dataset["openKey"]);
  assert.deepEqual(opened, ["location beach", "cast ada"]);
  assert.ok(!h.list.textContent?.includes("Explosion"));
  click(h.list.querySelector('[data-open-key="cast ada"]'));
  assert.deepEqual(h.shell.opened, ["cast ada"]);
  click(h.list.querySelector('[data-jump-row="r2"]'));
  assert.deepEqual(h.calls.at(-1), ["jump", "r2"]);
  set.dispose();
});

test("Shoot shows each location with filmed count, beat links and on-set needs only", () => {
  const h = sheetFixture();
  const { set, byId } = views(h);
  const shoot = byId("shoot");
  shoot.render(h.list, h.ctx);
  const section = h.list.querySelector('.shoot-loc[data-shoot-key="location beach"]');
  assert.match(section?.querySelector(".shoot-loc-sum")?.textContent ?? "", /^1\/2 filmed · /);
  assert.deepEqual([...section?.querySelectorAll<HTMLElement>(".shoot-beat-link") ?? []].map(el => el.dataset["jumpRow"]), ["r1", "r2"]);
  assert.deepEqual([...section?.querySelectorAll<HTMLElement>(".sheet-quiet-row") ?? []].map(el => el.dataset["key"]), ["prop hat", "cast ada"]);
  assert.ok(!h.list.textContent?.includes("Explosion"));
  click(section?.querySelector('[data-jump-row="r1"]'));
  assert.deepEqual(h.calls.at(-1), ["jump", "r1"]);
  set.dispose();
});

test("the inspector shows a production item's beat, steps through its beats and follows the beat filter", () => {
  const h = sheetFixture();
  const { set, byId } = views(h);
  const items = byId("items");
  const shown = () => [".beat-head", '[data-beat-col="visual"] .beat-col-text', '[data-beat-col="audio"] .beat-col-text']
    .map(selector => h.inspectorHost.querySelector(selector)?.textContent);
  items.render(h.list, h.ctx);
  items.inspectItem?.(h.inspectorHost, "location beach");
  assert.deepEqual(shown(), ["Beat A.1‹1 of 2›", "Hat at Beach", "One"]);
  click(h.inspectorHost.querySelector('[data-act="beat-prev"]'));
  assert.deepEqual(shown(), ["Beat A.2‹2 of 2›", "Beach Ada", "Two words here"]);
  h.shell.scope = beatScope("Beat A.1", "r1");
  items.refreshInspector?.(h.inspectorHost, "location beach");
  assert.deepEqual(shown(), ["Beat A.1", "Hat at Beach", "One"]);
  items.inspectItem?.(h.inspectorHost, "gear tripod");
  assert.equal(h.inspectorHost.querySelector(".beat-preview"), null);
  set.dispose();
});

test("the inspector shows status, owner, notes with links, mentions and the untagged notice", () => {
  const h = sheetFixture();
  const { set, byId } = views(h);
  const items = byId("items");
  items.render(h.list, h.ctx);
  items.inspectItem?.(h.inspectorHost, "prop hat");
  const host = h.inspectorHost;
  assert.equal(host.querySelector(".insp-title")?.textContent, "Hat");
  assert.equal(host.querySelector(".insp-cat-line")?.textContent, "Prop");
  assert.deepEqual([...host.querySelectorAll<HTMLElement>('[data-act="status"]')].map(b => [b.textContent, b.getAttribute("aria-pressed")]),
    [["Needed", "true"], ["Sourcing", "false"], ["Have it", "false"], ["Returned", "false"]]);
  assert.equal(host.querySelector<HTMLSelectElement>('[data-field="owner"]')?.value, "p1");
  assert.equal(host.querySelector('[data-field="path"]'), null);
  assert.equal(host.querySelector<HTMLTextAreaElement>('[data-field="notes"]')?.value, "Felt https://example.com/hat");
  click(host.querySelector('[data-act="open-url"]'));
  assert.deepEqual(h.calls.at(-1), ["link", "https://example.com/hat"]);
  click(host.querySelector('[data-act="jump"]'));
  assert.deepEqual(h.calls.at(-1), ["jump", "r1"]);
  assert.match(host.querySelector('[data-act="tag-all"]')?.textContent ?? "", /Tag all 2/);
  click(host.querySelector('[data-act="tag-all"]'));
  assert.deepEqual(h.calls.at(-1), ["tag-all", "prop hat"]);
  click(host.querySelector('[data-act="status"][data-status="have"]'));
  assert.deepEqual(h.calls.at(-1), ["status", "prop hat", "have"]);
  const owner = host.querySelector<HTMLSelectElement>('[data-field="owner"]');
  if (owner) owner.value = "";
  owner?.dispatchEvent(new (h.win as Window & typeof globalThis).Event("change", { bubbles: true }));
  assert.deepEqual(h.calls.at(-1), ["owner", "prop hat", ""]);
  assert.equal(host.querySelector<HTMLSelectElement>('[data-field="owner"]')?.value, "p1", "an owner that was not saved is not shown");
  set.dispose();
});

test("notes typing writes live, updates the note cell, and survives an inspector refresh", () => {
  const h = sheetFixture();
  const { set, byId } = views(h);
  const items = byId("items");
  items.render(h.list, h.ctx);
  items.inspectItem?.(h.inspectorHost, "prop hat");
  const W = h.win as Window & typeof globalThis;
  const notes = h.inspectorHost.querySelector<HTMLTextAreaElement>('[data-field="notes"]');
  if (!notes) throw new Error("no notes");
  notes.focus();
  notes.value = "Straw https://example.com/straw";
  notes.setSelectionRange(3, 5);
  notes.dispatchEvent(new W.Event("input", { bubbles: true }));
  assert.deepEqual(h.calls.at(-1), ["notes", "prop hat", "Straw https://example.com/straw", false]);
  assert.equal(h.list.querySelector('[data-note-cell="prop hat"]')?.textContent, "Straw https://example.com/straw");
  assert.equal(h.inspectorHost.querySelector('[data-act="open-url"]')?.getAttribute("data-url"), "https://example.com/straw");
  items.refreshInspector?.(h.inspectorHost, "prop hat");
  const again = h.inspectorHost.querySelector<HTMLTextAreaElement>('[data-field="notes"]');
  assert.equal(again?.value, "Straw https://example.com/straw");
  assert.equal(h.win.document.activeElement, again);
  assert.deepEqual([again?.selectionStart, again?.selectionEnd], [3, 5]);
  set.dispose();
});

test("leaving a notes box nobody typed in writes nothing, also when the item already has newer notes", () => {
  const h = sheetFixture();
  const { set, byId } = views(h);
  byId("items").inspectItem?.(h.inspectorHost, "prop hat");
  const notes = h.inspectorHost.querySelector<HTMLTextAreaElement>('[data-field="notes"]');
  notes?.focus();
  h.document.edit({ ...h.doc, productionTags: h.doc.productionTags.map(tag => tag?.id === "t_hat" ? { ...tag, notes: "Newer" } : tag) } as typeof h.doc);
  notes?.blur();
  assert.deepEqual(h.calls.filter(call => call[0] === "notes"), []);
  set.dispose();
});

test("held drafts fill the inspector boxes", () => {
  const h = sheetFixture();
  h.drafts.set("notes|prop hat", "Unsaved words");
  const { set, byId } = views(h);
  byId("items").inspectItem?.(h.inspectorHost, "prop hat");
  const notes = h.inspectorHost.querySelector<HTMLTextAreaElement>('[data-field="notes"]');
  assert.equal(notes?.value, "Unsaved words");
  assert.equal(notes?.getAttribute("data-unsaved"), "true");
  set.dispose();
});

test("rename saves through the writer and reopens on the new key; remove takes two clicks", () => {
  const h = sheetFixture();
  const { set, byId } = views(h);
  const items = byId("items");
  items.render(h.list, h.ctx);
  items.inspectItem?.(h.inspectorHost, "prop hat");
  click(h.inspectorHost.querySelector('[data-act="rename"]'));
  const input = h.inspectorHost.querySelector<HTMLInputElement>('[data-field="rename"]');
  assert.ok(input);
  input.value = "Cap";
  h.inspectorHost.querySelector("form")?.dispatchEvent(new (h.win as Window & typeof globalThis).Event("submit", { bubbles: true, cancelable: true }));
  assert.deepEqual(h.calls.at(-1), ["rename", "prop hat", "Cap"]);
  assert.deepEqual(h.shell.opened, ["prop cap"]);

  items.inspectItem?.(h.inspectorHost, "gear tripod");
  const remove = () => h.inspectorHost.querySelector<HTMLElement>('[data-act="remove"]');
  assert.equal(remove()?.textContent, "Delete from list");
  click(remove());
  assert.equal(remove()?.textContent, "Confirm remove");
  click(remove());
  assert.deepEqual(h.calls.at(-1), ["delete", "gear tripod"]);
  assert.equal(h.shell.closed, 1);

  items.inspectItem?.(h.inspectorHost, "cast ada");
  assert.equal(remove()?.textContent, "Remove label");
  click(remove());
  click(remove());
  assert.deepEqual(h.calls.at(-1), ["remove", "cast ada"]);
  set.dispose();
});

test("on-set items without a path show no path field", () => {
  const h = sheetFixture();
  const { set, byId } = views(h);
  byId("items").inspectItem?.(h.inspectorHost, "location beach");
  assert.equal(h.inspectorHost.querySelector('[data-field="path"]'), null);
  set.dispose();
});

test("dispose removes the sheet and inspector listeners", () => {
  const h = sheetFixture();
  const { set, byId } = views(h);
  const items = byId("items");
  items.render(h.list, h.ctx);
  items.inspectItem?.(h.inspectorHost, "prop hat");
  set.dispose();
  click(h.list.querySelector('tr.srow[data-key="cast ada"] td'));
  click(h.list.querySelector("[data-status-key]"));
  click(h.inspectorHost.querySelector('[data-act="status"]'));
  assert.deepEqual([h.shell.opened, h.calls], [[], []]);
});

function panelFixture() {
  const win = jsdomWindow() as unknown as Window & typeof globalThis;
  const realm = globalThis as unknown as Record<string, unknown>;
  realm.window = win;
  realm.document = win.document;
  win.document.body.innerHTML = '<div id="production-panel" hidden></div><div id="gear-panel" hidden></div>';
  const migration = fakeMigration();
  const doc = migrateRows({ schema: 2, rows: [], productionTags: [{ id: "t_fx", cat: "vfx", name: "Glow" }] }, migration.ports);
  const document = fakeDocument(doc);
  const edits = fakeEdits();
  const ports: TagPanelPorts = {
    sharedCommands: fakeSharedCommands(),
    preferences: { panelGrouping: () => null },
    changes: { onChange: () => () => {} },
    focus: { lastRow: () => null },
    beats: { setFilmed: () => {}, reveal: () => {} },
    footage: { entries: () => [], open: () => {} },
    view: {
      prep: () => createProductionPrepState(),
      gearGroupBy: () => "flat", productionGroupBy: () => "cat",
      setGearGroupBy: () => {}, setProductionGroupBy: () => {},
      setTagAddingPerson: () => {}, setTagRenaming: () => {},
      tagAddingPersonKey: () => null, tagRenamingKey: () => null,
      tagExpandedKey: () => null, setTagExpanded: () => {}
    },
    document: document.document,
    lifetime: document.lifetime,
    edits: edits.edits,
    shared: fakeStandaloneRecords(),
    production: createProductionIndex(migration.ports.readers, deepFreeze),
    text: {
      productionReaders: migration.ports.readers,
      cellOf: () => deepFreeze([]),
      scriptCellOf: () => deepFreeze([]),
      inertBody: (html) => { const body = win.document.createElement("div"); body.innerHTML = String(html ?? ""); return body; },
      retagBody: (body) => body.innerHTML,
      sanitizeHtml: (html) => String(html ?? "")
    },
    deletion: createDeleteConfirm({ start: () => 0, stop: () => {} }),
    selection: createProductionSelection({ start: () => 0, stop: () => {} }),
    shotHiding: { reveal: () => {} },
    panels: { open: () => {} },
    personColors: { personColor: () => "blue" },
    undo: { undo: () => {}, last: () => null, breakCoalescing: () => {} },
    notices: fakeNotices().notices,
    ids: migration.ids,
    bulkTag: () => ({ hits: 0, inTags: 0, skipped: 0 })
  };
  return { doc, edits, ports, document, migration };
}

function applied(h: ReturnType<typeof panelFixture>, doc: ValidatedDocument): ValidatedDocument {
  const capabilities = createSessionCapabilities("standalone", { edit: () => ({ allowed: true }), comment: () => ({ allowed: true }) });
  const live = migrateRows(structuredClone(doc), h.migration.ports);
  for (const command of h.edits.ran) {
    const plan = command.plan(live, capabilities);
    if (plan && !("refused" in plan)) plan.apply(live);
  }
  return live;
}

test("setTagPath writes the path through the shared tag writer, and an empty path clears it", () => {
  const h = panelFixture();
  const mounted = startTagPanels(h.ports);
  try {
    mounted.sheet.setPath(tagKey("vfx", "Glow"), "  edit/gfx/glow.mov ");
    assert.equal(h.edits.ran.length, 1);
    assert.equal(h.edits.ran[0]?.name, "update-tags");
    const withPath = applied(h, h.doc);
    assert.equal(withPath.productionTags.find(tag => tag?.name === "Glow")?.path, "edit/gfx/glow.mov");
    h.document.replace(withPath);
    h.edits.ran.length = 0;
    mounted.sheet.setPath(tagKey("vfx", "Glow"), "");
    assert.equal(h.edits.ran.length, 1);
    const cleared = applied(h, withPath);
    assert.equal(cleared.productionTags.find(tag => tag?.name === "Glow")?.path, undefined);
    assert.equal(mounted.sheet.draft("path", tagKey("vfx", "Glow")), null);
  } finally { mounted.dispose(); }
});

test("addItem registers a new post asset with its path; disposed writers do nothing", () => {
  const h = panelFixture();
  const mounted = startTagPanels(h.ports);
  mounted.sheet.addItem("sound", "Theme", "https://example.com/theme");
  assert.equal(h.edits.ran.length, 1);
  const added = applied(h, h.doc).productionTags.find(tag => tag?.name === "Theme");
  assert.deepEqual([added?.cat, added?.path], ["sound", "https://example.com/theme"]);
  mounted.dispose();
  h.edits.ran.length = 0;
  mounted.sheet.setPath(tagKey("vfx", "Glow"), "x");
  assert.equal(h.edits.ran.length, 0);
});

test("adding a name that is already listed warns and leaves the existing item alone", () => {
  const h = panelFixture();
  const notices = fakeNotices();
  const mounted = startTagPanels({ ...h.ports, notices: notices.notices });
  try {
    const run = mounted.sheet.addItem("vfx", " glow ", "edit/other.mov");
    assert.deepEqual(run, { changed: false, held: false });
    assert.equal(h.edits.ran.length, 0);
    assert.deepEqual(notices.shown.map(item => [item.message, item.kind]), [["glow is already in the list", "warn"]]);
  } finally { mounted.dispose(); }
});

test("the bulk status notice counts the marked items the sheet does not show, and is unchanged when it shows them all", () => {
  const h = panelFixture();
  const notices = fakeNotices();
  const mounted = startTagPanels({ ...h.ports, notices: notices.notices });
  try {
    mounted.sheet.setStatusOf([tagKey("vfx", "Glow")], "have", 1);
    mounted.sheet.setStatusOf([tagKey("vfx", "Glow")], "needed", 0);
    assert.deepEqual(notices.shown.map(item => [item.message, item.kind]),
      [["Marked 1 item Have it, 1 not shown", "ok"], ["Marked 1 item Needed", "ok"]]);
  } finally { mounted.dispose(); }
});

test("an unmerged edit offers Use this, and the banner goes once the value matches", () => {
  const h = sheetFixture();
  const { set, byId } = views(h);
  const entry = (h.doc.productionTags as unknown as Record<string, unknown>[]).find(tag => tag["name"] === "Hat");
  if (entry) entry["unmergedEdits"] = [{ field: "notes", value: "Wool" }, { field: "status", value: "needed" }];
  byId("items").inspectItem?.(h.inspectorHost, "prop hat");
  const banners = () => [...h.inspectorHost.querySelectorAll(".notice-box.is-warn")];
  assert.equal(banners().length, 1);
  assert.equal(h.inspectorHost.querySelector('[data-act="mine"]'), null);
  const use = h.inspectorHost.querySelector('[data-act="theirs"]');
  assert.equal(use?.textContent, "Use this");
  const notes = () => h.inspectorHost.querySelector<HTMLTextAreaElement>('textarea[data-field="notes"]') as HTMLTextAreaElement;
  notes().value = "Not stored";
  if (entry) entry["notes"] = "Wool";
  click(use);
  assert.equal(notes().value, "Wool");
  assert.deepEqual(h.calls.at(-1), ["notes", "prop hat", "Wool", true]);
  assert.equal(banners().length, 0);
  set.dispose();
});

test("switching to Prep or Shoot unbinds the table's column listeners", () => {
  const h = sheetFixture();
  const { set, byId } = views(h);
  byId("items").render(h.list, h.ctx);
  const resizer = h.list.querySelector("th[data-col-id='owner'] .col-resizer");
  const W = h.win as Window & typeof globalThis;
  byId("prep").render(h.list, h.ctx);
  resizer?.dispatchEvent(new W.MouseEvent("dblclick", { bubbles: true }));
  assert.equal(h.shell.renders, 0);
  byId("items").render(h.list, h.ctx);
  h.list.querySelector("th[data-col-id='owner'] .col-resizer")?.dispatchEvent(new W.MouseEvent("dblclick", { bubbles: true }));
  assert.equal(h.shell.renders, 1);
  set.dispose();
});

test("a beat or scene filter keeps only the items that beat needs, on every production view", () => {
  const h = sheetFixture();
  const { set, byId } = views(h);
  h.shell.scope = beatScope("Beat A.2", "r2");
  byId("items").render(h.list, h.ctx);
  assert.deepEqual(rowKeys(h.list), [tagKey("location", "Beach"), tagKey("cast", "Ada")]);
  assert.equal(byId("items").hasItem?.("prop hat", h.shell.scope), false);
  assert.equal(byId("items").hasItem?.("prop hat", null), true);
  assert.equal(byId("items").hasItem?.("cast ada", h.shell.scope), true);
  byId("people").render(h.list, h.ctx);
  assert.deepEqual(rowKeys(h.list), [tagKey("location", "Beach"), tagKey("cast", "Ada")]);
  h.shell.scope = beatScope("Beat A.3", "r3");
  byId("packing").render(h.list, h.ctx);
  assert.deepEqual(rowKeys(h.list), [tagKey("gear", "Drone")]);
  h.shell.scope = beatScope("Scene A", "r1", "r2");
  byId("items").render(h.list, h.ctx);
  assert.deepEqual(rowKeys(h.list), [tagKey("prop", "Hat"), tagKey("location", "Beach"), tagKey("cast", "Ada")]);
  set.dispose();
});

test("a filtered view with nothing in the beat says so, naming the beat", () => {
  const h = sheetFixture();
  const { set, byId } = views(h);
  h.shell.scope = beatScope("Beat A.4", "r4");
  byId("items").render(h.list, h.ctx);
  assert.equal(h.list.querySelector(".sec-empty")?.textContent, "No items needed for Beat A.4.");
  byId("packing").render(h.list, h.ctx);
  assert.equal(h.list.querySelector(".sec-empty")?.textContent, "No gear needed for Beat A.4.");
  byId("prep").render(h.list, h.ctx);
  assert.equal(h.list.querySelector(".sec-empty")?.textContent, "No prep needed for Beat A.4.");
  byId("shoot").render(h.list, h.ctx);
  assert.equal(h.list.querySelector(".sec-empty")?.textContent, "No locations needed for Beat A.4.");
  set.dispose();
});

test("Prep and Shoot show only the filtered beats and what those beats need", () => {
  const h = sheetFixture();
  const { set, byId } = views(h);
  h.shell.scope = beatScope("Beat A.2", "r2");
  byId("prep").render(h.list, h.ctx);
  assert.deepEqual([...h.list.querySelectorAll(".prep-beat-num")].map(el => el.textContent), ["Beat A.2"]);
  byId("shoot").render(h.list, h.ctx);
  const section = h.list.querySelector('.shoot-loc[data-shoot-key="location beach"]');
  assert.deepEqual([...section?.querySelectorAll<HTMLElement>(".shoot-beat-link") ?? []].map(el => el.dataset["jumpRow"]), ["r2"]);
  assert.deepEqual([...section?.querySelectorAll<HTMLElement>(".sheet-quiet-row") ?? []].map(el => el.dataset["key"]), ["cast ada"]);
  assert.equal(byId("shoot").hasItem?.("prop hat", h.shell.scope), false);
  set.dispose();
});
