import { besideCaret } from "../common/caret-line.ts";
import type { CaretAnchor } from "../common/caret-line.ts";
import { fillCellToolbar } from "../common/editable-cell.ts";
import type { CapabilityPort } from "../../application/session/ports.ts";

export interface ToolbarRoom {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface ToolbarSpot {
  readonly left: number;
  readonly top: number;
  readonly below: boolean;
}

export type ToolbarSignal<C> =
  | { readonly kind: "typed"; readonly cell: C }
  | { readonly kind: "pointer" }
  | { readonly kind: "key"; readonly key: string }
  | { readonly kind: "selection"; readonly cell: C | null; readonly collapsed: boolean };

export interface CaretToolbarPorts {
  readonly chromeBottom: () => number;
  readonly scriptRight: () => number;
  readonly narrow: () => boolean;
  readonly typedListOpen: () => boolean;
  readonly comment: CapabilityPort["comment"];
}

export interface CaretToolbarMount {
  readonly window: Window;
  readonly rows: Element;
  readonly ports: CaretToolbarPorts;
}

type Realm = Window & typeof globalThis;

const GAP = 8;
const EDGE = 8;
const LINE = 28;
const NAVIGATION = /^(Arrow(Up|Down|Left|Right)|Home|End|Page(Up|Down))$/;

export function toolbarSpot(anchor: CaretAnchor, box: ToolbarRoom, width: number, height: number, room: ToolbarRoom): ToolbarSpot {
  const left = Math.max(room.left + EDGE, Math.min(box.left, room.right - width - EDGE));
  const above = box.top - height;
  if (above >= room.top + EDGE) return { left, top: above, below: false };
  const pinned = room.top + EDGE;
  if (pinned + height + GAP <= anchor.top) return { left, top: pinned, below: false };
  const fits = (top: number): boolean => top + height <= room.bottom - EDGE;
  if (fits(box.bottom + GAP)) return { left, top: box.bottom + GAP, below: true };
  if (fits(anchor.bottom + GAP)) return { left, top: anchor.bottom + GAP, below: true };
  return { left, top: pinned, below: false };
}

export function typingAfter<C>(typing: C | null, signal: ToolbarSignal<C>): C | null {
  switch (signal.kind) {
    case "typed": return signal.cell;
    case "pointer": return null;
    case "key": return NAVIGATION.test(signal.key) ? null : typing;
    case "selection": return typing !== null && signal.collapsed && signal.cell === typing ? typing : null;
  }
}

function caretAnchor(range: Range, cell: Element): CaretAnchor {
  const first = Array.from(range.getClientRects()).find(rect => rect.height > 0);
  if (first) return { left: first.left, top: first.top, bottom: range.collapsed ? first.bottom : range.getBoundingClientRect().bottom };
  const beside = range.collapsed ? besideCaret(range) : null;
  if (beside) return beside;
  const box = cell.getBoundingClientRect();
  return { left: box.left, top: box.top, bottom: Math.min(box.bottom, box.top + LINE) };
}

export function mountCaretToolbar(mount: CaretToolbarMount): () => void {
  const win = mount.window as Realm;
  const doc = win.document;
  const rows = mount.rows;
  const ports = mount.ports;
  let typing: string | null = null;
  let hidden: Element | null = null;
  let pending: Element | null = null;
  let frame = 0;
  let watched: Element | null = null;
  const resize = win.ResizeObserver ? new win.ResizeObserver(onViewChange) : null;
  let keyFrame = false;
  let keyPlaced: readonly [Node | null, number, Node | null, number] | null = null;

  function scriptCell(target: EventTarget | null): HTMLElement | null {
    if (!(target instanceof win.Element)) return null;
    const cell = target.closest<HTMLElement>(".cell-editable");
    return cell && rows.contains(cell) && cell.parentElement?.matches(".field-wrap") ? cell : null;
  }

  function keyOf(cell: Element): string {
    return (cell.getAttribute("data-id") ?? "") + "\n" + (cell.getAttribute("data-field") ?? "");
  }

  function toolbarOf(cell: Element): HTMLElement | null {
    return cell.parentElement?.querySelector<HTMLElement>(":scope > .mini-toolbar") ?? null;
  }

  function fillToolbar(cell: HTMLElement): void {
    fillCellToolbar(cell);
    const comment = toolbarOf(cell)?.querySelector<HTMLButtonElement>('button[data-cmd="comment"]');
    if (!comment) return;
    const access = ports.comment();
    comment.disabled = !access.allowed;
    comment.title = access.allowed ? "Comment on selected text" : access.reason;
  }

  function hide(bar: Element | null): void {
    if (bar === hidden) return;
    hidden?.removeAttribute("data-typing");
    bar?.setAttribute("data-typing", "");
    hidden = bar;
  }

  function settle(next: string | null): void {
    if (next !== null) return;
    typing = null;
    hide(null);
    place();
  }

  function selectionNow(): readonly [Node | null, number, Node | null, number] | null {
    const selection = win.getSelection();
    return selection ? [selection.anchorNode, selection.anchorOffset, selection.focusNode, selection.focusOffset] : null;
  }

  function schedule(): void {
    if (frame || typeof win.requestAnimationFrame !== "function") return;
    frame = win.requestAnimationFrame(onFrame);
  }

  function onFrame(): void {
    const forKey = keyFrame;
    const placed = place();
    keyPlaced = placed && forKey ? selectionNow() : null;
  }

  function place(): boolean {
    if (frame && typeof win.cancelAnimationFrame === "function") win.cancelAnimationFrame(frame);
    frame = 0;
    keyFrame = false;
    keyPlaced = null;
    pend(null);
    if (typing !== null) return false;
    const cell = scriptCell(doc.activeElement);
    const bar = cell && toolbarOf(cell);
    const wrap = cell?.parentElement;
    if (!cell || !bar || !wrap || bar.getAttribute("data-tags-open") === "true") return false;
    if (resize && watched !== wrap) {
      if (watched) resize.unobserve(watched);
      resize.observe(wrap);
      watched = wrap;
    }
    // why: a page in the background moves activeElement without a focusin, and the width is read below
    fillToolbar(cell);
    if (ports.narrow()) { bar.removeAttribute("data-caret-below"); return false; }
    const selection = win.getSelection();
    const range = selection && selection.rangeCount ? selection.getRangeAt(0) : null;
    if (!range || !cell.contains(range.startContainer)) return false;
    const anchor = caretAnchor(range, cell);
    const origin = wrap.getBoundingClientRect();
    const room = { left: 0, top: ports.chromeBottom(), right: ports.scriptRight(), bottom: win.innerHeight };
    bar.style.maxWidth = Math.max(0, room.right - 2 * EDGE) + "px";
    bar.style.setProperty("--caret-max-height", Math.max(0, room.bottom - room.top - 2 * EDGE) + "px");
    bar.toggleAttribute("data-caret-scroll", bar.scrollHeight > bar.clientHeight);
    const spot = toolbarSpot(anchor, origin, bar.offsetWidth, bar.offsetHeight, room);
    bar.style.setProperty("--caret-x", Math.round(spot.left - origin.left) + "px");
    bar.style.setProperty("--caret-y", Math.round(spot.top - origin.top) + "px");
    bar.toggleAttribute("data-caret-below", spot.below);
    bar.setAttribute("data-caret-placed", "");
    return true;
  }

  function scheduleForKey(): void {
    if (typing !== null) return;
    keyFrame = true;
    schedule();
  }

  function pend(bar: Element | null): void {
    if (bar === pending) return;
    pending?.removeAttribute("data-caret-pending");
    bar?.setAttribute("data-caret-pending", "");
    pending = bar;
  }

  function onFocusIn(e: Event): void {
    const cell = scriptCell(e.target);
    if (!cell) return;
    fillToolbar(cell);
    const from = (e as FocusEvent).relatedTarget;
    if (ports.narrow() || from instanceof win.Node && cell.parentElement?.contains(from)) return;
    const bar = toolbarOf(cell);
    if (typing === keyOf(cell)) { hide(bar); return; }
    typing = null;
    hide(null);
    // why: selectionchange can come after the next frame, which would paint the toolbar away from the caret
    pend(bar);
    schedule();
  }

  function onBeforeInput(e: Event): void {
    const cell = scriptCell(e.target);
    if (!cell) return;
    typing = typingAfter(typing, { kind: "typed", cell: keyOf(cell) });
    hide(toolbarOf(cell));
  }

  function onKeyDown(e: Event): void {
    const key = (e as KeyboardEvent).key;
    if (typing === null) {
      if (NAVIGATION.test(key)) scheduleForKey();
      return;
    }
    if ((key === "ArrowUp" || key === "ArrowDown") && ports.typedListOpen()) return;
    settle(typingAfter(typing, { kind: "key", key }));
    scheduleForKey();
  }

  function onMouseDown(): void {
    if (typing !== null) settle(typingAfter(typing, { kind: "pointer" }));
  }

  function onSelectionChange(): void {
    const cell = scriptCell(doc.activeElement);
    const done = keyPlaced;
    const now = done && selectionNow();
    keyPlaced = null;
    if (typing === null) {
      // why: the browser fires selectionchange after the frame; placing again here would cost a second frame
      if (cell && !(done && now && done.every((part, i) => part === now[i]))) place();
      return;
    }
    const selection = win.getSelection();
    settle(typingAfter(typing, { kind: "selection", cell: cell && keyOf(cell), collapsed: !selection || selection.isCollapsed }));
  }

  function onViewChange(): void {
    if (typing === null && scriptCell(doc.activeElement)) schedule();
  }

  const bindings: ReadonlyArray<readonly [EventTarget, string, (e: Event) => void, AddEventListenerOptions | undefined]> = [
    // why: native input stops beforeinput during document capture, so window capture still sees typing in #rows
    [win, "beforeinput", onBeforeInput, { capture: true }],
    [rows, "focusin", onFocusIn, { capture: true }],
    [rows, "keydown", onKeyDown, undefined],
    [rows, "mousedown", onMouseDown, undefined],
    [doc, "selectionchange", onSelectionChange, undefined],
    // why: a side panel dragged wider keeps the caret in its cell and reports nothing but the release
    [doc, "mouseup", onViewChange, undefined],
    [doc, "touchend", onViewChange, undefined],
    [win, "scroll", onViewChange, { capture: true, passive: true }],
    [win, "resize", onViewChange, undefined]
  ];
  bindings.forEach(([target, type, fn, options]) => { target.addEventListener(type, fn, options); });
  if (resize) doc.querySelectorAll(".comments-panel").forEach(panel => resize.observe(panel));
  doc.fonts?.addEventListener("loadingdone", onViewChange);
  let open = true;
  return () => {
    if (!open) return;
    open = false;
    resize?.disconnect();
    doc.fonts?.removeEventListener("loadingdone", onViewChange);
    bindings.forEach(([target, type, fn, options]) => { target.removeEventListener(type, fn, options); });
    if (frame && typeof win.cancelAnimationFrame === "function") win.cancelAnimationFrame(frame);
    frame = 0;
    hide(null);
    pend(null);
    typing = null;
  };
}
