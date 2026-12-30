import type { openNativeSession } from "../../adapters/collab/native/session.ts";
import type { NativeUndoPoint } from "../../adapters/collab/native/text-commands.ts";
import type { CellRange } from "../../application/editing/cell-editing.ts";
import type { SharedDocumentSession } from "../../application/session/shared-session.ts";
import { domToPos, readSelection } from "../../features/common/cell-dom.ts";
import { cellSelection } from "../../features/common/cell-selection.ts";
import { nativeAnchors } from "./native-anchors.ts";
import type { NativeAnchorReads } from "./native-anchors.ts";
import { draftEndpoint, resolveDraftEndpoint } from "./native-draft-endpoints.ts";
import type { SelectionCapture, TrackedPaint, TypedText } from "./native-draft-endpoints.ts";
import { narrationSurfaceOf, shownNarrationSurface, shownWriterBeat, visualTextSurface, writerNarration, writerSelectionCells } from "./native-narration-surfaces.ts";
import { STALE } from "./native-refusals.ts";
import { documentReader } from "./ports/document.ts";
import { NATIVE_REMOVED_TYPING, NATIVE_SPLIT_TYPING } from "./ports/shared-command-notices.ts";

interface MoveEndpoint {
  readonly cell: Element;
  readonly offset: number;
}

type MoveCapture = Pick<SelectionCapture, "indices" | "inserted" | "removed">;

interface MoveSelectionPorts {
  readonly native: NativeAnchorReads & Pick<ReturnType<typeof openNativeSession>, "narrationHtml" | "narrationOffset" | "titleOffset" | "trackNarrationPaint">;
  readonly session: Pick<SharedDocumentSession, "refuse">;
  readonly paintIsCurrent: () => boolean;
  readonly typed: () => TypedText | null;
  readonly pressRefusal: () => string | null;
  readonly finish: (selection: MoveCapture) => string | null;
  readonly flush: (cell: Element, selection: CellRange) => { readonly cell: Element; readonly selection: CellRange; readonly stale?: true } | string;
  readonly publish: () => void;
}

const ROW_MENU_BUTTON = '#rows [data-action="row-menu"]';

export function createMoveSelection({ native, session, paintIsCurrent, typed, pressRefusal, finish, flush, publish }: MoveSelectionPorts) {
  const { caretAnchor } = nativeAnchors(native);
  let insertMenuSelection: ReturnType<typeof captureInsertMenuSelection> | null = null;
  const movePaint = new Map<Element, TrackedPaint>();

  function clearMovePaint(): void {
    for (const paint of movePaint.values()) paint.dispose();
    movePaint.clear();
  }

  function trackPaintFrom(typedIn: Element | null): void {
    if (!typedIn) { clearMovePaint(); return; }
    const active = document.activeElement;
    const cells = active && writerSelectionCells(active, document.getSelection());
    if (!cells || cells.anchor === cells.head) { clearMovePaint(); return; }
    for (const [cell, paint] of movePaint) {
      if (cell === cells.anchor || cell === cells.head) continue;
      paint.dispose();
      movePaint.delete(cell);
    }
    // why: identical visible text can contain different native positions after an unpublished edit
    if (!paintIsCurrent()) return;
    for (const cell of [cells.anchor, cells.head]) {
      const beat = cell.getAttribute("data-id");
      if (beat && cell !== typedIn && !movePaint.has(cell) && shownWriterBeat(cell, beat)) {
        movePaint.set(cell, native.trackNarrationPaint(beat));
      }
    }
  }
  function visualSelection(beat: string, active = document.activeElement) {
    const cell = active && visualTextSurface.cellAt(active);
    if (cell?.getAttribute("data-id") !== beat) return null;
    const selection = readSelection(cell, document.getSelection());
    if (!selection) return null;
    const at = (offset: number) => {
      const point = native.visualCaret(beat, offset);
      return point && native.commands.anchorText({ beat: point.beat, cell: "visual" }, point.offset);
    };
    const anchor = at(selection.anchor), head = at(selection.head);
    return anchor?.kind === "anchored" && head?.kind === "anchored" ? { anchor: anchor.range, head: head.range } : null;
  }

  function currentCaret() {
    const active = document.activeElement;
    const cell = active && shownNarrationSurface().cellAt(active);
    if (!cell) return null;
    const selection = cellSelection(cell);
    const row = cell.getAttribute("data-id");
    if (!row || !selection || selection.from !== selection.to) return null;
    const point = native.narrationCaret(row, selection.from);
    return point && { row, range: caretAnchor(point.beat, point.offset) };
  }

  function captureInsertMenuSelection(active = document.activeElement) {
    if (!active?.closest("#rows .cell-editable")) return null;
    const narration = captureMoveSelection(active);
    const visual = visualSelection(active.getAttribute("data-id") ?? "", active);
    return narration || visual ? { narration, visual } : null;
  }

  function takeInsertMenuSelection() {
    const selection = insertMenuSelection;
    insertMenuSelection = null;
    return selection;
  }

  function captureMoveSelection(active = document.activeElement) {
    if (!active) return null;
    const live = document.getSelection(), cells = writerSelectionCells(active, live);
    if (cells && cells.anchor !== cells.head && live?.anchorNode && live.focusNode) {
      const anchor = domToPos(cells.anchor, live.anchorNode, live.anchorOffset);
      const head = domToPos(cells.head, live.focusNode, live.focusOffset);
      if (anchor === null || head === null) return null;
      const backward = !!(cells.head.compareDocumentPosition(cells.anchor) & Node.DOCUMENT_POSITION_FOLLOWING);
      return { kind: "across", anchor: { cell: cells.anchor, offset: anchor }, head: { cell: cells.head, offset: head }, backward } as const;
    }
    const cell = shownNarrationSurface().cellAt(active);
    const selection = cell && readSelection(cell, live);
    return cell && selection ? { kind: "within", cell, selection } as const : null;
  }

  function moveSelection(a: ReturnType<typeof native.narrationCaret>, b: ReturnType<typeof native.narrationCaret>, backward: boolean) {
    if (!a || !b) return null;
    const left = caretAnchor(a.beat, a.offset), right = b === a ? left : caretAnchor(b.beat, b.offset);
    if (!left || !right) return null;
    const point = ({ beat, offset }: NonNullable<typeof a>): NativeUndoPoint => ({ target: { beat, cell: "narration" }, offset });
    const start = point(a), end = a === b ? start : point(b);
    return { kind: "ready", range: { anchor: backward ? right : left, head: backward ? left : right },
      selection: { anchor: backward ? end : start, head: backward ? start : end } } as const;
  }

  function acrossMoveSelection({ anchor, head, backward }: Extract<NonNullable<ReturnType<typeof captureMoveSelection>>, { kind: "across" }>) {
    const buffered = typed();
    const current = paintIsCurrent();
    function capture({ cell, offset }: MoveEndpoint, assoc: 0 | -1) {
      const beat = cell.getAttribute("data-id") ?? "";
      if (buffered?.cell === cell) return { beat, offset, preview: draftEndpoint(buffered, offset, assoc, true) };
      if (!shownWriterBeat(cell, beat)) return null;
      if (current) return { beat, offset };
      const point = movePaint.get(cell)?.point(offset, assoc);
      return point && native.narrationOffset(beat, { from: point }, assoc) !== null ? { beat, point } : null;
    }
    const start = capture(backward ? head : anchor, 0), end = capture(backward ? anchor : head, -1);
    if (!start || !end) return null;
    const selection: MoveCapture = { indices: [start.preview?.index ?? null, end.preview?.index ?? null] };
    const reason = finish(selection);
    if (reason) return { kind: "refused", reason } as const;
    if (selection.removed) return { kind: "refused", reason: selection.removed === "discarded" ? NATIVE_REMOVED_TYPING : selection.removed === "refused" ? NATIVE_SPLIT_TYPING : "missing" } as const;
    if (!buffered) publish();
    function resolve(point: NonNullable<typeof start>, index: 0 | 1, assoc: 0 | -1) {
      const { beat, preview } = point, html = native.narrationHtml(beat);
      const cell = writerNarration.cell(beat), row = documentReader.read(doc => doc?.rows.find(item => item.id === beat));
      if (!cell || !row || !writerNarration.painted(cell, row) || row.audioText !== html) return null;
      const rebased = preview ? resolveDraftEndpoint(native, beat, "audioText", preview, selection.inserted?.[index], assoc)
        : point.point ? native.narrationOffset(beat, { from: point.point }, assoc) : point.offset ?? null;
      return rebased === null ? null : native.narrationCaret(beat, rebased, assoc === 0);
    }
    return moveSelection(resolve(start, 0, 0), resolve(end, 1, -1), backward);
  }

  function withinMoveSelection(cell: Element, anchor: number, head: number) {
    const backward = anchor > head;
    const rebased = flush(cell, { from: Math.min(anchor, head), to: Math.max(anchor, head) });
    if (typeof rebased === "string") return { kind: "refused", reason: rebased } as const;
    const beat = rebased.cell.getAttribute("data-id") ?? "";
    const row = documentReader.read(doc => doc?.rows.find(item => item.id === beat));
    if (!rebased.stale && row && narrationSurfaceOf(rebased.cell).painted(rebased.cell, row) && row.audioText === native.narrationHtml(beat)) {
      const { from, to } = rebased.selection;
      const a = native.narrationCaret(beat, from, from !== to), b = from === to ? a : native.narrationCaret(beat, to);
      return moveSelection(a, b, backward);
    }
    return null;
  }

  function settleMoveSelection(captured: NonNullable<ReturnType<typeof captureMoveSelection>>) {
    const refusal = pressRefusal();
    if (refusal) return { kind: "refused", reason: refusal } as const;
    const settled = captured.kind === "across" ? acrossMoveSelection(captured)
      : withinMoveSelection(captured.cell, captured.selection.anchor, captured.selection.head);
    if (settled) return settled;
    session.refuse(STALE);
    return { kind: "refused", reason: STALE } as const;
  }

  function leaveForRowMenu(cell: Element, next: Element): void {
    if (next.closest(ROW_MENU_BUTTON)) insertMenuSelection = captureInsertMenuSelection(cell) ?? insertMenuSelection;
  }

  function pressRowMenu(target: Element | null, keepsEarlier: boolean): void {
    if (target?.closest(ROW_MENU_BUTTON)) insertMenuSelection = captureInsertMenuSelection() ?? (keepsEarlier ? insertMenuSelection : null);
    else if (!target?.closest("#rows .row-menu")) insertMenuSelection = null;
  }

  return { clearMovePaint, trackPaintFrom, visualSelection, currentCaret, leaveForRowMenu, pressRowMenu, takeInsertMenuSelection, captureMoveSelection, settleMoveSelection };
}
