export interface ScriptPlace {
  readonly el: Element;
  readonly y: number;
  readonly frac: number;
  readonly measureY?: () => number | null;
}

export interface Watched {
  readonly item: Element;
  readonly top: (item: Element) => number | null;
}

export function scrollBackBy(scroller: { readonly scrollBy: (x: number, y: number) => void }, drift: number): void {
  if (Math.abs(drift) >= 0.5) scroller.scrollBy(0, drift);
}

const keyOf = (item: Element): string => item.getAttribute("data-id") ?? "scene:" + item.getAttribute("data-scene");

type RectOf = (index: number) => DOMRect;

// why: items stand in document order, so the first one in view is found without reading all those above it
function firstInView(count: number, rect: RectOf, view: DOMRect): number {
  let low = 0, high = count;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (rect(middle).bottom > view.top) high = middle;
    else low = middle + 1;
  }
  if (low === count) return -1;
  for (let index = low; index < count && rect(index).top < view.bottom; index++) {
    if (rect(index).top >= view.top) return index;
  }
  return low;
}

// why: a deleted item needs a neighbour read beforehand: all those on screen, then ever further ones
function readAround(at: number, count: number, rect: RectOf, view: DOMRect): void {
  for (const way of [1, -1]) {
    let index = at + way;
    while (index >= 0 && index < count && rect(index).bottom > view.top && rect(index).top < view.bottom) index += way;
    for (let gap = 1; index >= 0 && index < count; gap *= 2, index += way * gap) rect(index);
    rect(way > 0 ? count - 1 : 0);
  }
}

export function holdListPlace(scroller: HTMLElement, items: string, watched: Watched | null): () => void {
  const view = scroller.getBoundingClientRect();
  const found = Array.from(scroller.querySelectorAll(items));
  const read = new Map<number, DOMRect>();
  const rect: RectOf = index => {
    const known = read.get(index) ?? (found[index] as Element).getBoundingClientRect();
    read.set(index, known);
    return known;
  };
  let at = watched ? found.indexOf(watched.item) : -1;
  const line = at < 0 ? null : watched?.top(watched.item) ?? null;
  // why: at the very top with nothing being read in particular, what arrives above should come into view
  if (at < 0 && scroller.scrollTop > 0) at = firstInView(found.length, rect, view);
  if (at < 0) return () => {};
  rect(at);
  readAround(at, found.length, rect, view);
  const near = Array.from(read, ([index, { top }]) => ({ index, key: keyOf(found[index] as Element), top }))
    .sort((a, b) => Math.abs(a.index - at) - Math.abs(b.index - at) || b.index - a.index);
  return () => {
    const now = new Map(Array.from(scroller.querySelectorAll(items), el => [keyOf(el), el]));
    for (const was of near) {
      const el = now.get(was.key);
      if (!el) continue;
      const moved = was.index === at && line !== null ? watched?.top(el) ?? null : null;
      scrollBackBy(scroller, moved !== null && line !== null ? moved - line : el.getBoundingClientRect().top - was.top);
      return;
    }
  };
}
