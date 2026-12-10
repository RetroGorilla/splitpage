export interface CaretEdges {
  readonly top: number;
  readonly bottom: number;
}

export interface CaretRect extends CaretEdges {
  readonly width: number;
  readonly height: number;
}

const CARET_MARGIN = 32;

export function caretScrollAmount(caret: CaretRect, cell: () => CaretEdges, viewHeight: number): number {
  const box = caret.width || caret.height ? caret : cell();
  const top = CARET_MARGIN, bottom = viewHeight - CARET_MARGIN;
  const above = box.top < top, below = box.bottom > bottom;
  if (above === below) return 0;
  // why: a box taller than the room shows its near edge, as scrollIntoView's "nearest" does,
  // so the next keystroke never swings it back the other way
  const tall = box.bottom - box.top > bottom - top;
  if (above) return tall ? box.bottom - bottom : box.top - top;
  return tall ? box.top - top : box.bottom - bottom;
}
