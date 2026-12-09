import "../../../src/test/_dom.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { startWriter } from "../../../src/features/writer/writer.ts";
import { migrateRows } from "../../../src/core/migrate.ts";
import { createEditorSelection } from "../../../src/application/editing/selection.ts";
import { editorKeys } from "../../../src/core/text/selection.ts";
import { rememberCellSelection } from "../../../src/features/common/cell-selection.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";
import { fakeWriterPorts } from "../fakes.ts";
import type { FlowRange } from "../../../src/core/flow/flow.ts";

interface RowInput {
  readonly id: string;
  readonly audioText: string;
  readonly visualText: string;
  readonly paragraphStart?: boolean;
}

interface SectionInput {
  readonly id: string;
  readonly name: string;
  readonly firstSceneId: string;
}

function setup(rows: readonly RowInput[], sections: readonly SectionInput[] = []) {
  Object.assign(globalThis, { MutationObserver: window.MutationObserver, CSS: { escape: (s: string) => s } });
  window.HTMLElement.prototype.scrollIntoView = () => {};
  document.documentElement.innerHTML = readFileSync(new URL("../../../src/page.html", import.meta.url), "utf8");
  const doc = migrateRows({ title: "Caret open", paragraphsDecided: true, rows: rows.map(row => ({ ...row })), sections: sections.map(scene => ({ ...scene })) }, fakeMigration().ports);
  const h = fakeWriterPorts(doc);
  const selection = createEditorSelection<Element, Range, Element>({
    epoch: () => 0,
    order: () => doc.rows.map(row => row.id),
    keys: (rowId, field) => {
      const row = doc.rows.find(candidate => candidate.id === rowId);
      return row ? editorKeys([{ text: String(row[field] ?? ""), marks: {} }]) : null;
    }
  });
  const rowsHost = document.getElementById("rows") as HTMLElement;
  const headingByRow = new Map(sections.map(scene => [scene.firstSceneId, scene]));
  for (const row of doc.rows) {
    const heading = headingByRow.get(row.id);
    if (heading) {
      const header = document.createElement("div");
      header.className = "section-header";
      header.setAttribute("data-section-id", heading.id);
      const input = document.createElement("input");
      input.className = "section-name";
      input.value = heading.name;
      header.appendChild(input);
      rowsHost.appendChild(header);
    }
    const rowEl = document.createElement("div");
    rowEl.className = "row";
    rowEl.setAttribute("data-id", row.id);
    for (const field of ["visualText", "audioText"] as const) {
      const cell = document.createElement("div");
      cell.className = "cell-editable";
      cell.setAttribute("contenteditable", "true");
      cell.setAttribute("data-id", row.id);
      cell.setAttribute("data-field", field);
      cell.textContent = row[field] ?? "";
      rowEl.appendChild(cell);
    }
    rowsHost.appendChild(rowEl);
  }
  const ports = {
    ...h.ports,
    editing: { ...h.ports.editing, selection: () => selection }
  };
  const writer = startWriter(ports);
  const cellOf = (rowId: string, field: "visualText" | "audioText") =>
    document.querySelector<HTMLElement>('#rows .cell-editable[data-id="' + rowId + '"][data-field="' + field + '"]') as HTMLElement;
  const placeCaretInCell = (rowId: string, field: "visualText" | "audioText", offset: number) => {
    const cell = cellOf(rowId, field);
    cell.focus();
    const node = cell.firstChild;
    const range = document.createRange();
    if (node && node.nodeType === 3) range.setStart(node, offset);
    else range.setStart(cell, 0);
    range.collapse(true);
    const sel = window.getSelection();
    assert.ok(sel);
    sel.removeAllRanges();
    sel.addRange(range);
    return cell;
  };
  const openAndRead = (): FlowRange => {
    writer.openWriter();
    const range = writer.writerFlowControl()?.selection() ?? null;
    assert.ok(range, "expected a flow selection after opening the Writer");
    return range;
  };
  return { writer, selection, cellOf, placeCaretInCell, openAndRead };
}

test("opening the Writer from a Visual cell at offset 7 places the caret at narration offset 0 of that beat", () => {
  const s = setup([
    { id: "b1", visualText: "Wide shot of street", audioText: "Opening narration for the first beat." },
    { id: "b2", visualText: "Close up of presenter", audioText: "Long narration for the second beat in this script." },
    { id: "b3", visualText: "Cutaway to notebook", audioText: "Closing narration for the final beat." }
  ]);
  try {
    s.placeCaretInCell("b2", "visualText", 7);
    const range = s.openAndRead();
    assert.deepEqual(range.head, { kind: "beat", rowId: "b2", offset: 0 });
    assert.deepEqual(range.anchor, { kind: "beat", rowId: "b2", offset: 0 });
  } finally { s.writer.dispose(); }
});

test("opening the Writer from a Visual cell whose beat has empty narration lands in that beat without crashing", () => {
  const s = setup([
    { id: "b1", visualText: "Opening card", audioText: "First beat has narration." },
    { id: "b2", visualText: "Silent visual montage", audioText: "" },
    { id: "b3", visualText: "End card", audioText: "Final beat has narration." }
  ]);
  try {
    s.placeCaretInCell("b2", "visualText", 7);
    const range = s.openAndRead();
    assert.deepEqual(range.head, { kind: "beat", rowId: "b2", offset: 0 });
    assert.deepEqual(range.anchor, { kind: "beat", rowId: "b2", offset: 0 });
  } finally { s.writer.dispose(); }
});

test("opening the Writer from a Visual cell longer than the narration places the caret at narration offset 0", () => {
  const s = setup([
    { id: "b1", visualText: "Very long visual description extending far past narration", audioText: "Short" }
  ]);
  try {
    s.placeCaretInCell("b1", "visualText", 25);
    const range = s.openAndRead();
    assert.deepEqual(range.head, { kind: "beat", rowId: "b1", offset: 0 });
    assert.deepEqual(range.anchor, { kind: "beat", rowId: "b1", offset: 0 });
  } finally { s.writer.dispose(); }
});

test("opening the Writer from an Audio cell at offset 7 preserves narration offset 7", () => {
  const s = setup([
    { id: "b1", visualText: "Opening shot", audioText: "First beat narration." },
    { id: "b2", visualText: "Second shot", audioText: "Hello. Today we write narration." }
  ]);
  try {
    s.placeCaretInCell("b2", "audioText", 7);
    const range = s.openAndRead();
    assert.deepEqual(range.head, { kind: "beat", rowId: "b2", offset: 7 });
    assert.deepEqual(range.anchor, { kind: "beat", rowId: "b2", offset: 7 });
  } finally { s.writer.dispose(); }
});

test("opening the Writer from a Visual cell works on the first beat, last beat, and a beat right after a scene heading", () => {
  const rows: readonly RowInput[] = [
    { id: "b1", visualText: "First visual description", audioText: "First beat narration text." },
    { id: "b2", visualText: "After heading visual text", audioText: "Beat directly after scene heading." },
    { id: "b3", visualText: "Final visual description", audioText: "Last beat narration text." }
  ];
  const sections: readonly SectionInput[] = [
    { id: "s1", name: "Scene Two", firstSceneId: "b2" }
  ];
  for (const rowId of ["b1", "b2", "b3"]) {
    const s = setup(rows, sections);
    try {
      s.placeCaretInCell(rowId, "visualText", 7);
      const range = s.openAndRead();
      assert.deepEqual(range.head, { kind: "beat", rowId, offset: 0 }, rowId);
      assert.deepEqual(range.anchor, { kind: "beat", rowId, offset: 0 }, rowId);
    } finally { s.writer.dispose(); }
  }
});

test("opening the Writer with a remembered Visual selection uses offset 0, while a remembered Audio selection keeps its offset", () => {
  const rows: readonly RowInput[] = [
    { id: "b1", visualText: "Opening visual note", audioText: "First beat narration." },
    { id: "b2", visualText: "Presenter at whiteboard", audioText: "Second beat narration text." }
  ];
  const visualCase = setup(rows);
  try {
    const visualCell = visualCase.placeCaretInCell("b2", "visualText", 7);
    rememberCellSelection(visualCase.selection, visualCell);
    window.getSelection()?.removeAllRanges();
    const range = visualCase.openAndRead();
    assert.deepEqual(range.head, { kind: "beat", rowId: "b2", offset: 0 });
  } finally { visualCase.writer.dispose(); }

  const audioCase = setup(rows);
  try {
    const audioCell = audioCase.placeCaretInCell("b2", "audioText", 7);
    rememberCellSelection(audioCase.selection, audioCell);
    window.getSelection()?.removeAllRanges();
    const range = audioCase.openAndRead();
    assert.deepEqual(range.head, { kind: "beat", rowId: "b2", offset: 7 });
  } finally { audioCase.writer.dispose(); }
});

test("a live Visual caret overrides a previously remembered Audio selection", () => {
  const s = setup([
    { id: "b1", visualText: "Opening shot", audioText: "First beat narration text." },
    { id: "b2", visualText: "Second shot visual note", audioText: "Second beat narration text." }
  ]);
  try {
    const audioCell = s.placeCaretInCell("b1", "audioText", 7);
    rememberCellSelection(s.selection, audioCell);
    s.placeCaretInCell("b2", "visualText", 9);
    const range = s.openAndRead();
    assert.deepEqual(range.head, { kind: "beat", rowId: "b2", offset: 0 });
  } finally { s.writer.dispose(); }
});

test("opening the Writer from the title, a scene heading, or with no caret keeps default placement", () => {
  const rows: readonly RowInput[] = [
    { id: "b1", visualText: "Shot one", audioText: "First narration." },
    { id: "b2", visualText: "Shot two", audioText: "Second narration." }
  ];
  const sections: readonly SectionInput[] = [
    { id: "s1", name: "Intro", firstSceneId: "b1" }
  ];
  const fromTitle = setup(rows, sections);
  try {
    window.getSelection()?.removeAllRanges();
    (document.getElementById("doc-title") as HTMLInputElement).focus();
    const range = fromTitle.openAndRead();
    assert.deepEqual(range.head, { kind: "beat", rowId: "b2", offset: "Second narration.".length });
  } finally { fromTitle.writer.dispose(); }

  const fromHeading = setup(rows, sections);
  try {
    window.getSelection()?.removeAllRanges();
    (document.querySelector("#rows .section-name") as HTMLInputElement).focus();
    const range = fromHeading.openAndRead();
    assert.deepEqual(range.head, { kind: "beat", rowId: "b2", offset: "Second narration.".length });
  } finally { fromHeading.writer.dispose(); }

  const noCaret = setup([
    { id: "b1", visualText: "Shot one", audioText: "First narration." },
    { id: "b2", visualText: "Shot two", audioText: "" }
  ]);
  try {
    window.getSelection()?.removeAllRanges();
    const range = noCaret.openAndRead();
    assert.deepEqual(range.head, { kind: "beat", rowId: "b2", offset: 0 });
  } finally { noCaret.writer.dispose(); }
});
