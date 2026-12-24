import { flattenCues } from "../../core/text/cues.ts";
import { flattenDirections } from "../../core/text/directions.ts";
import { sliceCell } from "../../core/text/edits.ts";
import { cellLength, holdsMedia } from "../../core/text/runs.ts";
import type { Run } from "../../core/text/runs.ts";
import type { NativeEditStamp } from "../../adapters/collab/native/text-commands.ts";
import type { openNativeSession } from "../../adapters/collab/native/session.ts";
import { cellSelection, setCellSelection } from "../../features/common/cell-selection.ts";
import { placeDropCaret } from "../../features/rows/editor.ts";
import { scriptCellOf } from "../richtext.ts";
import { hasWordsBesidePictures, writeSharedTextCopy } from "./native-shared-clipboard.ts";
import { narrationSurfaceOf, visualTextSurface } from "./native-narration-surfaces.ts";
import { documentReader } from "./ports/document.ts";

interface Shown { readonly beat: string; readonly visual: boolean; readonly html: string }

const SPLIT_CELL = "#rows .cell-editable[data-id][data-field]";
const STALE = "native-selection-stale", UNSUPPORTED = "native-input-unavailable";

export function textTransfer(data: DataTransfer | null, pasted = false): data is DataTransfer {
  // why: a spreadsheet copies a picture of its cells beside their words, and pasting wants the words
  return !!data && (!data.files?.length || pasted && hasWordsBesidePictures(data)) && !data.types.includes("application/x-splitpage-scenes") &&
    (data.types.includes("text/plain") || data.types.includes("text/html"));
}

export function clipboardText(data: DataTransfer | null, pasted = false): string {
  if (!textTransfer(data, pasted)) return "";
  return data.getData("text/plain").replace(/\r\n?/g, "\n");
}

export interface TextDragPorts {
  readonly native: Pick<ReturnType<typeof openNativeSession>, "commands" | "document" | "narrationHtml" | "anchorProjectedCaret">;
  readonly editAttribution: () => NativeEditStamp;
  readonly admission: () => string | null;
  readonly composing: () => boolean;
  readonly ready: () => boolean;
  readonly publish: () => void;
  readonly paste: (cell: Element, text: string, html: string) => void;
  readonly refuse: (reason: string) => void;
}

function memoryTransfer(): DataTransfer {
  const stored = new Map<string, string>();
  return { files: [], get types() { return [...stored.keys()]; },
    getData: (type: string) => stored.get(type) ?? "", setData: (type: string, value: string) => { stored.set(type, value); }
  } as unknown as DataTransfer;
}

function selectedSplitCell(): HTMLElement | null {
  const selection = document.getSelection(), node = selection?.anchorNode;
  const cell = (node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>(SPLIT_CELL);
  return cell && !selection?.isCollapsed && selection?.focusNode && cell.contains(selection.focusNode) ? cell : null;
}

// why: the browser's drag data carries the row's tint and keeps the source, so a cell's drag moves model text
export function startTextDrag(ports: TextDragPorts) {
  let dragged: string | null = null;
  const start = (): void => { dragged = selectedSplitCell() ? document.getSelection()?.toString() ?? null : null; };
  const end = (): void => { dragged = null; };
  window.addEventListener("dragstart", start, true);
  window.addEventListener("dragend", end, true);

  function cellHtml(cell: Element): Shown | null {
    const beat = cell.getAttribute("data-id") ?? "", visual = cell.getAttribute("data-field") === "visualText";
    const surface = visual ? visualTextSurface : narrationSurfaceOf(cell);
    const row = documentReader.read(doc => doc?.rows.find(item => item.id === beat));
    const html = visual ? ports.native.document().rows.find(item => item.id === beat)?.visualText : ports.native.narrationHtml(beat);
    if (!row || html == null || !surface.painted(cell, row) || row[visual ? "visualText" : "audioText"] !== html) return null;
    return { beat, visual, html };
  }

  function caret(beat: string, visual: boolean, from: number, to: number) {
    const anchor = ports.native.anchorProjectedCaret(beat, visual, from), head = ports.native.anchorProjectedCaret(beat, visual, to);
    return anchor && head ? { anchor, head } : null;
  }

  function place(beat: string, visual: boolean, from: number, to: number): void {
    const field = visual ? "visualText" : "audioText";
    const cell = Array.from(document.querySelectorAll<HTMLElement>(SPLIT_CELL))
      .find(item => item.dataset.id === beat && item.dataset.field === field);
    if (!cell) return;
    cell.focus({ preventScroll: true });
    setCellSelection(cell, from, to);
  }

  function move(runs: readonly Run[], from: number, to: number, backward: boolean, source: Shown, target: Shown, at: number): void {
    const same = source.beat === target.beat && source.visual === target.visual;
    if (same && at >= from && at <= to) { place(source.beat, source.visual, from, to); return; }
    if (holdsMedia(runs) || !target.visual && runs.some(run => run.atom === "broll")) { ports.refuse(UNSUPPORTED); return; }
    // why: the words are the same ones, so their tags, comments and labels go with them
    const moved = target.visual && !source.visual ? flattenCues(flattenDirections(runs)) : runs;
    const before = caret(source.beat, source.visual, backward ? to : from, backward ? from : to);
    if (!before) { ports.refuse(STALE); return; }
    const step = ports.native.commands.writerEdit.withSelection(before, {
      splices: [
        { id: source.beat, name: false, visual: source.visual, from, to, insert: [] },
        { id: target.beat, name: false, visual: target.visual, from: at, to: at, insert: [{ runs: moved }] }
      ],
      marks: [], create: [], order: [], paragraphs: [], removeBeats: [], removeHeadings: [], removeComments: [],
      stamped: [...new Set([source.beat, target.beat])]
    }, ports.editAttribution());
    if (step.result.kind === "refused") { ports.refuse(step.result.reason); return; }
    if (step.result.kind === "unchanged") return;
    const landing = same && at > to ? at - (to - from) : at, end = landing + cellLength(moved);
    step.recordAfter(caret(target.beat, target.visual, landing, end));
    ports.publish();
    place(target.beat, target.visual, landing, end);
  }

  function fromCell(cell: Element, event: DragEvent): boolean {
    const text = dragged;
    dragged = null;
    if (text === null) return false;
    const from = selectedSplitCell(), range = from && cellSelection(from);
    const source = from && cellHtml(from), target = cellHtml(cell);
    if (!ports.ready() || !range || document.getSelection()?.toString() !== text || !source || !target) {
      ports.refuse(STALE);
      return true;
    }
    const picked = document.getSelection(), start = picked?.rangeCount ? picked.getRangeAt(0) : null;
    const backward = picked?.focusNode === start?.startContainer && picked?.focusOffset === start?.startOffset;
    if (!placeDropCaret(cell, event)) { ports.refuse(UNSUPPORTED); return true; }
    const at = cellSelection(cell)?.from;
    if (at === undefined) { ports.refuse(STALE); return true; }
    const runs = sliceCell(scriptCellOf(source.html), range.from, range.to);
    if (!event.ctrlKey && !event.altKey) move(runs, range.from, range.to, backward, source, target, at);
    else {
      const data = memoryTransfer();
      if (!writeSharedTextCopy(data, runs)) ports.refuse(UNSUPPORTED);
      else ports.paste(cell, data.getData("text/plain"), data.getData("text/html"));
    }
    return true;
  }

  // why: true when this has dealt with the drop; otherwise the caret sits at the drop point for the paste that follows
  function takes(cell: Element, event: DragEvent): boolean {
    const refusal = ports.admission();
    if (refusal) { ports.refuse(refusal); return true; }
    if (!ports.composing() && fromCell(cell, event)) return true;
    if (!ports.composing() && textTransfer(event.dataTransfer) && placeDropCaret(cell, event)) return false;
    ports.refuse(UNSUPPORTED);
    return true;
  }

  return {
    takes,
    dispose: (): void => {
      window.removeEventListener("dragstart", start, true);
      window.removeEventListener("dragend", end, true);
    }
  };
}
