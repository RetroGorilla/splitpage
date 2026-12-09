import { placeEditorSelection, rememberCellSelection } from "./cell-selection.ts";
import type { CellSelectionOwner } from "./cell-selection.ts";

export type HeldFocusSelection = Pick<CellSelectionOwner, "remember" | "forget" | "paintedEpoch" | "resolve">;

export interface HeldFocus {
  readonly el: HTMLElement;
  readonly range: Range | null;
  readonly editor: string | null;
}

export function holdFocus(document: Document, selection: HeldFocusSelection): HeldFocus | null {
  const ae = document.activeElement as HTMLElement | null;
  let range = null;
  const sel = document.getSelection();
  if (ae && ae.isContentEditable && sel && sel.rangeCount && ae.contains(sel.anchorNode)) range = sel.getRangeAt(0).cloneRange();
  const surface = ae && ae.closest ? ae.closest("#rows, #writer-doc") : null;
  const editor = surface && rememberCellSelection(selection, ae) ? surface.id : null;
  return ae && ae !== document.body ? { el: ae, range: range, editor: editor } : null;
}

export function returnHeldFocus(document: Document, selection: HeldFocusSelection, back: HeldFocus | null): void {
  if (!back) return;
  if (!document.contains(back.el)) {
    if (back.editor) placeEditorSelection(selection, document.getElementById(back.editor));
    return;
  }
  back.el.focus({ preventScroll: true });
  if (back.range) {
    try {
      const sel = document.getSelection();
      (sel as Selection).removeAllRanges();
      (sel as Selection).addRange(back.range);
    } catch (e) { }
  }
}
