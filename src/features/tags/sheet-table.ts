import type { OpenBoxGroup } from "../../application/editing/open-boxes.ts";
import type { TableColumnDef } from "../../application/preferences/table-column-layout.ts";
import { isTableColumnLayoutCustom } from "../../application/preferences/table-column-layout.ts";
import type { DocumentView } from "../../application/session/document-session.ts";
import type { TagCategoryId } from "../../core/document/tags.ts";
import { escapeHtml } from "../../core/document/text-policy.ts";
import type { PresentedProductionEntry } from "../../core/production/index.ts";
import { TAG_STATUSES, tagStatus } from "../../core/production/looks.ts";
import { personById } from "../../core/production/records.ts";
import { cssAttr } from "../common/dom.ts";
import { bindTableColumns } from "../common/table-columns.ts";
import type { TableColumnController } from "../common/table-columns.ts";
import { tagStatusLampHtml } from "../common/tag-status.ts";
import { createViewLifetime } from "../common/view-lifetime.ts";
import type { WorkspaceScope } from "../common/workspace-scope.ts";
import type { TagSheetPorts } from "./ports.ts";

export const ON_SET_CATEGORIES: readonly TagCategoryId[] = Object.freeze(["prop", "location", "cast", "gear"]);
export const POST_CATEGORIES: readonly TagCategoryId[] = Object.freeze(["vfx", "sound"]);

export interface TagSheetRenderContext {
  readonly query: string;
  readonly scope?: WorkspaceScope | null;
  readonly selectMode: boolean;
  readonly inspectedId: string | null;
  readonly openInspector: (id: string) => void;
  readonly closeInspector: () => void;
  readonly render: () => void;
}

export interface TagSheetView {
  readonly id: string;
  readonly label: string;
  readonly count?: () => number;
  readonly printOnly?: boolean;
  readonly render: (host: HTMLElement, ctx: TagSheetRenderContext) => void;
  readonly itemId?: (key: string) => string | null;
  readonly inspectorRecord?: (key: string) => string | null;
  readonly inspectorKey?: (record: string) => string | null;
  readonly inspectorRemoved?: () => void;
  readonly inspectorClosed?: () => void;
  readonly hasItem?: (id: string, scope?: WorkspaceScope | null) => boolean;
  readonly canKeepInspector?: (id: string, scope?: WorkspaceScope | null) => boolean;
  readonly inspectItem?: (host: HTMLElement, id: string) => void;
  readonly refreshInspector?: (host: HTMLElement, id: string) => void;
  readonly isColsCustom?: () => boolean;
  readonly resetCols?: () => void;
  readonly supportsSelect?: boolean;
  readonly onExitSelect?: () => void;
  readonly renderBulkBar?: (host: HTMLElement, ctx: { readonly exitSelect: () => void }) => void;
}

export interface TagSheetViewSet {
  readonly views: readonly TagSheetView[];
  readonly boxes: readonly OpenBoxGroup[];
  readonly dispose: () => void;
}

export interface TagSheetGroup {
  readonly label: string | null;
  readonly items: readonly PresentedProductionEntry[];
}

type EntriesRead = (doc: DocumentView | null) => PresentedProductionEntry[];

export function sheetEntries(ports: Pick<TagSheetPorts, "document" | "production">): readonly PresentedProductionEntry[] {
  const doc = ports.document.current();
  if (!doc) return [];
  return (ports.production.entries as unknown as EntriesRead)(doc);
}

export function inCategories(cats: readonly TagCategoryId[]) {
  return (item: PresentedProductionEntry): boolean => cats.includes(item.cat.id);
}

export function isUrlPath(path: string): boolean {
  return /^https?:\/\//i.test(path.trim());
}

export function sheetIconHtml(id: string, cls = ""): string {
  return '<svg class="sheet-ic' + (cls ? " " + cls : "") + '" aria-hidden="true" focusable="false"><use href="#' + id + '"/></svg>';
}

export function openSheetPath(ports: Pick<TagSheetPorts, "files" | "links">, path: string): void {
  const clean = path.trim();
  if (!clean) return;
  if (isUrlPath(clean)) ports.links.open(clean);
  else ports.files.reveal(clean);
}

export function pathCellHtml(path: string | undefined): string {
  const clean = (path ?? "").trim();
  if (!clean) return '<span class="path-none">No file linked</span>';
  const url = isUrlPath(clean);
  return '<button type="button" class="path-link" data-path="' + escapeHtml(clean) + '" title="' +
    escapeHtml((url ? "Open link in browser: " : "Open in File Explorer / Finder: ") + clean) + '">' +
    '<span class="path-txt">' + escapeHtml(clean) + '</span>' + sheetIconHtml(url ? "i-link" : "i-folder", "path-ic") + '</button>';
}

export function matchesSheetQuery(doc: DocumentView | null, item: PresentedProductionEntry, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const owner = personById(doc, item.owner)?.name ?? "";
  return [item.name, item.notes, item.path ?? "", owner, item.cat.label].some(text => text.toLowerCase().includes(q));
}

export function toPrepCount(items: readonly PresentedProductionEntry[]): number {
  return items.filter(item => item.status === "needed" || item.status === "sourcing").length;
}

export function statusButtonHtml(item: PresentedProductionEntry): string {
  const st = tagStatus(item.status) ?? TAG_STATUSES[0];
  const label = st?.label ?? "Needed";
  return '<button type="button" class="sheet-status" data-status-key="' + escapeHtml(item.key) + '" title="' +
    escapeHtml(label + " — click for the next status") + '" aria-label="' + escapeHtml("Status: " + label + ". Click for the next status") + '">' +
    tagStatusLampHtml(st?.id ?? "needed") + '<span>' + escapeHtml(label) + '</span></button>';
}

export function ownerCellHtml(ports: Pick<TagSheetPorts, "document" | "personColors">, item: PresentedProductionEntry): string {
  const owner = personById(ports.document.current(), item.owner);
  if (!owner) return "";
  const initial = (Array.from(owner.name.trim())[0] ?? "?").toUpperCase();
  return '<span class="tag-owner"><span class="person-avatar" style="--presence:' + escapeHtml(ports.personColors.personColor(owner.name)) +
    '" aria-hidden="true">' + escapeHtml(initial) + '</span><span class="tag-owner-name">' + escapeHtml(owner.name) + '</span></span>';
}

export function beatRefsText(ports: Pick<TagSheetPorts, "document">, item: PresentedProductionEntry): string {
  if (item.orphaned || !item.mentions.length) return "Not in script";
  const beats = ports.document.numbering().beats;
  const seen = new Set<string>();
  const refs: string[] = [];
  for (const mention of [...item.mentions].sort((a, b) => a.rowIndex - b.rowIndex)) {
    if (seen.has(mention.rowId)) continue;
    seen.add(mention.rowId);
    refs.push(beats[mention.rowId]?.full ?? "");
  }
  return refs.filter(Boolean).join(", ");
}

export function itemNameHtml(item: PresentedProductionEntry): string {
  return '<span class="sheet-item"><span class="tag-cat-dot" data-tag-cat="' + escapeHtml(item.cat.id) + '" style="--dot:' +
    escapeHtml(item.cat.color) + '" aria-hidden="true"></span><span class="sheet-item-name">' + escapeHtml(item.name) + '</span>' +
    (item.unmergedEdits?.length ? '<span class="sheet-warn">Unmerged</span>' : "") + '</span>';
}

export function sheetCellHtml(ports: Pick<TagSheetPorts, "document" | "personColors">, colId: string, item: PresentedProductionEntry): string {
  switch (colId) {
    case "item":
    case "element": return itemNameHtml(item);
    case "status": return statusButtonHtml(item);
    case "path": return '<span class="td-path" data-path-cell="' + escapeHtml(item.key) + '">' + pathCellHtml(item.path) + '</span>';
    case "beats": return '<span class="td-refs">' + escapeHtml(beatRefsText(ports, item)) + '</span>';
    case "owner": return ownerCellHtml(ports, item);
    case "notes": return '<span class="td-note" data-note-cell="' + escapeHtml(item.key) + '">' + escapeHtml(item.notes) + '</span>';
    default: return "";
  }
}

export interface TagSheetTableOptions {
  readonly tableId: string;
  readonly defs: readonly TableColumnDef[];
  readonly label: string;
  readonly cell: (colId: string, item: PresentedProductionEntry) => string;
}

export interface TagSheetTable {
  readonly html: (groups: readonly TagSheetGroup[], ctx: TagSheetRenderContext) => string;
  readonly bind: (root: HTMLElement, ctx: TagSheetRenderContext) => void;
  readonly unbind: () => void;
  readonly selected: () => readonly string[];
  readonly clearSelection: () => void;
  readonly isCustom: () => boolean;
  readonly reset: () => void;
  readonly dispose: () => void;
}

export function createTagSheetTable(ports: TagSheetPorts, options: TagSheetTableOptions): TagSheetTable {
  const { tableId, defs } = options;
  const selection = new Set<string>();
  let controller: TableColumnController | null = null;
  let lifetime: ReturnType<typeof createViewLifetime> | null = null;

  function release(): void {
    controller?.dispose();
    controller = null;
    lifetime?.dispose();
    lifetime = null;
  }

  function html(groups: readonly TagSheetGroup[], ctx: TagSheetRenderContext): string {
    const layout = ports.columns.read(tableId, defs);
    const labels = new Map(defs.map(def => [def.id, def.label]));
    const head = layout.order.map(id => '<th scope="col" data-col-tbl="' + escapeHtml(tableId) + '" data-col-id="' + escapeHtml(id) +
      '" title="Drag to reorder · drag the edge to resize">' + escapeHtml(labels.get(id) ?? id) + '</th>').join("");
    const span = layout.order.length;
    const body = groups.map(group => (group.label === null ? "" :
      '<tr class="sgrp"><td colspan="' + span + '">' + escapeHtml(group.label) + '</td></tr>') +
      group.items.map(item => {
        const active = ctx.inspectedId === item.key;
        const picked = selection.has(item.key);
        return '<tr class="srow' + (active ? " active" : "") + (picked ? " is-picked" : "") + '" tabindex="0" data-key="' + escapeHtml(item.key) +
          '"' + (ctx.selectMode ? ' aria-selected="' + picked + '"' : "") + '>' + layout.order.map((id, i) => {
            const check = ctx.selectMode && i === 0
              ? '<button type="button" class="sel-cb" role="checkbox" aria-checked="' + picked + '" aria-label="' +
                escapeHtml("Select " + item.name) + '" data-select-key="' + escapeHtml(item.key) + '"><span class="cb-box">' +
                (picked ? sheetIconHtml("i-check") : "") + '</span></button>'
              : "";
            return '<td data-col="' + escapeHtml(id) + '">' + check + options.cell(id, item) + '</td>';
          }).join("") + '</tr>';
      }).join("")).join("");
    return '<div class="stbl-wrap"><table class="stbl" data-tbl="' + escapeHtml(tableId) + '" aria-label="' + escapeHtml(options.label) +
      '"><thead><tr>' + head + '</tr></thead><tbody>' + body + '</tbody></table></div>';
  }

  function bind(root: HTMLElement, ctx: TagSheetRenderContext): void {
    release();
    const win = root.ownerDocument.defaultView;
    const table = root.querySelector<HTMLTableElement>('table.stbl[data-tbl="' + cssAttr(tableId) + '"]');
    if (!win) return;
    lifetime = createViewLifetime(win, () => true);
    if (table) {
      controller = bindTableColumns({
        table, tableId, defs, layout: ports.columns.read(tableId, defs), window: win,
        onCommit: next => { ports.columns.write(tableId, next, defs); ctx.render(); }
      });
    }
    lifetime.listen(root, "click", event => {
      const target = event.target as Element;
      const pick = target.closest<HTMLElement>("[data-select-key]");
      if (pick && root.contains(pick)) {
        event.stopPropagation();
        toggle(pick.dataset["selectKey"] ?? "");
        ctx.render();
        return;
      }
      const status = target.closest<HTMLElement>("[data-status-key]");
      if (status && root.contains(status)) {
        event.stopPropagation();
        ports.writers.setStatus(status.dataset["statusKey"] ?? "", null);
        ctx.render();
        return;
      }
      const path = target.closest<HTMLElement>(".path-link[data-path]");
      if (path && root.contains(path)) {
        event.stopPropagation();
        openSheetPath(ports, path.dataset["path"] ?? "");
        return;
      }
      const row = target.closest<HTMLElement>("tr.srow[data-key]");
      if (!row || !root.contains(row)) return;
      const key = row.dataset["key"] ?? "";
      if (ctx.selectMode) { toggle(key); ctx.render(); return; }
      ctx.openInspector(key);
    });
    lifetime.listen(root, "keydown", event => {
      if (event.key !== "Enter" && event.key !== " ") return;
      const row = event.target as Element;
      if (!row.matches?.("tr.srow[data-key]")) return;
      event.preventDefault();
      const key = (row as HTMLElement).dataset["key"] ?? "";
      if (ctx.selectMode) { toggle(key); ctx.render(); return; }
      ctx.openInspector(key);
    });
  }

  function toggle(key: string): void {
    if (!key) return;
    if (selection.has(key)) selection.delete(key);
    else selection.add(key);
  }

  return Object.freeze({
    html,
    bind,
    unbind: release,
    selected: () => [...selection],
    clearSelection: () => { selection.clear(); },
    isCustom: () => isTableColumnLayoutCustom(ports.columns.read(tableId, defs), defs),
    reset: () => { ports.columns.reset(tableId, defs); },
    dispose: () => { release(); selection.clear(); }
  });
}

export function bulkBarHtml(count: number, notShown = 0): string {
  return '<strong>' + count + ' selected' + (notShown ? ', ' + notShown + ' not shown' : '') + '</strong><span class="sheet-spacer"></span>' +
    '<button type="button" class="sheet-button" data-bulk="have"' + (count ? "" : " disabled") + '>Mark Have it</button>' +
    '<button type="button" class="sheet-button" data-bulk="needed"' + (count ? "" : " disabled") + '>Needed</button>' +
    '<button type="button" class="sheet-button" data-bulk="done">Done</button>';
}

export function renderSheetBulkBar(ports: TagSheetPorts, table: TagSheetTable, host: HTMLElement, exitSelect: () => void, rerender: () => void,
  shown: ReadonlySet<string> | null, entries = () => sheetEntries(ports)): void {
  const doc = host.ownerDocument;
  const bar = doc.createElement("div");
  bar.className = "sheet-bulk";
  const live = new Set(entries().map(item => item.key));
  const keys = table.selected().filter(key => live.has(key));
  const notShown = shown ? keys.filter(key => !shown.has(key)).length : 0;
  bar.innerHTML = bulkBarHtml(keys.length, notShown);
  bar.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLElement>("[data-bulk]");
    if (!button) return;
    const what = button.dataset["bulk"];
    if (what === "done") { exitSelect(); return; }
    if (what !== "have" && what !== "needed") return;
    ports.writers.setStatusOf(keys, what, notShown);
    rerender();
  });
  host.append(bar);
}
