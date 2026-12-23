import { cssAttr } from "../common/dom.ts";

export function holdPartFocus(part: Element): ((fresh: Element) => void) | null {
  const active = document.activeElement;
  if (!active || active === part || !part.contains(active)) return null;
  const action = active.getAttribute("data-action");
  if (!action) return null;
  const slot = active.getAttribute("data-slot");
  const inMenu = !!active.closest(".row-menu");
  return (fresh) => {
    const closed = inMenu && !fresh.querySelector(".row-menu:not([hidden])");
    const target = closed ? ".row-more" : '[data-action="' + cssAttr(action) + '"]';
    const sameSlot = slot && fresh.querySelector(target + '[data-slot="' + cssAttr(slot) + '"]');
    const again = sameSlot || fresh.querySelector(target);
    if (again) (again as HTMLElement).focus({ preventScroll: true });
  };
}

export function keepMenuOpen(part: Element, fresh: Element): void {
  const open = part.querySelector(".row-menu:not([hidden])");
  const place = fresh.querySelector(".row-menu");
  if (!open || !place) return;
  const kept = open.cloneNode(true) as Element;
  kept.setAttribute("aria-label", place.getAttribute("aria-label") ?? "");
  place.replaceWith(kept);
  fresh.querySelector(".row-more")?.setAttribute("aria-expanded", "true");
}
