import {
  clampTableColumnWidth,
  normalizeTableColumnLayout,
  type TableColumnDef,
  type TableColumnLayout
} from "../../application/preferences/table-column-layout.ts";
import { createViewLifetime } from "./view-lifetime.ts";

const RESIZE_DRAG_THRESHOLD_PX = 3;

export interface TableColumnControllerOptions {
  readonly table: HTMLTableElement;
  readonly tableId: string;
  readonly defs: readonly TableColumnDef[];
  readonly layout: TableColumnLayout;
  readonly onCommit: (layout: TableColumnLayout) => void;
  readonly window?: Window;
}

export interface TableColumnController {
  readonly layout: () => TableColumnLayout;
  readonly applyLayout: (layout: TableColumnLayout) => void;
  readonly dispose: () => void;
}

interface ActiveResize {
  readonly colId: string;
  readonly def: TableColumnDef;
  readonly startX: number;
  readonly startWidth: number;
  readonly scaleX: number;
  readonly widths: Record<string, number>;
  readonly pointerId: number;
  readonly resizer: HTMLElement;
  moved: boolean;
}

function closestElement(target: EventTarget | null, selector: string): HTMLElement | null {
  if (!target || typeof (target as Element).closest !== "function") return null;
  return (target as Element).closest(selector) as HTMLElement | null;
}

function headerCells(table: HTMLTableElement, tableId: string): HTMLTableCellElement[] {
  const cells = table.querySelectorAll<HTMLTableCellElement>("th[data-col-tbl][data-col-id]");
  const out: HTMLTableCellElement[] = [];
  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i];
    if (cell && cell.dataset["colTbl"] === tableId) out.push(cell);
  }
  return out;
}

function findHeader(target: EventTarget | null, table: HTMLTableElement, tableId: string): HTMLTableCellElement | null {
  const th = closestElement(target, "th[data-col-tbl][data-col-id]") as HTMLTableCellElement | null;
  if (!th || !table.contains(th) || th.dataset["colTbl"] !== tableId) return null;
  return th;
}

function horizontalScale(el: HTMLElement): number {
  const layoutW = el.offsetWidth;
  const rectW = el.getBoundingClientRect().width;
  if (layoutW > 0 && rectW > 0) return rectW / layoutW;
  return 1;
}

export function applyTableColumnWidths(
  table: HTMLTableElement,
  layout: TableColumnLayout,
  defs: readonly TableColumnDef[]
): void {
  const doc = table.ownerDocument;
  const defMap = new Map<string, TableColumnDef>();
  for (const def of defs) defMap.set(def.id, def);

  let colgroup = table.querySelector<HTMLTableColElement>(":scope > colgroup");
  if (!colgroup) {
    colgroup = doc.createElement("colgroup");
    table.insertBefore(colgroup, table.firstChild);
  }

  const existing = colgroup.querySelectorAll<HTMLTableColElement>("col");
  let total = 0;
  for (let i = 0; i < layout.order.length; i++) {
    const id = layout.order[i];
    if (!id) continue;
    const def = defMap.get(id);
    if (!def) continue;
    const width = clampTableColumnWidth(layout.widths[id], def);
    total += width;
    let col = existing[i];
    if (!col) {
      col = doc.createElement("col");
      colgroup.appendChild(col);
    }
    col.dataset["colId"] = id;
    col.style.width = `${width}px`;
  }
  for (let i = existing.length - 1; i >= layout.order.length; i--) {
    existing[i]?.remove();
  }
  table.style.width = `${total}px`;
}

export function bindTableColumns(options: TableColumnControllerOptions): TableColumnController {
  const { table, tableId, defs, onCommit } = options;
  const win = options.window ?? table.ownerDocument.defaultView ?? globalThis.window;
  const lifetime = createViewLifetime(win);
  const defMap = new Map<string, TableColumnDef>();
  for (const def of defs) defMap.set(def.id, def);

  let current = normalizeTableColumnLayout(options.layout, defs);
  let activeResize: ActiveResize | null = null;
  let dragColId: string | null = null;

  function syncHeaders(): void {
    const doc = table.ownerDocument;
    for (const th of headerCells(table, tableId)) {
      th.draggable = true;
      if (!th.querySelector(".col-resizer")) {
        const resizer = doc.createElement("span");
        resizer.className = "col-resizer";
        resizer.setAttribute("role", "separator");
        resizer.setAttribute("aria-orientation", "vertical");
        th.appendChild(resizer);
      }
    }
  }

  function clearDropIndicators(): void {
    for (const th of headerCells(table, tableId)) {
      th.classList.remove("drop-before", "drop-after", "col-dragging");
    }
  }

  function clearResizeState(): void {
    if (!activeResize) return;
    const { resizer, pointerId } = activeResize;
    activeResize = null;
    table.classList.remove("col-resizing");
    try { resizer.releasePointerCapture?.(pointerId); } catch { }
  }

  function snapshotWidths(scaleX: number): Record<string, number> {
    const widths: Record<string, number> = { ...current.widths };
    const cellById = new Map<string, HTMLTableCellElement>();
    for (const th of headerCells(table, tableId)) {
      const id = th.dataset["colId"];
      if (id) cellById.set(id, th);
    }
    for (const id of current.order) {
      const def = defMap.get(id);
      if (!def) continue;
      const th = cellById.get(id);
      let rendered = 0;
      if (th) {
        if (th.offsetWidth > 0) {
          rendered = th.offsetWidth;
        } else {
          const rectW = th.getBoundingClientRect().width;
          if (rectW > 0) rendered = rectW / scaleX;
        }
      }
      widths[id] = rendered > 0
        ? clampTableColumnWidth(rendered, def)
        : clampTableColumnWidth(current.widths[id], def);
    }
    return widths;
  }

  function finishResize(commit: boolean): void {
    if (!activeResize) return;
    const { widths, moved } = activeResize;
    const finalWidths = { ...widths };
    clearResizeState();
    if (commit && moved) {
      current = normalizeTableColumnLayout({ order: current.order, widths: finalWidths }, defs);
      applyTableColumnWidths(table, current, defs);
      onCommit(current);
    } else if (moved) {
      applyTableColumnWidths(table, current, defs);
    }
  }

  syncHeaders();
  applyTableColumnWidths(table, current, defs);

  lifetime.listen(table, "pointerdown", (event) => {
    if (activeResize || event.button !== 0) return;
    const resizer = closestElement(event.target, ".col-resizer");
    if (!resizer) return;
    const th = findHeader(resizer, table, tableId);
    const colId = th?.dataset["colId"];
    if (!th || !colId) return;
    const def = defMap.get(colId);
    if (!def) return;

    event.preventDefault();
    event.stopPropagation();

    const scaleX = horizontalScale(th);
    const widths = snapshotWidths(scaleX);
    const startWidth = widths[colId] ?? clampTableColumnWidth(def.defaultWidth, def);
    activeResize = {
      colId,
      def,
      startX: event.clientX,
      startWidth,
      scaleX,
      widths,
      pointerId: event.pointerId,
      resizer,
      moved: false
    };
    table.classList.add("col-resizing");
    try { resizer.setPointerCapture?.(event.pointerId); } catch { }
  });

  lifetime.listen(win, "pointermove", (event) => {
    if (!activeResize || event.pointerId !== activeResize.pointerId) return;
    if (!activeResize.moved && Math.abs(event.clientX - activeResize.startX) < RESIZE_DRAG_THRESHOLD_PX) return;
    const dx = (event.clientX - activeResize.startX) / activeResize.scaleX;
    activeResize.moved = true;
    const nextWidth = clampTableColumnWidth(activeResize.startWidth + dx, activeResize.def);
    activeResize.widths[activeResize.colId] = nextWidth;
    applyTableColumnWidths(table, { order: current.order, widths: activeResize.widths }, defs);
  });

  lifetime.listen(win, "pointerup", (event) => {
    if (!activeResize || event.pointerId !== activeResize.pointerId) return;
    finishResize(true);
  });

  lifetime.listen(win, "pointercancel", (event) => {
    if (!activeResize || event.pointerId !== activeResize.pointerId) return;
    finishResize(false);
  });

  lifetime.listen(table.ownerDocument, "lostpointercapture", (event) => {
    if (!activeResize || event.pointerId !== activeResize.pointerId) return;
    finishResize(false);
  });

  lifetime.listen(table, "dblclick", (event) => {
    const resizer = closestElement(event.target, ".col-resizer");
    if (!resizer) return;
    const th = findHeader(resizer, table, tableId);
    const colId = th?.dataset["colId"];
    if (!colId) return;
    const def = defMap.get(colId);
    if (!def) return;

    event.preventDefault();
    event.stopPropagation();
    current = normalizeTableColumnLayout(
      { order: current.order, widths: { ...current.widths, [colId]: def.defaultWidth } },
      defs
    );
    applyTableColumnWidths(table, current, defs);
    onCommit(current);
  });

  lifetime.listen(table, "dragstart", (event) => {
    if (activeResize || closestElement(event.target, ".col-resizer")) {
      event.preventDefault();
      return;
    }
    const th = findHeader(event.target, table, tableId);
    const colId = th?.dataset["colId"];
    if (!th || !colId || !defMap.has(colId)) return;

    dragColId = colId;
    th.classList.add("col-dragging");
    const dt = (event as unknown as DragEvent).dataTransfer;
    if (dt) {
      dt.effectAllowed = "move";
      try { dt.setData("text/plain", colId); } catch { }
    }
  });

  lifetime.listen(table, "dragover", (event) => {
    if (!dragColId) return;
    const th = findHeader(event.target, table, tableId);
    for (const cell of headerCells(table, tableId)) {
      cell.classList.remove("drop-before", "drop-after");
    }
    const targetId = th?.dataset["colId"];
    if (!th || !targetId || targetId === dragColId) return;
    event.preventDefault();
    const dt = (event as unknown as DragEvent).dataTransfer;
    if (dt) dt.dropEffect = "move";

    const rect = th.getBoundingClientRect();
    const place: "before" | "after" = event.clientX < rect.left + rect.width / 2 ? "before" : "after";
    th.classList.add(place === "before" ? "drop-before" : "drop-after");
  });

  lifetime.listen(table, "dragleave", (event) => {
    if (!dragColId) return;
    const th = findHeader(event.target, table, tableId);
    if (th) {
      th.classList.remove("drop-before", "drop-after");
    }
  });

  lifetime.listen(table, "drop", (event) => {
    if (!dragColId) return;
    event.preventDefault();
    const sourceId = dragColId;
    const th = findHeader(event.target, table, tableId);
    const targetId = th?.dataset["colId"] ?? null;

    dragColId = null;
    clearDropIndicators();

    if (!th || !targetId || targetId === sourceId) return;
    const rect = th.getBoundingClientRect();
    const place: "before" | "after" = event.clientX < rect.left + rect.width / 2 ? "before" : "after";

    const nextOrder = current.order.filter((id) => id !== sourceId);
    const targetIndex = nextOrder.indexOf(targetId);
    if (targetIndex === -1) return;
    nextOrder.splice(place === "before" ? targetIndex : targetIndex + 1, 0, sourceId);

    current = normalizeTableColumnLayout({ order: nextOrder, widths: current.widths }, defs);
    onCommit(current);
  });

  lifetime.listen(table, "dragend", () => {
    dragColId = null;
    clearDropIndicators();
  });

  return Object.freeze({
    layout: () => current,
    applyLayout(next: TableColumnLayout): void {
      current = normalizeTableColumnLayout(next, defs);
      syncHeaders();
      applyTableColumnWidths(table, current, defs);
    },
    dispose(): void {
      finishResize(false);
      dragColId = null;
      clearDropIndicators();
      lifetime.dispose();
    }
  });
}
