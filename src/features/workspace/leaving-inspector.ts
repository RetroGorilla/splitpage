import { cancelGlide } from "../common/glide.ts";
import { whenFaded } from "../common/motion.ts";

const LEAVING = "sheet-insp-leaving";
const LIVE_NAMES = ["id", "name", "data-id", "data-key", "data-note-cell", "data-path-cell"];

function pictureOf(inspector: HTMLElement): HTMLElement {
  const picture = inspector.cloneNode(true) as HTMLElement;
  picture.className = LEAVING;
  picture.inert = true;
  picture.setAttribute("aria-hidden", "true");
  // why: code finds a live field by these names across the page, and must not find this picture of it
  for (const node of [picture, ...picture.querySelectorAll("*")]) for (const name of LIVE_NAMES) node.removeAttribute(name);
  const chosen = inspector.querySelectorAll("select");
  picture.querySelectorAll("select").forEach((select, i) => { select.selectedIndex = chosen[i]?.selectedIndex ?? -1; });
  return picture;
}

function fadeOut(inspector: HTMLElement): void {
  const split = inspector.parentElement;
  const view = inspector.ownerDocument.defaultView;
  if (!split || !view || typeof inspector.getAnimations !== "function") return;
  dropLeavingInspector(split);
  const picture = pictureOf(inspector);
  picture.style.opacity = view.getComputedStyle(inspector).opacity;
  const scrolled = inspector.querySelector(".sheet-insp-body")?.scrollTop ?? 0;
  split.append(picture);
  const body = picture.querySelector(".sheet-insp-body");
  if (body) body.scrollTop = scrolled;
  whenFaded(picture, () => { picture.remove(); });
}

export function dropLeavingInspector(split: Element): void {
  split.querySelector(":scope > ." + LEAVING)?.remove();
}

export function takeOutInspector(inspector: HTMLElement, glideId: string, fades: boolean): void {
  if (fades) fadeOut(inspector);
  cancelGlide(inspector, glideId);
  inspector.remove();
}
