import test from "node:test";
import assert from "node:assert/strict";
import { jsdomWindow } from "../editing/jsdom.mjs";
import { migrateRows } from "../../../src/core/migrate.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";
import { fakeCapabilities, fakeDocument, fakeNotices, fakeStandaloneRecords } from "../fakes.ts";
import { addShotPropCommand } from "../../../src/application/commands/broll-records.ts";
import { recordCommandRun, RECORD_CHANGED } from "../../../src/application/commands/shared-records.ts";
import { createTableColumnLayouts } from "../../../src/application/preferences/table-column-layout.ts";
import { brollPropKey } from "../../../src/core/document/broll.ts";
import type { ValidatedDocument } from "../../../src/core/document/validated.ts";
import type { BrollEntry } from "../../../src/core/production/broll.ts";
import type { PresentedProductionEntry } from "../../../src/core/production/index.ts";
import type { BrollSheetPorts } from "../../../src/features/broll/ports.ts";
import { BROLL_SHEET_COLUMNS, createBrollSheetView } from "../../../src/features/broll/sheet.ts";
import type { BrollSheetRenderContext } from "../../../src/features/broll/sheet.ts";
import { noteLinks } from "../../../src/features/broll/sheet-inspector.ts";
import type { WorkspaceScope } from "../../../src/features/common/workspace-scope.ts";
import type { WorkspaceView } from "../../../src/features/workspace/ports.ts";
import { createWorkspaceShell } from "../../../src/features/workspace/shell.ts";

const win = jsdomWindow() as unknown as Window & typeof globalThis;
const realm = globalThis as unknown as Record<string, unknown>;
realm.window = win;
realm.document = win.document;

interface ShotPlace {
  readonly rowId: string | null;
  readonly rowIndex: number;
  readonly shotNumber: string;
  readonly beatNumber: string;
  readonly orphaned?: boolean;
}

const PLACES: Record<string, ShotPlace> = {
  gulls: { rowId: "r1", rowIndex: 0, shotNumber: "A1.1", beatNumber: "A1" },
  pier: { rowId: "r1", rowIndex: 0, shotNumber: "A1.2", beatNumber: "A1" },
  kite: { rowId: "r2", rowIndex: 1, shotNumber: "A6.1", beatNumber: "A6" },
  lost: { rowId: null, rowIndex: -1, shotNumber: "", beatNumber: "", orphaned: true },
  extra: { rowId: null, rowIndex: -1, shotNumber: "", beatNumber: "" }
};

function shot(id: string, name: string, extra: Record<string, unknown> = {}) {
  return { id, name, desc: "", status: "unshot", reshoot: false, notes: "", owner: "", audioRef: "", location: "", props: [], origin: "script", ...extra };
}

function makeDoc(): ValidatedDocument {
  return migrateRows({
    title: "Harbour",
    rows: [{ id: "r1", visualText: "", audioText: "Morning on the water." }, { id: "r2", visualText: "", audioText: "The kite rises." }],
    people: [{ id: "p1", name: "Ana" }, { id: "p2", name: "Ben" }],
    productionTags: [{ id: "t-kite", cat: "prop", name: "Kite" }, { id: "t-boat", cat: "prop", name: "Boat" }],
    brollShots: [
      shot("gulls", "Gulls over the pier", { location: "Harbour", owner: "p1", audioRef: "Morning on the water.", notes: "Wide lens", props: [{ id: "t-kite", name: "Kite" }, { id: "t-boat", name: "Boat" }] }),
      shot("pier", "Pier at dawn", { status: "shot", location: "Pier" }),
      shot("kite", "Kite close-up", { reshoot: true, props: [{ id: "t-kite", name: "Kite" }], notes: "See https://example.com/ref." }),
      shot("lost", "Cut line"),
      shot("extra", "Pickup")
    ]
  }, fakeMigration().ports);
}

function entriesOf(doc: ValidatedDocument): BrollEntry[] {
  return doc.brollShots.map(rec => {
    const place = PLACES[rec.id] ?? { rowId: null, rowIndex: -1, shotNumber: "", beatNumber: "" };
    return {
      ...place, orphaned: !!place.orphaned, rec, id: rec.id, name: rec.name, desc: rec.desc ?? "", ordinal: 0, markerless: false,
      shortShotNumber: place.shotNumber, status: rec.status === "shot" ? "shot" : "unshot", reshoot: !!rec.reshoot,
      notes: rec.notes ?? "", owner: rec.owner ?? "", audioRef: rec.audioRef ?? "", location: rec.location ?? "", origin: rec.origin,
      props: (rec.props ?? []).flatMap(p => p ? [{ key: p.id ?? "", id: p.id ?? "", name: p.name ?? "", status: "", auto: false, hand: true, tracked: true,
        ref: brollPropKey(p.id ?? "", p.name) }] : [])
    };
  });
}

function fixture(scriptProp = false) {
  win.document.body.innerHTML = '<div id="list"></div><div id="insp"></div>';
  const list = win.document.getElementById("list") as HTMLElement;
  const insp = win.document.getElementById("insp") as HTMLElement;
  const doc = makeDoc();
  const document = fakeDocument(doc);
  const caps = fakeCapabilities();
  const ran: string[] = [];
  const reveals: string[] = [];
  const focused: string[] = [];
  const renamed: [string, string][] = [];
  const notices = fakeNotices();
  const saved = new Map<string, string>();
  const shared = fakeStandaloneRecords();
  const faults = { edits: 0 };
  const edits: BrollSheetPorts["edits"] = {
    edit: command => {
      if (faults.edits > 0) { faults.edits--; throw new Error("edit failed"); }
      ran.push(command.name);
      const plan = command.plan(doc, caps);
      if (!plan || "refused" in plan) return false;
      plan.apply(doc);
      return true;
    },
    run: () => { throw new Error("standalone edits only"); }
  };
  const production = [{ cat: { id: "location" }, name: "Harbour" }, { cat: { id: "location" }, name: "Market" }, { cat: { id: "prop" }, name: "Kite" }] as unknown as PresentedProductionEntry[];
  const ports: BrollSheetPorts = {
    document: document.document,
    edits,
    shared,
    ids: { id: prefix => prefix + "new", docId: () => "doc" },
    production: { entries: () => production },
    records: {
      brollEntries: () => entriesOf(doc).map(entry => scriptProp && entry.id === "gulls"
        ? { ...entry, props: [...entry.props, { key: "n:rope", id: "", name: "Rope", status: "", auto: true, hand: false, tracked: false, ref: "" }] }
        : entry),
      settledId: id => id,
      addBrollProp: (id, name) => recordCommandRun(edits, addShotPropCommand(id, name)),
      brollNameFits: () => true,
      renameBrollInScript: (entry, name) => {
        renamed.push([entry.id, name]);
        const rec = doc.brollShots.find(r => r.id === entry.id);
        if (rec) rec.name = name;
        return RECORD_CHANGED;
      }
    },
    columns: createTableColumnLayouts({ storage: () => ({ getItem: k => saved.get(k) ?? null, setItem: (k, v) => { saved.set(k, v); }, removeItem: k => { saved.delete(k); } }) }),
    undo: { breakCoalescing: () => {} },
    notices: notices.notices,
    shotHiding: { reveal: rowId => { reveals.push(rowId); } },
    rows: { focusField: (rowId, field) => { focused.push(rowId + ":" + field); } }
  };
  const view = createBrollSheetView(ports);
  const state = { query: "", scope: null as WorkspaceScope | null, selectMode: false, inspected: null as string | null, renders: 0, exits: 0 };
  let exitSelect: (() => void) | null = null;

  function render(): void {
    state.renders++;
    const ctx: BrollSheetRenderContext = {
      query: state.query,
      scope: state.scope,
      selectMode: state.selectMode,
      inspectedId: state.inspected,
      openInspector: id => { state.inspected = id; render(); },
      closeInspector: () => { state.inspected = null; render(); },
      render
    };
    list.replaceChildren();
    view.render(list, ctx);
    if (state.inspected === null) { insp.replaceChildren(); return; }
    if (insp.querySelector(".broll-insp") && insp.contains(win.document.activeElement)) view.refreshInspector(insp, state.inspected);
    else { insp.replaceChildren(); view.inspectItem(insp, state.inspected); }
  }

  function startSelect(): void {
    state.selectMode = true;
    exitSelect = () => { state.selectMode = false; state.exits++; view.onExitSelect(); exitSelect = null; render(); };
    render();
  }

  function bulk(): HTMLElement {
    const host = win.document.createElement("div");
    view.renderBulkBar(host, { exitSelect: () => exitSelect?.() });
    win.document.body.append(host);
    return host;
  }

  function rows(): HTMLTableRowElement[] {
    return Array.from(list.querySelectorAll<HTMLTableRowElement>("tr.srow"));
  }

  function row(id: string): HTMLTableRowElement {
    const found = list.querySelector<HTMLTableRowElement>('tr.srow[data-id="' + id + '"]');
    assert.ok(found, "row " + id);
    return found;
  }

  function stored(id: string) {
    const rec = doc.brollShots.find(r => r.id === id);
    assert.ok(rec, "shot " + id);
    return rec;
  }

  function q(root: ParentNode, selector: string): HTMLElement {
    const el = root.querySelector<HTMLElement>(selector);
    assert.ok(el, selector);
    return el;
  }

  function fire(el: Element, type: string): void {
    el.dispatchEvent(new win.Event(type, { bubbles: true }));
  }

  function type(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
    el.value = value;
    fire(el, "input");
  }

  function groupLabels(): string[] {
    return Array.from(list.querySelectorAll("tr.sgrp td")).map(td => td.firstChild?.textContent ?? "");
  }

  render();
  return { view, doc, document, list, insp, state, faults, ran, reveals, focused, renamed, notices, saved, render, startSelect, bulk, rows, row, stored, q, fire, type, groupLabels };
}

test("b-roll sheet: the view is a workspace view named B-roll that counts shots still to film", () => {
  const f = fixture();
  const asView: WorkspaceView = f.view;
  assert.equal(asView.id, "broll");
  assert.equal(asView.label, "B-roll");
  assert.equal(asView.count?.(), 4);
  assert.equal(asView.supportsSelect, true);
  assert.equal(f.view.hasItem("kite"), true);
  assert.equal(f.view.hasItem("nope"), false);
  assert.equal(f.q(f.list, ".broll-sheet-summary").textContent, "4 left · 5 shots");
});

test("b-roll sheet: groups switch between beat, location and prop, with no By scene button", () => {
  const f = fixture();
  const buttons = Array.from(f.list.querySelectorAll<HTMLButtonElement>("[data-group-by]"));
  assert.deepEqual(buttons.map(b => b.textContent), ["By beat", "By location", "By prop"]);
  assert.equal(buttons[0]?.getAttribute("aria-pressed"), "true");
  assert.deepEqual(f.groupLabels(), ["Beat A1", "Beat A6", "Added here"]);

  (f.q(f.list, '[data-group-by="location"]') as HTMLButtonElement).click();
  assert.deepEqual(f.groupLabels(), ["Harbour", "Pier", "No location"]);
  assert.equal(f.q(f.list, '[data-group-by="location"]').getAttribute("aria-pressed"), "true");

  (f.q(f.list, '[data-group-by="prop"]') as HTMLButtonElement).click();
  assert.deepEqual(f.groupLabels(), ["Boat", "Kite", "No prop set"]);
  const gullsRows = f.rows().filter(r => r.getAttribute("data-id") === "gulls").map(r => r.getAttribute("data-group"));
  assert.deepEqual(gullsRows, ["prop:boat", "prop:kite"]);
  const none = f.rows().filter(r => r.getAttribute("data-group") === "__none__").map(r => r.getAttribute("data-id"));
  assert.deepEqual(none.sort(), ["extra", "lost", "pier"]);
});

test("b-roll sheet: columns come from the column layout, reorder and resize through bindTableColumns, and reset", () => {
  const f = fixture();
  const heads = () => Array.from(f.list.querySelectorAll<HTMLTableCellElement>("th[data-col-id]")).map(th => th.getAttribute("data-col-id"));
  assert.deepEqual(heads(), BROLL_SHEET_COLUMNS.map(c => c.id));
  assert.deepEqual(BROLL_SHEET_COLUMNS.map(c => [c.label, c.defaultWidth, c.minWidth]), [
    ["Shot", 90, 68], ["Description", 260, 140], ["Location", 126, 82], ["Props", 148, 84], ["Owner", 108, 76], ["Cuts against", 210, 110], ["Notes", 230, 110]
  ]);
  const th = (f.q(f.list, 'th[data-col-id="notes"]') as HTMLTableCellElement);
  assert.equal(th.draggable, true);
  assert.ok(th.querySelector(".col-resizer"));
  const cols = Array.from(f.list.querySelectorAll<HTMLTableColElement>("colgroup col")).map(c => c.style.width);
  assert.equal(cols[0], "90px");
  assert.equal(f.view.isColsCustom(), false);

  const source = (f.q(f.list, 'th[data-col-id="notes"]') as HTMLTableCellElement);
  const target = (f.q(f.list, 'th[data-col-id="shot"]') as HTMLTableCellElement);
  source.dispatchEvent(new win.Event("dragstart", { bubbles: true }));
  const drop = new win.MouseEvent("drop", { bubbles: true, cancelable: true, clientX: -1 });
  target.dispatchEvent(drop);
  assert.deepEqual(heads().slice(0, 2), ["notes", "shot"]);
  assert.equal(f.view.isColsCustom(), true);
  assert.ok(f.q(f.row("kite"), "td:first-child .broll-sheet-filmed"), "the leading cell carries the row controls");

  const resizer = (f.q(f.list, 'th[data-col-id="desc"] .col-resizer') as HTMLElement);
  resizer.dispatchEvent(new win.MouseEvent("dblclick", { bubbles: true, cancelable: true }));
  f.view.resetCols();
  f.render();
  assert.deepEqual(heads(), BROLL_SHEET_COLUMNS.map(c => c.id));
  assert.equal(f.view.isColsCustom(), false);
});

test("b-roll sheet: reshoot rows are tinted and flagged, the filmed box toggles without opening the inspector, and a row click opens it", () => {
  const f = fixture();
  const kite = f.row("kite");
  assert.ok(kite.classList.contains("is-reshoot"));
  assert.equal(f.q(kite, ".broll-sheet-flag").textContent, "Reshoot");
  assert.ok(!f.row("gulls").classList.contains("is-reshoot"));
  assert.ok(f.q(f.row("gulls"), ".broll-sheet-c-cuts").textContent?.includes("Morning on the water."));

  const box = (f.q(f.row("gulls"), ".broll-sheet-filmed") as HTMLInputElement);
  assert.equal(box.checked, false);
  box.click();
  assert.equal(f.stored("gulls").status, "shot");
  assert.equal(f.state.inspected, null);
  assert.equal(f.view.count(), 3);

  (f.q(f.row("kite"), ".broll-sheet-c-desc") as HTMLElement).click();
  assert.equal(f.state.inspected, "kite");
  assert.ok(f.row("kite").classList.contains("active"));
  assert.equal(f.q(f.insp, ".broll-insp-num").textContent, "A6.1");
});

test("b-roll sheet: Show all appears only on a clipped line, opens that one row and stays open through a repaint", (t) => {
  const proto = win.HTMLElement.prototype;
  const raf = win.requestAnimationFrame, cancel = win.cancelAnimationFrame;
  const frames: FrameRequestCallback[] = [];
  let heights = 0;
  win.requestAnimationFrame = (run: FrameRequestCallback): number => { frames.push(run); return frames.length; };
  win.cancelAnimationFrame = (): void => { frames.length = 0; };
  let full = 90;
  Object.defineProperty(proto, "clientHeight", { configurable: true, get(this: HTMLElement) { heights++; return 60; } });
  Object.defineProperty(proto, "scrollHeight", { configurable: true, get(this: HTMLElement) { return this.textContent === "Morning on the water." ? full : 40; } });
  t.after(() => {
    delete (proto as unknown as Record<string, unknown>)["clientHeight"];
    delete (proto as unknown as Record<string, unknown>)["scrollHeight"];
    win.requestAnimationFrame = raf;
    win.cancelAnimationFrame = cancel;
  });
  const paint = () => { while (frames.length) frames.splice(0).forEach(run => { run(0); }); };

  const f = fixture();
  const cuts = () => f.q(f.row("gulls"), ".broll-sheet-c-cuts");
  assert.equal(f.list.querySelector(".broll-cuts-more"), null, "nothing is offered before the row is measured");
  assert.equal(heights, 0, "painting reads no heights");
  paint();
  assert.equal(f.list.querySelectorAll(".broll-cuts-more").length, 1);
  const more = () => f.q(cuts(), ".broll-cuts-more");
  assert.equal(more().textContent, "Show all");
  assert.equal(more().getAttribute("aria-expanded"), "false");
  assert.equal(f.q(cuts(), ".broll-cuts-text").textContent, "Morning on the water.", "the whole line stays in the page");

  more().click();
  assert.equal(f.state.inspected, null, "the link is not a row click");
  assert.equal(more().textContent, "Show less");
  assert.equal(more().getAttribute("aria-expanded"), "true");
  assert.ok(f.q(cuts(), ".broll-cuts-text").classList.contains("is-open"));

  const measured = heights;
  f.render();
  assert.ok(f.q(cuts(), ".broll-cuts-text").classList.contains("is-open"), "a repaint keeps it open");
  assert.equal(more().textContent, "Show less");
  paint();
  assert.equal(heights, measured, "a line already measured is not measured again");

  more().click();
  assert.equal(more().textContent, "Show all");
  assert.ok(!f.q(cuts(), ".broll-cuts-text").classList.contains("is-open"));

  full = 40;
  f.stored("gulls").audioRef = "Night.";
  f.render();
  paint();
  assert.equal(f.list.querySelector(".broll-cuts-more"), null, "a line that now fits has no link");
});

test("the B-roll Inspector shows script props without a remove button", () => {
  const f = fixture(true);
  f.view.inspectItem(f.insp, "gulls");
  assert.match(f.insp.querySelector(".broll-insp-props")?.textContent ?? "", /Rope/);
  assert.deepEqual([...f.insp.querySelectorAll(".broll-insp-prop-remove")].map(button => button.getAttribute("aria-label")), ["Remove prop Kite", "Remove prop Boat"]);
});

test("b-roll inspector: status, reshoot, location, owner and props edit the shot", () => {
  const f = fixture();
  f.row("gulls").click();
  (f.q(f.insp, '[data-act="status"][data-status="shot"]') as HTMLButtonElement).click();
  assert.equal(f.stored("gulls").status, "shot");
  assert.equal(f.q(f.insp, '[data-status="shot"]').getAttribute("aria-pressed"), "true");

  const flag = (f.q(f.insp, '[data-act="reshoot"]') as HTMLButtonElement);
  assert.equal(flag.textContent, "Flag reshoot");
  flag.focus();
  flag.click();
  assert.equal(win.document.activeElement?.getAttribute("data-act"), "reshoot", "the redrawn toggle keeps focus");
  assert.equal(f.stored("gulls").reshoot, true);
  assert.equal(f.q(f.insp, '[data-act="reshoot"]').textContent, "Reshoot");
  assert.ok(f.row("gulls").classList.contains("is-reshoot"));

  const location = (f.q(f.insp, ".broll-insp-location") as HTMLSelectElement);
  assert.deepEqual(Array.from(location.options).map(o => o.value), ["", "Harbour", "Market", "Pier"]);
  location.value = "Market";
  f.fire(location, "change");
  assert.equal(f.stored("gulls").location, "Market");

  const owner = (f.q(f.insp, ".broll-insp-owner") as HTMLSelectElement);
  owner.value = "p2";
  f.fire(owner, "change");
  assert.equal(f.stored("gulls").owner, "p2");
  assert.equal(f.q(f.row("gulls"), ".broll-sheet-c-owner").textContent, "Ben");

  (f.q(f.insp, '.broll-insp-prop-remove[aria-label="Remove prop Boat"]') as HTMLButtonElement).click();
  assert.deepEqual((f.stored("gulls").props ?? []).map(p => p?.name), ["Kite"]);
  const add = (f.q(f.insp, ".broll-insp-prop-input") as HTMLInputElement);
  f.type(add, "Drone");
  (f.q(f.insp, ".broll-insp-prop-add") as HTMLFormElement).dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }));
  assert.deepEqual((f.stored("gulls").props ?? []).map(p => p?.name), ["Kite", "Drone"]);
  assert.equal((f.q(f.insp, ".broll-insp-prop-input") as HTMLInputElement).value, "");
  assert.ok(f.ran.includes("add-broll-prop") && f.ran.includes("remove-broll-prop"));
});

test("b-roll inspector: notes reach every copy of a multi-prop row live without losing focus, then save on change", () => {
  const f = fixture();
  (f.q(f.list, '[data-group-by="prop"]') as HTMLButtonElement).click();
  assert.equal(f.list.querySelectorAll('[data-note-cell="shot:gulls"]').length, 2);
  f.row("gulls").click();
  const notes = (f.q(f.insp, ".broll-insp-notes") as HTMLTextAreaElement);
  assert.equal(notes.value, "Wide lens");
  assert.equal(f.q(f.insp, ".broll-insp-cuts").textContent, "Morning on the water.");
  notes.focus();
  notes.setSelectionRange(4, 4);
  f.type(notes, "Wide lens, low tide https://maps.example.org/pier");
  notes.setSelectionRange(9, 9);
  const cells = Array.from(f.list.querySelectorAll('[data-note-cell="shot:gulls"]'));
  assert.deepEqual(cells.map(c => (c as HTMLInputElement).value), ["Wide lens, low tide https://maps.example.org/pier", "Wide lens, low tide https://maps.example.org/pier"]);
  assert.equal(f.stored("gulls").notes, "Wide lens");
  assert.deepEqual(Array.from(f.insp.querySelectorAll<HTMLAnchorElement>(".broll-insp-link")).map(a => a.href), ["https://maps.example.org/pier"]);

  f.render();
  const kept = (f.q(f.insp, ".broll-insp-notes") as HTMLTextAreaElement);
  assert.equal(kept, notes, "a background redraw keeps the box being typed in");
  assert.equal(win.document.activeElement, notes);
  assert.equal(notes.selectionStart, 9);
  assert.equal((f.list.querySelectorAll('[data-note-cell="shot:gulls"]')[1] as HTMLInputElement | undefined)?.value, "Wide lens, low tide https://maps.example.org/pier");

  f.fire(notes, "change");
  assert.equal(f.stored("gulls").notes, "Wide lens, low tide https://maps.example.org/pier");
  assert.equal(notes.defaultValue, notes.value);
});

test("b-roll inspector: a redraw leaves a focused dropdown open until its own choice changes, then shows that one with the focus", () => {
  const f = fixture();
  f.row("gulls").click();
  for (const field of ["location", "owner"] as const) {
    const box = () => f.q(f.insp, ".broll-insp-" + field) as HTMLSelectElement;
    const before = box();
    before.focus();
    f.stored("gulls").notes = "Changed beside " + field;
    f.render();
    assert.equal(box(), before);
    assert.equal(win.document.activeElement, before);
    f.stored("gulls")[field] = "";
    f.render();
    assert.equal(box().value, "");
    assert.equal(win.document.activeElement, box());
  }
});

test("b-roll inspector: jump, rename and two-step delete", () => {
  const f = fixture();
  f.row("kite").click();
  const jump = (f.q(f.insp, ".broll-insp-jump") as HTMLButtonElement);
  assert.equal(jump.textContent, "Jump to A6 →");
  jump.click();
  assert.deepEqual(f.reveals, ["r2"]);
  assert.deepEqual(f.focused, ["r2:visualText"]);

  (f.q(f.insp, '[data-act="rename"]') as HTMLButtonElement).click();
  f.type((f.q(f.insp, ".broll-insp-rename-input") as HTMLInputElement), "Not this");
  (f.q(f.insp, '[data-act="rename-cancel"]') as HTMLButtonElement).click();
  assert.equal(f.insp.querySelector(".broll-insp-rename-input"), null, "cancel closes the form even while its box holds text");
  assert.equal(f.q(f.insp, ".broll-insp-name").textContent, "Kite close-up");

  (f.q(f.insp, '[data-act="rename"]') as HTMLButtonElement).click();
  const input = (f.q(f.insp, ".broll-insp-rename-input") as HTMLInputElement);
  assert.equal(win.document.activeElement, input);
  assert.equal(input.value, "Kite close-up");
  f.type(input, "Kite against the sky");
  (f.q(f.insp, ".broll-insp-rename") as HTMLFormElement).dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }));
  assert.deepEqual(f.renamed, [["kite", "Kite against the sky"]]);
  assert.equal(f.q(f.insp, ".broll-insp-name").textContent, "Kite against the sky");
  assert.equal(f.insp.querySelector('[data-act="delete"]'), null, "a shot still in the script cannot be deleted from the list");

  f.row("lost").click();
  assert.equal(f.q(f.insp, ".broll-insp-num").textContent, "Orphan");
  assert.equal(f.q(f.insp, ".broll-insp-orphan").textContent, "No longer in script");
  assert.equal(f.insp.querySelector(".broll-insp-jump"), null);
  const remove = (f.q(f.insp, '[data-act="delete"]') as HTMLButtonElement);
  remove.focus();
  remove.click();
  assert.ok(f.stored("lost"));
  (f.q(f.insp, '[data-act="delete-cancel"]') as HTMLButtonElement).click();
  assert.equal(f.insp.querySelector('[data-act="delete-confirm"]'), null);
  (f.q(f.insp, '[data-act="delete"]') as HTMLButtonElement).click();
  const confirm = (f.q(f.insp, '[data-act="delete-confirm"]') as HTMLButtonElement);
  assert.equal(confirm.textContent, "Confirm delete");
  confirm.click();
  assert.equal(f.doc.brollShots.some(r => r.id === "lost"), false);
  assert.equal(f.state.inspected, null);
  assert.equal(f.list.querySelector('tr.srow[data-id="lost"]'), null);
  assert.equal(f.notices.shown.at(-1)?.message, "Removed from the list.");
});

test("reopening a script disarms the B-roll inspector even with identical shot ids", { timeout: 5000 }, (t) => {
  const f = fixture();
  t.after(() => f.view.dispose());
  f.row("lost").click();
  f.q(f.insp, '[data-act="delete"]').click();
  assert.equal(f.q(f.insp, '[data-act="delete-confirm"]').textContent, "Confirm delete");

  f.document.replace(makeDoc());
  f.render();
  f.row("lost").click();
  assert.equal(f.insp.querySelector('[data-act="delete-confirm"]'), null);
  f.q(f.insp, '[data-act="delete"]').click();
  assert.ok(f.stored("lost"));
});

test("b-roll sheet: select mode, bulk Mark Filmed, Done and onExitSelect", () => {
  const f = fixture();
  f.startSelect();
  assert.ok(f.q(f.row("gulls"), ".broll-sheet-select"));
  f.row("gulls").click();
  assert.equal(f.state.inspected, null, "a row click selects in select mode");
  const box = (f.q(f.row("kite"), ".broll-sheet-select") as HTMLInputElement);
  box.click();
  assert.ok(f.row("gulls").classList.contains("is-selected") && f.row("kite").classList.contains("is-selected"));
  const bar = f.bulk();
  assert.equal(f.q(bar, "strong").textContent, "2");
  (f.q(bar, ".broll-sheet-bulk-filmed") as HTMLButtonElement).click();
  assert.equal(f.stored("gulls").status, "shot");
  assert.equal(f.stored("kite").status, "shot");
  assert.equal(f.notices.shown.at(-1)?.message, "Marked 2 shots filmed.");
  (f.q(bar, ".broll-sheet-bulk-done") as HTMLButtonElement).click();
  assert.equal(f.state.exits, 1);
  assert.equal(f.state.selectMode, false);
  f.startSelect();
  assert.equal(f.list.querySelectorAll(".broll-sheet-select:checked").length, 0, "leaving select mode clears the selection");
});

test("b-roll sheet: the bulk bar and its notices count picks the search hides", () => {
  const f = fixture();
  f.startSelect();
  f.row("gulls").click();
  f.row("kite").click();
  f.state.query = "close-up";
  f.render();
  assert.deepEqual(f.rows().map(r => r.dataset["id"]), ["kite"]);
  const bar = f.bulk();
  assert.ok((bar.textContent ?? "").startsWith("2 selected, 1 not shown"), bar.textContent ?? "");
  (f.q(bar, ".broll-sheet-bulk-filmed") as HTMLButtonElement).click();
  assert.equal(f.stored("gulls").status, "shot", "the hidden pick is still marked");
  assert.equal(f.stored("kite").status, "shot");
  assert.equal(f.notices.shown.at(-1)?.message, "Marked 2 shots filmed, 1 not shown.");
  const again = f.bulk();
  assert.equal(f.q(again, ".broll-sheet-bulk-filmed").textContent, "Mark To film");
  (f.q(again, ".broll-sheet-bulk-filmed") as HTMLButtonElement).click();
  assert.equal(f.stored("gulls").status, "unshot");
  assert.equal(f.stored("kite").status, "unshot");
  assert.equal(f.notices.shown.at(-1)?.message, "Marked 2 shots to film, 1 not shown.");
  f.state.query = "";
  f.render();
  assert.ok(/^2 selected(?!,)/.test(f.bulk().textContent ?? ""), "nothing hidden, nothing to say");
});

test("b-roll sheet: the inline form adds a shot and opens it", () => {
  const f = fixture();
  (f.q(f.list, ".broll-sheet-add") as HTMLButtonElement).click();
  const input = (f.q(f.list, ".broll-sheet-add-input") as HTMLInputElement);
  assert.equal(win.document.activeElement, input);
  f.type(input, "Ferry wake");
  f.render();
  const again = (f.q(f.list, ".broll-sheet-add-input") as HTMLInputElement);
  assert.equal(again.value, "Ferry wake", "a redraw keeps the typed name");
  (f.q(f.list, ".broll-sheet-add-form") as HTMLFormElement).dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }));
  const added = f.doc.brollShots.find(r => r.name === "Ferry wake");
  assert.ok(added);
  assert.equal(added.origin, "list");
  assert.equal(f.state.inspected, added.id);
  assert.ok(f.row(added.id));
  assert.equal(f.list.querySelector(".broll-sheet-add-input"), null);
});

test("b-roll sheet: search matches notes, props, location, owner and the line it cuts against", () => {
  const f = fixture();
  const shown = (query: string) => { f.state.query = query; f.render(); return [...new Set(f.rows().map(r => r.getAttribute("data-id")))].sort(); };
  assert.deepEqual(shown("wide"), ["gulls"]);
  assert.deepEqual(shown("kite"), ["gulls", "kite"]);
  assert.deepEqual(shown("pier"), ["gulls", "pier"]);
  assert.deepEqual(shown("ana"), ["gulls"]);
  assert.deepEqual(shown("kite rises"), []);
  assert.deepEqual(shown("morning on"), ["gulls"]);
  assert.deepEqual(shown("A6.1"), ["kite"]);
  assert.equal(f.q(f.list, ".broll-sheet-summary").textContent, "1 left · 1 shot");
  shown("zzz");
  assert.equal(f.q(f.list, ".broll-sheet-empty").textContent, "No shots match this search.");
});

test("b-roll inspector: links come only from http and https addresses in the notes", () => {
  assert.deepEqual(noteLinks("See https://example.com/ref. and http://a.test/x), not javascript:alert(1)"), ["https://example.com/ref", "http://a.test/x"]);
  assert.deepEqual(noteLinks("nothing here"), []);
});

test("b-roll sheet: a shot name with replacement patterns keeps its row whole", () => {
  const f = fixture();
  f.stored("extra").name = "a $' $& b";
  f.render();
  const row = f.row("extra");
  assert.equal(row.querySelectorAll("td").length, 7);
  assert.equal((f.q(row, ".broll-sheet-filmed") as HTMLInputElement).getAttribute("aria-label"), "Filmed: a $' $& b");
  assert.equal(f.q(row, ".broll-sheet-name").textContent, "a $' $& b");
});

test("b-roll inspector: a note typed and restored by hand stops overriding the stored note", () => {
  const f = fixture();
  f.row("gulls").click();
  const notes = f.q(f.insp, ".broll-insp-notes") as HTMLTextAreaElement;
  notes.focus();
  f.type(notes, "Wide lens, maybe");
  assert.equal((f.q(f.row("gulls"), ".broll-sheet-notes-input") as HTMLTextAreaElement).value, "Wide lens, maybe");
  f.type(notes, "Wide lens");
  assert.equal((f.q(f.row("gulls"), ".broll-sheet-notes-input") as HTMLTextAreaElement).value, "Wide lens");
  f.fire(notes, "change");
  notes.blur();
  f.stored("gulls").notes = "Changed elsewhere";
  f.render();
  assert.equal((f.q(f.row("gulls"), ".broll-sheet-notes-input") as HTMLTextAreaElement).value, "Changed elsewhere");
  assert.equal((f.q(f.insp, ".broll-insp-notes") as HTMLTextAreaElement).value, "Changed elsewhere");
});

test("b-roll sheet in the workspace shell: saving Notes as the box loses focus keeps the next row and Filmed box under the pointer", async () => {
  const f = fixture();
  const host = win.document.createElement("section");
  win.document.body.append(host);
  const shell = createWorkspaceShell({ host, getKind: () => "production", getViewId: () => "broll", setViewId: () => {}, getViews: () => [f.view] });
  const settle = (): Promise<void> => new Promise(resolve => { win.setTimeout(resolve, 0); });
  const row = (id: string): HTMLTableRowElement => f.q(host, 'tr.srow[data-id="' + id + '"]') as HTMLTableRowElement;
  try {
    row("gulls").click();
    const notes = f.q(host, '.broll-insp-notes[data-id="gulls"]') as HTMLTextAreaElement;
    notes.focus();
    f.type(notes, "Long lens");
    const next = row("kite");
    f.fire(next, "pointerdown");
    f.fire(notes, "change");
    assert.equal(f.stored("gulls").notes, "Long lens");
    assert.ok(next.isConnected, "the row pressed is still the one under the pointer");
    f.fire(next, "pointerup");
    next.click();
    assert.ok(host.querySelector('.broll-insp-notes[data-id="kite"]'), "the click opened the next shot");
    await settle();

    const box = f.q(host, '.broll-insp-notes[data-id="kite"]') as HTMLTextAreaElement;
    box.focus();
    f.type(box, "Wait for wind");
    const filmed = f.q(row("extra"), ".broll-sheet-filmed") as HTMLInputElement;
    f.fire(filmed, "pointerdown");
    f.fire(box, "change");
    assert.ok(filmed.isConnected);
    f.fire(filmed, "pointerup");
    filmed.click();
    assert.equal(f.stored("kite").notes, "Wait for wind");
    assert.equal(f.stored("extra").status, "shot");
  } finally {
    shell.dispose();
    host.remove();
  }
});

function key(el: Element, name: string): KeyboardEvent {
  const event = new win.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true });
  el.dispatchEvent(event);
  return event;
}

test("b-roll sheet: Notes is typed straight into the table, keeps its draft through a redraw and never opens the inspector", () => {
  const f = fixture();
  (f.q(f.list, '[data-group-by="prop"]') as HTMLButtonElement).click();
  const boxes = () => Array.from(f.list.querySelectorAll<HTMLTextAreaElement>('.broll-sheet-notes-input[data-id="gulls"]'));
  assert.equal(boxes().length, 2);
  const box = boxes()[0] as HTMLTextAreaElement;
  assert.equal(box.value, "Wide lens");
  assert.equal(box.type, "textarea");
  assert.equal(box.getAttribute("maxlength"), "2000");
  assert.equal(box.getAttribute("placeholder"), "Add note…");
  assert.equal(box.getAttribute("aria-label"), "Notes for Gulls over the pier");

  f.fire(box, "mousedown");
  box.focus();
  box.click();
  assert.equal(f.state.inspected, null, "clicking the box types instead of inspecting");
  f.type(box, "Wide lens, low tide");
  assert.equal(boxes()[1]?.value, "Wide lens, low tide", "the shot's other row follows live");
  assert.equal(f.stored("gulls").notes, "Wide lens");

  box.setSelectionRange(4, 4);
  f.render();
  const again = boxes()[0] as HTMLTextAreaElement;
  assert.notEqual(again, box);
  assert.equal(again.value, "Wide lens, low tide");
  assert.equal(again.defaultValue, "Wide lens");
  assert.equal(again.getAttribute("data-unsaved"), "true");
  assert.equal(win.document.activeElement, again, "a redraw puts the caret back in the box");
  assert.equal(again.selectionStart, 4);

  f.fire(again, "change");
  assert.equal(f.stored("gulls").notes, "Wide lens, low tide");
  assert.equal(f.state.inspected, null);
  assert.deepEqual(boxes().map(b => [b.value, b.defaultValue, b.hasAttribute("data-unsaved")]),
    [["Wide lens, low tide", "Wide lens, low tide", false], ["Wide lens, low tide", "Wide lens, low tide", false]]);

  f.startSelect();
  (f.q(f.row("kite"), ".broll-sheet-notes-input") as HTMLTextAreaElement).click();
  assert.equal(f.row("kite").classList.contains("is-selected"), false, "clicking the box does not select the row");
});

test("b-roll sheet: an inline note and the open inspector stay in step, Enter saves and Escape puts the note back", () => {
  const f = fixture();
  (f.q(f.row("gulls"), ".broll-sheet-c-desc") as HTMLElement).click();
  assert.equal(f.state.inspected, "gulls");
  const box = f.q(f.row("gulls"), ".broll-sheet-notes-input") as HTMLTextAreaElement;
  box.focus();
  f.type(box, "Long lens");
  assert.equal((f.q(f.insp, ".broll-insp-notes") as HTMLTextAreaElement).value, "Long lens");

  key(box, "Enter");
  assert.equal(f.stored("gulls").notes, "Long lens");
  assert.notEqual(win.document.activeElement?.className, "broll-sheet-notes-input", "Enter leaves the box");
  const notes = f.q(f.insp, ".broll-insp-notes") as HTMLTextAreaElement;
  assert.equal(notes.value, "Long lens");
  assert.equal(notes.defaultValue, "Long lens");

  const next = f.q(f.row("gulls"), ".broll-sheet-notes-input") as HTMLTextAreaElement;
  next.focus();
  f.type(next, "Scrap this");
  assert.equal((f.q(f.insp, ".broll-insp-notes") as HTMLTextAreaElement).value, "Scrap this");
  const esc = key(next, "Escape");
  assert.equal(esc.defaultPrevented, true);
  assert.equal(next.value, "Long lens");
  assert.notEqual(win.document.activeElement, next);
  assert.equal(f.stored("gulls").notes, "Long lens");
  assert.equal(f.state.inspected, "gulls", "Escape in the box leaves the inspector as it was");
  assert.equal((f.q(f.insp, ".broll-insp-notes") as HTMLTextAreaElement).value, "Long lens");
  f.render();
  const redrawn = f.q(f.row("gulls"), ".broll-sheet-notes-input") as HTMLTextAreaElement;
  assert.equal(redrawn.value, "Long lens");
  assert.equal(redrawn.hasAttribute("data-unsaved"), false);

  const insp = f.q(f.insp, ".broll-insp-notes") as HTMLTextAreaElement;
  insp.focus();
  f.type(insp, "From the inspector");
  assert.equal((f.q(f.row("gulls"), ".broll-sheet-notes-input") as HTMLTextAreaElement).value, "From the inspector");
  f.fire(insp, "change");
  assert.equal(f.stored("gulls").notes, "From the inspector");
  assert.equal((f.q(f.row("gulls"), ".broll-sheet-notes-input") as HTMLTextAreaElement).value, "From the inspector");
});

test("b-roll sheet in the workspace shell: an inline note saves as it loses focus and the pressed row and Filmed box still take the click", async () => {
  const f = fixture();
  const host = win.document.createElement("section");
  win.document.body.append(host);
  const shell = createWorkspaceShell({ host, getKind: () => "production", getViewId: () => "broll", setViewId: () => {}, getViews: () => [f.view] });
  const settle = (): Promise<void> => new Promise(resolve => { win.setTimeout(resolve, 0); });
  const row = (id: string): HTMLTableRowElement => f.q(host, 'tr.srow[data-id="' + id + '"]') as HTMLTableRowElement;
  try {
    const box = f.q(row("gulls"), ".broll-sheet-notes-input") as HTMLTextAreaElement;
    f.fire(box, "pointerdown");
    box.focus();
    f.fire(box, "pointerup");
    box.click();
    assert.equal(host.querySelector(".broll-insp"), null, "the box does not open the inspector");
    await settle();
    f.type(box, "Long lens");
    const next = row("kite");
    f.fire(next, "pointerdown");
    f.fire(box, "change");
    box.blur();
    assert.equal(f.stored("gulls").notes, "Long lens");
    assert.ok(next.isConnected, "the row pressed is still the one under the pointer");
    f.fire(next, "pointerup");
    next.click();
    assert.ok(host.querySelector('.broll-insp-notes[data-id="kite"]'), "the click opened the next shot");
    await settle();

    const other = f.q(row("extra"), ".broll-sheet-notes-input") as HTMLTextAreaElement;
    other.focus();
    f.type(other, "Pickup at noon");
    const filmed = f.q(row("lost"), ".broll-sheet-filmed") as HTMLInputElement;
    f.fire(filmed, "pointerdown");
    f.fire(other, "change");
    assert.ok(filmed.isConnected);
    f.fire(filmed, "pointerup");
    filmed.click();
    assert.equal(f.stored("extra").notes, "Pickup at noon");
    assert.equal(f.stored("lost").status, "shot");
    await settle();
    assert.equal((f.q(row("extra"), ".broll-sheet-notes-input") as HTMLTextAreaElement).value, "Pickup at noon");
  } finally {
    shell.dispose();
    host.remove();
  }
});
test("b-roll sheet in the workspace shell: a redraw that removes the focused box keeps the unsaved note, the caret and the add form", () => {
  const f = fixture();
  const host = win.document.createElement("section");
  win.document.body.append(host);
  const shell = createWorkspaceShell({ host, getKind: () => "production", getViewId: () => "broll", setViewId: () => {}, getViews: () => [f.view] });
  const list = f.q(host, ".sheet-list");
  const clear = list.replaceChildren.bind(list);
  list.replaceChildren = (...nodes: (Node | string)[]) => {
    const active = win.document.activeElement;
    if (active && list.contains(active)) {
      f.fire(active, "change");
      active.dispatchEvent(new win.FocusEvent("focusout", { bubbles: true }));
    }
    clear(...nodes);
  };
  const box = (id: string): HTMLTextAreaElement => f.q(host, '.broll-sheet-notes-input[data-id="' + id + '"]') as HTMLTextAreaElement;
  try {
    box("gulls").focus();
    f.type(box("gulls"), "Wide lens, low tide");
    box("gulls").setSelectionRange(4, 4);
    shell.render();
    const again = box("gulls");
    assert.equal(f.stored("gulls").notes, "Wide lens", "a redraw does not save the note");
    assert.equal(again.value, "Wide lens, low tide");
    assert.equal(again.getAttribute("data-unsaved"), "true");
    assert.equal(win.document.activeElement, again, "the rebuilt box has the keyboard");
    assert.equal(again.selectionStart, 4);
    assert.equal(f.notices.shown.length, 0);

    f.fire(again, "change");
    assert.equal(f.stored("gulls").notes, "Wide lens, low tide", "the person's own change still saves");

    (f.q(host, ".broll-sheet-add") as HTMLButtonElement).click();
    const add = f.q(host, ".broll-sheet-add-input") as HTMLInputElement;
    add.focus();
    f.type(add, "Harbour at dusk");
    shell.render();
    const addAgain = f.q(host, ".broll-sheet-add-input") as HTMLInputElement;
    assert.equal(addAgain.value, "Harbour at dusk");
    assert.equal(win.document.activeElement, addAgain);
    assert.equal(addAgain.selectionStart, "Harbour at dusk".length);
    addAgain.setSelectionRange(8, 10, "backward");
    shell.render();
    shell.render();
    const addMoved = f.q(host, ".broll-sheet-add-input") as HTMLInputElement;
    assert.equal(win.document.activeElement, addMoved);
    assert.deepEqual([addMoved.selectionStart, addMoved.selectionEnd, addMoved.selectionDirection], [8, 10, "backward"], "the cursor stays where the writer put it");

    box("kite").focus();
    f.type(box("kite"), "Kite line snapped");
    f.doc.brollShots = f.doc.brollShots.filter(r => r.id !== "kite");
    shell.render();
    assert.equal(host.querySelector('.broll-sheet-notes-input[data-id="kite"]'), null);
    assert.deepEqual(f.notices.shown.map(n => n.message), ["The shot was removed, so its note was not saved. The text is kept at the top of the b-roll list."],
      "a shot gone in the redraw says its note was not saved");
    assert.equal((f.q(host, ".typed-unsaved-text") as HTMLTextAreaElement).value, "Kite line snapped");
    (f.q(host, ".typed-unsaved-dismiss") as HTMLButtonElement).click();
    assert.equal(host.querySelector(".typed-unsaved"), null);
  } finally {
    shell.dispose();
    host.remove();
  }
});

test("b-roll sheet in the workspace shell: a note whose shot moves to another group keeps its draft and focus, and one cut off by a failed redraw is saved", () => {
  const f = fixture();
  const host = win.document.createElement("section");
  win.document.body.append(host);
  let failNext = false;
  const view: WorkspaceView = {
    ...f.view,
    render: (list, ctx) => {
      if (failNext) { failNext = false; throw new Error("redraw failed"); }
      f.view.render(list, ctx as BrollSheetRenderContext);
    }
  };
  const shell = createWorkspaceShell({ host, getKind: () => "production", getViewId: () => "broll", setViewId: () => {}, getViews: () => [view] });
  const box = (id: string): HTMLTextAreaElement => f.q(host, '.broll-sheet-notes-input[data-id="' + id + '"]') as HTMLTextAreaElement;
  try {
    (f.q(host, '[data-group-by="location"]') as HTMLButtonElement).click();
    box("gulls").focus();
    f.type(box("gulls"), "Long lens");
    box("gulls").setSelectionRange(2, 2);
    f.stored("gulls").location = "Market";
    shell.render();
    const moved = box("gulls");
    assert.equal(moved.closest("tr.srow")?.getAttribute("data-group"), "l:market");
    assert.equal(win.document.activeElement, moved, "the box follows its shot into the new group");
    assert.equal(moved.value, "Long lens");
    assert.equal(moved.selectionStart, 2);
    assert.equal(f.stored("gulls").notes, "Wide lens", "the draft is still the person's to finish");

    f.type(moved, "Long lens, slow pan");
    failNext = true;
    assert.throws(() => shell.render(), /redraw failed/);
    assert.equal(f.stored("gulls").notes, "Long lens, slow pan", "a draft the failed redraw cut off is saved, not left behind");
    assert.equal(f.notices.shown.length, 0);
    shell.render();
    assert.equal(box("gulls").value, "Long lens, slow pan");
    assert.equal(box("gulls").hasAttribute("data-unsaved"), false);
  } finally {
    shell.dispose();
    host.remove();
  }
});

test("b-roll sheet in the workspace shell: a note whose save throws as a redraw settles it stays held, marked unsaved, and saves on the next try", () => {
  const f = fixture();
  const host = win.document.createElement("section");
  win.document.body.append(host);
  const shell = createWorkspaceShell({ host, getKind: () => "production", getViewId: () => "broll", setViewId: () => {}, getViews: () => [f.view] });
  const box = (id: string): HTMLTextAreaElement => f.q(host, '.broll-sheet-notes-input[data-id="' + id + '"]') as HTMLTextAreaElement;
  const search = f.q(host, ".sheet-search input") as HTMLInputElement;
  const errors: unknown[] = [];
  const heard = (event: ErrorEvent): void => { errors.push(event.error); event.preventDefault(); };
  win.addEventListener("error", heard);
  try {
    search.value = "Harbour";
    f.fire(search, "input");
    box("gulls").focus();
    f.type(box("gulls"), "Keep this draft");
    f.stored("gulls").location = "Market";
    f.faults.edits = 1;
    shell.render();
    assert.equal(host.querySelector('.broll-sheet-notes-input[data-id="gulls"]'), null, "the search now hides the shot");
    assert.deepEqual(errors.map(error => (error as Error).message), ["edit failed"], "the failed save is still reported");
    assert.equal(f.stored("gulls").notes, "Wide lens");

    search.value = "";
    f.fire(search, "input");
    const again = box("gulls");
    assert.equal(again.value, "Keep this draft", "the draft is kept, as a refused save keeps it");
    assert.equal(again.getAttribute("data-unsaved"), "true");
    again.focus();
    f.fire(again, "change");
    assert.equal(f.stored("gulls").notes, "Keep this draft");
  } finally {
    win.removeEventListener("error", heard);
    shell.dispose();
    host.remove();
  }
});

test("b-roll sheet: a beat or scene filter keeps only the shots attached to those beats", () => {
  const f = fixture();
  const shown = (): string[] => [...new Set(f.rows().map(r => r.getAttribute("data-id") ?? ""))].sort();
  f.state.scope = { kind: "beat", id: "r2", label: "Beat A6", rowIds: new Set(["r2"]) };
  f.render();
  assert.deepEqual(shown(), ["kite"]);
  assert.equal(f.view.hasItem("gulls", f.state.scope), false);
  assert.equal(f.view.hasItem("gulls", null), true);
  assert.equal(f.view.hasItem("kite", f.state.scope), true);
  f.state.scope = { kind: "scene", id: "r1", label: "Scene A", rowIds: new Set(["r1", "r2"]) };
  f.render();
  assert.deepEqual(shown(), ["gulls", "kite", "pier"]);
  f.state.scope = { kind: "beat", id: "r9", label: "Beat B1", rowIds: new Set(["r9"]) };
  f.render();
  assert.deepEqual(shown(), []);
  assert.equal(f.q(f.list, ".broll-sheet-empty").textContent, "No shots needed for Beat B1.");
  f.state.scope = null;
  f.render();
  assert.ok(["extra", "gulls", "kite", "pier"].every(id => shown().includes(id)), "no filter shows every beat's shots and loose ones");
});

function shelled(f: ReturnType<typeof fixture>) {
  const host = win.document.createElement("section");
  win.document.body.append(host);
  const shell = createWorkspaceShell({ host, getKind: () => "production", getViewId: () => "broll", setViewId: () => {}, getViews: () => [f.view] });
  const find = (selector: string): HTMLElement => f.q(host, selector) as HTMLElement;
  return {
    host, shell, find,
    box: (id: string): HTMLTextAreaElement => find('.broll-sheet-notes-input[data-id="' + id + '"]') as HTMLTextAreaElement,
    close: (): void => { shell.dispose(); host.remove(); }
  };
}

function redrawsOnSave(f: ReturnType<typeof fixture>, redraw: () => void): void {
  let stored = f.stored("gulls").notes;
  Object.defineProperty(f.stored("gulls"), "notes", {
    get: () => stored,
    set: (next: string) => { stored = next; redraw(); }
  });
}

test("b-roll sheet in the workspace shell: a shot removed under its Notes box or Filmed checkbox leaves focus on the list", () => {
  for (const control of [".broll-sheet-notes-input", ".broll-sheet-filmed"]) {
    const f = fixture();
    const h = shelled(f);
    try {
      h.find(control + '[data-id="pier"]').focus();
      f.doc.brollShots = f.doc.brollShots.filter(r => r.id !== "pier");
      h.shell.render();
      assert.equal(win.document.activeElement, h.find(".sheet-list"), control);
    } finally { h.close(); }
  }
});

test("b-roll sheet in the workspace shell: Enter saves a table note and leaves the box, though the save redraws at once", () => {
  const f = fixture();
  const h = shelled(f);
  try {
    redrawsOnSave(f, h.shell.render);
    h.box("gulls").focus();
    f.type(h.box("gulls"), "Long lens");
    key(h.box("gulls"), "Enter");
    assert.equal(f.stored("gulls").notes, "Long lens");
    assert.equal(win.document.activeElement, win.document.body);
    assert.equal(h.box("gulls").value, "Long lens");
  } finally { h.close(); }
});

test("b-roll sheet in the workspace shell: Escape after a pause save puts the note back and leaves the box", () => {
  const f = fixture();
  const h = shelled(f);
  try {
    redrawsOnSave(f, h.shell.render);
    h.box("gulls").focus();
    f.type(h.box("gulls"), "Long lens");
    f.view.boxes.pause?.();
    assert.equal(f.stored("gulls").notes, "Long lens");
    key(win.document.activeElement as Element, "Escape");
    assert.equal(f.stored("gulls").notes, "Wide lens");
    assert.equal(win.document.activeElement, win.document.body);
    assert.equal(h.box("gulls").value, "Wide lens");
  } finally { h.close(); }
});

test("b-roll sheet in the workspace shell: a redraw keeps the caret and selection of the note being typed", () => {
  const f = fixture();
  const h = shelled(f);
  try {
    h.box("gulls").focus();
    h.box("gulls").setSelectionRange(2, 6, "backward");
    h.shell.render();
    const box = h.box("gulls");
    assert.equal(win.document.activeElement, box);
    assert.deepEqual([box.selectionStart, box.selectionEnd, box.selectionDirection], [2, 6, "backward"]);
  } finally { h.close(); }
});
