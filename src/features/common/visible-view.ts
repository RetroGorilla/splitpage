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

export function revealInside(part: HTMLElement, row: Element): void {
  const box = part.getBoundingClientRect(), at = row.getBoundingClientRect(), top = box.top + part.clientTop;
  // why: scrollIntoView on a fixed box also pans a phone's visual viewport, so only the part itself is scrolled
  if (at.bottom > box.bottom) part.scrollTop += at.bottom - box.bottom;
  else if (at.top < top) part.scrollTop -= top - at.top;
}

const revealedFor = new WeakMap<Element, readonly [viewHeight: number, firstRow: Element | null]>();

export function topFitting(
  win: Window, root: HTMLElement, anchor: { readonly top: number; readonly bottom: number }, gap: number): number {
  const part = root.querySelector<HTMLElement>(".tag-field-list:not([hidden]), .tag-field-cats:not([hidden])");
  const view = visibleView(win), seen = view.bottom - view.top, short = seen < win.innerHeight;
  const scrolled = part?.scrollTop ?? 0;
  for (const each of root.querySelectorAll<HTMLElement>(".tag-field-list, .tag-field-cats")) each.style.maxHeight = "";
  const height = root.offsetHeight;
  const roomBelow = view.bottom - 8 - (anchor.bottom + gap), roomAbove = anchor.top - gap - (view.top + 8);
  const above = height > roomBelow && (height <= roomAbove || roomAbove > roomBelow);
  if (part) {
    const room = Math.max(roomBelow, roomAbove);
    if (short && height > room) part.style.maxHeight = Math.max(44, room - (height - part.offsetHeight)) + "px";
    part.scrollTop = scrolled;
    const before = revealedFor.get(part), row = part.querySelector(".is-on");
    // why: only a new view height or rebuilt rows may move the person's scroll position, not words that moved
    if (short && row && (before?.[0] !== seen || before[1] !== part.firstElementChild)) revealInside(part, row);
    revealedFor.set(part, [seen, part.firstElementChild]);
  }
  if (!short) return topBeside(win, anchor, height, gap, "if-it-fits");
  const tall = root.offsetHeight;
  const beside = above ? anchor.top - gap - tall : anchor.bottom + gap;
  return Math.max(view.top + 8, Math.min(beside, view.bottom - 8 - tall));
}