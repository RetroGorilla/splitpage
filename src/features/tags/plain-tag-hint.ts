import type { TagCategoryId } from "../../core/document/tags.ts";
import { escapeHtml } from "../../core/document/text-policy.ts";
import { tagCategory } from "../../core/production/looks.ts";
import type { TagCategoryLook } from "../../core/production/looks.ts";
import { posToDom } from "../common/cell-dom.ts";

export function hintEl() { return document.getElementById("tag-open-hint"); }

export function writeHint(el: HTMLElement, catId: TagCategoryId, name: string) {
  const cat = tagCategory(catId) as TagCategoryLook;
  if (el.getAttribute("data-cat") !== catId || el.getAttribute("data-name") !== name) {
    el.setAttribute("data-cat", catId);
    el.setAttribute("data-name", name);
    el.innerHTML = '<span class="tag-cat-dot" data-tag-cat="' + cat.id + '" style="--dot: ' + cat.color + '"></span>' +
      (name ? '<b>' + escapeHtml(cat.label) + ':</b><span>' + escapeHtml(name) + '</span>'
        : '<b>' + escapeHtml(cat.label) + '</b><span class="tag-suggest-cat">tag</span>') + '<kbd>Tab</kbd>';
  }
  el.classList.add("is-visible");
}

export function showPlainTagHint(cell: Element, start: number, cat: TagCategoryId, name: string): void {
  const el = hintEl();
  if (!el) return;
  writeHint(el, cat, name);
  const point = posToDom(cell, start), at = document.createRange();
  at.setStart(point.node, point.offset);
  const place = hintPlaceAt(cell, el, at);
  el.style.left = place.left + "px";
  el.style.top = place.top + "px";
}

export function updatePlainTagHint(cat: TagCategoryId, name: string): void {
  const el = hintEl();
  if (el) writeHint(el, cat, name);
}

export function hidePlainTagHint(): void {
  hintEl()?.classList.remove("is-visible");
}

export function hintPlaceAt(cell: Element, el: HTMLElement, at: Range) {
  const w = el.offsetWidth, h = el.offsetHeight;
  const cellRect = cell.getBoundingClientRect();
  const rect = at.getClientRects()[0] || cellRect;
  let top = cellRect.bottom + 6;
  if (top + h > window.innerHeight - 8) top = Math.max(8, cellRect.top - h - 6);
  return { left: Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - w - 8)), top: top };
}
