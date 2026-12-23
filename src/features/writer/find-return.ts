import { beatPos, caretAt } from "../../core/flow/flow.ts";
import type { FlowDoc, FlowRange, FlowRow } from "../../core/flow/flow.ts";
import type { Run } from "../../core/text/runs.ts";
import { mapThroughCell } from "../../core/text/selection.ts";
import type { CellPoints } from "../../core/text/selection.ts";
import { domKeys, placeSelection, readSelection } from "../common/cell-dom.ts";
import { flowDocKeys, mapFlowRange } from "./flow-range-map.ts";
import type { FlowKeys } from "./flow-range-map.ts";

interface FindReturnPorts {
  readonly epoch: number;
  readonly doc: () => FlowDoc;
  readonly cellOf: (row: FlowRow) => readonly Run[];
  readonly finish: () => FlowRange | null;
  readonly place: (range: FlowRange) => void;
  readonly fallback: () => void;
  readonly visual: () => { readonly element: HTMLElement; readonly open: (range: FlowRange) => void; readonly close: (restore: boolean) => void } | null;
}

interface VisualPlace {
  readonly rowId: string;
  readonly points: CellPoints;
  readonly keys: readonly string[];
}

interface HeldPlace {
  readonly box: HTMLElement | null;
  readonly range: FlowRange | null;
  readonly keys: FlowKeys;
  readonly visual: VisualPlace | null;
}

export interface FindReturn {
  readonly hold: (from: Element | null) => FlowRange | null;
  readonly follow: () => void;
  readonly drop: () => void;
  readonly goBack: () => void;
}

export function createFindReturn(ports: FindReturnPorts): FindReturn {
  let held: HeldPlace | null = null;

  const docKeys = () => flowDocKeys(ports.doc(), ports.cellOf);
  const visualCell = () => ports.visual()?.element.querySelector<HTMLElement>(".wr-flow-visual-text") ?? null;

  function visualPlace(cell: HTMLElement): VisualPlace | null {
    const points = readSelection(cell, window.getSelection()), rowId = cell.dataset.id;
    return points && rowId ? { rowId, points, keys: domKeys(cell) } : null;
  }

  function hold(from: Element | null): FlowRange | null {
    const range = ports.finish();
    if (from?.closest("#findbar")) return range;
    const cell = visualCell(), visual = cell && from === cell ? visualPlace(cell) : null;
    // why: the browser may have moved the selection out of the box already, and the place held before it did is right
    if (from && from === cell && !visual && held?.visual) return range;
    held = { box: from?.matches("input, textarea") ? from as HTMLElement : null, range, keys: docKeys(), visual };
    return range;
  }

  function follow(): void {
    if (!held?.range) return;
    const keys = docKeys();
    held = { ...held, range: mapFlowRange(held.range, held.keys, keys, ports.epoch), keys };
  }

  function backToVisual(place: VisualPlace, range: FlowRange | null): boolean {
    const box = ports.visual(), cell = visualCell();
    if (!box || !cell || !ports.doc().rows.some(row => row.id === place.rowId)) return false;
    if (box.element.hidden || cell.dataset.id !== place.rowId) {
      const head = range?.head;
      box.open(range && head?.kind === "beat" && head.rowId === place.rowId ? range : caretAt(beatPos(place.rowId, 0)));
    }
    if (box.element.hidden || cell.dataset.id !== place.rowId) return false;
    const points = mapThroughCell(place.points, place.keys, domKeys(cell));
    cell.focus({ preventScroll: true });
    placeSelection(cell, window.getSelection(), points);
    return true;
  }

  function goBack(): void {
    follow();
    const place = held;
    held = null;
    if (place?.box?.isConnected) { place.box.focus({ preventScroll: true }); return; }
    if (place?.visual && backToVisual(place.visual, place.range)) return;
    ports.visual()?.close(false);
    if (place?.range) ports.place(place.range);
    else ports.fallback();
  }

  return { hold, follow, drop: () => { held = null; }, goBack };
}
