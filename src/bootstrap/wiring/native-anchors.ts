import type { openNativeSession } from "../../adapters/collab/native/session.ts";
import type { NativeTextRange, NativeUndoSelection } from "../../adapters/collab/native/text-commands.ts";

export type NativeAnchorReads = Pick<ReturnType<typeof openNativeSession>, "commands" | "narrationCaret" | "visualCaret" | "visualPoint">;

export function nativeAnchors(native: NativeAnchorReads) {
  function nativeRange(column: "visual" | "narration", beat: string, from: number, to = from): NativeTextRange | null {
    const caret = column === "visual" ? native.visualCaret : native.narrationCaret;
    const start = caret(beat, from, from !== to), end = to === from ? start : caret(beat, to);
    if (!start || !end || start.beat !== end.beat) return null;
    const result = native.commands.anchorText({ beat: start.beat, cell: column }, start.offset, end.offset);
    return result.kind === "anchored" ? result.range : null;
  }

  function shownVisualSelection(selection: NativeUndoSelection | null, beat: string) {
    if (!selection) return null;
    const anchor = native.visualPoint(selection.anchor.target.beat, selection.anchor.offset);
    const head = native.visualPoint(selection.head.target.beat, selection.head.offset);
    return anchor?.row === beat && head?.row === beat ? { from: anchor.offset, to: head.offset } : null;
  }

  function caretAnchor(beat: string, offset: number) {
    const target = { beat, cell: "narration" } as const;
    const anchored = native.commands.anchorText(target, offset);
    return anchored.kind === "anchored" ? anchored.range : null;
  }

  return { nativeRange, shownVisualSelection, caretAnchor };
}
