import "../../test/_dom.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {
  TABLE_COLUMN_WIDTH_MAX,
  defaultTableColumnLayout,
  type TableColumnDef,
  type TableColumnLayout
} from "../../application/preferences/table-column-layout.ts";
import { bindTableColumns } from "./table-columns.ts";

const DEFS: readonly TableColumnDef[] = [
  { id: "shot", label: "Shot", defaultWidth: 100, minWidth: 60 },
  { id: "scene", label: "Scene", defaultWidth: 150, minWidth: 80 },
  { id: "notes", label: "Notes", defaultWidth: 200, minWidth: 100 }
];

function must<T>(value: T | null | undefined): T {
  assert.ok(value != null);
  return value;
}

function makeTable(tableId = "prod", order: readonly string[] = DEFS.map((d) => d.id)): HTMLTableElement {
  document.body.innerHTML = "";
  const table = document.createElement("table");
  const thead = document.createElement("thead");
  const tr = document.createElement("tr");
  const tbody = document.createElement("tbody");
  const bodyTr = document.createElement("tr");
  const byId = new Map(DEFS.map((d) => [d.id, d]));

  for (const id of order) {
    const def = must(byId.get(id));
    const th = document.createElement("th");
    th.dataset["colTbl"] = tableId;
    th.dataset["colId"] = def.id;
    th.textContent = def.label;
    tr.appendChild(th);

    const td = document.createElement("td");
    td.dataset["colId"] = def.id;
    td.textContent = `val-${def.id}`;
    bodyTr.appendChild(td);
  }
  thead.appendChild(tr);
  tbody.appendChild(bodyTr);
  table.appendChild(thead);
  table.appendChild(tbody);
  document.body.appendChild(table);
  return table;
}

function rerenderTableOrder(table: HTMLTableElement, tableId: string, order: readonly string[]): void {
  const byId = new Map(DEFS.map((d) => [d.id, d]));
  const headTr = must(table.querySelector("thead tr"));
  const bodyTr = must(table.querySelector("tbody tr"));
  headTr.innerHTML = "";
  bodyTr.innerHTML = "";
  for (const id of order) {
    const def = must(byId.get(id));
    const th = document.createElement("th");
    th.dataset["colTbl"] = tableId;
    th.dataset["colId"] = def.id;
    th.textContent = def.label;
    headTr.appendChild(th);

    const td = document.createElement("td");
    td.dataset["colId"] = def.id;
    td.textContent = `val-${def.id}`;
    bodyTr.appendChild(td);
  }
}

function mockBox(el: HTMLElement, left: number, rectWidth: number, offsetWidth = rectWidth): void {
  Object.defineProperty(el, "offsetWidth", { configurable: true, value: offsetWidth });
  el.getBoundingClientRect = () => ({
    x: left,
    y: 0,
    left,
    top: 0,
    right: left + rectWidth,
    bottom: 32,
    width: rectWidth,
    height: 32,
    toJSON: () => ({})
  });
}

function pointerEvent(type: string, clientX: number, pointerId = 1, button = 0): Event {
  const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX, button });
  Object.defineProperty(event, "pointerId", { value: pointerId });
  return event;
}

function dragEvent(type: string, clientX = 0): Event {
  const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX });
  const data = new Map<string, string>();
  Object.defineProperty(event, "dataTransfer", {
    value: {
      effectAllowed: "none",
      dropEffect: "none",
      setData: (k: string, v: string) => { data.set(k, v); },
      getData: (k: string) => data.get(k) ?? ""
    }
  });
  return event;
}

test("bindTableColumns renders colgroup widths, resizer handles, and snapshots stretched widths on move", () => {
  const table = makeTable();
  const committed: TableColumnLayout[] = [];
  const ths = [...table.querySelectorAll<HTMLTableCellElement>("th")];
  const th0 = must(ths[0]);
  const th1 = must(ths[1]);
  const th2 = must(ths[2]);
  mockBox(th0, 0, 120);
  mockBox(th1, 120, 180);
  mockBox(th2, 300, 240);

  const controller = bindTableColumns({
    table,
    tableId: "prod",
    defs: DEFS,
    layout: defaultTableColumnLayout(DEFS),
    onCommit: (next) => { committed.push(next); }
  });

  const cols = [...table.querySelectorAll<HTMLTableColElement>("colgroup col")];
  assert.equal(cols.length, 3);
  assert.equal(cols[0]?.style.width, "100px");
  assert.equal(table.style.width, "450px");
  assert.equal(th0.draggable, true);

  const resizer = must(th0.querySelector<HTMLElement>(".col-resizer"));

  resizer.dispatchEvent(pointerEvent("pointerdown", 120));
  assert.equal(table.classList.contains("col-resizing"), true);
  assert.equal(table.style.width, "450px");

  window.dispatchEvent(pointerEvent("pointermove", 20));
  assert.equal(cols[0]?.style.width, "60px");
  assert.equal(table.style.width, "480px");

  window.dispatchEvent(pointerEvent("pointermove", 2000));
  assert.equal(cols[0]?.style.width, `${TABLE_COLUMN_WIDTH_MAX}px`);

  window.dispatchEvent(pointerEvent("pointermove", 150));
  window.dispatchEvent(pointerEvent("pointerup", 150));

  assert.equal(table.classList.contains("col-resizing"), false);
  assert.equal(committed.length, 1);
  assert.equal(committed[0]?.widths["shot"], 150);
  assert.equal(committed[0]?.widths["scene"], 180);
  assert.equal(committed[0]?.widths["notes"], 240);

  controller.dispose();
});

test("a table stretched to fill its wrap keeps min-width 100% and a resize starts from the rendered header widths", () => {
  const table = makeTable();
  const committed: TableColumnLayout[] = [];
  const ths = [...table.querySelectorAll<HTMLTableCellElement>("th")];
  const controller = bindTableColumns({
    table,
    tableId: "prod",
    defs: DEFS,
    layout: defaultTableColumnLayout(DEFS),
    onCommit: (next) => { committed.push(next); }
  });
  assert.equal(table.style.width, "450px");
  assert.equal(table.style.minWidth, "100%");

  mockBox(must(ths[0]), 0, 200.4, 0);
  mockBox(must(ths[1]), 200.4, 299.6, 0);
  mockBox(must(ths[2]), 500, 400, 0);
  const cols = () => [...table.querySelectorAll<HTMLTableColElement>("colgroup col")].map((c) => c.style.width);

  const resizer = must(ths[2]?.querySelector<HTMLElement>(".col-resizer"));
  resizer.dispatchEvent(pointerEvent("pointerdown", 900));
  window.dispatchEvent(pointerEvent("pointermove", 880));
  assert.deepEqual(cols(), ["200px", "300px", "380px"]);
  assert.equal(table.style.width, "880px");
  assert.equal(table.style.minWidth, "100%");
  window.dispatchEvent(pointerEvent("pointerup", 880));
  assert.deepEqual(committed.at(-1)?.widths, { shot: 200, scene: 300, notes: 380 });

  resizer.dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true, cancelable: true }));
  assert.deepEqual(committed.at(-1)?.widths, { shot: 200, scene: 300, notes: 200 });
  assert.equal(table.style.minWidth, "100%");

  controller.applyLayout(defaultTableColumnLayout(DEFS));
  assert.deepEqual(cols(), ["100px", "150px", "200px"]);
  assert.equal(table.style.width, "450px");
  assert.equal(table.style.minWidth, "100%");

  controller.dispose();
});

test("resize ignores non-primary button, foreign pointerIds, and cancels on lostpointercapture", () => {
  const table = makeTable();
  const committed: TableColumnLayout[] = [];
  const th0 = must(table.querySelector<HTMLTableCellElement>("th[data-col-id='shot']"));
  mockBox(th0, 0, 100);

  const controller = bindTableColumns({
    table,
    tableId: "prod",
    defs: DEFS,
    layout: defaultTableColumnLayout(DEFS),
    onCommit: (next) => { committed.push(next); }
  });

  const resizer = must(th0.querySelector<HTMLElement>(".col-resizer"));

  resizer.dispatchEvent(pointerEvent("pointerdown", 100, 1, 2));
  assert.equal(table.classList.contains("col-resizing"), false);

  resizer.dispatchEvent(pointerEvent("pointerdown", 100, 1, 0));
  assert.equal(table.classList.contains("col-resizing"), true);

  window.dispatchEvent(pointerEvent("pointermove", 180, 2));
  assert.equal(table.querySelector<HTMLTableColElement>("col[data-col-id='shot']")?.style.width, "100px");

  window.dispatchEvent(pointerEvent("pointerup", 180, 2));
  assert.equal(table.classList.contains("col-resizing"), true);

  window.dispatchEvent(pointerEvent("pointermove", 140, 1));
  assert.equal(table.querySelector<HTMLTableColElement>("col[data-col-id='shot']")?.style.width, "140px");

  resizer.dispatchEvent(pointerEvent("lostpointercapture", 140, 1));
  assert.equal(table.classList.contains("col-resizing"), false);
  assert.equal(committed.length, 0);
  assert.equal(table.querySelector<HTMLTableColElement>("col[data-col-id='shot']")?.style.width, "100px");

  controller.dispose();
});

test("scaled resize converts viewport pointer delta into layout pixels", () => {
  const table = makeTable();
  const committed: TableColumnLayout[] = [];
  const ths = [...table.querySelectorAll<HTMLTableCellElement>("th")];
  mockBox(must(ths[0]), 0, 200, 100);
  mockBox(must(ths[1]), 200, 300, 150);
  mockBox(must(ths[2]), 500, 400, 200);

  const controller = bindTableColumns({
    table,
    tableId: "prod",
    defs: DEFS,
    layout: defaultTableColumnLayout(DEFS),
    onCommit: (next) => { committed.push(next); }
  });

  const resizer = must(ths[0]?.querySelector<HTMLElement>(".col-resizer"));
  resizer.dispatchEvent(pointerEvent("pointerdown", 200, 1));
  window.dispatchEvent(pointerEvent("pointermove", 280, 1));
  window.dispatchEvent(pointerEvent("pointerup", 280, 1));

  assert.equal(committed.length, 1);
  assert.deepEqual(committed[0]?.widths, { shot: 140, scene: 150, notes: 200 });

  controller.dispose();
});

test("full double-click pointer sequence does not commit stretched sibling widths before dblclick", () => {
  const table = makeTable();
  const committed: TableColumnLayout[] = [];
  const ths = [...table.querySelectorAll<HTMLTableCellElement>("th")];
  mockBox(must(ths[0]), 0, 200);
  mockBox(must(ths[1]), 200, 260);
  mockBox(must(ths[2]), 460, 300);

  const controller = bindTableColumns({
    table,
    tableId: "prod",
    defs: DEFS,
    layout: {
      order: ["shot", "scene", "notes"],
      widths: { shot: 180, scene: 150, notes: 200 }
    },
    onCommit: (next) => { committed.push(next); }
  });

  const resizer = must(ths[0]?.querySelector<HTMLElement>(".col-resizer"));
  resizer.dispatchEvent(pointerEvent("pointerdown", 200, 1));
  window.dispatchEvent(pointerEvent("pointermove", 201, 1));
  window.dispatchEvent(pointerEvent("pointerup", 201, 1));
  resizer.dispatchEvent(pointerEvent("pointerdown", 201, 2));
  window.dispatchEvent(pointerEvent("pointerup", 201, 2));
  assert.equal(committed.length, 0);

  resizer.dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true, cancelable: true }));
  assert.equal(committed.length, 1);
  assert.deepEqual(committed[0]?.widths, { shot: 100, scene: 150, notes: 200 });

  controller.dispose();
});

test("lostpointercapture on document after handle disconnect rolls back and blocks subsequent pointerup commit", () => {
  const table = makeTable();
  const committed: TableColumnLayout[] = [];
  const th0 = must(table.querySelector<HTMLTableCellElement>("th[data-col-id='shot']"));
  mockBox(th0, 0, 100);

  const controller = bindTableColumns({
    table,
    tableId: "prod",
    defs: DEFS,
    layout: defaultTableColumnLayout(DEFS),
    onCommit: (next) => { committed.push(next); }
  });

  const resizer = must(th0.querySelector<HTMLElement>(".col-resizer"));
  resizer.dispatchEvent(pointerEvent("pointerdown", 100, 7));
  window.dispatchEvent(pointerEvent("pointermove", 150, 7));
  assert.equal(table.querySelector<HTMLTableColElement>("col[data-col-id='shot']")?.style.width, "150px");

  resizer.remove();
  document.dispatchEvent(pointerEvent("lostpointercapture", 150, 7));
  assert.equal(table.classList.contains("col-resizing"), false);
  assert.equal(table.querySelector<HTMLTableColElement>("col[data-col-id='shot']")?.style.width, "100px");

  window.dispatchEvent(pointerEvent("pointerup", 150, 7));
  assert.equal(committed.length, 0);

  controller.dispose();
});

test("pointercancel cleans up resize without committing", () => {
  const table = makeTable();
  const committed: TableColumnLayout[] = [];
  const controller = bindTableColumns({
    table,
    tableId: "prod",
    defs: DEFS,
    layout: defaultTableColumnLayout(DEFS),
    onCommit: (next) => { committed.push(next); }
  });

  const resizer = must(table.querySelector<HTMLElement>("th[data-col-id='shot'] .col-resizer"));
  resizer.dispatchEvent(pointerEvent("pointerdown", 100));
  window.dispatchEvent(pointerEvent("pointermove", 180));
  window.dispatchEvent(pointerEvent("pointercancel", 180));

  assert.equal(table.classList.contains("col-resizing"), false);
  assert.equal(committed.length, 0);
  assert.equal(table.querySelector<HTMLTableColElement>("col[data-col-id='shot']")?.style.width, "100px");

  controller.dispose();
});

test("drag-and-drop reorders on drop, ignores resizer and body drops, and keeps colgroup aligned after caller rerender", () => {
  const table = makeTable();
  const committed: TableColumnLayout[] = [];
  const ths = [...table.querySelectorAll<HTMLTableCellElement>("th")];
  const th0 = must(ths[0]);
  const th1 = must(ths[1]);
  const th2 = must(ths[2]);
  mockBox(th0, 0, 100);
  mockBox(th1, 100, 150);
  mockBox(th2, 250, 200);

  const controller = bindTableColumns({
    table,
    tableId: "prod",
    defs: DEFS,
    layout: defaultTableColumnLayout(DEFS),
    onCommit: (next) => { committed.push(next); }
  });

  const resizer = must(th0.querySelector<HTMLElement>(".col-resizer"));
  const blockedStart = dragEvent("dragstart", 98);
  resizer.dispatchEvent(blockedStart);
  assert.equal(blockedStart.defaultPrevented, true);

  th2.dispatchEvent(dragEvent("dragstart", 300));
  th0.dispatchEvent(dragEvent("dragover", 20));
  assert.equal(th0.classList.contains("drop-before"), true);
  th0.dispatchEvent(dragEvent("dragleave", 20));
  const bodyCell = must(table.querySelector<HTMLTableCellElement>("tbody td"));
  bodyCell.dispatchEvent(dragEvent("drop", 20));
  assert.equal(committed.length, 0);

  th2.dispatchEvent(dragEvent("dragstart", 300));
  th0.dispatchEvent(dragEvent("dragover", 20));
  th0.dispatchEvent(dragEvent("drop", 20));

  assert.equal(committed.length, 1);
  assert.deepEqual(committed[0]?.order, ["notes", "shot", "scene"]);
  assert.deepEqual(
    [...table.querySelectorAll<HTMLTableColElement>("colgroup col")].map((c) => c.dataset["colId"]),
    ["shot", "scene", "notes"]
  );

  rerenderTableOrder(table, "prod", must(committed[0]).order);
  controller.applyLayout(must(committed[0]));
  assert.deepEqual(
    [...table.querySelectorAll<HTMLTableColElement>("colgroup col")].map((c) => c.dataset["colId"]),
    ["notes", "shot", "scene"]
  );
  assert.deepEqual(
    [...table.querySelectorAll<HTMLTableCellElement>("thead th")].map((c) => c.dataset["colId"]),
    ["notes", "shot", "scene"]
  );
  assert.deepEqual(
    [...table.querySelectorAll<HTMLTableCellElement>("tbody td")].map((c) => c.dataset["colId"]),
    ["notes", "shot", "scene"]
  );

  controller.dispose();
});

test("dispose mid-resize rolls back preview widths and removes listeners", () => {
  const table = makeTable();
  const committed: TableColumnLayout[] = [];
  const controller = bindTableColumns({
    table,
    tableId: "prod",
    defs: DEFS,
    layout: { order: ["shot", "scene", "notes"], widths: { shot: 180, scene: 150, notes: 200 } },
    onCommit: (next) => { committed.push(next); }
  });

  const resizer = must(table.querySelector<HTMLElement>("th[data-col-id='shot'] .col-resizer"));
  resizer.dispatchEvent(pointerEvent("pointerdown", 180));
  window.dispatchEvent(pointerEvent("pointermove", 260));
  assert.equal(table.querySelector<HTMLTableColElement>("col[data-col-id='shot']")?.style.width, "260px");
  assert.equal(table.classList.contains("col-resizing"), true);

  controller.dispose();
  assert.equal(table.classList.contains("col-resizing"), false);
  assert.equal(table.querySelector<HTMLTableColElement>("col[data-col-id='shot']")?.style.width, "180px");
  assert.equal(table.style.width, "530px");

  resizer.dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true, cancelable: true }));
  assert.equal(committed.length, 0);
});
