import type { OpenBoxGroup } from "../../application/editing/open-boxes.ts";
import type { TableColumnDef } from "../../application/preferences/table-column-layout.ts";
import type { DocumentView } from "../../application/session/document-session.ts";
import { escapeHtml } from "../../core/document/text-policy.ts";
import type { PresentedProductionEntry } from "../../core/production/index.ts";
import { TAG_CATEGORIES } from "../../core/production/looks.ts";
import { formatDuration, rowSeconds } from "../../core/production/timing.ts";
import { addFormBoxes } from "../common/open-boxes.ts";
import { createViewLifetime } from "../common/view-lifetime.ts";
import { mentionsInScope, scopeEmptyText } from "../common/workspace-scope.ts";
import type { WorkspaceScope } from "../common/workspace-scope.ts";
import { createOverviewView } from "./overview.ts";
import type { TagSheetPorts } from "./ports.ts";
import { createTagSheetInspector } from "./sheet-inspector.ts";
import type { TagSheetInspector } from "./sheet-inspector.ts";
import {
  ON_SET_CATEGORIES, beatRefsText, createTagSheetTable, inCategories, itemNameHtml, matchesSheetQuery, ownerCellHtml,
  renderSheetBulkBar, sheetEntries, sheetIconHtml, statusButtonHtml, toPrepCount
} from "./sheet-table.ts";
import type { TagSheetGroup, TagSheetRenderContext, TagSheetTable, TagSheetView, TagSheetViewSet } from "./sheet-table.ts";

export const PRODUCTION_SHEET_COLUMNS: readonly TableColumnDef[] = Object.freeze([
  { id: "item", label: "Item", defaultWidth: 240, minWidth: 120 },
  { id: "status", label: "Status", defaultWidth: 130, minWidth: 96 },
  { id: "beats", label: "Beats", defaultWidth: 150, minWidth: 70 },
  { id: "owner", label: "Owner", defaultWidth: 150, minWidth: 80 },
  { id: "notes", label: "Notes", defaultWidth: 280, minWidth: 100 }
]);

type DocumentRowView = DocumentView["rows"][number];

function prepSceneHead(scene: { readonly letter: string; readonly name?: string | null }, key: string,
  beats: readonly DocumentRowView[], listed: readonly DocumentRowView[], expanded: boolean): string {
  const filmed = beats.filter(row => row.status === "shot").length;
  return '<h3 class="prep-scene-head"><span>' + escapeHtml("Scene " + scene.letter + (scene.name ? " · " + scene.name : "")) + '</span>' +
    '<span class="prep-scene-sum">' + filmed + ' of ' + beats.length + ' filmed</span>' +
    (listed.some(row => row.status === "shot") ? '<button type="button" class="tag-quiet-btn" data-fold="' + escapeHtml(key) +
      '" aria-pressed="' + expanded + '">' + (expanded ? "Hide filmed" : "Show filmed") + '</button>' : "") + '</h3>';
}

function emptyText(ctx: TagSheetRenderContext, noun: string, otherwise: string, unmatched = otherwise): string {
  return ctx.scope ? scopeEmptyText(ctx.scope, noun) : ctx.query.trim() ? unmatched : otherwise;
}

export function createProductionSheetViews(ports: TagSheetPorts): TagSheetViewSet {
  let lastCtx: TagSheetRenderContext | null = null;
  const lifetimes: ReturnType<typeof createViewLifetime>[] = [];
  const clearDrafts: (() => void)[] = [];
  const nav = {
    rerender: () => { lastCtx?.render(); },
    reopen: (key: string) => { lastCtx?.openInspector(key); },
    close: () => { lastCtx?.closeInspector(); },
    scope: () => lastCtx?.scope ?? null
  };
  const inspector: TagSheetInspector = createTagSheetInspector(ports, nav);
  const inspectorIdentity = { inspectorRecord: inspector.record, inspectorKey: inspector.keyFor, inspectorRemoved: inspector.removed, inspectorClosed: inspector.closed };
  const boxes: OpenBoxGroup[] = [inspector.boxes];
  const stopReplaced = ports.document.onReplaced(() => {
    while (lifetimes.length) lifetimes.pop()?.dispose();
    for (const clear of clearDrafts) clear();
  });
  const onSet = inCategories(ON_SET_CATEGORIES);

  function cell(colId: string, item: PresentedProductionEntry): string {
    switch (colId) {
      case "item": return itemNameHtml(item);
      case "status": return statusButtonHtml(item);
      case "beats": return '<span class="td-refs">' + escapeHtml(beatRefsText(ports, item)) + '</span>';
      case "owner": return ownerCellHtml(ports, item);
      case "notes": return '<span class="td-note" data-note-cell="' + escapeHtml(item.key) + '">' + escapeHtml(item.notes) + '</span>';
      default: return "";
    }
  }

  const tables: TagSheetTable[] = [];
  function table(label: string): TagSheetTable {
    const made = createTagSheetTable(ports, { tableId: "prod", defs: PRODUCTION_SHEET_COLUMNS, label, cell });
    tables.push(made);
    return made;
  }

  function visible(ctx: TagSheetRenderContext, items: readonly PresentedProductionEntry[]): PresentedProductionEntry[] {
    const doc = ports.document.current();
    return items.filter(item => mentionsInScope(ctx.scope, item) && matchesSheetQuery(doc, item, ctx.query));
  }

  function scopedHas(items: readonly PresentedProductionEntry[], key: string, scope: WorkspaceScope | null | undefined): boolean {
    return items.some(item => item.key === key && mentionsInScope(scope, item));
  }

  function freshRoot(host: HTMLElement, className: string): HTMLElement {
    for (const made of tables) made.unbind();
    const root = host.ownerDocument.createElement("div");
    root.className = "tag-sheet " + className;
    host.replaceChildren(root);
    return root;
  }

  function scoped(root: HTMLElement): ReturnType<typeof createViewLifetime> | null {
    const win = root.ownerDocument.defaultView;
    if (!win) return null;
    while (lifetimes.length) lifetimes.pop()?.dispose();
    const life = createViewLifetime(win, () => true);
    lifetimes.push(life);
    return life;
  }

  function tableView(id: string, label: string, opts: {
    readonly pool: () => readonly PresentedProductionEntry[];
    readonly groups: (items: readonly PresentedProductionEntry[], ctx: TagSheetRenderContext) => TagSheetGroup[];
    readonly count: () => number;
    readonly empty: string;
    readonly noun: string;
    readonly addHtml?: (adding: boolean) => string;
    readonly add?: (form: HTMLFormElement) => boolean;
  }): TagSheetView {
    const sheet = table(label);
    let shown: ReadonlySet<string> | null = null;
    let draft: { docId: string | null; form: HTMLFormElement | null } | null = null;
    if (opts.add) {
      clearDrafts.push(() => { draft = null; });
      boxes.push(addFormBoxes("the new " + (id === "people" ? "person" : "item") + " in " + label, () => draft?.form, opts.add));
    }
    return {
      id, label,
      count: opts.count,
      supportsSelect: true,
      render(host, ctx) {
        lastCtx = ctx;
        const docId = ports.document.current()?.docId ?? null;
        if (draft && draft.docId !== docId) {
          if (ports.sessions.switching()) draft.docId = docId;
          else draft = null;
        }
        const items = visible(ctx, opts.pool());
        const groups = opts.groups(items, ctx);
        shown = new Set(items.map(item => item.key));
        const root = freshRoot(host, "tag-sheet-" + id);
        root.innerHTML = (groups.length ? sheet.html(groups, ctx) : '<div class="sec-empty">' +
          escapeHtml(emptyText(ctx, opts.noun, opts.empty, "No matching production items.")) + '</div>') +
          (opts.addHtml ? '<div class="inline-add">' + opts.addHtml(draft !== null) + '</div>' : "");
        if (draft) {
          const form = root.querySelector<HTMLFormElement>("[data-add-form]");
          if (draft.form && form) form.replaceWith(draft.form);
          else draft.form = form;
        }
        sheet.bind(root, ctx);
        const life = scoped(root);
        if (!life || !opts.add) return;
        life.listen(root, "click", event => {
          const act = (event.target as Element).closest<HTMLElement>("[data-add]")?.dataset["add"];
          if (act === "start") {
            draft = { docId, form: null };
            ctx.render();
            root.ownerDocument.querySelector<HTMLElement>(".tag-sheet [data-add-first]")?.focus();
          } else if (act === "cancel") {
            draft = null;
            if (id === "people") ports.writers.dropNewPerson();
            ctx.render();
          }
        });
        life.listen(root, "submit", event => {
          const form = event.target as unknown as HTMLFormElement;
          if (!form.matches("[data-add-form]")) return;
          event.preventDefault();
          if (!opts.add?.(form)) return;
          draft = null;
          ctx.render();
        });
      },
      hasItem: (key, scope) => scopedHas(opts.pool(), key, scope),
      ...inspectorIdentity,
      inspectItem: (host, key) => { inspector.inspectItem(host, key); },
      refreshInspector: (host, key) => { inspector.refresh(host, key); },
      isColsCustom: () => sheet.isCustom(),
      resetCols: () => { sheet.reset(); },
      onExitSelect: () => { sheet.clearSelection(); },
      renderBulkBar: (host, bar) => { renderSheetBulkBar(ports, sheet, host, bar.exitSelect, nav.rerender, shown); }
    };
  }

  function onSetItems(): PresentedProductionEntry[] {
    return sheetEntries(ports).filter(onSet);
  }

  function byCategory(items: readonly PresentedProductionEntry[]): TagSheetGroup[] {
    return TAG_CATEGORIES.filter(cat => ON_SET_CATEGORIES.includes(cat.id)).flatMap(cat => {
      const group = items.filter(item => item.cat.id === cat.id);
      return group.length ? [{ label: cat.plural + " (" + group.length + " · " + toPrepCount(group) + " to prep)", items: group }] : [];
    });
  }

  function byPerson(items: readonly PresentedProductionEntry[], ctx: TagSheetRenderContext): TagSheetGroup[] {
    const people = ports.document.current()?.people ?? [];
    const known = new Set(people.map(person => person.id));
    const groups: TagSheetGroup[] = people.flatMap(person => {
      const group = items.filter(item => item.owner === person.id);
      if (group.length) return [{ label: person.name + " (" + group.length + " · " + toPrepCount(group) + " to prep)", items: group }];
      return ctx.scope || ctx.query.trim() ? [] : [{ label: person.name + " (0)", items: group }];
    });
    const loose = items.filter(item => !item.owner || !known.has(item.owner));
    if (loose.length) groups.push({ label: "Unassigned (" + loose.length + " · " + toPrepCount(loose) + " to prep)", items: loose });
    return groups;
  }

  function inlineAdd(adding: boolean, trigger: string, form: string): string {
    return adding
      ? '<form class="add-form" data-add-form>' + form + '<button type="submit" class="btn-outline is-small">Add</button>' +
        '<button type="button" class="tag-quiet-btn" data-add="cancel">Cancel</button></form>'
      : '<button type="button" class="inline-add-trigger" data-add="start">' + sheetIconHtml("i-plus") + escapeHtml(trigger) + '</button>';
  }

  function field(form: HTMLFormElement, name: string): string {
    return (form.elements.namedItem(name) as HTMLInputElement | null)?.value ?? "";
  }

  const items = tableView("items", "Items", {
    pool: onSetItems,
    groups: byCategory,
    count: () => onSetItems().length,
    empty: "No production items yet. Tag a prop, location, cast member or piece of gear in the script and it shows up here.",
    noun: "items"
  });

  const people = tableView("people", "People", {
    pool: onSetItems,
    groups: byPerson,
    count: () => ports.document.current()?.people?.length ?? 0,
    empty: "No people or production items yet. Add a person below, or tag something in the script.",
    noun: "items",
    addHtml: adding => inlineAdd(adding, "Add person",
      '<input type="text" class="sheet-person-name ev-field" name="name" data-add-first maxlength="60" placeholder="Crew member name…" aria-label="Crew member name">'),
    add: form => {
      const name = field(form, "name").trim();
      if (name) return !ports.writers.addPerson(name).held;
      ports.writers.dropNewPerson();
      return true;
    }
  });

  function gearItems(): PresentedProductionEntry[] {
    return sheetEntries(ports).filter(item => item.cat.id === "gear");
  }

  const packing = tableView("packing", "Packing", {
    pool: gearItems,
    groups: list => {
      const fromScript = list.filter(item => !item.orphaned && item.mentions.length > 0);
      const offScript = list.filter(item => item.orphaned || !item.mentions.length);
      return [
        ...(fromScript.length ? [{ label: "From script (" + fromScript.length + ")", items: fromScript }] : []),
        ...(offScript.length ? [{ label: "Off-script packing (" + offScript.length + ")", items: offScript }] : [])
      ];
    },
    count: () => gearItems().length,
    empty: "No gear to pack yet.",
    noun: "gear",
    addHtml: adding => inlineAdd(adding, "Add off-script gear",
      '<input type="text" class="sheet-add-name ev-field" name="name" data-add-first maxlength="80" placeholder="Gear item…" aria-label="Gear item">'),
    add: form => {
      const name = field(form, "name").trim();
      if (!name) return true;
      return !ports.writers.addItem("gear", name, "").held;
    }
  });

  const showFilmed = new Set<string>();
  const openBeats = new Set<string>();

  function quietItemHtml(item: PresentedProductionEntry, ctx: TagSheetRenderContext): string {
    return '<div class="sheet-quiet-row' + (ctx.inspectedId === item.key ? " active" : "") + '" data-key="' + escapeHtml(item.key) + '">' +
      '<button type="button" class="sheet-quiet-main" data-open-key="' + escapeHtml(item.key) + '">' + itemNameHtml(item) + '</button>' +
      statusButtonHtml(item) + ownerCellHtml(ports, item) + '</div>';
  }

  function bindQuiet(root: HTMLElement, ctx: TagSheetRenderContext, extra: (target: Element) => boolean): void {
    const life = scoped(root);
    if (!life) return;
    life.listen(root, "click", event => {
      const target = event.target as Element;
      const status = target.closest<HTMLElement>("[data-status-key]");
      if (status) { ports.writers.setStatus(status.dataset["statusKey"] ?? "", null); ctx.render(); return; }
      const open = target.closest<HTMLElement>("[data-open-key]");
      if (open) { ctx.openInspector(open.dataset["openKey"] ?? ""); return; }
      const jump = target.closest<HTMLElement>("[data-jump-row]");
      if (jump) { ports.beats.reveal(jump.dataset["jumpRow"] ?? ""); return; }
      if (extra(target)) ctx.render();
    });
  }

  function rowsByIndex(items: readonly PresentedProductionEntry[]): Map<string, PresentedProductionEntry[]> {
    const byRow = new Map<string, PresentedProductionEntry[]>();
    for (const item of items) {
      for (const mention of item.mentions) {
        const list = byRow.get(mention.rowId) ?? [];
        if (!list.includes(item)) list.push(item);
        byRow.set(mention.rowId, list);
      }
    }
    return byRow;
  }

  const prep: TagSheetView = {
    id: "prep",
    label: "Prep",
    count: () => onSetItems().filter(item => item.mentions.length && (item.status === "needed" || item.status === "sourcing")).length,
    render(host, ctx) {
      lastCtx = ctx;
      const root = freshRoot(host, "tag-sheet-prep");
      const doc = ports.document.current();
      const numbering = ports.document.numbering();
      const byRow = rowsByIndex(visible(ctx, onSetItems()));
      const scenes = doc ? numbering.scenes.flatMap(scene => {
        const beats = doc.rows.slice(scene.start, scene.end).filter(row => !ctx.scope || ctx.scope.rowIds.has(row.id));
        const rows = beats.filter(row => byRow.has(row.id));
        if (!rows.length) return [];
        const key = scene.id ?? "scene:" + scene.letter;
        const shown = showFilmed.has(key) ? rows : rows.filter(row => row.status !== "shot");
        return ['<section class="prep-scene" data-scene="' + escapeHtml(key) + '">' + prepSceneHead(scene, key, beats, rows, showFilmed.has(key)) +
          shown.map(row => beatHtml(row, byRow.get(row.id) ?? [], ctx)).join("") + '</section>'];
      }) : [];
      root.innerHTML = scenes.length ? scenes.join("") : '<div class="sec-empty">' + escapeHtml(emptyText(ctx, "prep", "Nothing to prep yet.")) + '</div>';
      bindQuiet(root, ctx, target => {
        const filmedScene = target.closest<HTMLElement>("[data-fold]")?.dataset["fold"];
        if (filmedScene !== undefined) { if (!showFilmed.delete(filmedScene)) showFilmed.add(filmedScene); return true; }
        const beat = target.closest<HTMLElement>("[data-beat-toggle]")?.dataset["beatToggle"];
        if (beat !== undefined) { if (!openBeats.delete(beat)) openBeats.add(beat); return true; }
        return false;
      });
    },
    hasItem: (key, scope) => scopedHas(onSetItems(), key, scope),
    ...inspectorIdentity,
    inspectItem: (host, key) => { inspector.inspectItem(host, key); },
    refreshInspector: (host, key) => { inspector.refresh(host, key); }
  };

  function beatHtml(row: DocumentRowView, needs: readonly PresentedProductionEntry[], ctx: TagSheetRenderContext): string {
    const num = ports.document.numbering().beats[row.id]?.full ?? "";
    const open = openBeats.has(row.id);
    const toPrep = toPrepCount(needs);
    return '<div class="prep-beat' + (row.status === "shot" ? " is-shot" : "") + (open ? " is-open" : "") + '">' +
      '<div class="prep-beat-head"><button type="button" class="prep-beat-toggle" data-beat-toggle="' + escapeHtml(row.id) + '" aria-expanded="' + open + '">' +
        sheetIconHtml("i-chevron") + '<span class="prep-beat-num">' + escapeHtml("Beat " + num) + '</span>' +
        '<span class="prep-beat-sum">' + needs.length + ' item' + (needs.length === 1 ? "" : "s") + (toPrep ? ' · ' + toPrep + ' to prep' : ' · ready') + '</span></button>' +
        '<button type="button" class="tag-quiet-btn" data-jump-row="' + escapeHtml(row.id) + '">Go to beat</button></div>' +
      (open ? '<div class="prep-beat-items">' + needs.map(item => quietItemHtml(item, ctx)).join("") + '</div>' : "") +
    '</div>';
  }

  function locations(): PresentedProductionEntry[] {
    return sheetEntries(ports).filter(item => item.cat.id === "location" && !item.orphaned);
  }

  const shoot: TagSheetView = {
    id: "shoot",
    label: "Shoot",
    count: () => locations().length,
    render(host, ctx) {
      lastCtx = ctx;
      const root = freshRoot(host, "tag-sheet-shoot");
      const doc = ports.document.current();
      const numbering = ports.document.numbering();
      const others = visible(ctx, onSetItems()).filter(item => item.cat.id !== "location");
      const sections = doc ? locations().flatMap(loc => {
        const rowIds = new Set(loc.mentions.map(mention => mention.rowId).filter(rowId => !ctx.scope || ctx.scope.rowIds.has(rowId)));
        if (!rowIds.size && ctx.scope) return [];
        const rows = doc.rows.filter(row => rowIds.has(row.id));
        const needs = others.filter(item => item.mentions.some(mention => rowIds.has(mention.rowId)));
        if (ctx.query.trim() && !needs.length && !matchesSheetQuery(doc, loc, ctx.query)) return [];
        const filmed = rows.filter(row => row.status === "shot").length;
        const secs = rows.reduce((sum, row) => sum + rowSeconds(row, doc, ports.text.productionReaders), 0);
        return ['<section class="shoot-loc" data-shoot-key="' + escapeHtml(loc.key) + '">' +
          '<h3 class="shoot-loc-head"><button type="button" class="sheet-quiet-main" data-open-key="' + escapeHtml(loc.key) + '">' + itemNameHtml(loc) + '</button>' +
          '<span class="shoot-loc-sum">' + filmed + '/' + rows.length + ' filmed · ' + escapeHtml(formatDuration(secs)) + '</span></h3>' +
          '<div class="shoot-loc-beats">' + rows.map(row => '<button type="button" class="shoot-beat-link' + (row.status === "shot" ? " done" : "") +
            '" data-jump-row="' + escapeHtml(row.id) + '">' + escapeHtml(numbering.beats[row.id]?.full ?? "") + '</button>').join("") + '</div>' +
          needs.map(item => quietItemHtml(item, ctx)).join("") + '</section>'];
      }) : [];
      root.innerHTML = sections.length ? sections.join("") : '<div class="sec-empty">' + escapeHtml(emptyText(ctx, "locations", "No locations tagged yet.")) + '</div>';
      bindQuiet(root, ctx, () => false);
    },
    hasItem: (key, scope) => scopedHas(onSetItems(), key, scope),
    ...inspectorIdentity,
    inspectItem: (host, key) => { inspector.inspectItem(host, key); },
    refreshInspector: (host, key) => { inspector.refresh(host, key); }
  };

  const overview = createOverviewView(ports, {
    freshRoot,
    scoped,
    onReplaced: clear => { clearDrafts.push(clear); },
    boxes: group => { boxes.push(group); }
  });

  return Object.freeze({
    views: Object.freeze([overview, items, prep, shoot, people, packing]),
    boxes,
    dispose: () => {
      stopReplaced();
      for (const made of tables) made.dispose();
      while (lifetimes.length) lifetimes.pop()?.dispose();
      inspector.dispose();
      lastCtx = null;
    }
  });
}
