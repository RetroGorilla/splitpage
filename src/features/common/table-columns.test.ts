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

function makeTable(tableId = "prod"): HTMLTableElement {
  document.body.innerHTML = "";
  const table = document.createElement("table");
  const thead = document.createElement("thead");
  const tr = document.createElement("tr");
  for (const def of DEFS) {
    const th = document.createElement("th");
    th.dataset["colTbl"] = tableId;
    th.dataset["colId"] = def.id;
    th.textContent = def.label;
    tr.appendChild(th);
  }
  thead.appendChild(tr);
  table.appendChild(thead);
  document.body.appendChild(table);
  return table;
}

function mockRect(el: HTMLElement, left: number, width: number): void {
  el.getBoundingClientRect = () => ({
    x: left,
    y: 0,
    left,
    top: 0,
    right: left + width,
    bottom: 32,
    width,
    height: 32,
    toJSON: () => ({})
  });
}

function pointerEvent(type: string, clientX: number, pointerId = 1): Event {
  const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX });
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

test("bindTableColumns renders colgroup widths, resizer handles, and snapshots rendered widths on resize", () => {
  const table = makeTable();
  const committed: TableColumnLayout[] = [];
  const ths = [...table.querySelectorAll<HTMLTableCellElement>("th")];
  const th0 = must(ths[0]);
  const th1 = must(ths[1]);
  const th2 = must(ths[2]);
  mockRect(th0, 0, 120);
  mockRect(th1, 120, 180);
  mockRect(th2, 300, 240);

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
  assert.equal(table.style.width, "540px");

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

test("double-clicking a resizer resets only that column to defaultWidth and commits", () => {
  const table = makeTable();
  const committed: TableColumnLayout[] = [];
  const controller = bindTableColumns({
    table,
    tableId: "prod",
    defs: DEFS,
    layout: {
      order: ["shot", "scene", "notes"],
      widths: { shot: 180, scene: 220, notes: 200 }
    },
    onCommit: (next) => { committed.push(next); }
  });

  const resizer = must(table.querySelector<HTMLElement>("th[data-col-id='shot'] .col-resizer"));
  resizer.dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true, cancelable: true }));

  assert.equal(committed.length, 1);
  assert.deepEqual(committed[0]?.widths, { shot: 100, scene: 220, notes: 200 });
  assert.equal(table.querySelector<HTMLTableColElement>("col[data-col-id='shot']")?.style.width, "100px");

  controller.dispose();
});

test("drag-and-drop reorders before and after based on midpoint and ignores drags from resizer", () => {
  const table = makeTable();
  const committed: TableColumnLayout[] = [];
  const ths = [...table.querySelectorAll<HTMLTableCellElement>("th")];
  const th0 = must(ths[0]);
  const th1 = must(ths[1]);
  const th2 = must(ths[2]);
  mockRect(th0, 0, 100);
  mockRect(th1, 100, 150);
  mockRect(th2, 250, 200);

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
  assert.equal(th0.classList.contains("drop-after"), false);
  th0.dispatchEvent(dragEvent("drop", 20));

  assert.equal(committed.length, 1);
  assert.deepEqual(committed[0]?.order, ["notes", "shot", "scene"]);
  assert.equal(th0.classList.contains("drop-before"), false);

  th0.dispatchEvent(dragEvent("dragstart", 50));
  th1.dispatchEvent(dragEvent("dragover", 220));
  assert.equal(th1.classList.contains("drop-after"), true);
  th1.dispatchEvent(dragEvent("drop", 220));

  assert.equal(committed.length, 2);
  assert.deepEqual(committed[1]?.order, ["notes", "scene", "shot"]);

  controller.dispose();
});

test("dispose removes listeners and clears transient classes", () => {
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
  assert.equal(table.classList.contains("col-resizing"), true);

  controller.dispose();
  assert.equal(table.classList.contains("col-resizing"), false);

  resizer.dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true, cancelable: true }));
  assert.equal(committed.length, 0);
});
