import type { TextInsertion } from "../session/ports.ts";
import { noFreeze } from "../../core/document/freeze.ts";
import { rowIndexOf } from "../../core/document/rows.ts";
import { brollLabelForEdit, brollLineKey, planBrollAnchorsInState } from "../../core/production/broll.ts";
import { createProductionReaders } from "../../core/production/readers.ts";
import { deleteRange, insertBrollKey } from "../../core/text/edits.ts";
import { storesSameText, toHtml } from "../../core/text/html.ts";
import { holdsMedia, projection } from "../../core/text/runs.ts";
import type { Run } from "../../core/text/runs.ts";
import { cellRuns, cellTextCommand } from "../commands/cell-text.ts";
import type { CellRecords } from "../commands/cell-text.ts";
import { galleryCommand } from "../commands/gallery.ts";
import type { GalleryEdit, SharedGalleryCommands } from "../commands/gallery.ts";
import { moveBeatCommand, moveBeatsCommand } from "../commands/rows.ts";
import type { RecordCommandRun } from "../commands/shared-records.ts";
import type { CommandOutcome, CommonDocumentSession, DocumentView } from "../session/document-session.ts";
import type { CellTextPorts } from "../session/ports.ts";
import type { WholeFieldTextCommit } from "./ports.ts";

export interface CellRange {
  readonly from: number;
  readonly to: number;
}

export interface CellAddress {
  readonly rowId: string | null;
  readonly field: string | null;
}

export interface CellPage<E, Html = never> {
  readonly address: (cell: E) => CellAddress;
  readonly attached: (cell: E) => boolean;
  readonly html: (cell: E) => string;
  readonly selection: (cell: E) => CellRange | null;
  readonly write: (cell: E, html: string | Html) => void;
  readonly focus: (cell: E, sel: CellRange | null | undefined) => void;
}

export interface CellDecoders {
  readonly text: (html: string) => Run[];
  readonly withMedia: (html: string) => Run[];
}

export interface CellUndoPorts {
  readonly applying: () => boolean;
  readonly breakCoalescing: () => void;
  readonly flush: () => void;
  readonly latest: () => unknown;
}

export type ShownRow = DocumentView["rows"][number];

export interface CellEditingPorts<E, Html = never> {
  readonly page: CellPage<E, Html>;
  readonly document: () => DocumentView | null;
  readonly run: CommonDocumentSession["run"];
  readonly text: CellTextPorts;
  readonly wholeFieldText: WholeFieldTextCommit;
  readonly decode: CellDecoders;
  readonly undo: CellUndoPorts;
  readonly stale: () => boolean;
  readonly painted: (cell: E, field: string, row: ShownRow) => void;
  readonly shown: <T>(edit: () => T) => T;
  readonly announce: (message: string, before: unknown) => void;
  readonly gallery: SharedGalleryCommands;
  readonly drafting?: (cell: E) => boolean;
}

export interface OpenCell {
  readonly rowId: string;
  readonly field: string;
  readonly html: string;
  readonly sel: CellRange | null;
}

export interface CellEditResult {
  readonly cell: readonly Run[];
  readonly sel?: CellRange | null | undefined;
  readonly records?: CellRecords | undefined;
}

export type CellEdit = (cell: Run[], sel: CellRange | null) => CellEditResult | null | undefined;

export interface CellEditing<E, Html = never> {
  readonly open: (cell: E, separate?: boolean) => OpenCell | null;
  readonly close: (cell: E, html: string | Html, sel: CellRange | null | undefined) => E;
  readonly edit: (cell: E, change: CellEdit, run?: CommonDocumentSession["run"]) => E | null;
  readonly sync: (cell: E, insertion?: TextInsertion) => void;
  readonly leave: (cell: E) => void;
  readonly editGallery: (rowId: string, message: string, edit: GalleryEdit) => RecordCommandRun;
  readonly moveRow: (rowId: string, targetId: string, after: boolean) => void;
  readonly moveRows: (rowIds: readonly string[], targetId: string, after: boolean) => void;
}

function isTextField(field: string | null): field is "visualText" | "audioText" {
  return field === "visualText" || field === "audioText";
}

function took(outcome: CommandOutcome): boolean {
  if (outcome.kind === "failed") throw outcome.error;
  return outcome.kind === "applied" || outcome.kind === "committed";
}

export function createCellEditing<E, Html = never>(ports: CellEditingPorts<E, Html>): CellEditing<E, Html> {
  const page = ports.page;
  const readers = createProductionReaders(ports.text.cells, noFreeze);

  function markEditedShot(rowId: string, field: string, before: unknown, runs: readonly Run[]) {
    if (field !== "visualText" || typeof before !== "string" || !/[bB]/.test(before)) return null;
    const doc = ports.document();
    if (!doc?.brollShots.length) return null;
    const was = ports.decode.withMedia(before), old = projection(was), next = projection(runs);
    if (old === next) return null;
    let at = 0;
    while (at < old.length && old[at] === next[at]) at++;
    const target = brollLabelForEdit(was, old, at);
    const id = target && planBrollAnchorsInState(doc, readers)[brollLineKey(rowId, target.ordinal)];
    if (!target || !id) return null;
    const { from, to, label, marks } = target;
    const shift = (pos: number) => pos <= from ? pos : Math.max(from + 1, pos - (to - from - 1));
    return {
      runs: insertBrollKey(deleteRange(runs, from, to), from, id, label, marks),
      selection: (sel: CellRange | null | undefined) => sel && { from: shift(sel.from), to: shift(sel.to) }
    };
  }

  function sync(cell: E, insertion?: TextInsertion): void {
    ports.shown(function () { syncShown(cell, false, insertion); });
  }

  function leave(cell: E): void {
    ports.shown(function () { syncShown(cell, true); });
  }

  function syncShown(cell: E, leaving = false, insertion?: TextInsertion): void {
    // why: an occurrence draft and its rename must reach the document in one undoable edit
    if (ports.drafting?.(cell)) return;
    if (!page.attached(cell) || ports.undo.applying() || ports.stale()) return;
    const at = page.address(cell);
    const idx = rowIndexOf(ports.document(), at.rowId);
    if (idx === -1) return;
    const rowId = at.rowId as string;
    const field = at.field as string;
    const runs = ports.decode.withMedia(page.html(cell));
    // why: leaving a cell with nothing typed stores nothing, even if its markup is not yet the model's form
    if (!leaving || !isTextField(field) || !storesSameText(ports.document()?.rows[idx]?.[field], runs, ports.decode.withMedia)) {
      const marked = markEditedShot(rowId, field, ports.document()?.rows[idx]?.[field], runs);
      const selection = marked && !leaving && page.selection(cell);
      if (took(ports.wholeFieldText.commit(rowId, field, marked?.runs ?? runs, marked ? undefined : insertion)) && marked) {
        page.write(cell, toHtml(marked.runs));
        if (selection) page.focus(cell, marked.selection(selection));
      }
    }
    const doc = ports.document();
    if (doc) ports.painted(cell, field, doc.rows[idx] as ShownRow);
  }

  function open(cell: E, separate = true): OpenCell | null {
    if (ports.stale()) return null;
    const at = page.address(cell);
    const idx = rowIndexOf(ports.document(), at.rowId);
    if (idx === -1 || !isTextField(at.field)) return null;
    sync(cell);
    const doc = ports.document();
    const row = doc ? doc.rows[idx] : undefined;
    const html = row ? row[at.field] || "" : "";
    if (holdsMedia(ports.decode.withMedia(html))) return null;
    const sel = page.selection(cell);
    if (separate) ports.undo.breakCoalescing();
    return { rowId: at.rowId as string, field: at.field, html: html, sel: sel };
  }

  function close(cell: E, html: string | Html, sel: CellRange | null | undefined): E {
    page.write(cell, html);
    sync(cell);
    page.focus(cell, sel);
    ports.undo.flush();
    ports.undo.breakCoalescing();
    return cell;
  }

  function edit(cell: E, change: CellEdit, run = ports.run): E | null {
    return ports.shown(function () { return editShown(cell, change, run); });
  }

  function editShown(cell: E, change: CellEdit, run: CommonDocumentSession["run"]): E | null {
    if (ports.drafting?.(cell)) {
      const next = change(ports.decode.withMedia(page.html(cell)), page.selection(cell));
      if (!next) return null;
      page.write(cell, toHtml(next.cell));
      page.focus(cell, next.sel);
      return cell;
    }
    const opened = open(cell, false);
    if (!opened) return null;
    const out = change(ports.decode.text(opened.html), opened.sel);
    if (!out || !out.cell) return null;
    ports.undo.breakCoalescing();
    const marked = markEditedShot(opened.rowId, opened.field, opened.html, out.cell);
    const runs = marked?.runs ?? out.cell, next = toHtml(runs);
    if (next !== opened.html) {
      const outcome = run(cellTextCommand(opened.rowId, opened.field, cellRuns(runs), ports.text, out.records));
      if (outcome.kind === "failed") throw outcome.error;
      if (outcome.kind === "rejected") return null;
    }
    return close(cell, next, marked ? marked.selection(out.sel) : out.sel);
  }

  function editGallery(rowId: string, message: string, change: GalleryEdit): RecordCommandRun {
    const native = ports.gallery.editNative?.(rowId, message, change);
    if (native) return native;
    if (rowIndexOf(ports.document(), rowId) === -1) return { changed: false, held: false };
    const before = ports.undo.latest();
    ports.undo.breakCoalescing();
    if (!took(ports.run(galleryCommand(rowId, change, ports.text)))) return { changed: false, held: false };
    ports.announce(message, before);
    return { changed: true, held: false };
  }

  function moveRow(rowId: string, targetId: string, after: boolean): void {
    took(ports.run(moveBeatCommand(rowId, targetId, !!after)));
  }

  function moveRows(rowIds: readonly string[], targetId: string, after: boolean): void {
    took(ports.run(moveBeatsCommand(rowIds, targetId, !!after)));
  }

  return { open, close, edit, sync, leave, editGallery, moveRow, moveRows };
}
