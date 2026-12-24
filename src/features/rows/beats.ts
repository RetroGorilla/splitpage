import { archivedBeats } from "../../core/document/archive.ts";
import { toPlainText } from "../../core/text/projections.ts";
import { rowIndexOf } from "../../core/document/rows.ts";
import { safeId } from "../../core/document/text-policy.ts";
import { addBeatCommand, archiveBeatCommand, deleteBeatCommand, isBlankBeat, swapBeatsCommand } from "../../application/commands/rows.ts";
import { splitBeatCommand, textCut } from "../../application/commands/split-join.ts";
import { jumpBehavior, whenFaded } from "../common/motion.ts";
import { armDeleteButton, disarmDeleteButton } from "./delete-button.ts";

import type { BeatPorts, Beats } from "./ports.ts";
import type { IdSource } from "../../core/document/ports.ts";
import type { Command, DocumentView } from "../../application/session/document-session.ts";

interface BeatDragScroll {
 dir: number;
 speed: number;
 x: number;
 y: number;
 raf: number | null;
}
type BeatDocument = Pick<DocumentView, "rows" | "comments">;
type BeatNullableIdArgs<T extends readonly unknown[]> = T extends [infer Id, ...infer Rest] ? [Id | null, ...Rest] : never;
type BeatSplitCommand = (...args: BeatNullableIdArgs<Parameters<typeof splitBeatCommand>>) => ReturnType<typeof splitBeatCommand>;
type BeatSwapCommand = (...args: BeatNullableIdArgs<Parameters<typeof swapBeatsCommand>>) => ReturnType<typeof swapBeatsCommand>;
interface BeatPortUse extends Omit<BeatPorts, "document"> {
 readonly document: {
  readonly read: BeatPorts["document"]["read"];
  readonly current: (...args: Parameters<BeatPorts["document"]["current"]>) => BeatDocument | null;
 };
}
let ports: BeatPorts | null = null;

function rowCellSelector(rowId: string | null, field: string | null) {
  return '#rows .row[data-id="' + safeId(rowId, "r", (ports as BeatPortUse).ids as IdSource) +
    '"] .cell-editable[data-field="' + (field === "visualText" ? "visualText" : "audioText") + '"]';
}

function runRowCommand(command: Command) {
  const outcome = (ports as BeatPortUse).edits.run(command);
  if (outcome.kind === "failed") throw outcome.error;
  return outcome.kind === "applied" || outcome.kind === "committed";
}

function addRow(afterId: string | null | undefined) {
  const createdId = (ports as BeatPortUse).ids.id("r");
  if (!runRowCommand(addBeatCommand(afterId || null, createdId, (ports as BeatPortUse).edits.stamps))) return null;
  return createdId;
}

function addRowAndFocus(afterId: string | null | undefined, field: string | null) {
  const createdId = addRow(afterId);
  if (!createdId) return;
  const cell = document.querySelector<HTMLElement>(rowCellSelector(createdId, field));
  if (!cell) return;
  cell.focus();
  const range = document.createRange();
  range.selectNodeContents(cell);
  range.collapse(true);
  const sel = window.getSelection() as Selection;
  sel.removeAllRanges();
  sel.addRange(range);
  cell.scrollIntoView({ behavior: jumpBehavior(window), block: "center" });
}

function addRowAtCaret(cellEl: Element) {
  addRowAndFocus(cellEl.getAttribute("data-id"), cellEl.getAttribute("data-field"));
}

function splitField(cellEl: Element) {
  const id = cellEl.getAttribute("data-id");
  const field = cellEl.getAttribute("data-field");
  if ((ports as BeatPortUse).document.read(function (doc) { return rowIndexOf(doc, id); }) === -1 || (field !== "visualText" && field !== "audioText")) return null;
  (ports as BeatPortUse).cells.sync(cellEl);
  const sel = (ports as BeatPortUse).selection.of(cellEl);
  if (!sel) return null;
  (ports as BeatPortUse).undo.breakCoalescing();
  const createdId = (ports as BeatPortUse).ids.id("r");
  const outcome = (ports as BeatPortUse).edits.run((splitBeatCommand as BeatSplitCommand)(id, field, textCut(sel.from, sel.to), createdId, (ports as BeatPortUse).edits.text));
  if (outcome.kind === "failed") throw outcome.error;
  return outcome.kind === "applied" || outcome.kind === "committed" ? { id: createdId, field: field } : null;
}

function splitCellField(cellEl: Element) {
  const res = splitField(cellEl);
  if (!res) return;
  focusField(res.id, res.field, 0);
}

function focusField(rowId: string | null, field: string | null, offset?: number) {
  const cell = document.querySelector<HTMLElement>(rowCellSelector(rowId, field));
  if (!cell) return;
  cell.focus();
  (ports as BeatPortUse).placeCaret(cell, offset || 0);
  cell.scrollIntoView({ behavior: jumpBehavior(window), block: "center" });
}

declare const SPLITPAGE_TEST_HOOKS: boolean | undefined;
let referenceDrop: { node: Element; mark: string } | null = null;

export function beatDropForReference() { return referenceDrop; }

function clearDropMarkers() {
  if (typeof SPLITPAGE_TEST_HOOKS === "undefined" || SPLITPAGE_TEST_HOOKS) referenceDrop = null;
  document.querySelectorAll("#rows .row").forEach(function (r) {
    r.classList.remove("drop-before", "drop-after", "is-dragging");
    r.removeAttribute("draggable");
  });
  document.querySelectorAll("#rows .section-drop-before").forEach(function (header) { header.classList.remove("section-drop-before"); });
  document.querySelectorAll("#rows .visual-cell.drag-over").forEach(function (c) {
    c.classList.remove("drag-over");
  });
  stopDragScroll();
}

function setDropMarkerForRow(row: Element, clientY: number) {
  const box = row.getBoundingClientRect();
  const after = (clientY - box.top) > box.height / 2;
  if (typeof SPLITPAGE_TEST_HOOKS === "undefined" || SPLITPAGE_TEST_HOOKS) {
    referenceDrop = { node: row, mark: after ? "drop-after" : "drop-before" };
  }
  document.querySelectorAll("#rows .row").forEach(function (r) {
    if (r !== row) r.classList.remove("drop-before", "drop-after");
  });
  row.classList.toggle("drop-before", !after);
  row.classList.toggle("drop-after", after);
}

const DRAG_SCROLL_ZONE = 120;
const DRAG_SCROLL_MIN_SPEED = 6;
const DRAG_SCROLL_MAX_SPEED = 28;
let dragScroll: BeatDragScroll | null = null;

function dragScrollSpeedFor(depthIntoZone: number) {
  const t = Math.max(0, Math.min(1, depthIntoZone / DRAG_SCROLL_ZONE));
  return DRAG_SCROLL_MIN_SPEED + t * (DRAG_SCROLL_MAX_SPEED - DRAG_SCROLL_MIN_SPEED);
}

function updateDropMarkersAtPoint(clientX: number, clientY: number) {
  const drag = (ports as BeatPortUse).rowDrag;
  const moving = drag.dragging();
  if (!moving) return;
  const movingIds = drag.draggingIds?.() ?? [moving];
  const el = document.elementFromPoint(clientX, clientY);
  const row = el && el.closest && el.closest(".row");
  const targetId = row?.getAttribute("data-id") ?? "";
  if (!row || movingIds.includes(targetId)) return;
  setDropMarkerForRow(row, clientY);
}

function dragScrollStep() {
  if (!dragScroll) return;
  window.scrollBy(0, dragScroll.dir * dragScroll.speed);
  updateDropMarkersAtPoint(dragScroll.x, dragScroll.y);
  dragScroll.raf = requestAnimationFrame(dragScrollStep);
}

function stopDragScroll() {
  if (!dragScroll) return;
  cancelAnimationFrame(dragScroll.raf as number);
  dragScroll = null;
}

function updateDragScroll(clientX: number, clientY: number) {
  const vh = window.innerHeight;
  let dir = 0, speed = 0;
  if (clientY < DRAG_SCROLL_ZONE) {
    dir = -1;
    speed = dragScrollSpeedFor(DRAG_SCROLL_ZONE - clientY);
  } else if (clientY > vh - DRAG_SCROLL_ZONE) {
    dir = 1;
    speed = dragScrollSpeedFor(clientY - (vh - DRAG_SCROLL_ZONE));
  }
  if (dir === 0) { stopDragScroll(); return; }
  if (!dragScroll) {
    dragScroll = { dir: dir, speed: speed, x: clientX, y: clientY, raf: null };
    dragScroll.raf = requestAnimationFrame(dragScrollStep);
  } else {
    dragScroll.dir = dir;
    dragScroll.speed = speed;
    dragScroll.x = clientX;
    dragScroll.y = clientY;
  }
}

function deleteRow(id: string) {
  runRowCommand(deleteBeatCommand(id));
}

function swapAdjacent(id: string | null, dir: number) {
  return runRowCommand((swapBeatsCommand as BeatSwapCommand)(id, dir < 0 ? -1 : 1));
}

function moveRow(id: string, dir: number) {
  swapAdjacent(id, dir);
}

function rowElement(id: string) {
  return document.querySelector<HTMLElement>('#rows .row[data-id="' + safeId(id, "r", (ports as BeatPortUse).ids as IdSource) + '"]');
}

function armDelete(btn: Element, id: string) {
  if (!(ports as BeatPortUse).settleBeforeDelete()) return;
  const idx = (ports as BeatPortUse).document.read(function (doc) { return rowIndexOf(doc, id); });
  const rowEl = rowElement(id);
  if (rowEl) rowEl.querySelectorAll(".cell-editable").forEach(function (cellEl) { (ports as BeatPortUse).cells.sync(cellEl); });
  const doc = (ports as BeatPortUse).document.current() as BeatDocument;
  if (idx !== -1 && isBlankBeat(doc, doc.rows[idx], (ports as BeatPortUse).text)) {
    (ports as BeatPortUse).deletes.disarm("row");
    deleteRow(id);
    return;
  }
  if ((ports as BeatPortUse).deletes.armedId("row") === id) {
    (ports as BeatPortUse).deletes.disarm("row");
    deleteRow(id);
    return;
  }
  document.querySelectorAll(".gutter-btn.danger.armed").forEach(disarmDeleteButton);
  (ports as BeatPortUse).deletes.arm("row", id, function () {
    disarmDeleteButton(btn);
    document.querySelectorAll(".gutter-btn.danger.armed").forEach(disarmDeleteButton);
  }, function () { armDeleteButton(btn); });
}

export function startBeatRows(next: BeatPorts): Beats {
  ports = next;
  let dialog: HTMLDialogElement | null = null;
  function showArchive() {
    const doc = next.document.current();
    if (!doc || dialog?.open) return;
    dialog?.remove();
    const box = document.createElement("dialog");
    dialog = box;
    box.className = "beat-archive";
    box.setAttribute("aria-label", "Archived beats");
    const title = document.createElement("h2"), close = document.createElement("button");
    title.textContent = "Archived beats";
    close.type = "button";
    close.className = "btn";
    close.textContent = "Close";
    close.addEventListener("click", () => box.close());
    box.addEventListener("close", () => {
      box.inert = true;
      whenFaded(box, () => { box.remove(); if (dialog === box) dialog = null; });
    });
    box.append(title);
    const entries = archivedBeats(doc);
    const access = next.capability.edit();
    const reasonId = "beat-archive-edit-reason";
    if (!entries.length) box.append("No archived beats in this script.");
    if (entries.length && !access.allowed) {
      const reason = document.createElement("p");
      reason.id = reasonId;
      reason.className = "modal-hint";
      reason.textContent = access.reason;
      box.append(reason);
    }
    for (const row of entries) {
      const item = document.createElement("p"), text = document.createElement("span"), restore = document.createElement("button");
      const label = [row.audioText, row.visualText].map(html => toPlainText(next.text.cellOf(html || "")).trim()).filter(Boolean).join(" / ");
      text.textContent = label || String(row.imageName || (row.imageRef ? "Picture" : "Untitled beat"));
      restore.type = "button";
      restore.className = "btn btn-outline";
      restore.textContent = "Restore";
      restore.disabled = !access.allowed;
      if (!access.allowed) restore.setAttribute("aria-describedby", reasonId);
      restore.addEventListener("click", () => {
        if (next.document.current()?.docId !== doc.docId) { box.close(); return; }
        const currentAccess = next.capability.edit();
        if (!currentAccess.allowed) {
          restore.disabled = true;
          next.notices.show(currentAccess.reason, "warn");
          return;
        }
        if (runRowCommand(archiveBeatCommand(row.id, true))) box.close();
        else next.notices.show("Could not restore this beat. Reopen Archived beats to refresh the list.", "warn");
      });
      item.append(text, restore);
      box.append(item);
    }
    box.append(close);
    document.body.append(box);
    box.showModal();
  }
  return {
    showArchive,
    archive(id) {
      rowElement(id)?.querySelectorAll(".cell-editable").forEach(cell => next.cells.sync(cell));
      if (runRowCommand(archiveBeatCommand(id))) next.notices.show("Beat archived. Restore it from File > Archived beats.", "ok");
    },
    addRow: addRow,
    addRowAndFocus: addRowAndFocus,
    addRowAtCaret: addRowAtCaret,
    splitField: splitField,
    splitCellField: splitCellField,
    focusField: focusField,
    swapAdjacent: swapAdjacent,
    moveRow: moveRow,
    armDelete: armDelete,
    clearDropMarkers: clearDropMarkers,
    setDropMarkerForRow: setDropMarkerForRow,
    updateDragScroll: updateDragScroll,
    stopDragScroll: stopDragScroll,
    dispose: function () {
      dialog?.remove();
      stopDragScroll();
      if (ports === next) ports = null;
    }
  };
}
