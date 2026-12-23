export interface VisibleView {
  readonly top: number;
  readonly bottom: number;
}

// why: a phone's keyboard covers the page without changing the window's height, and only the visual viewport says so
export function visibleView(win: Window): VisibleView {
  const height = win.innerHeight;
  const view = win.visualViewport;
  // why: a pinch-zoomed person chose what to look at, so the window stays the measure
  if (!view || view.scale > 1.01 || (view.offsetTop < 1 && height - view.height < 1)) return { top: 0, bottom: height };
  return { top: view.offsetTop, bottom: Math.min(height, view.offsetTop + view.height) };
}

export function topBeside(
  win: Window, anchor: { readonly top: number; readonly bottom: number }, height: number, gap: number,
  flip: "always" | "if-it-fits"): number {
  const view = visibleView(win);
  const below = anchor.bottom + gap, above = anchor.top - height - gap, least = view.top + 8;
  const overflows = below + height > view.bottom - 8;
  if (flip === "always") return overflows ? Math.max(least, above) : below;
  return Math.max(least, overflows && above > least ? above : below);
}