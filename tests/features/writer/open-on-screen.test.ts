import "../../../src/test/_dom.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { startWriter } from "../../../src/features/writer/writer.ts";
import { migrateRows } from "../../../src/core/migrate.ts";
import { createEditorSelection } from "../../../src/application/editing/selection.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";
import { fakeWriterPorts } from "../fakes.ts";

const ROWS = ["b1", "b2", "b3", "b4"].map(id => ({ id, visualText: "Shot " + id, audioText: "Narration of " + id + "." }));
const END = { kind: "beat", rowId: "b4", offset: "Narration of b4.".length };

function setup(screen: { phone: boolean; scrolled: number }) {
  Object.assign(globalThis, { MutationObserver: window.MutationObserver, CSS: { escape: (s: string) => s } });
  window.HTMLElement.prototype.scrollIntoView = () => {};
  document.documentElement.innerHTML = readFileSync(new URL("../../../src/page.html", import.meta.url), "utf8");
  Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: screen.phone }) });
  Object.defineProperty(window, "scrollY", { configurable: true, get: () => screen.scrolled });
  const box = (top: number, height: number) => () => ({ top, bottom: top + height, height, left: 0, right: 0, width: 0 }) as DOMRect;
  (document.querySelector(".topbar") as HTMLElement).getBoundingClientRect = box(0, 50);
  const doc = migrateRows({ title: "On screen", paragraphsDecided: true, rows: ROWS.map(row => ({ ...row })) }, fakeMigration().ports);
  const h = fakeWriterPorts(doc);
  const selection = createEditorSelection<Element, Range, Element>({ epoch: () => 0, order: () => doc.rows.map(row => row.id), keys: () => [] });
  const rowsHost = document.getElementById("rows") as HTMLElement;
  const scrolledTo: string[] = [];
  doc.rows.forEach((row, index) => {
    const rowEl = document.createElement("div");
    rowEl.className = "row";
    rowEl.setAttribute("data-id", row.id ?? "");
    rowEl.getBoundingClientRect = box(50 + index * 200 - screen.scrolled, 200);
    const cell = document.createElement("div");
    cell.className = "cell-editable";
    cell.setAttribute("contenteditable", "true");
    cell.setAttribute("data-id", row.id ?? "");
    cell.setAttribute("data-field", "audioText");
    cell.textContent = row.audioText ?? "";
    cell.scrollIntoView = () => { scrolledTo.push(row.id ?? ""); };
    rowEl.appendChild(cell);
    rowsHost.appendChild(rowEl);
  });
  window.getSelection()?.removeAllRanges();
  const writer = startWriter({ ...h.ports, editing: { ...h.ports.editing, selection: () => selection } });
  const cellOf = (rowId: string) => document.querySelector<HTMLElement>('#rows .cell-editable[data-id="' + rowId + '"]') as HTMLElement;
  const opened = () => {
    writer.openWriter();
    return writer.writerFlowControl()?.selection()?.head;
  };
  return { writer, opened, cellOf, scrolledTo };
}

test("on a phone, a scrolled script with no caret opens at the beat at the top of the screen", () => {
  const s = setup({ phone: true, scrolled: 420 });
  try { assert.deepEqual(s.opened(), { kind: "beat", rowId: "b3", offset: 0 }); }
  finally { s.writer.dispose(); }
});

test("a beat still mostly on screen wins, and one mostly scrolled past gives way to the next", () => {
  for (const [scrolled, rowId] of [[420, "b3"], [350, "b3"], [530, "b4"]] as const) {
    const s = setup({ phone: true, scrolled });
    try { assert.deepEqual(s.opened(), { kind: "beat", rowId, offset: 0 }, String(scrolled)); }
    finally { s.writer.dispose(); }
  }
});

test("an unscrolled script, or a wide screen, opens as before", () => {
  for (const screen of [{ phone: true, scrolled: 0 }, { phone: false, scrolled: 420 }]) {
    const s = setup(screen);
    try { assert.deepEqual(s.opened(), END, JSON.stringify(screen)); }
    finally { s.writer.dispose(); }
  }
});

test("a caret still wins over the beat on screen", () => {
  const s = setup({ phone: true, scrolled: 420 });
  try {
    const cell = s.cellOf("b1");
    cell.focus();
    window.getSelection()?.setBaseAndExtent(cell.firstChild as Node, 4, cell.firstChild as Node, 4);
    assert.deepEqual(s.opened(), { kind: "beat", rowId: "b1", offset: 4 });
  } finally { s.writer.dispose(); }
});

test("closing without touching the caret leaves Split where the reader was, with no caret in it", () => {
  const s = setup({ phone: true, scrolled: 420 });
  try {
    s.opened();
    s.writer.closeWriter();
    assert.deepEqual(s.scrolledTo, []);
    assert.equal(document.activeElement?.closest("#rows") ?? null, null);
    assert.deepEqual(s.opened(), { kind: "beat", rowId: "b3", offset: 0 }, "a second visit reads the screen again");
  } finally { s.writer.dispose(); }
});

test("a caret moved in Write goes back to its beat in Split", () => {
  const s = setup({ phone: true, scrolled: 420 });
  try {
    s.opened();
    s.writer.writerFlowControl()?.caret("b2", 3);
    s.writer.closeWriter();
    assert.deepEqual(s.scrolledTo, ["b2"]);
    assert.equal(document.activeElement, s.cellOf("b2"));
  } finally { s.writer.dispose(); }
});
