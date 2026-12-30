import { escapeHtml } from "../../core/document/text-policy.ts";
import { stepMenuFocus } from "../common/menu-keys.ts";
import { closeOnDemand } from "../common/on-demand.ts";
import { visibleView } from "../common/visible-view.ts";
import { armDeleteButton } from "./delete-button.ts";

type BeatArmed = (rowId: string) => boolean;
type BeatLinkable = (rowId: string) => boolean;

function itemHtml(rowId: string, action: string, icon: string, label: string, title: string, danger?: boolean): string {
  return '<button class="gutter-btn row-menu-item' + (danger ? ' danger' : '') + '" type="button" role="menuitem" data-action="' +
    action + '" data-id="' + escapeHtml(rowId) + '" title="' + title + '">' +
    '<svg class="mi-icon" aria-hidden="true"><use href="#' + icon + '"/></svg>' +
    '<span class="row-menu-label">' + label + '</span></button>';
}

function syncLinkItem(menu: HTMLElement, rowId: string, linkable: BeatLinkable | undefined): void {
  const item = menu.querySelector('[data-action="copy-beat-link"]');
  const wanted = !!linkable?.(rowId);
  if (!!item === wanted) return;
  if (item) { item.remove(); return; }
  menu.querySelector('[data-action="archive-row"]')?.insertAdjacentHTML("beforebegin",
    itemHtml(rowId, "copy-beat-link", "i-link", "Copy link to beat", "Copy a link that opens this beat"));
}

function fillMenu(menu: HTMLElement, rowId: string, armed: BeatArmed | undefined, linkable: BeatLinkable | undefined): void {
  if (!menu.firstElementChild) {
    menu.innerHTML =
      itemHtml(rowId, "move-up", "i-arrow-up", "Move up", "Move this beat up (Alt+Up)") +
      itemHtml(rowId, "move-down", "i-arrow-down", "Move down", "Move this beat down (Alt+Down)") +
      itemHtml(rowId, "insert-below", "i-plus", "Insert beat", "Insert an empty beat below this one") +
      itemHtml(rowId, "add-section", "i-plus", "Add Scene Header", "Insert a scene header above this beat") +
      itemHtml(rowId, "archive-row", "i-history", "Archive", "Move this beat to Archived beats") +
      itemHtml(rowId, "delete-row", "i-trash", "Delete", "Delete this beat", true);
    if (armed?.(rowId)) armDeleteButton(menu.lastElementChild as Element);
  }
  syncLinkItem(menu, rowId, linkable);
}

export function closeRowMenus(except?: Element | null) {
  document.querySelectorAll<HTMLElement>("#rows .row-menu:not([hidden]), #rows .row-menu:not(:empty)").forEach(function (menu) {
    if (menu === except) return;
    closeOnDemand(menu);
    const btn = (menu.parentNode as ParentNode).querySelector<HTMLElement>(".row-more");
    if (btn) btn.setAttribute("aria-expanded", "false");
    const row = menu.closest(".row");
    if (row) row.classList.remove("has-menu-open");
  });
}

export function toggleRowMenu(btn: Element, focusFirst?: boolean, armed?: BeatArmed, linkable?: BeatLinkable) {
  const menu = (btn.parentNode as ParentNode).querySelector<HTMLElement>(".row-menu");
  if (!menu) return;
  const opening = menu.hidden;
  closeRowMenus(opening ? menu : null);
  if (opening) fillMenu(menu, btn.getAttribute("data-id") ?? "", armed, linkable);
  menu.hidden = !opening;
  btn.setAttribute("aria-expanded", opening ? "true" : "false");
  const row = btn.closest(".row");
  if (row) row.classList.toggle("has-menu-open", opening as boolean);
  if (!opening) return;
  placeRowMenu(menu, btn);
  if (focusFirst) {
    const first = menu.querySelector<HTMLElement>(".row-menu-item");
    if (first) first.focus();
  }
}

export function fitOpenRowMenu(rows: Element): void {
  const menu = rows.querySelector<HTMLElement>(".row-menu:not([hidden])");
  const btn = menu?.parentElement?.querySelector(".row-more");
  if (menu && btn) placeRowMenu(menu, btn);
}

function placeRowMenu(menu: HTMLElement, btn: Element): void {
  menu.classList.remove("opens-up");
  menu.style.maxHeight = "";
  menu.style.translate = "";
  const view = visibleView(window);
  const keyboard = view.bottom < window.innerHeight;
  const barHeight = document.getElementById("phone-bar")?.offsetHeight ?? 0;
  const bounded = keyboard || barHeight > 0;
  const headerBottom = bounded ? document.querySelector(".topbar")?.getBoundingClientRect().bottom ?? 0 : 0;
  const top = Math.max(view.top, headerBottom) + 8;
  const floor = view.bottom - 8 - (keyboard ? 0 : barHeight);
  if (bounded) menu.style.maxHeight = Math.max(0, floor - top) + "px";
  const r = menu.getBoundingClientRect();
  const above = r.top - r.height - (btn as HTMLElement).offsetHeight;
  if (r.bottom > floor && above > top) menu.classList.add("opens-up");
  if (bounded) {
    const box = menu.getBoundingClientRect();
    const fitted = Math.max(top, Math.min(box.top, floor - box.height));
    menu.style.translate = "0 " + (fitted - box.top) + "px";
  }
}

// why: a press leaves the focus on the ⋯ button, or on the page body in browsers that do not focus buttons
function openMenuFrom(t: HTMLElement): HTMLElement | null {
  if (!t.closest("#rows") && t !== t.ownerDocument.body) return null;
  return t.ownerDocument.querySelector<HTMLElement>("#rows .row-menu:not([hidden])");
}

export function rowMenuKeydown(e: KeyboardEvent, armed?: BeatArmed, linkable?: BeatLinkable) {
  const t = e.target as HTMLElement | null;
  if (!t || !t.closest) return false;
  if (t.classList.contains("row-more") && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
    e.preventDefault();
    const m = (t.parentNode as ParentNode).querySelector<HTMLElement>(".row-menu");
    if (m && m.hidden) toggleRowMenu(t, true, armed, linkable);
    return true;
  }
  const menu = t.closest<HTMLElement>(".row-menu") ?? (e.key === "Escape" ? openMenuFrom(t) : null);
  if (!menu || menu.hidden) return false;
  if (stepMenuFocus(e, Array.from(menu.querySelectorAll<HTMLElement>(".row-menu-item")))) return true;
  const btn = (menu.parentNode as ParentNode).querySelector<HTMLElement>(".row-more");
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    closeRowMenus();
    if (btn) btn.focus();
    return true;
  }
  if (e.key === "Tab") {
    closeRowMenus();
    return false;
  }
  return false;
}
