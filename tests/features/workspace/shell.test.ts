import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { WorkspaceScope } from "../../../src/features/common/workspace-scope.ts";
import type { WorkspaceKind, WorkspaceRenderContext, WorkspaceShellPorts, WorkspaceView } from "../../../src/features/workspace/ports.ts";
import { createWorkspaceShell } from "../../../src/features/workspace/shell.ts";
import { jsdomWindow } from "../editing/jsdom.mjs";
import { fakeFade } from "../fake-fade.ts";
import { fakeAnimations } from "../fakes.ts";

function fixture(t: TestContext) {
  const window = jsdomWindow() as unknown as Window & typeof globalThis;
  const { document } = window;
  const host = document.createElement("section");
  document.body.append(host);

  let kind: WorkspaceKind | null = "production";
  let customColumns = false;
  let context: WorkspaceRenderContext | undefined;
  const ids = { production: "items", post: "items", packaging: "board" };
  const rendered: string[] = [];
  const viewChanges: [WorkspaceKind, string][] = [];
  const exportCalls: [string, WorkspaceKind, string][] = [];
  const selectExits: string[] = [];
  let resets = 0;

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
        const table = document.createElement("div");
        table.className = "stbl-wrap";
        table.append(row);
        list.append(table);
      }
    };
  }

  const items: WorkspaceView = {
    ...makeView("items", "Items"),
    count: () => 0,
    inspectItem: (body, id) => { body.textContent = `Editing ${id}`; },
    isColsCustom: () => customColumns,
    resetCols: () => { resets++; customColumns = false; },
    supportsSelect: true,
    onExitSelect: () => { selectExits.push("production"); },
    renderBulkBar: (bar) => { bar.textContent = "1 selected"; }
  };

  const postItems = { ...items, label: "Post items", onExitSelect: () => { selectExits.push("post"); } };
  const board: WorkspaceView = { ...makeView("board", "Board"), ownsScreen: true };
  const packaging = [board];
  const views = { production: [items, makeView("shoot", "Shoot")], post: [postItems], packaging };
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

  function key(target: EventTarget, value: string, options?: KeyboardEventInit): KeyboardEvent {
    const event = new window.KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true, ...options });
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
    document, window, host, ports, items, packaging, ids, rendered, viewChanges, exportCalls, selectExits,
    find, button, mount, key, input,
    setKind: (value: WorkspaceKind | null) => { kind = value; },
    customizeColumns: () => { customColumns = true; },
    resets: () => resets,
    context: () => { assert.ok(context); return context; }
  };
}

test("two views that own the screen keep their tabs and leave out the sheet's own buttons", (t) => {
  const f = fixture(t);
  const kit: WorkspaceView = { ...f.items, id: "publish", label: "Publish kit", ownsScreen: true };
  f.packaging.push(kit);
  f.setKind("packaging");
  const shell = f.mount();
  const buttons = () => [...f.find(".sheet-bar").querySelectorAll<HTMLElement>("button, input")].filter(el => !el.closest("[hidden]")).map(el => el.textContent);
  assert.equal(f.find(".sheet-bar").hidden, false);
  assert.deepEqual(buttons(), ["Board", "Publish kit"]);
  f.find('[data-view-id="publish"]').click();
  assert.equal(f.ids.packaging, "publish");
  shell.render();
  assert.deepEqual(buttons(), ["Board", "Publish kit"]);
  f.setKind("production");
  shell.render();
  assert.equal(f.button("Print").hidden, false);
});

test("a view that owns the screen hides the sheet toolbar and is drawn once while it stays, so its fields keep focus", (t) => {
  const f = fixture(t);
  f.setKind("packaging");
  const shell = f.mount();
  assert.equal(f.find(".sheet-bar").hidden, true);
  assert.equal(f.find(".sheet").classList.contains("is-owned"), true);
  assert.deepEqual(f.rendered, ["Board"]);
  const field = f.document.createElement("input");
  f.find(".sheet-list").append(field);
  field.focus();
  shell.render();
  shell.render();
  assert.deepEqual(f.rendered, ["Board"]);
  assert.equal(f.document.activeElement, field);
  f.setKind("production");
  shell.render();
  assert.equal(f.find(".sheet-bar").hidden, false);
  assert.equal(f.find(".sheet").classList.contains("is-owned"), false);
  assert.equal(f.find(".sheet-tabs").getAttribute("aria-label"), "Production views");
  f.setKind("packaging");
  shell.render();
  assert.deepEqual(f.rendered, ["Board", "Items", "Board"], "coming back draws the owned view again");
});

test("a print-only view keeps the tabs and Print but hides Search, CSV and the filter bar, and draws without the query", (t) => {
  const f = fixture(t);
  const shoot = f.ports.getViews("production")[1];
  assert.ok(shoot);
  shoot.printOnly = true;
  const shell = f.mount();
  f.input("kettle");
  assert.equal(f.find(".active-bar").hidden, false);
  f.ids.production = "shoot";
  shell.render();
  assert.equal(f.find(".sheet-bar").hidden, false);
  assert.equal(f.find(".sheet-search").hidden, true);
  assert.equal(f.button("CSV").hidden, true);
  assert.equal(f.button("Print").hidden, false);
  assert.equal(f.find(".active-bar").hidden, true);
  assert.equal(f.context().query, "");
  f.button("Print").click();
  assert.deepEqual(f.exportCalls, [["Print", "production", "shoot"]]);
  f.ids.production = "items";
  shell.render();
  assert.equal(f.find(".sheet-search").hidden, false);
  assert.equal(f.button("CSV").hidden, false);
  assert.equal(f.context().query, "kettle", "the search comes back on a view that takes it");
});

test("a redraw of the same view tells it before the list is cleared; a switch to another view does not", (t) => {
  const f = fixture(t);
  const calls: string[] = [];
  const log = (entry: string): void => { calls.push(entry); };
  f.items.beforeRedraw = () => { log("before:" + f.find(".sheet-list").childElementCount); };
  const shell = f.mount();
  assert.deepEqual(calls, [], "the first draw has nothing to redraw");
  shell.render();
  assert.deepEqual(calls, ["before:1"], "the old list is still in place when the view hears of the redraw");
  f.ids.production = "shoot";
  shell.render();
  f.ids.production = "items";
  shell.render();
  assert.deepEqual(calls, ["before:1"]);

  f.items.afterRedraw = () => { log("after"); };
  const draw = f.items.render;
  f.items.render = () => { throw new Error("redraw failed"); };
  assert.throws(() => shell.render(), /redraw failed/);
  f.items.render = draw;
  assert.deepEqual(calls, ["before:1", "before:1", "after"], "the view hears the redraw is over even when it throws");
});

test("a render asked for during a press in the sheet waits for the press to end, so the click lands on the row pressed", async (t) => {
  const f = fixture(t);
  const shell = f.mount();
  const settle = (): Promise<void> => new Promise((resolve) => { f.window.setTimeout(resolve, 0); });
  const press = (target: Element, type: string): void => { target.dispatchEvent(new f.window.Event(type, { bubbles: true })); };
  const row = f.find(".stbl-wrap button");
  const before = f.rendered.length;
  press(row, "pointerdown");
  shell.render();
  assert.equal(f.rendered.length, before, "nothing is rebuilt under the pointer");
  assert.ok(row.isConnected);
  press(row, "pointerup");
  row.click();
  assert.equal(f.rendered.length, before + 1, "the click's own render runs at once");
  assert.equal(shell.inspectedId(), "row-1");
  assert.equal(f.find(".sheet-insp-body").textContent, "Editing row-1");
  await settle();
  assert.equal(f.rendered.length, before + 1, "the held render is not run twice");

  const next = f.find(".stbl-wrap button");
  press(next, "pointerdown");
  shell.render();
  shell.render();
  assert.equal(f.rendered.length, before + 1);
  press(next, "pointercancel");
  assert.equal(f.rendered.length, before + 1);
  await settle();
  assert.equal(f.rendered.length, before + 2, "a held render runs once after the press ends with no click");

  press(f.find(".stbl-wrap button"), "pointerdown");
  shell.render();
  shell.dispose();
  press(f.window.document.body, "pointerup");
  await settle();
  assert.equal(f.rendered.length, before + 2, "nothing runs after dispose");
});

test("renders accessible tabs and preserves scroll only within the same view and workspace", (t) => {
  const f = fixture(t);
  const shell = f.mount();
  const tabs = f.find('[role="tablist"]');
  assert.equal(tabs.getAttribute("aria-label"), "Production views");
  const [items, shoot] = tabs.querySelectorAll<HTMLButtonElement>('[role="tab"]');
  assert.ok(items && shoot);
  assert.equal(items.getAttribute("aria-selected"), "true");
  assert.equal(items.querySelector(".sheet-tab-count"), null, "a zero count shows no badge");
  assert.equal(shoot.getAttribute("aria-selected"), "false");
  assert.equal(shoot.querySelector(".sheet-tab-count"), null);
  const list = f.find(".sheet-list");
  const table = f.find(".stbl-wrap");
  assert.equal(items.getAttribute("aria-controls"), list.id);
  assert.equal(list.getAttribute("aria-labelledby"), items.id);
  list.scrollTop = 80;
  list.scrollLeft = 10;
  table.scrollLeft = 120;
  shell.render();
  assert.equal(list.scrollTop, 80);
  assert.equal(list.scrollLeft, 10);
  assert.notEqual(f.find(".stbl-wrap"), table);
  assert.equal(f.find(".stbl-wrap").scrollLeft, 120);

  f.input("lens");
  shoot.click();
  assert.deepEqual(f.viewChanges, [["production", "shoot"]]);
  assert.equal(shoot.getAttribute("aria-selected"), "true");
  assert.equal(list.getAttribute("aria-labelledby"), shoot.id);
  assert.equal(list.textContent, "Shoot");
  assert.equal(f.context().query, "lens");
  assert.equal(list.scrollTop, 0);
  assert.equal(list.scrollLeft, 0);
  assert.equal(f.find(".stbl-wrap").scrollLeft, 0);

  shoot.focus();
  assert.equal(f.key(shoot, "ArrowRight").defaultPrevented, true);
  assert.equal(f.document.activeElement, items);
  assert.equal(items.getAttribute("aria-selected"), "true");
  list.scrollTop = 100;
  f.find(".stbl-wrap").scrollLeft = 220;
  f.setKind("post");
  shell.render();
  assert.equal(tabs.getAttribute("aria-label"), "Post views");
  assert.equal(list.scrollTop, 0);
  assert.equal(f.find(".stbl-wrap").scrollLeft, 0);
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

test("Escape leaves inspection open for editable fields, composition and handled key events", (t) => {
  const f = fixture(t);
  const notes = f.document.createElement("textarea");
  const choice = f.document.createElement("select");
  const editable = f.document.createElement("div");
  editable.setAttribute("contenteditable", "plaintext-only");
  editable.tabIndex = 0;
  f.items.inspectItem = (body) => { body.append(notes, choice, editable); };
  const shell = f.mount();
  shell.openInspector("row-1");

  for (const field of [f.find(".sheet-search input"), notes, choice, editable]) {
    field.focus();
    assert.equal(f.document.activeElement, field);
    assert.equal(f.key(field, "Escape").defaultPrevented, false);
    assert.equal(shell.inspectedId(), "row-1");
  }

  const close = f.button("Close inspector");
  close.focus();
  assert.equal(f.key(close, "Escape", { isComposing: true }).defaultPrevented, false);
  assert.equal(shell.inspectedId(), "row-1");
  close.addEventListener("keydown", (event) => { event.preventDefault(); }, { once: true });
  assert.equal(f.key(close, "Escape").defaultPrevented, true);
  assert.equal(shell.inspectedId(), "row-1");
  assert.equal(f.key(close, "Escape").defaultPrevented, true);
  assert.equal(shell.inspectedId(), null);
});

test("clears a deleted inspection before rendering the list", (t) => {
  const f = fixture(t);
  const items = new Set(["row-1"]);
  f.items.hasItem = (id) => items.has(id);
  assert.ok(f.items.inspectItem);
  const inspected = t.mock.fn(f.items.inspectItem);
  f.items.inspectItem = inspected;
  const shell = f.mount();
  shell.openInspector("row-1");
  assert.equal(f.context().inspectedId, "row-1");
  assert.equal(f.find(".sheet-insp-body").textContent, "Editing row-1");
  items.delete("row-1");
  shell.render();
  assert.equal(f.context().inspectedId, null);
  assert.equal(shell.inspectedId(), null);
  assert.equal(f.host.querySelector(".sheet-insp"), null);
  assert.equal(inspected.mock.callCount(), 1);
});

for (const refreshInPlace of [false, true]) {
  test(`preserves the inspector draft and selection ${refreshInPlace ? "with" : "without"} an in-place refresh callback`, (t) => {
    const f = fixture(t);
    f.items.inspectItem = (body, id) => {
      const status = f.document.createElement("span");
      status.textContent = id;
      const notes = f.document.createElement("input");
      notes.value = "Saved notes";
      body.append(status, notes);
    };
    if (refreshInPlace) {
      f.items.refreshInspector = (body, id) => {
        const status = body.querySelector("span");
        assert.ok(status);
        status.textContent = `Updated ${id}`;
      };
    }
    const shell = f.mount();
    shell.openInspector("row-1");
    const notes = f.find(".sheet-insp-body input");
    assert.ok(notes instanceof f.window.HTMLInputElement);
    notes.focus();
    notes.value = "Draft notes";
    notes.setSelectionRange(2, 6, "backward");
    shell.render();
    assert.equal(f.document.activeElement, notes);
    assert.equal(notes.value, "Draft notes");
    assert.deepEqual([notes.selectionStart, notes.selectionEnd, notes.selectionDirection], [2, 6, "backward"]);
    assert.equal(f.find(".sheet-insp-body span").textContent, refreshInPlace ? "Updated row-1" : "row-1");

    shell.openInspector("row-2");
    assert.notEqual(f.find(".sheet-insp-body input"), notes);
    assert.equal(f.find(".sheet-insp-body span").textContent, "row-2");
  });
}

test("toggles selection and the bulk bar, and leaves selection on view and workspace switches", (t) => {
  const f = fixture(t);
  const shell = f.mount();
  f.button("Select").click();
  assert.equal(f.context().selectMode, true);
  assert.equal(f.find(".bulk-bar").textContent, "1 selected");
  f.button("Done").click();
  assert.equal(f.context().selectMode, false);
  assert.equal(f.host.querySelector(".bulk-bar"), null);
  assert.deepEqual(f.selectExits, ["production"]);

  f.button("Select").click();
  f.button("Shoot").click();
  assert.equal(f.context().selectMode, false);
  assert.equal(f.button("Select").hidden, true);
  assert.equal(f.host.querySelector(".bulk-bar"), null);
  assert.deepEqual(f.selectExits, ["production", "production"]);
  f.ids.production = "items";
  shell.render();
  f.button("Select").click();
  f.setKind("post");
  shell.render();
  assert.equal(f.context().selectMode, false);
  assert.equal(f.button("Select").hidden, false);
  assert.equal(f.host.querySelector(".bulk-bar"), null);
  assert.deepEqual(f.selectExits, ["production", "production", "production"]);
  f.button("Select").click();
  shell.dispose();
  shell.dispose();
  assert.deepEqual(f.selectExits, ["production", "production", "production", "post"]);
});

test("bulk actions can end selection once and retained callbacks cannot end a new selection", (t) => {
  const f = fixture(t);
  f.items.renderBulkBar = (bar, { exitSelect }) => {
    const apply = f.document.createElement("button");
    apply.textContent = "Apply to selection";
    apply.onclick = exitSelect;
    bar.append(apply);
  };
  f.mount();
  f.button("Select").click();
  const apply = f.button("Apply to selection");
  apply.click();
  assert.equal(f.context().selectMode, false);
  assert.equal(f.host.querySelector(".bulk-bar"), null);
  assert.deepEqual(f.selectExits, ["production"]);
  f.button("Select").click();
  apply.click();
  assert.equal(f.context().selectMode, true);
  assert.deepEqual(f.selectExits, ["production"]);
});

test("routes CSV and Print to the current view and clears the active search", (t) => {
  const f = fixture(t);
  const shell = f.mount();
  f.input("cable");
  assert.match(f.find(".active-bar").textContent ?? "", /cable/);
  f.button("Clear search").click();
  assert.equal(f.context().query, "");
  f.input("adapter");
  f.button("Clear search and filters").click();
  assert.equal(f.context().query, "");
  assert.equal(f.find(".active-bar").hidden, true);

  f.button("CSV").click();
  f.button("Shoot").click();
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

test("switching tabs inside one workspace glides the list toward the tab's side; data, search and workspace changes do not", (t) => {
  const f = fixture(t);
  const motion = fakeAnimations(f.window);
  const shell = f.mount();
  const list = f.find(".sheet-list");
  const tabRuns = () => motion.played.filter((run) => run.id === "sheet-tab");
  assert.deepEqual(tabRuns(), [], "the first render does not animate");
  f.button("Shoot").click();
  assert.equal(tabRuns().length, 1);
  assert.equal(tabRuns()[0]?.target, list);
  assert.deepEqual(tabRuns()[0]?.keyframes, [{ opacity: 0.4, transform: "translate3d(8px, 0, 0)" }, { opacity: 1, transform: "translate3d(0, 0, 0)" }]);
  assert.deepEqual(tabRuns()[0]?.options, { duration: 150, easing: "cubic-bezier(0.16, 1, 0.3, 1)" });
  f.find('[role="tab"][data-view-id="items"]').click();
  assert.equal(tabRuns().length, 2);
  assert.equal(tabRuns()[0]?.cancelled, true, "a new switch cancels the glide still running");
  assert.equal(tabRuns()[1]?.keyframes[0]?.transform, "translate3d(-8px, 0, 0)");
  motion.clear();
  shell.render();
  f.input("Ite");
  f.input("");
  f.find(".stbl-wrap button").click();
  shell.closeInspector();
  f.setKind("post");
  shell.render();
  f.setKind("production");
  shell.render();
  assert.deepEqual(tabRuns(), []);
});

test("with reduced motion a tab switch only settles opacity", (t) => {
  const f = fixture(t);
  const motion = fakeAnimations(f.window, true);
  f.mount();
  f.button("Shoot").click();
  const run = motion.played.find((item) => item.id === "sheet-tab");
  assert.deepEqual(run?.keyframes, [{ opacity: 0.75 }, { opacity: 1 }]);
  assert.deepEqual(run?.options, { duration: 90, easing: "ease-out" });
});

test("the inspector glides in when it opens from closed, and not while it stays open", (t) => {
  const f = fixture(t);
  const motion = fakeAnimations(f.window);
  const shell = f.mount();
  const inspectorRuns = () => motion.played.filter((run) => run.id === "sheet-insp");
  shell.openInspector("row-1");
  const inspector = f.find(".sheet-insp");
  assert.equal(inspectorRuns().length, 1);
  assert.equal(inspectorRuns()[0]?.target, inspector);
  assert.deepEqual(inspectorRuns()[0]?.keyframes, [{ opacity: 0.6, transform: "translate3d(12px, 0, 0)" }, { opacity: 1, transform: "translate3d(0, 0, 0)" }]);
  assert.deepEqual(inspectorRuns()[0]?.options, { duration: 170, easing: "cubic-bezier(0.16, 1, 0.3, 1)" });
  shell.openInspector("row-2");
  shell.render();
  assert.equal(inspectorRuns().length, 1, "moving between rows keeps the open inspector still");
  shell.closeInspector();
  assert.equal(inspectorRuns()[0]?.cancelled, true, "closing cancels a glide still running");
  shell.openInspector("row-1");
  assert.equal(inspectorRuns().length, 2);
});
test("a closed inspector is gone at once and leaves a picture that nothing can find or use until its fade ends", async (t) => {
  const f = fixture(t);
  const proto = f.window.Element.prototype;
  const fades: ReturnType<typeof fakeFade>[] = [];
  let fading = true;
  Object.defineProperty(proto, "getAnimations", { configurable: true, value: function (this: Element) {
    if (!fading || !this.classList.contains("sheet-insp-leaving")) return [];
    fades.push(fakeFade(this));
    return this.getAnimations();
  } });
  f.items.inspectItem = (body) => {
    body.innerHTML = '<textarea id="note" name="note" data-id="r1" data-key="k" data-field="notes"></textarea><select><option>A</option><option>B</option></select>';
    (body.querySelector("select") as HTMLSelectElement).selectedIndex = 1;
  };
  const shell = f.mount();
  const split = f.find(".sheet-split");
  const picture = () => split.querySelector<HTMLElement>(".sheet-insp-leaving");
  shell.openInspector("row-1");
  shell.closeInspector();
  assert.equal(split.querySelector(".sheet-insp"), null);
  const left = picture();
  assert.ok(left);
  assert.deepEqual([left.inert, left.getAttribute("aria-hidden")], [true, "true"]);
  assert.equal(left.querySelector('[id="note"], [name], [data-id], [data-key]'), null);
  assert.equal(left.querySelector("select")?.selectedIndex, 1);
  await fades[0]?.end();
  assert.equal(picture(), null);
  shell.openInspector("row-1");
  shell.closeInspector();
  assert.ok(picture());
  shell.openInspector("row-1");
  assert.equal(picture(), null, "opening again drops the picture");
  assert.ok(split.querySelector(".sheet-insp"));
  f.button("Shoot").click();
  assert.equal(picture(), null, "a tab switch takes the inspector straight out");
  fading = false;
  f.find('[role="tab"][data-view-id="items"]').click();
  shell.openInspector("row-1");
  shell.closeInspector();
  assert.equal(picture(), null, "with no fade running nothing stays behind");
});

test("a beat filter shows as a badge beside Clear, reaches every view, and Clear drops it", (t) => {
  const f = fixture(t);
  let scope: WorkspaceScope | null = { kind: "beat", id: "r6", label: "Beat A.6", rowIds: new Set(["r6"]) };
  let clears = 0;
  f.ports.getScope = () => scope;
  f.ports.clearScope = () => { clears++; scope = null; };
  const shell = f.mount();
  assert.equal(f.find(".active-bar").hidden, false);
  assert.equal(f.find(".sheet-scope").textContent, "Beat A.6");
  assert.equal(f.find(".sheet-scope").hidden, false);
  assert.equal(f.button("Clear search and filters").disabled, false);
  assert.deepEqual([...(f.context().scope?.rowIds ?? [])], ["r6"]);
  f.ids.production = "shoot";
  shell.render();
  assert.equal(f.rendered.at(-1), "Shoot");
  assert.equal(f.context().scope?.label, "Beat A.6");
  f.button("Clear search and filters").click();
  assert.equal(clears, 1);
  assert.equal(f.context().scope, null);
  assert.equal(f.find(".active-bar").hidden, true);
  assert.equal(f.find(".sheet-scope").hidden, true);
});

test("a filter that leaves the inspected item out closes the inspector", (t) => {
  const f = fixture(t);
  let scope: WorkspaceScope | null = null;
  f.ports.getScope = () => scope;
  f.items.hasItem = (id, given) => id === "row-1" && (!given || given.rowIds.has("r1"));
  const shell = f.mount();
  shell.openInspector("row-1");
  assert.equal(shell.inspectedId(), "row-1");
  scope = { kind: "beat", id: "r1", label: "Beat A.1", rowIds: new Set(["r1"]) };
  shell.render();
  assert.equal(shell.inspectedId(), "row-1");
  scope = { kind: "scene", id: "r2", label: "Scene B", rowIds: new Set(["r2", "r3"]) };
  shell.render();
  assert.equal(shell.inspectedId(), null);
  assert.equal(f.host.querySelector(".sheet-insp"), null);
});