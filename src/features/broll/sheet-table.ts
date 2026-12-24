import type { TableColumnDef } from "../../application/preferences/table-column-layout.ts";
import { BROLL_TEXT_MAX } from "../../core/document/broll.ts";
import { escapeHtml } from "../../core/document/text-policy.ts";
import type { BrollEntry } from "../../core/production/broll.ts";
import type { brollGroups } from "../../core/production/broll-view.ts";
import { shotNumberLabel } from "./sheet-inspector.ts";

interface SheetTable {
  readonly tableId: string;
  readonly columns: readonly TableColumnDef[];
  readonly order: readonly string[];
  readonly groups: ReturnType<typeof brollGroups>;
  readonly selectMode: boolean;
  readonly inspectedId: string | null;
  readonly selection: ReadonlySet<string>;
  readonly ownerName: (entry: BrollEntry) => string;
  readonly cuts: (entry: BrollEntry, groupKey: string) => string;
}

function cellHtml(col: string, e: BrollEntry, owner: string, cuts: () => string): string {
  if (col === "shot") {
    return '<td class="broll-sheet-c-shot"><span class="broll-sheet-num">' + escapeHtml(shotNumberLabel(e)) + '</span>' +
      (e.reshoot ? '<span class="broll-sheet-flag">Reshoot</span>' : '') + '</td>';
  }
  if (col === "desc") {
    return '<td class="td-wrap broll-sheet-c-desc"><span class="broll-sheet-name">' + escapeHtml(e.name || "Untitled shot") + '</span>' +
      (e.desc ? '<span class="broll-sheet-desc">' + escapeHtml(e.desc) + '</span>' : '') + '</td>';
  }
  if (col === "location") return '<td class="broll-sheet-c-location">' + escapeHtml(e.location) + '</td>';
  if (col === "props") return '<td class="td-wrap broll-sheet-c-props">' + escapeHtml(e.props.map(p => p.name).join(", ")) + '</td>';
  if (col === "owner") return '<td class="broll-sheet-c-owner">' + escapeHtml(owner) + '</td>';
  if (col === "cuts") return '<td class="td-wrap broll-sheet-c-cuts">' + cuts() + '</td>';
  return '<td class="td-note broll-sheet-c-notes"><textarea class="broll-sheet-notes-input" rows="1" data-id="' + escapeHtml(e.id) +
    '" data-note-cell="' + escapeHtml("shot:" + e.id) + '" maxlength="' + BROLL_TEXT_MAX + '" placeholder="Add note…" aria-label="' +
    escapeHtml("Notes for " + (e.name || "Untitled shot")) + '">\n' + escapeHtml(e.notes) + '</textarea></td>';
}

function leadHtml(e: BrollEntry, t: SheetTable): string {
  const name = e.name || "Untitled shot";
  return '<span class="broll-sheet-lead">' +
    (t.selectMode ? '<input type="checkbox" class="broll-sheet-select" data-id="' + escapeHtml(e.id) + '" aria-label="' +
      escapeHtml("Select " + name) + '"' + (t.selection.has(e.id) ? ' checked' : '') + '>' : '') +
    '<input type="checkbox" class="broll-sheet-filmed" data-id="' + escapeHtml(e.id) + '" aria-label="' +
      escapeHtml("Filmed: " + name) + '"' + (e.status === "shot" ? ' checked' : '') + '>' +
    '</span>';
}

function rowHtml(e: BrollEntry, t: SheetTable, groupKey: string): string {
  const classes = ["srow"];
  if (e.reshoot) classes.push("is-reshoot");
  if (e.status === "shot") classes.push("is-filmed");
  if (t.inspectedId === e.id) classes.push("active");
  if (t.selectMode && t.selection.has(e.id)) classes.push("is-selected");
  const cells = t.order.map((col, i) => {
    const html = cellHtml(col, e, t.ownerName(e), () => t.cuts(e, groupKey));
    return i === 0 ? html.replace(/^<td[^>]*>/, open => open + leadHtml(e, t)) : html;
  });
  return '<tr class="' + classes.join(" ") + '" data-id="' + escapeHtml(e.id) + '" data-group="' + escapeHtml(groupKey) + '">' + cells.join("") + '</tr>';
}

export function sheetTableHtml(t: SheetTable): string {
  const labels = new Map(t.columns.map(column => [column.id, column.label]));
  const head = t.order.map(id => '<th scope="col" data-col-tbl="' + t.tableId + '" data-col-id="' + escapeHtml(id) + '">' +
    escapeHtml(labels.get(id) ?? id) + '</th>').join("");
  const body = t.groups.map(g => {
    const items = g.items as unknown as BrollEntry[];
    const left = items.filter(e => e.status !== "shot").length;
    return '<tr class="sgrp" data-group="' + escapeHtml(g.key) + '"><td colspan="' + t.order.length + '">' + escapeHtml(g.label || "Shots") +
        '<span class="broll-sheet-group-count">' + left + ' left · ' + items.length + '</span></td></tr>' +
      items.map(e => rowHtml(e, t, g.key)).join("");
  }).join("");
  return '<div class="stbl-wrap"><table class="stbl broll-sheet-table"><thead><tr>' + head + '</tr></thead><tbody>' + body + '</tbody></table></div>';
}
