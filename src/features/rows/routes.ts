import { safeHref } from "../../core/document/text-policy.ts";
import { closestTarget, idOf } from "../common/dom.ts";
import { linkOpenedBy } from "../common/link-press.ts";
import { jumpBehavior, restartAnimation } from "../common/motion.ts";
import { closeRowMenus, fitOpenRowMenu, rowMenuKeydown } from "./row-menu.ts";
import { onFileConflictChoice } from "../common/dialog-focus.ts";

export interface RowRoutePorts {
  readonly mac: boolean;
  readonly scriptCell: (cell: Element) => boolean;
  readonly openLink: (href: string) => void;
  readonly dragging: () => string | null;
  readonly draggingIds?: () => readonly string[];
  readonly selectedIds?: () => readonly string[];
  readonly setDragging: (rowId: string | null, rowIds?: readonly string[]) => void;
  readonly clearMarkers: () => void;
  readonly markDrop: (row: Element, clientY: number) => void;
  readonly scroll: (clientX: number, clientY: number) => void;
  readonly stopScroll: () => void;
  readonly move: (rowId: string, targetId: string, after: boolean) => void;
  readonly moveMany?: (rowIds: readonly string[], targetId: string, after: boolean) => void;
  readonly add: (afterId: string | null) => void;
  readonly moveBy: (rowId: string, dir: -1 | 1) => void;
  readonly toggleMenu: (button: Element, focusFirst: boolean) => void;
  readonly archive: (id: string) => void;
  readonly copyLink?: (rowId: string) => void;
  readonly armDelete: (button: Element, rowId: string) => void;
  readonly cycleStatus: (rowId: string) => void;
  readonly expandHidden: (ids: string | null) => void;
  readonly reveal: (rowId: string) => void;
  readonly gone: () => void;
}

export interface RowRoutesMount {
  readonly window: Window;
  readonly rows: Element;
  readonly ports: RowRoutePorts;
}

export interface RowRoutes {
  readonly addClick: (e: MouseEvent) => boolean;
  readonly beatClick: (e: MouseEvent) => boolean;
  readonly menuClick: (e: MouseEvent) => boolean;
  readonly press: (e: MouseEvent) => void;
  readonly painted: () => void;
  readonly linkMouseDown: (e: MouseEvent) => boolean;
  readonly linkClick: (e: MouseEvent) => boolean;
  readonly dragOver: (e: DragEvent) => boolean;
  readonly drop: (e: DragEvent) => boolean;
  readonly dispose: () => void;
}

type Realm = Window & typeof globalThis;

export const BEAT_DRAG_MIME = "application/x-splitpage-beat";

export function mountRowRoutes(mount: RowRoutesMount): RowRoutes {
  const ports = mount.ports;
  const realm = mount.window as Realm;
  const doc = realm.document;
  const fit = () => { fitOpenRowMenu(mount.rows); };
  realm.visualViewport?.addEventListener("resize", fit);
  const stopConflictChoice = onFileConflictChoice(mount.rows, () => { closeRowMenus(); });
  let open = true;

  function rowIn(rowId: string): HTMLElement | null {
    const rows = mount.rows.querySelectorAll(".row");
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (row instanceof realm.HTMLElement && row.getAttribute("data-id") === rowId) return row;
    }
    return null;
  }

  function jumpTo(rowId: string): void {
    ports.reveal(rowId);
    const row = rowIn(rowId);
    if (!row) { ports.gone(); return; }
    row.scrollIntoView({ behavior: jumpBehavior(realm), block: "center" });
    restartAnimation(row, "just-merged");
  }

  function linkUnder(e: MouseEvent): Element | null {
    return linkOpenedBy(e, ports.mac, ports.scriptCell);
  }

  function onDragStart(e: Event): void {
    const row = closestTarget(realm, e, ".row");
    if (!row || !row.getAttribute("draggable")) return;
    const rowId = idOf(row);
    const chosen = ports.selectedIds?.() ?? [];
    const movingIds = chosen.length > 1 && chosen.includes(rowId) ? chosen : [rowId];
    ports.setDragging(rowId, movingIds);
    for (const id of movingIds) rowIn(id)?.classList.add("is-dragging");
    const data = (e as DragEvent).dataTransfer;
    if (data) {
      data.effectAllowed = "move";
      // why: plain text would be typed into a cell when the drag ends just before the release
      data.setData(BEAT_DRAG_MIME, rowId);
    }
  }

  function onDragEnd(): void {
    ports.setDragging(null);
    ports.clearMarkers();
  }

  function onMouseUp(): void {
    if (!ports.dragging()) ports.clearMarkers();
  }

  function onWindowDragOver(e: Event): void {
    if (!ports.dragging()) return;
    if (closestTarget(realm, e, "#rundown:not(.is-min)")) { ports.stopScroll(); return; }
    const d = e as DragEvent;
    ports.scroll(d.clientX, d.clientY);
  }

  function onBodyKey(e: Event): void {
    // why: a key with the focus on the page body never reaches the rows' own listener
    if (e.target === doc.body) rowMenuKeydown(e as KeyboardEvent);
  }

  mount.rows.addEventListener("dragstart", onDragStart);
  mount.rows.addEventListener("dragend", onDragEnd);
  doc.addEventListener("mouseup", onMouseUp);
  doc.addEventListener("keydown", onBodyKey, true);
  realm.addEventListener("dragover", onWindowDragOver);

  return {
    addClick(e: MouseEvent): boolean {
      if (!open) return false;
      if (!closestTarget(realm, e, '[data-action="add-row"]')) return false;
      ports.add(null);
      return true;
    },
    beatClick(e: MouseEvent): boolean {
      if (!open) return false;
      const status = closestTarget(realm, e, '[data-action="cycle-status"]');
      if (status) { ports.cycleStatus(idOf(status)); return true; }
      const strip = closestTarget(realm, e, '[data-action="expand-hidden-shot"]');
      if (strip) { ports.expandHidden(strip.getAttribute("data-ids")); return true; }
      const jump = closestTarget(realm, e, '[data-action="jump-row"]');
      if (jump) { jumpTo(jump.getAttribute("data-row") || ""); return true; }
      return false;
    },
    menuClick(e: MouseEvent): boolean {
      if (!open) return false;
      const menu = closestTarget(realm, e, '[data-action="row-menu"]');
      if (menu) { ports.toggleMenu(menu, e.detail === 0); return true; }
      const up = closestTarget(realm, e, '[data-action="move-up"]');
      if (up) { ports.moveBy(idOf(up), -1); return true; }
      const down = closestTarget(realm, e, '[data-action="move-down"]');
      if (down) { ports.moveBy(idOf(down), 1); return true; }
      const below = closestTarget(realm, e, '[data-action="insert-below"]');
      if (below) { ports.add(idOf(below)); return true; }
      const archive = closestTarget(realm, e, '[data-action="archive-row"]');
      if (archive) { ports.archive(idOf(archive)); return true; }
      const link = closestTarget(realm, e, '[data-action="copy-beat-link"]');
      if (link) { ports.copyLink?.(idOf(link)); return true; }
      const del = closestTarget(realm, e, '[data-action="delete-row"]');
      if (del) { ports.armDelete(del, idOf(del)); return true; }
      return false;
    },
    press(e: MouseEvent): void {
      if (!open) return;
      // why: a release over a frame or outside the window is never heard, so the next press ends what is left
      if (ports.dragging() || mount.rows.querySelector(".row[draggable]")) onDragEnd();
      closestTarget(realm, e, '[data-action="drag-grip"]')?.closest(".row")?.setAttribute("draggable", "true");
    },
    painted(): void {
      const moving = open ? ports.dragging() : null;
      // why: once the beat in hand has left the page, its dragend reaches nobody
      if (moving && !rowIn(moving)?.classList.contains("is-dragging")) onDragEnd();
    },
    linkMouseDown(e: MouseEvent): boolean {
      if (!open || !linkUnder(e)) return false;
      e.preventDefault();
      return true;
    },
    linkClick(e: MouseEvent): boolean {
      const link = open ? linkUnder(e) : null;
      if (!link) return false;
      e.preventDefault();
      const href = safeHref(link.getAttribute("href"));
      if (href) ports.openLink(href);
      return true;
    },
    dragOver(e: DragEvent): boolean {
      if (!open) return false;
      const moving = ports.dragging();
      if (!moving) return false;
      const movingIds = ports.draggingIds?.() ?? [moving];
      const row = closestTarget(realm, e, ".row");
      if (!row || movingIds.includes(idOf(row))) return true;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      ports.markDrop(row, e.clientY);
      return true;
    },
    drop(e: DragEvent): boolean {
      if (!open) return false;
      const moving = ports.dragging();
      if (!moving) return false;
      const movingIds = ports.draggingIds?.() ?? [moving];
      const row = closestTarget(realm, e, ".row");
      if (!row) return true;
      const targetId = idOf(row);
      if (movingIds.includes(targetId)) {
        e.preventDefault();
        ports.setDragging(null);
        ports.clearMarkers();
        return true;
      }
      e.preventDefault();
      const after = row.classList.contains("drop-after");
      ports.setDragging(null);
      ports.clearMarkers();
      if (movingIds.length > 1 && ports.moveMany) ports.moveMany(movingIds, targetId, after);
      else ports.move(moving, targetId, after);
      return true;
    },
    dispose(): void {
      if (!open) return;
      open = false;
      stopConflictChoice();
      realm.visualViewport?.removeEventListener("resize", fit);
      mount.rows.removeEventListener("dragstart", onDragStart);
      mount.rows.removeEventListener("dragend", onDragEnd);
      doc.removeEventListener("mouseup", onMouseUp);
      doc.removeEventListener("keydown", onBodyKey, true);
      realm.removeEventListener("dragover", onWindowDragOver);
      if (!ports.dragging()) return;
      ports.setDragging(null);
      ports.clearMarkers();
      ports.stopScroll();
    }
  };
}
