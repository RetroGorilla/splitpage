import type { RowsRenderPorts } from "./render-ports.ts";

function holdRemovedMenuFocus(): () => void {
  const row = document.activeElement?.closest(".row-menu-wrap")?.closest(".row");
  const list = row?.parentElement;
  if (!row || !list) return () => {};
  const rows = [...list.querySelectorAll(":scope > .row[data-id]")];
  const at = rows.indexOf(row);
  const nearby = [...rows.slice(at + 1), ...rows.slice(0, at).reverse()];
  return () => {
    if (row.isConnected) return;
    const beside = nearby.find(other => other.isConnected)?.querySelector(".row-more");
    const button = beside ?? list.querySelector('[data-action="add-row"]');
    (button as HTMLElement | null)?.focus({ preventScroll: true });
  };
}

export function holdPeerPlace(anchor: Element | null | undefined, writerOpen: boolean, place: RowsRenderPorts["readingPlace"]): () => void {
  const page = writerOpen ? null : document.scrollingElement ?? document.documentElement;
  const from = page?.scrollTop;
  const top = anchor ? anchor.getBoundingClientRect().top : -1;
  const returnFocus = holdRemovedMenuFocus();
  return () => {
    returnFocus();
    if (anchor?.isConnected && top >= 0 && top < window.innerHeight) {
      const delta = anchor.getBoundingClientRect().top - top;
      if (Math.abs(delta) >= 1) window.scrollBy({ top: delta, behavior: "instant" });
    }
    // why: the browser's own anchoring moves the page too, so any move during this paint counts as the app's
    if (page && page.scrollTop !== from) place.paintMovedPage();
  };
}
