import { glideIn } from "../common/glide.ts";
import type { GlideMotion } from "../common/glide.ts";
import { createViewLifetime } from "../common/view-lifetime.ts";
import { dropLeavingInspector, takeOutInspector } from "./leaving-inspector.ts";
import { holdListFocus } from "./list-focus.ts";
import type { WorkspaceKind, WorkspaceShellHandle, WorkspaceShellPorts, WorkspaceView } from "./ports.ts";

let nextSheetId = 0;

const TAB_GLIDE_ID = "sheet-tab";
const INSPECTOR_GLIDE_ID = "sheet-insp";

function tabGlide(shift: number): GlideMotion {
  return { id: TAB_GLIDE_ID, shift, from: 0.4, duration: 150, reducedFrom: 0.75, reducedDuration: 90 };
}

const TAB_LABELS: Readonly<Record<WorkspaceKind, string>> = { production: "Production views", post: "Post views", packaging: "Packaging views" };

const INSPECTOR_GLIDE: GlideMotion = { id: INSPECTOR_GLIDE_ID, shift: 12, from: 0.6, duration: 170, reducedFrom: 0.6, reducedDuration: 90 };

function isEditing(focused: Element | null): boolean {
  if (focused?.matches("input, textarea, select")) return true;
  const editable = focused?.closest("[contenteditable]");
  return editable?.matches('[contenteditable=""], [contenteditable="true" i], [contenteditable="plaintext-only" i]') ?? false;
}

export function createWorkspaceShell(ports: WorkspaceShellPorts): WorkspaceShellHandle {
  const { host } = ports;
  const document = host.ownerDocument;
  const window = document.defaultView;
  if (!window) throw new Error("Workspace host needs a window");
  const ownerWindow = window;

  function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = ""): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    node.className = className;
    return node;
  }

  function button(label: string, className = "sheet-button"): HTMLButtonElement {
    const node = element("button", className);
    node.type = "button";
    node.textContent = label;
    return node;
  }

  const sheetId = `workspace-sheet-${++nextSheetId}`;
  const sheet = element("div", "sheet");
  const toolbar = element("div", "sheet-bar");
  const tabs = element("div", "sheet-tabs");
  tabs.setAttribute("role", "tablist");
  const spacer = element("div", "sheet-spacer");
  const reset = button("Reset columns", "sheet-button sheet-reset");
  const searchBox = element("div", "sheet-search");
  const search = element("input");
  search.type = "search";
  search.placeholder = "Search";
  search.setAttribute("aria-label", "Search workspace");
  const clearSearch = button("×", "sheet-button sheet-clear-search");
  clearSearch.setAttribute("aria-label", "Clear search");
  searchBox.append(search, clearSearch);
  const filter = button("Filter");
  const filterDot = element("span", "sheet-filter-dot");
  filterDot.setAttribute("aria-hidden", "true");
  filter.append(filterDot);
  const select = button("Select");
  const csv = button("CSV");
  csv.disabled = !ports.exportCsv;
  const print = button("Print");
  print.disabled = !ports.print;
  toolbar.append(tabs, spacer, reset, searchBox, filter, select, csv, print);

  const activeBar = element("div", "active-bar");
  const activeLabel = element("span", "active-label");
  const scopeBadge = element("span", "sheet-scope");
  const summary = element("span");
  activeLabel.append(scopeBadge, summary);
  const clearAll = button("Clear", "sheet-button");
  clearAll.setAttribute("aria-label", "Clear search and filters");
  activeBar.append(activeLabel, clearAll);

  const split = element("div", "sheet-split");
  const list = element("div", "sheet-list");
  list.id = `${sheetId}-list`;
  list.tabIndex = 0;
  list.setAttribute("role", "tabpanel");
  split.append(list);
  const inspector = element("aside", "sheet-insp");
  inspector.setAttribute("aria-label", "Inspector");
  const inspectorHeader = element("div", "sheet-insp-header");
  inspectorHeader.innerHTML = '<h2>Inspector</h2><button type="button" class="modal-close" aria-label="Close inspector">' +
    '<svg aria-hidden="true" focusable="false"><use href="#i-close"/></svg></button>';
  const close = inspectorHeader.querySelector("button") as HTMLButtonElement;
  const inspectorBody = element("div", "sheet-insp-body");
  inspector.append(inspectorHeader, inspectorBody);
  const bulk = element("div", "bulk-bar");
  sheet.append(toolbar, activeBar, split);
  sheet.hidden = true;
  host.replaceChildren(sheet);

  const lifetime = createViewLifetime(window, () => true);
  let kind: WorkspaceKind | null = null;
  let view: WorkspaceView | undefined;
  let exitSelect: (() => void) | null = null;
  let inspection: string | null = null;
  let renderedInspection: string | null = null;
  let inspectedRecord: string | null = null;
  let pendingInspection: { readonly id: string; readonly view: string } | null = null;
  let tabButtons: HTMLButtonElement[] = [];

  function renderTabs(views: readonly WorkspaceView[]): void {
    if (views.length !== tabButtons.length || views.some((item, i) => item.id !== tabButtons[i]?.dataset.viewId)) {
      tabButtons = views.map((item, i) => {
        const tab = button("", "sheet-tab");
        tab.dataset.viewId = item.id;
        tab.id = `${sheetId}-tab-${i}`;
        tab.setAttribute("role", "tab");
        tab.setAttribute("aria-controls", list.id);
        return tab;
      });
      tabs.replaceChildren(...tabButtons);
    }

    tabButtons.forEach((tab, i) => {
      const item = views[i];
      if (!item) return;
      const selected = item.id === view?.id;
      tab.tabIndex = selected ? 0 : -1;
      tab.setAttribute("aria-selected", String(selected));
      const label = document.createTextNode(item.label);
      const count = item.count?.();
      tab.replaceChildren(label);
      if (count) {
        const badge = element("span", "sheet-tab-count");
        badge.textContent = String(count);
        tab.append(badge);
      }
      if (selected) list.setAttribute("aria-labelledby", tab.id);
    });
  }

  function leaveSelection(): void {
    if (exitSelect === null) return;
    exitSelect = null;
    view?.onExitSelect?.();
  }

  function startSelection(): void {
    if (!view?.supportsSelect) return;
    const exit = (): void => {
      if (exitSelect !== exit) return;
      leaveSelection();
      render();
    };
    exitSelect = exit;
    render();
  }

  function renderInspector(continues: boolean, sameView: boolean): void {
    if (inspection === null || !view?.inspectItem) {
      takeOutInspector(inspector, INSPECTOR_GLIDE_ID, sameView);
      inspectorBody.replaceChildren();
      renderedInspection = null;
      return;
    }

    const focused = document.activeElement;
    if (continues) {
      if (view.refreshInspector) {
        view.refreshInspector(inspectorBody, inspection);
        renderedInspection = inspection;
        return;
      }
      if (inspectorBody.contains(focused) && isEditing(focused)) return;
    }

    if (inspector.parentNode !== split) {
      dropLeavingInspector(split);
      split.append(inspector);
      glideIn(ownerWindow, inspector, INSPECTOR_GLIDE);
    }
    inspectorBody.replaceChildren();
    renderedInspection = inspection;
    view.inspectItem(inspectorBody, inspection);
  }

  const timers: Window = window;
  let pressing = false;
  let renderHeld = false;
  let heldTimer = 0;

  function endPress(): void {
    if (!pressing) return;
    pressing = false;
    if (!renderHeld || heldTimer) return;
    heldTimer = timers.setTimeout(() => {
      heldTimer = 0;
      if (!renderHeld || pressing) return;
      render();
    }, 0);
  }

  function render(): void {
    if (!lifetime.active()) return;
    if (pressing) {
      renderHeld = true;
      return;
    }
    renderHeld = false;
    const nextKind = ports.getKind();
    const views = nextKind === null ? [] : ports.getViews(nextKind);
    const requestedId = nextKind === null ? undefined : ports.getViewId(nextKind);
    const nextView = views.find((item) => item.id === requestedId) ?? views[0];
    const sameView = kind === nextKind && view?.id === nextView?.id;
    const tabShift = kind !== null && kind === nextKind && view && nextView && !sameView
      ? Math.sign(views.indexOf(nextView) - views.findIndex((item) => item.id === view?.id)) * 8
      : null;
    if (!sameView || !nextView?.supportsSelect) {
      leaveSelection();
      if (!lifetime.active()) return;
    }
    if (kind !== nextKind) search.value = "";
    const scope = nextKind === null ? null : ports.getScope?.() ?? null;
    let continues = sameView && renderedInspection !== null && renderedInspection === inspection;
    if (!sameView || !nextView?.inspectItem) {
      inspection = inspectedRecord = null;
      pendingInspection = null;
    } else if (inspection !== null) {
      const hasItem = continues ? nextView.canKeepInspector ?? nextView.hasItem : nextView.hasItem;
      const id = nextView.inspectorRecord?.(inspection) ?? null;
      const replacedRecord = inspectedRecord !== null && id !== inspectedRecord;
      if (hasItem?.(inspection, scope) === false || (continues && replacedRecord)) {
        const nextKey = continues && inspectedRecord ? nextView.inspectorKey?.(inspectedRecord) : null;
        if (nextKey && (nextView.canKeepInspector ?? nextView.hasItem)?.(nextKey, scope) !== false) inspection = nextKey;
        else {
          if (continues && !nextKey && (id === null || replacedRecord)) nextView.inspectorRemoved?.();
          inspection = inspectedRecord = null;
          continues = false;
        }
      }
    }
    if (inspection !== null) {
      const id = nextView?.inspectorRecord?.(inspection) ?? null;
      continues ||= sameView && renderedInspection !== null && id !== null && id === inspectedRecord;
      inspectedRecord = id;
    }
    kind = nextKind;
    view = nextView;
    sheet.hidden = !view;
    const owned = !!view?.ownsScreen;
    sheet.classList.toggle("is-owned", owned);
    toolbar.hidden = owned;
    renderTabs(views);
    if (kind) tabs.setAttribute("aria-label", TAB_LABELS[kind]);
    if (owned && sameView && list.childElementCount > 0) {
      activeBar.hidden = true;
      renderInspector(continues, sameView);
      bulk.remove();
      return;
    }

    const printOnly = !!view?.printOnly;
    const query = printOnly ? "" : search.value;
    const filterSummary = view?.filterSummary?.() ?? null;
    searchBox.hidden = printOnly;
    csv.hidden = printOnly;
    reset.hidden = !view?.isColsCustom?.();
    reset.disabled = !view?.resetCols;
    clearSearch.hidden = query.length === 0;
    filter.hidden = !view?.onOpenFilter;
    filterDot.hidden = filterSummary === null;
    filter.setAttribute("aria-label", filterSummary === null ? "Filter" : `Filter, ${filterSummary}`);
    select.hidden = !view?.supportsSelect;
    select.textContent = exitSelect ? "Done" : "Select";
    activeBar.hidden = owned || printOnly || (query.length === 0 && filterSummary === null && scope === null);
    scopeBadge.hidden = scope === null;
    scopeBadge.textContent = scope?.label ?? "";
    summary.textContent = [query && `“${query}”`, filterSummary].filter(Boolean).join(" · ");
    clearAll.disabled = query.length === 0 && !view?.onClearFilters && scope === null;

    const top = sameView ? list.scrollTop : 0;
    const left = sameView ? list.scrollLeft : 0;
    const tableLeft = sameView ? (list.querySelector(".stbl-wrap")?.scrollLeft ?? 0) : 0;
    const returnFocus = view ? holdListFocus([list, bulk], list, sameView) : null;
    const redrawn = sameView ? view : undefined;
    // why: removing a focused box fires change and focusout while it still counts as attached
    redrawn?.beforeRedraw?.();
    try {
      list.replaceChildren();
      view?.render(list, { query, scope, selectMode: exitSelect !== null, inspectedId: inspection, openInspector, closeInspector, render });
    } finally {
      redrawn?.afterRedraw?.();
    }

    if (tabShift !== null) glideIn(ownerWindow, list, tabGlide(tabShift));
    renderInspector(continues, sameView);

    bulk.replaceChildren();
    if (exitSelect && view?.renderBulkBar) {
      if (bulk.parentNode !== sheet) sheet.append(bulk);
      view.renderBulkBar(bulk, { exitSelect });
    } else bulk.remove();
    returnFocus?.();

    list.scrollTop = top;
    list.scrollLeft = left;
    const table = list.querySelector(".stbl-wrap");
    if (table) table.scrollLeft = tableLeft;
  }

  function openInspector(id: string): void {
    if (!lifetime.active() || !view?.inspectItem) return;
    pendingInspection = null;
    if (view.hasItem?.(id, ports.getScope?.()) === false) {
      const request = { id, view: view.id };
      pendingInspection = request;
      // why: a shared command can return before its own new item reaches the screen
      queueMicrotask(() => {
        if (pendingInspection !== request || view?.id !== request.view) return;
        pendingInspection = null;
        if (view.hasItem?.(request.id, ports.getScope?.()) !== false) openInspector(request.id);
      });
      return;
    }
    const focusWasInList = list.contains(document.activeElement);
    inspection = id;
    render();
    if (focusWasInList && inspection !== null) close.focus();
  }

  function closeInspector(): void {
    pendingInspection = null;
    if (!lifetime.active() || inspection === null) return;
    const restoreFocus = inspector.contains(document.activeElement);
    view?.inspectorClosed?.();
    inspection = null;
    render();
    if (restoreFocus) list.focus({ preventScroll: true });
  }

  function resetDocumentState(): void {
    leaveSelection();
    inspection = inspectedRecord = null;
    pendingInspection = null;
    pressing = false;
    if (heldTimer) timers.clearTimeout(heldTimer);
    heldTimer = 0;
    render();
  }

  function activateTab(tab: HTMLButtonElement): void {
    const id = tab.dataset.viewId;
    if (!kind || id === undefined || id === view?.id) return;
    ports.setViewId(kind, id);
    render();
  }

  lifetime.listen(tabs, "click", (event) => {
    const tab = event.target.closest<HTMLButtonElement>(".sheet-tab");
    if (tab) activateTab(tab);
  });
  lifetime.listen(tabs, "keydown", (event) => {
    const tab = event.target.closest<HTMLButtonElement>(".sheet-tab");
    if (!tab) return;
    const index = tabButtons.indexOf(tab);
    const length = tabButtons.length;
    let next: number;
    switch (event.key) {
      case "ArrowLeft": next = (index + length - 1) % length; break;
      case "ArrowRight": next = (index + 1) % length; break;
      case "Home": next = 0; break;
      case "End": next = length - 1; break;
      default: return;
    }
    const target = tabButtons[next];
    if (!target) return;
    event.preventDefault();
    activateTab(target);
    target.focus();
  });
  lifetime.listen(reset, "click", () => { view?.resetCols?.(); render(); });
  lifetime.listen(search, "input", render);
  lifetime.listen(clearSearch, "click", () => { search.value = ""; render(); search.focus(); });
  lifetime.listen(filter, "click", () => { view?.onOpenFilter?.(filter); });
  lifetime.listen(clearAll, "click", () => { search.value = ""; view?.onClearFilters?.(); ports.clearScope?.(); render(); search.focus(); });
  lifetime.listen(select, "click", () => { (exitSelect ?? startSelection)(); });
  lifetime.listen(csv, "click", () => { if (kind && view) ports.exportCsv?.(kind, view.id); });
  lifetime.listen(print, "click", () => { if (kind && view) ports.print?.(kind, view.id); });
  lifetime.listen(close, "click", closeInspector);
  lifetime.listen(sheet, "pointerdown", () => { pressing = true; }, true);
  lifetime.listen(window, "pointerup", endPress, true);
  lifetime.listen(window, "pointercancel", endPress, true);
  lifetime.listen(window, "blur", endPress);
  lifetime.release(() => {
    if (heldTimer) timers.clearTimeout(heldTimer);
    heldTimer = 0;
  });
  lifetime.listen(document, "keydown", (event) => {
    if (event.key !== "Escape" || event.isComposing || event.defaultPrevented || inspection === null) return;
    const focused = document.activeElement;
    if (focused && focused !== document.body && !sheet.contains(focused)) return;
    if (isEditing(focused)) return;
    event.preventDefault();
    closeInspector();
  });
  lifetime.release(() => {
    inspection = null;
    pendingInspection = null;
    sheet.remove();
  });
  render();

  function dispose(): void {
    lifetime.dispose();
    leaveSelection();
  }

  return { render, resetDocumentState, openInspector, closeInspector, inspectedId: () => inspection, dispose };
}
