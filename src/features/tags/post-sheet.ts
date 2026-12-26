import type { OpenBoxGroup } from "../../application/editing/open-boxes.ts";
import type { TableColumnDef } from "../../application/preferences/table-column-layout.ts";
import type { TagCategoryId } from "../../core/document/tags.ts";
import { escapeHtml } from "../../core/document/text-policy.ts";
import type { PresentedProductionEntry } from "../../core/production/index.ts";
import { TAG_CATEGORIES } from "../../core/production/looks.ts";
import { addFormBoxes } from "../common/open-boxes.ts";
import { createViewLifetime } from "../common/view-lifetime.ts";
import { mentionsInScope, scopeEmptyText } from "../common/workspace-scope.ts";
import type { TagSheetPorts } from "./ports.ts";
import { createPostPlaces, isPlaceEntry } from "./post-places.ts";
import { createTagSheetInspector } from "./sheet-inspector.ts";
import { createAddDraft } from "./add-draft.ts";
import { POST_CATEGORIES, createTagSheetTable, matchesSheetQuery, renderSheetBulkBar, sheetCellHtml, sheetIconHtml, toPrepCount } from "./sheet-table.ts";
import type { TagSheetGroup, TagSheetRenderContext, TagSheetView, TagSheetViewSet } from "./sheet-table.ts";

export const POST_SHEET_COLUMNS: readonly TableColumnDef[] = Object.freeze([
  { id: "element", label: "Element", defaultWidth: 230, minWidth: 120 },
  { id: "status", label: "Status", defaultWidth: 130, minWidth: 96 },
  { id: "path", label: "File path / link", defaultWidth: 240, minWidth: 110 },
  { id: "beats", label: "Beats", defaultWidth: 130, minWidth: 70 },
  { id: "owner", label: "Owner", defaultWidth: 140, minWidth: 80 },
  { id: "notes", label: "Edit notes", defaultWidth: 260, minWidth: 100 }
]);

interface PostViewSpec {
  readonly id: string;
  readonly label: string;
  readonly keep: (item: PresentedProductionEntry) => boolean;
  readonly grouped: boolean;
  readonly addCategory: TagCategoryId | null;
  readonly empty: string;
}

const POST_VIEW_SPECS: readonly PostViewSpec[] = Object.freeze([
  { id: "all", label: "All post", keep: () => true, grouped: true, addCategory: null, empty: "No post items or assets yet." },
  { id: "vfx", label: "VFX & graphics", keep: (item: PresentedProductionEntry) => item.cat.id === "vfx", grouped: false, addCategory: "vfx",
    empty: "No VFX or graphics yet." },
  { id: "sound", label: "Music & SFX", keep: (item: PresentedProductionEntry) => item.cat.id === "sound", grouped: false, addCategory: "sound",
    empty: "No music or SFX yet." },
  { id: "assets", label: "Assets & paths", keep: (item: PresentedProductionEntry) => !!item.path?.trim(), grouped: false, addCategory: null,
    empty: "No items with a file path or link yet." }
]);

export function createPostSheetViews(given: TagSheetPorts): TagSheetViewSet {
  const places = createPostPlaces(given), postItems = places.entries;
  const ports: TagSheetPorts = { ...given, writers: places.writers };
  let lastCtx: TagSheetRenderContext | null = null;
  let life: ReturnType<typeof createViewLifetime> | null = null;
  const clearDrafts: (() => void)[] = [];
  const nav = {
    rerender: () => { lastCtx?.render(); },
    reopen: (key: string) => { lastCtx?.openInspector(key); },
    close: () => { lastCtx?.closeInspector(); },
    scope: () => lastCtx?.scope ?? null
  };
  const inspector = createTagSheetInspector(ports, nav, postItems, isPlaceEntry);
  const boxes: OpenBoxGroup[] = [inspector.boxes];
  const stopAssetReplacement = ports.document.onReplaced(places.forget);

  const sheet = createTagSheetTable(ports, { tableId: "post", defs: POST_SHEET_COLUMNS, label: "Post", cell: (colId, item) => sheetCellHtml(ports, colId, item) });

  function groups(spec: PostViewSpec, items: readonly PresentedProductionEntry[]): TagSheetGroup[] {
    if (spec.id === "assets") return [{ label: null, items }];
    const group = (label: string, held: readonly PresentedProductionEntry[]): TagSheetGroup[] =>
      held.length ? [{ label: label + " (" + held.length + " · " + toPrepCount(held) + " remaining)", items: held }] : [];
    const inScript = items.filter(item => item.mentions.length > 0);
    return [
      ...(spec.grouped ? TAG_CATEGORIES.filter(cat => POST_CATEGORIES.includes(cat.id))
        .flatMap(cat => group(cat.plural, inScript.filter(item => item.cat.id === cat.id))) : [{ label: null, items: inScript }]),
      ...group("Not in the script", items.filter(item => !item.mentions.length))
    ];
  }

  function addHtml(spec: PostViewSpec, adding: boolean): string {
    if (!adding) {
      return '<button type="button" class="inline-add-trigger" data-add="start">' + sheetIconHtml("i-plus") + 'Add post asset / edit note</button>';
    }
    const category = spec.addCategory
      ? '<input type="hidden" name="cat" value="' + escapeHtml(spec.addCategory) + '">'
      : '<select name="cat" class="ui-select" aria-label="Category">' + TAG_CATEGORIES.filter(cat => POST_CATEGORIES.includes(cat.id))
        .map(cat => '<option value="' + escapeHtml(cat.id) + '">' + escapeHtml(cat.plural) + '</option>').join("") + '</select>';
    return '<form class="add-form" data-add-form>' +
      '<input type="text" class="sheet-add-name ev-field" name="name" data-add-first maxlength="80" placeholder="Asset name (e.g. LUT grade, sponsor graphic)…" aria-label="Asset name">' +
      '<input type="text" class="sheet-add-path path-in ev-field" name="path" placeholder="edit/path/file… or https://…" aria-label="File path or link">' +
      category + '<button type="submit" class="btn-outline is-small">Add</button>' +
      '<button type="button" class="tag-quiet-btn" data-add="cancel">Cancel</button></form>';
  }

  function value(form: HTMLFormElement, name: string): string {
    return (form.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement | null)?.value ?? "";
  }

  function view(spec: PostViewSpec): TagSheetView {
    const draft = createAddDraft(() => ports.sessions.switching());
    clearDrafts.push(draft.clear);
    const add = (form: HTMLFormElement): boolean => {
      const name = value(form, "name").trim();
      if (name) return !ports.writers.addItem(value(form, "cat") === "sound" ? "sound" : "vfx", name, value(form, "path")).held;
      if (!value(form, "path").trim()) return true;
      form.querySelector<HTMLInputElement>('[name="name"]')?.focus();
      return false;
    };
    boxes.push(addFormBoxes("the new item in Post", draft.form, add, form => !!value(form, "path").trim()));
    const pool = (): PresentedProductionEntry[] => postItems().filter(spec.keep);
    const isAssets = spec.id === "assets";
    let shown: ReadonlySet<string> | null = null;
    return {
      id: spec.id,
      label: spec.label,
      count: () => pool().length,
      supportsSelect: true,
      itemId: places.idOf,
      render(host, ctx) {
        lastCtx = ctx;
        const doc = ports.document.current();
        draft.settle(doc?.docId ?? null);
        const all = postItems();
        const items = all.filter(item => (isAssets && item.key === ctx.inspectedId) ||
          (spec.keep(item) && mentionsInScope(ctx.scope, item) && matchesSheetQuery(doc, item, ctx.query)));
        shown = new Set(items.map(item => item.key));
        const empty = ctx.scope ? scopeEmptyText(ctx.scope, "post items or assets") : ctx.query.trim() ? "No matching post items or assets."
          : all.length ? spec.empty : "No post items or assets yet. Add one below, or tag VFX, music or SFX in the script.";
        const root = host.ownerDocument.createElement("div");
        root.className = "tag-sheet tag-sheet-post-" + spec.id;
        host.replaceChildren(root);
        root.innerHTML = (items.length ? sheet.html(groups(spec, items), ctx) : '<div class="sec-empty">' + escapeHtml(empty) + '</div>') +
          '<div class="inline-add">' + addHtml(spec, draft.adding()) + '</div>';
        draft.attach(root);
        sheet.bind(root, ctx);
        life?.dispose();
        const win = root.ownerDocument.defaultView;
        if (!win) return;
        life = createViewLifetime(win, () => true);
        draft.listen(life, root, doc?.docId ?? null, ctx.render, add);
      },
      hasItem: (key, scope) => pool().some(item => item.key === key && mentionsInScope(scope, item)),
      inspectorRecord: inspector.record,
      inspectorKey: inspector.keyFor,
      inspectorRemoved: inspector.removed,
      inspectorClosed: inspector.closed,
      canKeepInspector: (key, scope) => postItems().some(item =>
        item.key === key && (isAssets || spec.keep(item) && mentionsInScope(scope, item))),
      inspectItem: inspector.inspectItem,
      refreshInspector: (host, key) => { inspector.refresh(host, key); },
      isColsCustom: () => sheet.isCustom(),
      resetCols: () => { sheet.reset(); },
      onExitSelect: () => { sheet.clearSelection(); },
      renderBulkBar: (host, bar) => { renderSheetBulkBar(ports, sheet, host, bar.exitSelect, nav.rerender, shown, postItems); }
    };
  }

  const views = Object.freeze(POST_VIEW_SPECS.map(view));
  const stopReplaced = ports.document.onReplaced(() => {
    life?.dispose();
    for (const clear of clearDrafts) clear();
  });
  return Object.freeze({
    views,
    boxes,
    dispose: () => {
      stopReplaced();
      sheet.dispose();
      stopAssetReplacement();
      life?.dispose();
      life = null;
      inspector.dispose();
      lastCtx = null;
    }
  });
}
