import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { WorkspaceKind, WorkspaceRenderContext, WorkspaceShellPorts, WorkspaceView } from "../../../src/features/workspace/ports.ts";
import { createWorkspaceShell } from "../../../src/features/workspace/shell.ts";
import { jsdomWindow } from "../editing/jsdom.mjs";

function fixture(t: TestContext) {
  const window = jsdomWindow() as unknown as Window & typeof globalThis;
  const { document } = window;
  const host = document.createElement("section");
  document.body.append(host);

  let kind: WorkspaceKind | null = "production";
  let customColumns = false;
  let filterSummary: string | null = null;
  let context: WorkspaceRenderContext | undefined;
  const ids = { production: "items", post: "items" };
  const rendered: string[] = [];
  const viewChanges: [WorkspaceKind, string][] = [];
  const exportCalls: [string, WorkspaceKind, string][] = [];
  const filterAnchors: HTMLElement[] = [];
  let resets = 0;
  let filterClears = 0;

  function makeView(id: string, label: string): WorkspaceView {
    return {
      id,
      label,
      render(list, ctx) {
        rendered.push(label);
        context = ctx;
        const row = document.createElement("button");
        row.textContent = label;
        row.onclick = () => ctx.openInspector("row-1");
        list.append(row);
      }
    };
  }

  const items: WorkspaceView = {
    ...makeView("items", "Items"),
    count: () => 0,
    inspect: (body, id) => { body.textContent = `Editing ${id}`; },
    isColsCustom: () => customColumns,
    resetCols: () => { resets++; customColumns = false; },
    supportsSelect: true,
    renderBulkBar: (bar) => { bar.textContent = "1 selected"; },
    filterSummary: () => filterSummary,
    onOpenFilter: (anchor) => { filterAnchors.push(anchor); },
    onClearFilters: () => { filterClears++; filterSummary = null; }
  };

  const views = { production: [items, makeView("shoot", "Shoot")], post: [{ ...items, label: "Post items" }] };
  const ports: WorkspaceShellPorts = {
    host,
    getKind: () => kind,
    getViewId: (current) => ids[current],
    setViewId: (current, id) => { viewChanges.push([current, id]); ids[current] = id; },
    getViews: (current) => views[current],
    exportCsv: (current, id) => { exportCalls.push(["CSV", current, id]); },
    print: (current, id) => { exportCalls.push(["Print", current, id]); }
  };

  function find(selector: string): HTMLElement {
    const found = host.querySelector<HTMLElement>(selector);
    assert.ok(found, selector);
    return found;
  }

  function button(label: string): HTMLButtonElement {
    const found = [...host.querySelectorAll("button")].find((node) => (node.getAttribute("aria-label") ?? node.textContent) === label);
    assert.ok(found, label);
    return found;
  }

  function mount() {
    const shell = createWorkspaceShell(ports);
    t.after(() => shell.dispose());
    return shell;
  }

  function key(target: EventTarget, value: string): KeyboardEvent {
    const event = new window.KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    return event;
  }

  function input(value: string): HTMLInputElement {
    const search = find("input[type=search]");
    assert.ok(search instanceof window.HTMLInputElement);
    search.value = value;
    search.dispatchEvent(new window.Event("input", { bubbles: true }));
    return search;
  }

  t.after(() => window.close());
  return {
    document, window, host, ports, ids, rendered, viewChanges, exportCalls, filterAnchors,
    find, button, mount, key, input,
    setKind: (value: WorkspaceKind | null) => { kind = value; },
    customizeColumns: () => { customColumns = true; },
    setFilter: (value: string) => { filterSummary = value; },
    resets: () => resets,
    filterClears: () => filterClears,
    context: () => { assert.ok(context); return context; }
  };
}

test("renders accessible tabs and preserves scroll only within the same view and workspace", (t) => {
  const f = fixture(t);
  const shell = f.mount();
  const tabs = f.find('[role="tablist"]');
  assert.equal(tabs.getAttribute("aria-label"), "Production views");
  const [items, shoot] = tabs.querySelectorAll<HTMLButtonElement>('[role="tab"]');
  assert.ok(items && shoot);
  assert.equal(items.getAttribute("aria-selected"), "true");
  assert.equal(items.querySelector(".sheet-tab-count")?.textContent, "0");
  assert.equal(shoot.getAttribute("aria-selected"), "false");
  assert.equal(shoot.querySelector(".sheet-tab-count"), null);
  const list = f.find(".sheet-list");
  assert.equal(items.getAttribute("aria-controls"), list.id);
  assert.equal(list.getAttribute("aria-labelledby"), items.id);
  list.scrollTop = 80;
  list.scrollLeft = 10;
  shell.render();
  assert.equal(list.scrollTop, 80);
  assert.equal(list.scrollLeft, 10);

  f.input("lens");
  shoot.click();
  assert.deepEqual(f.viewChanges, [["production", "shoot"]]);
  assert.equal(shoot.getAttribute("aria-selected"), "true");
  assert.equal(list.getAttribute("aria-labelledby"), shoot.id);
  assert.equal(list.textContent, "Shoot");
  assert.equal(f.context().query, "lens");
  assert.equal(list.scrollTop, 0);
  assert.equal(list.scrollLeft, 0);

  shoot.focus();
  assert.equal(f.key(shoot, "ArrowRight").defaultPrevented, true);
  assert.equal(f.document.activeElement, items);
  assert.equal(items.getAttribute("aria-selected"), "true");
  list.scrollTop = 100;
  f.setKind("post");
  shell.render();
  assert.equal(tabs.getAttribute("aria-label"), "Post views");
  assert.equal(list.scrollTop, 0);
  assert.equal(f.context().query, "");
  f.setKind(null);
  shell.render();
  assert.equal(f.find(".sheet").hidden, true);
  assert.equal(list.childElementCount, 0);
});

test("keeps the search input focused and its selection intact through input and refresh", (t) => {
  const f = fixture(t);
  const shell = f.mount();
  const search = f.find("input");
  assert.ok(search instanceof f.window.HTMLInputElement);
  search.focus();
  search.value = "camera lens";
  search.setSelectionRange(3, 5, "backward");
  search.dispatchEvent(new f.window.Event("input", { bubbles: true }));
  assert.equal(f.context().query, "camera lens");
  assert.equal(f.find(".active-bar").hidden, false);
  assert.match(f.find(".active-bar").textContent ?? "", /camera lens/);
  shell.render();
  assert.equal(f.find("input"), search);
  assert.equal(f.document.activeElement, search);
  assert.deepEqual([search.selectionStart, search.selectionEnd, search.selectionDirection], [3, 5, "backward"]);
  f.button("Clear search").click();
  assert.equal(f.context().query, "");
  assert.equal(f.button("Clear search").hidden, true);
  assert.equal(f.find(".active-bar").hidden, true);
  assert.equal(f.document.activeElement, search);
});

test("resets custom columns and refreshes the button state", (t) => {
  const f = fixture(t);
  const shell = f.mount();
  const reset = f.button("Reset columns");
  assert.equal(reset.hidden, true);
  f.customizeColumns();
  shell.render();
  assert.equal(reset.hidden, false);
  reset.click();
  assert.equal(f.resets(), 1);
  assert.equal(reset.hidden, true);
});

test("opens the inspector through the view and closes it by button, Escape and navigation", (t) => {
  const f = fixture(t);
  const shell = f.mount();
  assert.equal(f.host.querySelector(".sheet-insp"), null);
  const row = f.find(".sheet-list button");
  row.focus();
  row.click();
  const inspector = f.find("aside.sheet-insp");
  const close = f.button("Close inspector");
  assert.equal(shell.inspectedId(), "row-1");
  assert.equal(f.context().inspectedId, "row-1");
  assert.equal(inspector.querySelector("h2")?.textContent, "Inspector");
  assert.equal(f.find(".sheet-insp-body").textContent, "Editing row-1");
  assert.equal(f.document.activeElement, close);
  close.click();
  assert.equal(f.document.activeElement, f.find(".sheet-list"));
  assert.equal(shell.inspectedId(), null);
  assert.equal(f.host.querySelector(".sheet-insp"), null);

  shell.openInspector("second");
  assert.equal(f.key(f.document, "Escape").defaultPrevented, true);
  assert.equal(shell.inspectedId(), null);
  assert.equal(f.key(f.document, "Escape").defaultPrevented, false);
  shell.openInspector("third");
  f.button("Shoot").click();
  assert.equal(shell.inspectedId(), null);
  shell.openInspector("no-inspector");
  assert.equal(f.host.querySelector(".sheet-insp"), null);
  assert.equal(shell.inspectedId(), null);
  f.ids.production = "items";
  shell.render();
  shell.openInspector("fourth");
  f.setKind("post");
  shell.render();
  assert.equal(f.host.querySelector(".sheet-insp"), null);
  assert.equal(shell.inspectedId(), null);
});

test("toggles selection and the bulk bar, and leaves selection on view and workspace switches", (t) => {
  const f = fixture(t);
  const shell = f.mount();
  f.button("Select").click();
  assert.equal(f.context().selectMode, true);
  assert.equal(f.find(".bulk-bar").textContent, "1 selected");
  f.button("Done").click();
  assert.equal(f.context().selectMode, false);
  assert.equal(f.host.querySelector(".bulk-bar"), null);

  f.button("Select").click();
  f.button("Shoot").click();
  assert.equal(f.context().selectMode, false);
  assert.equal(f.button("Select").hidden, true);
  assert.equal(f.host.querySelector(".bulk-bar"), null);
  f.ids.production = "items";
  shell.render();
  f.button("Select").click();
  f.setKind("post");
  shell.render();
  assert.equal(f.context().selectMode, false);
  assert.equal(f.button("Select").hidden, false);
  assert.equal(f.host.querySelector(".bulk-bar"), null);
});

test("routes CSV, Print and Filter to the current view and clears active search and filters", (t) => {
  const f = fixture(t);
  const shell = f.mount();
  const filter = f.button("Filter");
  const dot = f.find(".sheet-filter-dot");
  assert.equal(dot.hidden, true);
  filter.click();
  assert.deepEqual(f.filterAnchors, [filter]);
  f.setFilter("Assigned to Sam");
  shell.render();
  assert.equal(dot.hidden, false);
  f.input("cable");
  assert.match(f.find(".active-bar").textContent ?? "", /cable.+Assigned to Sam/);
  f.button("Clear search").click();
  assert.equal(f.filterClears(), 0);
  assert.equal(dot.hidden, false);
  f.input("adapter");
  f.button("Clear search and filters").click();
  assert.equal(f.filterClears(), 1);
  assert.equal(f.context().query, "");
  assert.equal(f.find(".active-bar").hidden, true);
  assert.equal(dot.hidden, true);

  f.button("CSV").click();
  f.button("Shoot").click();
  assert.equal(filter.hidden, true);
  f.button("Print").click();
  f.setKind("post");
  shell.render();
  f.button("CSV").click();
  assert.deepEqual(f.exportCalls, [["CSV", "production", "items"], ["Print", "production", "shoot"], ["CSV", "post", "items"]]);
});

test("falls back to the first available view and disables unavailable export actions", (t) => {
  const f = fixture(t);
  f.ids.production = "unknown";
  delete f.ports.exportCsv;
  delete f.ports.print;
  f.mount();
  assert.deepEqual(f.rendered, ["Items"]);
  assert.equal(f.button("CSV").disabled, true);
  assert.equal(f.button("Print").disabled, true);
  assert.deepEqual(f.viewChanges, []);
});

test("dispose removes the document listener and makes retained controls and handles inert", (t) => {
  const f = fixture(t);
  const add = t.mock.method(f.document, "addEventListener");
  const remove = t.mock.method(f.document, "removeEventListener");
  const shell = f.mount();
  const csv = f.button("CSV");
  const shoot = f.button("Shoot");
  const search = f.find("input");
  shell.openInspector("row-1");
  const listener = add.mock.calls.find(({ arguments: args }) => args[0] === "keydown");
  assert.ok(listener);
  const rendered = f.rendered.length;
  shell.dispose();
  shell.dispose();
  assert.equal(remove.mock.calls.filter(({ arguments: args }) => args[0] === "keydown" && args[1] === listener.arguments[1]).length, 1);
  assert.equal(f.host.childElementCount, 0);
  assert.equal(f.key(f.document, "Escape").defaultPrevented, false);
  csv.click();
  shoot.click();
  search.dispatchEvent(new f.window.Event("input", { bubbles: true }));
  shell.render();
  shell.openInspector("late");
  assert.equal(shell.inspectedId(), null);
  assert.equal(f.rendered.length, rendered);
  assert.deepEqual(f.exportCalls, []);
  assert.deepEqual(f.viewChanges, []);
});
