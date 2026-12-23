export interface CaretEdges {
  readonly top: number;
  readonly bottom: number;
}

export interface CaretRect extends CaretEdges {
  readonly width: number;
  readonly height: number;
}

const CARET_MARGIN = 32;

export function caretScrollAmount(
  caret: CaretRect, cell: () => CaretEdges, viewHeight: number, chrome: () => number, viewTop = 0): number {
  const measured = caret.width || caret.height ? caret : cell();
  const box = { top: measured.top - viewTop, bottom: measured.bottom - viewTop };
  const middle = viewHeight / 2, bottom = viewHeight - CARET_MARGIN;
  // why: chrome over the top counts for at most half the window, so only a box that can reach
  // the upper half once its bottom is in view needs it measured
  const reach = box.top - Math.max(0, box.bottom - bottom);
  const top = CARET_MARGIN + (reach < middle ? Math.min(Math.max(0, chrome() - viewTop), Math.max(0, middle - CARET_MARGIN)) : 0);
  const above = box.top < top, below = box.bottom > bottom;
  if (above === below) return 0;
  // why: a box taller than the room shows its near edge, as scrollIntoView's "nearest" does,
  // so the next keystroke never swings it back the other way
  const tall = box.bottom - box.top > bottom - top;
  if (above) return tall ? box.bottom - bottom : box.top - top;
  return tall ? box.top - top : box.bottom - bottom;
}
