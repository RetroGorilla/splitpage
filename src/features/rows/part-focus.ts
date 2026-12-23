import { cssAttr } from "../common/dom.ts";

export function holdPartFocus(part: Element): ((fresh: Element) => void) | null {
  const active = document.activeElement;
  if (!active || active === part || !part.contains(active)) return null;
  const action = active.getAttribute("data-action");
  if (!action) return null;
  const slot = active.getAttribute("data-slot");
  const target = active.closest(".row-menu") ? ".row-more" : '[data-action="' + cssAttr(action) + '"]';
  return (fresh) => {
    const sameSlot = slot && fresh.querySelector(target + '[data-slot="' + cssAttr(slot) + '"]');
    const again = sameSlot || fresh.querySelector(target);
    if (again) (again as HTMLElement).focus({ preventScroll: true });
  };
}
