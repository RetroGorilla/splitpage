import type { DocumentView } from "../../application/session/document-session.ts";
import type { ChangeSet } from "../../application/session/change-set.ts";
import type { ProductionReaders } from "../../core/production/ports.ts";
import { hasSetLength, type LengthHolder } from "../../core/document/timing.ts";
import { sceneGroups } from "../../core/document/scenes.ts";
import { idMap } from "../../core/document/id-map.ts";
import { estimatedSeconds, formatDuration, formatTimecode, rowSeconds } from "../../core/production/timing.ts";
import { setTextIfChanged } from "../common/dom.ts";

type Row = DocumentView["rows"][number];

export function paintTimes(rowsEl: Element, doc: DocumentView, readers: ProductionReaders, sectionTotalsRoot: ParentNode): void {
  const byId = idMap<Element>();
  for (let c = rowsEl.firstElementChild; c; c = c.nextElementSibling) {
    if (c.classList.contains("row")) byId[c.getAttribute("data-id") as string] = c;
  }
  const seconds = doc.rows.map(row => rowSeconds(row, doc, readers));
  let t = 0;
  doc.rows.forEach(function (row, i) {
    const secs = seconds[i] as number;
    const el = byId[row.id];
    if (el) {
      setTextIfChanged(el.querySelector(".row-start"), formatTimecode(t));
      paintReadTime(el.querySelector<HTMLElement>(".row-read"), row, secs, doc, readers);
    }
    t += secs;
  });
  if (Array.isArray(doc.sections) && doc.sections.length) {
    const totals = new Map<string | null, string>();
    for (const group of sceneGroups(doc)) {
      let total = 0;
      for (let i = group.start; i < group.end; i++) total += seconds[i] as number;
      totals.set(group.scene.id, formatDuration(total));
    }
    sectionTotalsRoot.querySelectorAll("[data-section-total]").forEach(function (el) {
      const total = totals.get(el.getAttribute("data-section-total"));
      if (total !== undefined) setTextIfChanged(el, total);
    });
  }
}

export function cellsAffectTiming(cells: ChangeSet["cells"]): boolean {
  return cells.some(function (cell) { return cell.field === "lengthSeconds" || cell.field === "audioText"; });
}

export function createRowTimes(read: () => { readonly doc: DocumentView | null; readonly readers: ProductionReaders; readonly hidden: boolean }) {
  let stale = false;
  function paintNow(): void {
    const rowsEl = document.getElementById("rows");
    const { doc, readers } = read();
    if (!rowsEl || !doc) return;
    stale = false;
    paintTimes(rowsEl, doc, readers, document);
  }
  return {
    paintNow,
    paintIfVisible(): void {
      if (read().hidden) { stale = true; return; }
      paintNow();
    },
    isStale: () => stale,
    reset: () => { stale = false; }
  };
}

function paintReadTime(btn: HTMLElement | null, row: Row, secs: number, doc: DocumentView, readers: ProductionReaders): void {
  if (!btn) return;
  const set = hasSetLength(row as LengthHolder);
  const est = set ? estimatedSeconds(row, doc, readers) : secs;
  const over = set && Math.round(est) > Math.round(secs);
  setTextIfChanged(btn, set || secs >= 0.5 ? formatDuration(secs) : "");
  btn.classList.toggle("is-set", set);
  btn.classList.toggle("is-over", over);
  const title = set
    ? "Set by hand · estimate " + formatDuration(est) +
      (over ? " — the Audio now reads longer than this" : "") +
      ". Click to change; clear it to use the estimate"
    : "Estimated read time — click to set this beat’s length";
  if (btn.title !== title) btn.title = title;
}
