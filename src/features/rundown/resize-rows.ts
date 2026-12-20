import { createViewLifetime } from "../common/view-lifetime.ts";

export function holdDistantRows(): (() => void) | null {
  const rows = document.getElementById("rows");
  const root = rows?.parentElement;
  if (!rows || root?.id !== "root" || window.innerWidth <= 760 || window.innerWidth > 1800 ||
      document.body.classList.contains("panel-open") || rows.querySelector(".has-menu-open")) return null;
  const height = window.innerHeight;
  const box = rows.getBoundingClientRect();
  if (!box.width || box.height <= 3 * height) return null;

  // why: Blink lays out every grid before firing resize. Hold the parent at its current width and let only
  // the rows near the viewport follow the window, with room for wrapping and scroll anchoring.
  const children = rows.children;
  let first = 0, end = children.length;
  while (first < end) {
    const mid = Math.floor((first + end) / 2);
    if ((children[mid] as Element).getBoundingClientRect().bottom < -height) first = mid + 1;
    else end = mid;
  }
  const live: Element[] = [];
  for (let i = first; i < children.length; i++) {
    const child = children[i] as Element;
    if (child.getBoundingClientRect().top > 2 * height) break;
    live.push(child);
  }
  if (!live.length) return null;
  const life = createViewLifetime(window);
  const focused = document.activeElement?.closest(".row");
  const focusBox = focused && live.includes(focused) ? focused.getBoundingClientRect() : null;
  if (focused && focusBox && focusBox.bottom > 0 && focusBox.top < height) {
    life.listen(window, "resize", () => {
      if (!focused.isConnected || window.innerWidth <= 760 || window.innerWidth > 1800) return;
      const delta = focused.getBoundingClientRect().top - focusBox.top;
      if (Math.abs(delta) >= 1) window.scrollBy({ top: delta, behavior: "instant" });
    }, true);
  }
  rows.style.setProperty("--held-row-width", box.width + "px");
  root.classList.add("holds-distant-rows");
  for (const child of live) child.classList.add("resize-live");
  life.release(() => {
    // why: changing the ancestor width can suppress browser scroll anchoring when hundreds of earlier rows rewrap.
    const anchor = first === 0 ? undefined : live.find(child => child.isConnected && child.getBoundingClientRect().bottom >= window.innerHeight / 2);
    const top = anchor?.getBoundingClientRect().top;
    rows.style.removeProperty("--held-row-width");
    root.classList.remove("holds-distant-rows");
    for (const child of live) child.classList.remove("resize-live");
    if (anchor && top !== undefined && top < window.innerHeight) {
      const delta = anchor.getBoundingClientRect().top - top;
      if (Math.abs(delta) >= 1) window.scrollBy({ top: delta, behavior: "instant" });
    }
  });
  const start = window.scrollY;
  life.listen(document, "scroll", () => {
    if (Math.abs(window.scrollY - start) > height / 2) life.dispose();
  });
  for (const event of ["wheel", "pointerdown", "focusin", "keydown", "beforeinput", "compositionstart"]) {
    life.listen(document, event, life.dispose, true);
  }
  return life.dispose;
}
