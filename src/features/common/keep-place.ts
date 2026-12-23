export interface Watched {
  readonly item: Element;
  readonly top: (item: Element) => number | null;
}

export function scrollBackBy(scroller: { readonly scrollBy: (x: number, y: number) => void }, drift: number): void {
  if (Math.abs(drift) >= 0.5) scroller.scrollBy(0, drift);
}

const keyOf = (item: Element): string => item.getAttribute("data-id") ?? "scene:" + item.getAttribute("data-scene");

export function holdListPlace(scroller: HTMLElement, items: string, watched: Watched | null): () => void {
  const view = scroller.getBoundingClientRect();
  const shown = Array.from(scroller.querySelectorAll(items), el => ({ el, key: keyOf(el), rect: el.getBoundingClientRect() }));
  let at = watched ? shown.findIndex(item => item.el === watched.item) : -1;
  const line = at < 0 ? null : watched?.top(watched.item) ?? null;
  // why: at the very top with nothing being read in particular, what arrives above should come into view
  if (at < 0 && scroller.scrollTop > 0) {
    at = shown.findIndex(item => item.rect.top >= view.top && item.rect.top < view.bottom);
    if (at < 0) at = shown.findIndex(item => item.rect.bottom > view.top);
  }
  if (at < 0) return () => {};
  return () => {
    const now = new Map(Array.from(scroller.querySelectorAll(items), el => [keyOf(el), el]));
    for (let step = 0; step < shown.length; step++) {
      for (const index of step ? [at + step, at - step] : [at]) {
        const was = shown[index], el = was && now.get(was.key);
        if (!el) continue;
        const moved = index === at && line !== null ? watched?.top(el) ?? null : null;
        scrollBackBy(scroller, moved !== null && line !== null ? moved - line : el.getBoundingClientRect().top - was.rect.top);
        return;
      }
    }
  };
}
