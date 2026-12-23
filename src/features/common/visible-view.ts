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
export function topFitting(
  win: Window, root: HTMLElement, anchor: { readonly top: number; readonly bottom: number }, gap: number): number {
  const list = root.querySelector<HTMLElement>(".tag-field-list");
  const view = visibleView(win);
  const scrolled = list?.scrollTop ?? 0, limit = parseFloat(list?.style.maxHeight || "") || Infinity;
  if (list) list.style.maxHeight = "";
  const height = root.offsetHeight;
  const roomBelow = view.bottom - 8 - (anchor.bottom + gap), roomAbove = anchor.top - gap - (view.top + 8);
  if (!list || list.hidden || view.bottom - view.top >= win.innerHeight || height <= Math.max(roomBelow, roomAbove)) {
    if (list) list.scrollTop = scrolled;
    return topBeside(win, anchor, height, gap, "if-it-fits");
  }
  const above = roomAbove > roomBelow;
  const room = Math.max(44, (above ? roomAbove : roomBelow) - (height - list.offsetHeight));
  list.style.maxHeight = room + "px";
  list.scrollTop = scrolled;
  // why: a shorter list can cut off the chosen row, while at the same height a hand scroll is the person's own
  if (room < limit) list.querySelector(".is-on")?.scrollIntoView?.({ block: "nearest" });
  return above ? Math.max(view.top + 8, anchor.top - gap - root.offsetHeight) : anchor.bottom + gap;
}