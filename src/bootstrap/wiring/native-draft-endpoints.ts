import type { openNativeSession } from "../../adapters/collab/native/session.ts";
import type { NativeTextPlacement, NativeTextRange } from "../../adapters/collab/native/text-commands.ts";
import type { CellRange } from "../../application/editing/cell-editing.ts";

type Native = ReturnType<typeof openNativeSession>;
type RelativePoint = NativeTextRange["from"];
export type TrackedPaint = ReturnType<Native["trackNarrationPaint"]>;

export interface SelectionCapture {
  readonly pasteRevision?: number | undefined;
  readonly indices: NativeTextPlacement;
  inserted?: readonly [RelativePoint | null, RelativePoint | null];
  removed?: "written" | "discarded" | "refused";
  moved?: string;
}

export type TypedField = "audioText" | "visualText" | "title";

export interface TypedText {
  readonly cell: Element;
  readonly selection: CellRange;
  readonly text: string;
  readonly paint: TrackedPaint | null;
}

export function draftEndpoint(buffered: TypedText, offset: number, assoc: 0 | -1, coversDraftEdge: boolean) {
  const { from, to } = buffered.selection, end = from + buffered.text.length;
  if (offset >= from && offset <= end && (buffered.text.length || from !== to)) {
    return { point: null, index: offset - from, bound: false };
  }
  const original = offset > end ? offset - end + to : offset;
  const bound = coversDraftEdge && buffered.text.length > 0 && (assoc === 0 ? offset < from : offset > end);
  return { point: buffered.paint?.point(original, assoc) ?? null, index: bound ? (assoc === 0 ? 0 : buffered.text.length) : null, bound };
}

export function resolveDraftEndpoint(native: Pick<Native, "titleOffset" | "narrationOffset">, beat: string, field: TypedField,
  endpoint: ReturnType<typeof draftEndpoint>, inserted: RelativePoint | null | undefined, assoc: 0 | -1) {
  const resolve = (point: RelativePoint) => field === "title" ? native.titleOffset({ from: point }, assoc) : native.narrationOffset(beat, { from: point }, assoc);
  if (!endpoint.bound) {
    const point = endpoint.point ?? inserted;
    return point ? resolve(point) : null;
  }
  const original = endpoint.point && resolve(endpoint.point), edge = inserted && resolve(inserted);
  if (original == null || edge == null) return null;
  return assoc === 0 ? Math.min(original, edge) : Math.max(original, edge);
}
