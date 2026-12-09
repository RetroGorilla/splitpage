import { normalizeTagName } from "../../core/document/tags.ts";

function unwrap(el: Element): void {
  const parent = el.parentNode;
  if (!parent) return;
  while (el.firstChild) parent.insertBefore(el.firstChild, el);
  parent.removeChild(el);
}

function isItem(el: Element, cat: string, key: string): boolean {
  return el.getAttribute("data-tag-cat") === cat && normalizeTagName(el.getAttribute("data-tag-name")) === key;
}

export function retagTagAnchors(body: HTMLElement, cat: string, target: string, toName: string | null): string {
  const moved = new Set<Element>();
  body.querySelectorAll(".tag-anchor").forEach(function (el) {
    if (!isItem(el, cat, target)) return;
    if (toName === null) { unwrap(el); return; }
    el.setAttribute("data-tag-name", toName);
    moved.add(el);
  });
  if (toName === null) return body.innerHTML;
  const into = normalizeTagName(toName);
  // why: a merge into an item whose mention holds the merged one keeps that outer label once, as retagCell does
  body.querySelectorAll(".tag-anchor").forEach(function (el) {
    if (!isItem(el, cat, into)) return;
    for (let up = el.parentElement; up && up !== body; up = up.parentElement) {
      if (up.classList.contains("tag-anchor") && isItem(up, cat, into) && moved.has(up) !== moved.has(el)) { unwrap(el); return; }
    }
  });
  return body.innerHTML;
}
