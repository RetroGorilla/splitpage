import { addShotPropCommand } from "../../application/commands/broll-records.ts";
import { NOTHING_RAN, RECORD_CHANGED, RECORD_REFUSED, recordCommandRun } from "../../application/commands/shared-records.ts";
import { cellRuns, cellTextCommand } from "../../application/commands/cell-text.ts";
import { rewriteCellsCommand } from "../../application/commands/document-edit.ts";
import type { CellRewrite } from "../../application/commands/document-edit.ts";
import { brollSeedOf } from "../../application/production/broll-records.ts";
import type { DocumentView } from "../../application/session/document-session.ts";
import { BROLL_CLOSERS, BROLL_MARKER_RE, BROLL_NAME_MAX, BROLL_STATUS_IDS, brollMarkerOffset } from "../../core/document/broll.ts";
import type { BrollStatusId } from "../../core/document/broll.ts";
import { rowIndexOf } from "../../core/document/rows.ts";
import { normalizeTagName } from "../../core/document/tags.ts";
import { brollEntries as readBrollEntries, brollFullName, brollLineKey, brollMarkerLines, brollNameJoins, brollRenameRanges, brollSortedForList, inlineBrollNames } from "../../core/production/broll.ts";
import type { BrollEntry } from "../../core/production/broll.ts";
import { deleteRange, insertBrollKey, insertText, replaceWithBrollKey } from "../../core/text/edits.ts";
import { toHtml } from "../../core/text/html.ts";
import { projection } from "../../core/text/runs.ts";
import { isInsideTagOrLink } from "../common/dom.ts";
import type { BrollRecordsMount, BrollRecordsPorts } from "./ports.ts";

interface BrollStatusLook {
  readonly id: BrollStatusId;
  readonly label: string;
  readonly color: string;
}

const BROLL_STATUS_LOOKS: Record<BrollStatusId, { readonly label: string; readonly color: string }> = {
  unshot: { label: "To film", color: "var(--text-dim)" },
  shot: { label: "Filmed", color: "var(--ok)" }
};

export const BROLL_STATUSES: readonly BrollStatusLook[] = BROLL_STATUS_IDS.map(function (id) {
  const look = BROLL_STATUS_LOOKS[id];
  return { id: id, label: look.label, color: look.color };
});

export function brollStatus(id: unknown): BrollStatusLook | null {
  for (let i = 0; i < BROLL_STATUSES.length; i++) {
    if (BROLL_STATUSES[i]?.id === id) return BROLL_STATUSES[i] ?? null;
  }
  return null;
}

export function createBrollRecords(ports: BrollRecordsPorts): BrollRecordsMount {
  ports.anchoring.reset();
  type PendingShot = NonNullable<ReturnType<BrollRecordsMount["pendingShot"]>> & { readonly source: string | undefined };
  type RowLine = { readonly source: string | undefined; readonly name: string };
  let pending = new Map<string, PendingShot>(), byId = new Map<string, PendingShot>();
  const clearPending = () => { pending.clear(); byId.clear(); };
  const stopPending = ports.document.onReplaced(clearPending);

  function brollRow(rowId: string | null) {
    const i = rowId ? ports.document.read(function (doc) { return rowIndexOf(doc, rowId); }) : -1;
    const doc = ports.document.current();
    return i === -1 || !doc ? null : doc.rows[i] ?? null;
  }

  function rowLines(rowId: string): RowLine[] {
    const html = brollRow(rowId)?.visualText, sources = ports.shared.native?.()?.brollLineSources(rowId, html) ?? [];
    return ports.text.productionReaders.brollInField(html).map(({ name }, ordinal) => ({ name, source: sources[ordinal] }));
  }

  function keptShot(rowId: string, ordinal: number, name: string, lines: readonly RowLine[]): PendingShot | undefined {
    const source = lines[ordinal]?.source, shots = [...pending.values()];
    const nameNow = (of: string | undefined) => lines.find(line => line.source === of)?.name;
    const followed = source && shots.find(shot => shot.source === source);
    if (followed) {
      if (followed.name === name) return followed;
      // why: when a name went to or came from another line, the label alone cannot say which shot was meant
      const left = lines.some(line => line.source && line.source !== source && line.name === followed.name
        && shots.find(shot => shot.source === line.source)?.name !== line.name);
      const came = shots.some(shot => shot !== followed && shot.rowId === followed.rowId && shot.name === name && nameNow(shot.source) !== name);
      return left || came ? undefined : followed;
    }
    const here = pending.get(brollLineKey(rowId, ordinal));
    if (here?.name !== name) return undefined;
    if (!source || !here.source) return here;
    const twin = shots.some(shot => shot !== here && shot.rowId === rowId && shot.name === name);
    return twin || nameNow(here.source) !== undefined ? undefined : here;
  }

  function brollEntries(): BrollEntry[] {
    const doc = ports.document.current();
    if (!doc) return [];
    const native = ports.shared.native?.();
    const current = new Map<string, PendingShot>(), currentIds = new Map<string, PendingShot>(), rows = new Map<string, RowLine[]>();
    const entries = readBrollEntries(doc, ports.text.productionReaders, ports.ids, ports.text.htmlToPlainText, ports.document.numbering(),
      native?.showBrollLine, native ? (rowId, ordinal, name) => {
        const lines = rows.get(rowId) ?? rowLines(rowId);
        rows.set(rowId, lines);
        const have = keptShot(rowId, ordinal, name, lines);
        const id = have && !currentIds.has(have.id) ? have.id : ports.ids.id("bs");
        const line = { id, rowId, ordinal, name, source: lines[ordinal]?.source ?? have?.source };
        current.set(brollLineKey(rowId, ordinal), line);
        currentIds.set(line.id, line);
        return line.id;
      } : undefined);
    pending = current;
    byId = currentIds;
    return entries;
  }

  function brollUnshotCount(): number {
    if (!ports.document.current()?.brollShots) return 0;
    return brollEntries().filter(function (e) { return e.status !== "shot"; }).length;
  }

  function scheduleBrollRefresh(): void {
    ports.refresh("broll");
  }

  function brollRenamed(doc: DocumentView, entry: BrollEntry, newName: string): CellRewrite[] {
    const row = doc.rows[rowIndexOf(doc, entry.rowId)];
    if (!row) return [];
    const original = ports.scriptCellOf(row.visualText);
    const target = brollMarkerLines(original)[entry.ordinal];
    if (!target || target.marker.id && target.marker.id !== entry.id) return [];
    let cell = original;
    for (const { from, to } of brollRenameRanges(target).reverse()) cell = deleteRange(cell, from, to);
    const key = target.marker.key, at = key?.pos ?? target.line.start;
    if (!key) cell = insertBrollKey(cell, at, entry.id, "B-roll:", {});
    cell = insertText(cell, at + 1, " " + newName, {});
    return [{ rowId: row.id, field: "visualText", html: toHtml(cell) }];
  }

  return {
    brollEntries,
    pendingShot: id => byId.get(id),
    scheduleBrollRefresh,
    addBrollProp: function (shotId, rawName) {
      return ports.shared.native?.()?.addShotProp(shotId, rawName)
        ?? recordCommandRun(ports.edits, addShotPropCommand(shotId, rawName));
    },
    brollShotsByProp: function () {
      const out: Record<string, string[]> = Object.create(null);
      if (!ports.document.current()?.brollShots) return out;
      brollSortedForList(brollEntries()).forEach(function (e) {
        e.props.forEach(function (p) {
          const k = "prop " + normalizeTagName(p.name);
          if (!out[k]) out[k] = [];
          out[k].push((e.shotNumber ? e.shotNumber + " " : "") + (e.name || "Untitled shot"));
        });
      });
      return out;
    },
    maybeCaptureBroll: function (e, cellEl) {
      if (e.inputType !== "insertText" || !e.data) return;
      if (cellEl.getAttribute("data-field") !== "visualText") return;
      if (BROLL_CLOSERS.indexOf(e.data.charAt(e.data.length - 1)) === -1) return;
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount || !sel.isCollapsed) return;
      const range = sel.getRangeAt(0);
      const node = range.startContainer;
      const offset = range.startOffset;
      if (node.nodeType !== 3 || !cellEl.contains(node)) return;
      if (isInsideTagOrLink(node.parentNode as Element | null)) return;
      const head = (node as Text).data.slice(0, offset);
      const start = brollMarkerOffset(head);
      if (start < 0) return;
      const m = BROLL_MARKER_RE.exec(head.slice(start));
      if (!m || start + m[0].length !== head.length) return;

      const id = ports.ids.id("bs"), keyText = (m[1] ?? "") + (m[2] ?? "");
      ports.cells.edit(cellEl, function (cell) {
        const to = ports.position(cellEl, node, offset);
        if (to === null) return null;
        const shot = brollMarkerLines(cell).find(({ line }) => line.start < to && line.end >= to);
        if (!shot || shot.marker.key) return null;
        const from = shot.line.start;
        if (projection(cell).slice(from, to).trimStart() !== m[0].trimStart()) return null;
        const r = replaceWithBrollKey(cell, from, to, id, keyText);
        const row = brollRow(cellEl.getAttribute("data-id"));
        return { cell: r.cell, sel: { from: r.end, to: r.end }, records: { shots: [{ id: id, ...brollSeedOf(row, ports.text) }] } };
      });
      scheduleBrollRefresh();
    },
    anchorBrollInLeftCell: function (cellEl) {
      if (!ports.document.current() || cellEl.getAttribute("data-field") !== "visualText") return 0;
      const row = brollRow(cellEl.getAttribute("data-id"));
      if (!row) return 0;
      const cell = ports.scriptCellOf(row.visualText);
      const joins = brollNameJoins(cell, () => true);
      const copy = { id: row.id, visualText: joins.size ? toHtml(inlineBrollNames(cell, joins)) : row.visualText };
      const n = ports.anchors.inRows([copy]);
      if (!n && !joins.size) return 0;
      const took = ports.paint.whileShown(function () {
        const outcome = ports.edits.run(cellTextCommand(row.id, "visualText", cellRuns(ports.scriptCellOf(copy.visualText)), ports.edits.text));
        if (outcome.kind === "failed") throw outcome.error;
        if (outcome.kind !== "applied" && outcome.kind !== "committed") return false;
        cellEl.innerHTML = row.visualText ?? "";
        ports.caretSpot(cellEl);
        return true;
      });
      if (!took) return 0;
      scheduleBrollRefresh();
      return n + joins.size;
    },
    renameBrollInScript: function (entry, newName, quiet = false) {
      if (entry.name) {
        const row = brollRow(entry.rowId);
        const line = row && brollMarkerLines(ports.scriptCellOf(row.visualText))[entry.ordinal];
        if (line && Array.from(brollFullName(line)).length > BROLL_NAME_MAX) {
          if (!quiet) ports.notices.show("The shot name is longer than the panel can show. Edit it in the script.", "warn");
          return RECORD_REFUSED;
        }
      }
      const native = ports.shared.native?.();
      if (native) return native.renameScriptShot(entry, newName);
      const planned = ports.document.read(function (doc) { return doc ? brollRenamed(doc, entry, newName) : []; });
      if (!planned.length) return NOTHING_RAN;
      ports.edits.edit(rewriteCellsCommand("rename-broll-shot", function (doc) { return brollRenamed(doc, entry, newName); }, ports.edits.stamps, { needs: "edit", stamped: false }));
      return RECORD_CHANGED;
    },
    updateBrollBadge: function () {
      const badge = document.getElementById("broll-badge");
      if (!badge || !ports.document.current()) return;
      const n = brollUnshotCount();
      if (n > 0) { badge.hidden = false; badge.textContent = n > 99 ? "99+" : String(n); }
      else badge.hidden = true;
    },
    dispose: stopPending
  };
}
