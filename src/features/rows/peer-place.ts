import type { RowsRenderPorts } from "./render-ports.ts";

export function holdPeerPlace(anchor: Element | null | undefined, writerOpen: boolean, place: RowsRenderPorts["readingPlace"]): () => void {
  const page = writerOpen ? null : document.scrollingElement ?? document.documentElement;
  const from = page?.scrollTop;
  const top = anchor ? anchor.getBoundingClientRect().top : -1;
  return () => {
    if (anchor?.isConnected && top >= 0 && top < window.innerHeight) {
      const delta = anchor.getBoundingClientRect().top - top;
      if (Math.abs(delta) >= 1) window.scrollBy({ top: delta, behavior: "instant" });
    }
    // why: the browser's own anchoring moves the page too, so any move during this paint counts as the app's
    if (page && page.scrollTop !== from) place.paintMovedPage();
  };
}
