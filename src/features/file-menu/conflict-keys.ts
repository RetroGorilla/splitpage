import { cellSelection, setCellSelection } from "../common/cell-selection.ts";
import { dismissForFileConflict, handleDialogKey, restoreDialogFocus } from "../common/dialog-focus.ts";
import type { CellRange } from "../../application/editing/cell-editing.ts";

const PAUSE_BEFORE_PRESS_MS = 500;
const CELL = ".cell-editable[data-id][data-field]";
const INTERRUPTED_OVERLAY = "[data-conflict-dismissal]:not(#rows), .row-menu, [popover]";

const DIALOGS = [
  { id: "merge-review-modal", focus: "merge-review-close" },
  { id: "file-conflict-modal", focus: "file-conflict-cancel" }
] as const;

type Dialog = typeof DIALOGS[number];

const DRAWN_ABOVE = ".tour-overlay:not([hidden]), dialog[open]";
const ABOVE_REVIEW = ".cmdk-backdrop:not([hidden]), #file-menu:not([hidden])";

function covered(document: Document, modal: HTMLElement): boolean {
  return !!document.querySelector(modal.id === "file-conflict-modal" ? DRAWN_ABOVE : DRAWN_ABOVE + ", " + ABOVE_REVIEW)
    || Array.from(document.querySelectorAll(".modal-backdrop:not([hidden])"))
    .some(other => !!(modal.compareDocumentPosition(other) & modal.DOCUMENT_POSITION_FOLLOWING));
}

interface Spot {
  readonly host: HTMLElement | null;
  readonly cell: { readonly root: Element; readonly id: string; readonly field: string; readonly range: CellRange | null } | null;
  readonly owns: () => boolean;
}

export interface ConflictKeysPorts {
  readonly cancel: (review: boolean) => void;
  readonly capture: () => () => boolean;
}

function held(window: Window, owns: () => boolean): Spot {
  const document = window.document;
  const anchor = window.getSelection()?.anchorNode;
  const at = anchor && (anchor.nodeType === 1 ? anchor as Element : anchor.parentElement);
  const selected = at?.closest<HTMLElement>(CELL);
  let host = document.activeElement === document.body ? null : document.activeElement as HTMLElement | null;
  if (selected && !host?.matches("input, textarea, [contenteditable]") && !host?.closest(INTERRUPTED_OVERLAY)) {
    host = selected.closest<HTMLElement>('[contenteditable="true"]') ?? host;
  }
  const root = selected && host?.contains(selected) ? selected.closest("#rows, #writer-doc") : null;
  return { host, owns, cell: root && selected ? {
    root, id: selected.getAttribute("data-id") as string, field: selected.getAttribute("data-field") as string,
    range: cellSelection(selected)
  } : null };
}

function giveBack(window: Window, spot: Spot): void {
  const document = window.document;
  const active = document.activeElement as HTMLElement | null;
  const inside = !!active?.closest(DIALOGS.map(dialog => "#" + dialog.id).join());
  // why: whoever took the focus meanwhile keeps it, such as a script that opened over the dialog
  if (active && active !== document.body && !inside) return;
  if (!spot.owns() || !spot.host) { if (inside) active?.blur(); return; }
  const wanted = spot.cell;
  const cell = wanted && Array.from(wanted.root.querySelectorAll<HTMLElement>(CELL))
    .find(el => el.getAttribute("data-id") === wanted.id && el.getAttribute("data-field") === wanted.field);
  const target = cell && !(spot.host.isConnected && spot.host.contains(cell)) ? cell : spot.host;
  restoreDialogFocus(document, target);
  if (cell && wanted.range && document.activeElement === target) setCellSelection(cell, wanted.range.from, wanted.range.to);
}

export function mountConflictKeys(window: Window & typeof globalThis, ports: ConflictKeysPorts): {
  keydown: (event: KeyboardEvent) => void;
  choose: () => void;
  dispose: () => void;
} {
  const document = window.document;
  const element = (id: string): HTMLElement | null => document.getElementById(id);
  const open = (): Dialog | undefined => DIALOGS.find(dialog => element(dialog.id)?.hidden === false);
  let shown: Dialog | undefined, spot: Spot | null = null, lastTyped = 0;
  let lowerConflict: (() => void) | null = null;
  let waiting: MutationObserver | null = null;
  const stopWaiting = (): void => { waiting?.disconnect(); waiting = null; };

  function raiseConflict(modal: HTMLElement): void {
    if (!modal.showPopover) return;
    const parent = modal.parentNode, next = modal.nextSibling;
    const popover = Array.from(document.querySelectorAll<HTMLElement>(":popover-open")).at(-1);
    const wasInert = modal.inert;
    // why: a pointer inside the conflict also stays inside the open popover's light-dismiss boundary
    popover?.append(modal);
    if (popover) modal.inert = false;
    modal.setAttribute("popover", "manual");
    modal.showPopover();
    lowerConflict = () => {
      modal.hidePopover();
      modal.removeAttribute("popover");
      if (popover) {
        modal.inert = wasInert && popover.matches(":popover-open");
        parent?.insertBefore(modal, next);
      }
    };
  }

  function sync(): void {
    const next = open();
    stopWaiting();
    if (next === shown) return;
    lowerConflict?.();
    lowerConflict = null;
    // why: what is drawn above keeps the keyboard, and the dialog takes it once that is gone
    if (next && covered(document, element(next.id) as HTMLElement)) {
      waiting = new window.MutationObserver(sync);
      waiting.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["hidden", "open"] });
      return;
    }
    if (!shown) spot = held(window, ports.capture());
    shown = next;
    if (next) {
      if (next.id === "file-conflict-modal") {
        raiseConflict(element(next.id) as HTMLElement);
      }
      lastTyped = window.performance.now();
      element(next.focus)?.focus({ preventScroll: true });
    } else if (spot) {
      giveBack(window, spot);
      spot = null;
    }
  }

  const observer = new window.MutationObserver(sync);
  for (const dialog of DIALOGS) {
    const modal = element(dialog.id);
    if (modal) observer.observe(modal, { attributes: true, attributeFilter: ["hidden"] });
  }

  function keydown(event: KeyboardEvent): void {
    const dialog = open();
    if (!dialog || event.isComposing) return;
    const modal = element(dialog.id) as HTMLElement;
    if (!lowerConflict && covered(document, modal)) return;
    const active = document.activeElement;
    const layer = active?.closest(".modal-backdrop, dialog[open]");
    if (layer && layer !== modal) return;
    if (active?.matches("select") && ["Escape", "Enter", " "].includes(event.key)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      if (dialog.id === "file-conflict-modal") event.stopImmediatePropagation();
      // why: a held Escape would leave the review and then cancel the dialog under it as well
      if (event.repeat) return;
      ports.cancel(dialog.id === "merge-review-modal");
    } else if (event.key === "Tab") {
      handleDialogKey(event, modal.querySelector<HTMLElement>(".modal-panel") as HTMLElement, () => {});
    } else if (event.key === "Enter" || event.key.length === 1) {
      const now = window.performance.now(), typing = event.repeat || now - lastTyped < PAUSE_BEFORE_PRESS_MS;
      lastTyped = now;
      // why: a save can raise the dialog in the middle of a sentence, and its next Enter or Space must not choose
      if (typing && (event.key === "Enter" || event.key === " ")) event.preventDefault();
    }
  }

  function choose(): void {
    if (spot?.host?.closest(INTERRUPTED_OVERLAY)) spot = null;
    lowerConflict?.();
    lowerConflict = null;
    dismissForFileConflict(window);
  }

  return { keydown, choose, dispose: () => { observer.disconnect(); stopWaiting(); lowerConflict?.(); } };
}
