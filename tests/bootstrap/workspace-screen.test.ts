import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createWorkspace } from "../../src/application/workspace.ts";
import { deriveDocumentNumbering } from "../../src/core/document/numbering.ts";
import type { ValidatedDocument } from "../../src/core/document/validated.ts";
import { migrateRows } from "../../src/core/migrate.ts";
import { fakeMigration } from "../core/migrate-ports.ts";
import type { WorkspaceId } from "../../src/application/workspace.ts";
import {
  POST_VIEW_ORDER, PRODUCTION_VIEW_ORDER, createWorkspaceScreen, orderedViews, workspaceExport, workspacePrint
} from "../../src/bootstrap/wiring/workspace-screen.ts";
import { createSidePanels } from "../../src/features/panels/side-panels.ts";
import type { WorkspaceKind, WorkspaceShellPorts, WorkspaceView } from "../../src/features/workspace/ports.ts";
import { createWorkspaceShell } from "../../src/features/workspace/shell.ts";
import { jsdomWindow } from "../features/editing/jsdom.mjs";
import { createProductionSheetViews } from "../../src/features/tags/sheet.ts";
import { click, sheetFixture } from "../features/tags/sheet-support.ts";

function scriptOf(ids: readonly string[], sections: readonly object[] = []): ValidatedDocument {
  return migrateRows({ title: "Scoped", rows: ids.map((id) => ({ id, audioText: id })), sections }, fakeMigration().ports);
}

const ITEM_ROWS: Readonly<Record<string, string>> = { "shot-1": "r1", "prop kettle": "r2", "sound gulls": "r3" };

function view(id: string, label: string, items: readonly string[] = [], log: string[] = []): WorkspaceView {
  return {
    id,
    label,
    render: (host, ctx) => { log.push(id); host.textContent = label + (ctx.scope ? " for " + [...ctx.scope.rowIds].join(",") : ""); },
    hasItem: (item, scope) => items.includes(item) && (!scope || scope.rowIds.has(ITEM_ROWS[item] ?? "")),
    inspectItem: (host, item) => { host.textContent = label + ":" + item; }
  };
}

function fixture(t: TestContext) {
  const window = jsdomWindow() as unknown as Window & typeof globalThis;
  const { document } = window;
  document.body.innerHTML = '<div id="root"><div id="rows"></div><section id="workspace" class="ws-sheet-root" hidden aria-label="Workspace"></section></div>' +
    '<div id="beat-panel" hidden></div><div id="comments-panel" hidden></div>';
  const host = document.getElementById("workspace") as HTMLElement;
  let writer = false;
  const writerListeners = new Set<() => void>();
  const savedViews = new Map<WorkspaceId, string>();
  const workspace = createWorkspace({
    writerOpen: () => writer,
    onWriterChange: (listener) => { writerListeners.add(listener); return () => { writerListeners.delete(listener); }; },
    readView: (of) => savedViews.get(of) ?? null,
    saveView: (of, id) => { savedViews.set(of, id); }
  });
  const rendered: string[] = [];
  const viewCalls: WorkspaceKind[] = [];
  const production = orderedViews([
    view("packing", "Packing", [], rendered), view("people", "People", [], rendered), view("broll", "B-roll", ["shot-1"], rendered),
    view("shoot", "Shoot", [], rendered), view("items", "Items", ["prop kettle"], rendered), view("prep", "Prep", [], rendered)
  ], PRODUCTION_VIEW_ORDER);
  const post = orderedViews([
    view("assets", "Assets & paths", [], rendered), view("sound", "Music & SFX", ["sound gulls"], rendered),
    view("vfx", "VFX & graphics", [], rendered), view("all", "All post", ["sound gulls"], rendered)
  ], POST_VIEW_ORDER);
  const packaging: WorkspaceView[] = [{ ...view("board", "Packaging board", [], rendered), ownsScreen: true }];
  const log: string[] = [];
  let shellRenders = 0;
  const panels = createSidePanels(document, {
    ids: ["beat-panel", "comments-panel"],
    buttons: [],
    readWidth: () => 360,
    holdPlace: () => { screen.close(); },
    opening: () => {}
  });
  let doc: ValidatedDocument | null = scriptOf(["r1", "r2", "r3"], [
    { id: "s1", name: "Intro", firstSceneId: "r1" }, { id: "s2", name: "Outro", firstSceneId: "r3" }
  ]);
  const replaced = new Set<() => void>();
  let scopeChanges = 0;
  const screen = createWorkspaceScreen({
    closeFind() {},
    keepScriptPlace: () => { log.push("keep"); return () => { log.push("back"); }; },
    host,
    workspace,
    document: {
      current: () => doc,
      numbering: () => deriveDocumentNumbering(doc ?? { rows: [] }),
      onReplaced: (listener) => { replaced.add(listener); return () => { replaced.delete(listener); }; }
    },
    scopeChanged: () => { scopeChanges++; },
    views: (kind) => { viewCalls.push(kind); return kind === "production" ? production : kind === "post" ? post : packaging; },
    panels: { closeAll: () => { log.push("closeAll"); panels.closeAll(); } },
    writer: { isOpen: () => writer, close: () => { log.push("closeWriter"); setWriter(false); } },
    exportCsv: (kind, id) => { log.push("csv " + kind + " " + id); },
    print: (kind, id) => { log.push("print " + kind + " " + id); },
    shell: (ports: WorkspaceShellPorts) => {
      const made = createWorkspaceShell(ports);
      return { ...made, render: () => { shellRenders++; made.render(); } };
    }
  });
  const stopPage = panels.registerPage("workspace", () => { screen.close(); });
  function setWriter(open: boolean): void {
    writer = open;
    for (const listener of [...writerListeners]) listener();
  }
  t.after(() => { stopPage(); screen.dispose(); workspace.dispose(); window.close(); });
  const tabs = (): string => Array.from(host.querySelectorAll(".sheet-tab")).map((tab) => tab.firstChild?.textContent ?? "").join("|");
  const selected = (): string => host.querySelector('.sheet-tab[aria-selected="true"]')?.getAttribute("data-view-id") ?? "";
  function replaceDocument(next: ValidatedDocument | null): void {
    doc = next;
    for (const listener of [...replaced]) listener();
  }
  return {
    window, document, host, workspace, screen, panels, log, rendered, viewCalls, savedViews, tabs, selected, setWriter, replaceDocument,
    scopeChanges: (): number => scopeChanges,
    applyEdit: (next: ValidatedDocument) => { doc = next; screen.render(); },
    badge: (): string | null => {
      const bar = host.querySelector<HTMLElement>(".active-bar");
      const scope = host.querySelector<HTMLElement>(".sheet-scope");
      return bar && !bar.hidden && scope && !scope.hidden ? scope.textContent : null;
    },
    shellRenders: (): number => shellRenders,
    shown: (): boolean => !host.hidden && document.body.classList.contains("ws-sheet")
  };
}

test("the views come in the approved tab order, whatever order the features hand them over", (t) => {
  const f = fixture(t);
  f.screen.open("production");
  assert.equal(f.tabs(), "Items|B-roll|Prep|Shoot|People|Packing");
  f.screen.open("post");
  assert.equal(f.tabs(), "All post|VFX & graphics|Music & SFX|Assets & paths");
  assert.deepEqual(orderedViews([view("extra", "Extra"), view("prep", "Prep"), view("items", "Items")], PRODUCTION_VIEW_ORDER).map((v) => v.id), ["items", "prep"]);
});

test("Production lands on Overview, first in the tabs, until another view is chosen and remembered", (t) => {
  const h = sheetFixture();
  const host = h.win.document.createElement("section");
  h.win.document.body.append(host);
  const saved = new Map<WorkspaceId, string>();
  const workspace = createWorkspace({
    writerOpen: () => false, onWriterChange: () => () => {}, readView: (of) => saved.get(of) ?? null, saveView: (of, id) => { saved.set(of, id); }
  });
  const set = createProductionSheetViews(h.ports);
  const views = orderedViews([...set.views, view("broll", "B-roll")], PRODUCTION_VIEW_ORDER);
  const screen = createWorkspaceScreen({
    host, workspace, document: h.document.document, scopeChanged() {}, views: () => views,
    closeFind() {}, keepScriptPlace: () => () => {}, panels: { closeAll() {} }, writer: { isOpen: () => false, close() {} },
    exportCsv() {}, print() {}, shell: createWorkspaceShell
  });
  t.after(() => { screen.dispose(); set.dispose(); workspace.dispose(); h.win.close(); });
  const tabs = () => [...host.querySelectorAll(".sheet-tab")].map((tab) => tab.firstChild?.textContent ?? "").join("|");
  const selected = () => host.querySelector('.sheet-tab[aria-selected="true"]')?.getAttribute("data-view-id");
  screen.open("production");
  assert.equal(tabs(), "Overview|Items|B-roll|Prep|Shoot|People|Packing");
  assert.equal(selected(), "overview");
  assert.ok(host.querySelector(".tag-sheet-overview .ov-ledger"));
  assert.equal(host.querySelector<HTMLElement>(".sheet-search")?.hidden, true);
  click(host.querySelector('.sheet-tab[data-view-id="packing"]'));
  assert.equal(selected(), "packing");
  screen.close();
  screen.open("production");
  assert.equal(selected(), "packing");
  assert.equal(saved.get("production"), "packing");
});

test("Packaging opens as a workspace of its own, follows the workspace owner and takes no rundown filter", (t) => {
  const f = fixture(t);
  f.screen.open("production");
  f.screen.open("packaging");
  assert.equal(f.shown(), true);
  assert.equal(f.workspace.current(), "packaging");
  assert.equal(f.host.querySelector<HTMLElement>(".sheet-bar")?.hidden, true);
  assert.equal(f.host.querySelector(".sheet-list")?.textContent, "Packaging board");
  assert.equal(f.screen.selectBeat("r1"), false);
  assert.equal(f.badge(), null);
  f.workspace.set("post");
  assert.equal(f.shown(), true);
  assert.equal(f.selected(), "all");
  f.workspace.set("packaging");
  assert.equal(f.host.querySelector(".sheet-list")?.textContent, "Packaging board");
  f.workspace.set("split");
  assert.equal(f.shown(), false);
});

test("opening a workspace closes the writer and every side panel, then fills the page", (t) => {
  const f = fixture(t);
  f.panels.open("beat-panel");
  f.setWriter(true);
  assert.equal(f.workspace.current(), "write");
  f.screen.open("production", "broll");
  assert.deepEqual(f.log, ["closeWriter", "keep", "closeAll"]);
  assert.equal(f.document.getElementById("beat-panel")?.hidden, true);
  assert.equal(f.document.body.classList.contains("panel-open"), false);
  assert.equal(f.shown(), true);
  assert.equal(f.workspace.current(), "production");
  assert.equal(f.savedViews.get("production"), "broll");
  assert.equal(f.selected(), "broll");
  assert.equal(f.host.hasAttribute("role"), false);
  assert.equal(f.host.hasAttribute("aria-modal"), false);
});

test("the place in the script is kept on the way out of Split and restored once, and dropped with the script", (t) => {
  const f = fixture(t);
  f.screen.open("post");
  f.screen.open("production");
  f.screen.close();
  f.screen.close();
  assert.deepEqual(f.log.filter((entry) => entry === "keep" || entry === "back"), ["keep", "back"]);
  f.screen.open("post");
  f.replaceDocument(scriptOf(["r9"], []));
  f.screen.close();
  assert.deepEqual(f.log.filter((entry) => entry === "back"), ["back"]);
});

test("closing goes back to Split, and closing again changes nothing", (t) => {
  const f = fixture(t);
  f.screen.open("post");
  f.screen.close();
  assert.equal(f.shown(), false);
  assert.equal(f.host.hidden, true);
  assert.equal(f.workspace.stored(), "split");
  assert.equal(f.host.querySelector(".sheet")?.hasAttribute("hidden"), true);
  const renders = f.shellRenders();
  f.screen.close();
  assert.equal(f.shellRenders(), renders);
  assert.equal(f.workspace.stored(), "split");
});

test("leaving a workspace settles the page's padding while transitions are held off, then lets them run again", (t) => {
  const f = fixture(t);
  f.screen.open("production");
  const body = f.document.body;
  const settled: string[] = [];
  const read = f.window.getComputedStyle.bind(f.window);
  t.mock.method(f.window, "getComputedStyle", (el: Element) => {
    settled.push((el as HTMLElement).id + ":" + body.className);
    return read(el);
  });
  f.screen.close();
  assert.deepEqual(settled, ["root:ws-leaving"]);
  assert.equal(body.classList.contains("ws-leaving"), false);
  assert.equal(body.classList.contains("ws-sheet"), false);
  f.screen.close();
  assert.equal(settled.length, 1, "closing again settles nothing");
});

test("a render while the workspace is hidden does no work at all", (t) => {
  const f = fixture(t);
  const renders = f.shellRenders();
  const calls = f.viewCalls.length;
  const drawn = f.rendered.length;
  for (let i = 0; i < 1000; i++) f.screen.render();
  assert.equal(f.shellRenders(), renders);
  assert.equal(f.viewCalls.length, calls);
  assert.equal(f.rendered.length, drawn);
  f.screen.open("production");
  f.screen.render();
  assert.equal(f.shellRenders(), renders + 2);
  assert.equal(f.rendered.at(-1), "items");
});

test("opening a side panel, or closing the workspace page through the panels, leaves for Split", (t) => {
  const f = fixture(t);
  f.screen.open("production");
  f.panels.open("comments-panel");
  assert.equal(f.shown(), false);
  assert.equal(f.workspace.stored(), "split");
  assert.equal(f.document.getElementById("comments-panel")?.hidden, false);
  f.screen.open("post");
  assert.equal(f.document.getElementById("comments-panel")?.hidden, true);
  f.panels.close("workspace");
  assert.equal(f.shown(), false);
  assert.equal(f.workspace.stored(), "split");
});

test("the writer opening over a workspace closes it, and Split from the top bar keeps it closed", (t) => {
  const f = fixture(t);
  f.screen.open("production");
  f.setWriter(true);
  assert.equal(f.shown(), false);
  assert.equal(f.workspace.stored(), "split");
  assert.equal(f.workspace.current(), "write");
  f.setWriter(false);
  assert.equal(f.shown(), false);
  f.screen.open("post");
  f.workspace.set("split");
  assert.equal(f.shown(), false);
});

test("the inspector opens on the view that holds the item, keeping the current view when it does", (t) => {
  const f = fixture(t);
  f.screen.open("production", "broll");
  f.screen.inspectItem("prop kettle");
  assert.equal(f.selected(), "items");
  assert.equal(f.host.querySelector(".sheet-insp-body")?.textContent, "Items:prop kettle");
  f.screen.open("post", "sound");
  f.screen.inspectItem("sound gulls");
  assert.equal(f.selected(), "sound");
  assert.equal(f.host.querySelector(".sheet-insp-body")?.textContent, "Music & SFX:sound gulls");
  f.screen.close();
  f.screen.inspectItem("sound gulls");
  assert.equal(f.shown(), false);
});

test("CSV and Print reach the real exporters for every view", (t) => {
  const f = fixture(t);
  assert.equal(workspaceExport("production", "items"), "export-breakdown");
  assert.equal(workspaceExport("production", "packing"), "export-breakdown");
  assert.equal(workspaceExport("production", "broll"), "export-broll-csv");
  assert.equal(workspaceExport("post", "assets"), "export-breakdown");
  assert.deepEqual(workspacePrint("production", "broll"), { action: "export-broll-pdf" });
  assert.deepEqual(workspacePrint("production", "packing"), { action: "export-packing-gear" });
  assert.deepEqual(workspacePrint("production", "people"), { exporter: "breakdown pdf", categories: ["prop", "location", "cast", "gear"] });
  assert.deepEqual(workspacePrint("post", "vfx"), { exporter: "breakdown pdf", categories: ["vfx", "sound"] });
  f.screen.open("production", "broll");
  const button = (label: string): HTMLButtonElement => {
    const found = Array.from(f.host.querySelectorAll<HTMLButtonElement>(".sheet-button")).find((b) => b.textContent === label);
    assert.ok(found, label);
    return found;
  };
  button("CSV").click();
  button("Print").click();
  assert.deepEqual(f.log.slice(-2), ["csv production broll", "print production broll"]);
});

test("dispose hides the workspace and stops following the workspace owner", (t) => {
  const f = fixture(t);
  f.screen.open("production");
  f.screen.dispose();
  assert.equal(f.shown(), false);
  f.workspace.set("post");
  f.screen.open("production");
  assert.equal(f.shown(), false);
  assert.equal(f.workspace.stored(), "post");
});

test("a beat chosen in the rundown filters the open workspace, and the same beat again clears it", (t) => {
  const f = fixture(t);
  assert.equal(f.screen.selectBeat("r2"), false, "Split keeps the rundown's own jump");
  assert.equal(f.screen.scope(), null);
  f.screen.open("production");
  const changes = f.scopeChanges();
  assert.equal(f.screen.selectBeat("r2"), true);
  assert.equal(f.badge(), "Beat A.2");
  assert.deepEqual([...(f.screen.scope()?.rowIds ?? [])], ["r2"]);
  assert.equal(f.host.querySelector(".sheet-list")?.textContent, "Items for r2");
  assert.equal(f.screen.selectBeat("r1"), true);
  assert.equal(f.badge(), "Beat A.1");
  assert.equal(f.screen.selectBeat("r1"), true);
  assert.equal(f.badge(), null);
  assert.equal(f.screen.scope(), null);
  assert.equal(f.host.querySelector(".sheet-list")?.textContent, "Items");
  assert.equal(f.scopeChanges(), changes + 3);
  assert.equal(f.screen.selectBeat("missing"), false);
});

test("a scene chosen in the rundown filters to every beat in it, from any of its beats", (t) => {
  const f = fixture(t);
  f.screen.open("post");
  assert.equal(f.screen.selectScene("r2"), true);
  assert.equal(f.badge(), "Scene A — Intro");
  assert.deepEqual([...(f.screen.scope()?.rowIds ?? [])], ["r1", "r2"]);
  assert.equal(f.screen.selectScene("r1"), true, "the same scene again");
  assert.equal(f.screen.scope(), null);
  assert.equal(f.screen.selectScene("r3"), true);
  assert.equal(f.badge(), "Scene B — Outro");
  assert.equal(f.screen.selectBeat("r3"), true, "a beat replaces the scene");
  assert.equal(f.badge(), "Beat B.1");
});

test("a named scene stays selected after its first beat moves", t => {
  const f = fixture(t);
  f.screen.open("production");
  assert.equal(f.screen.selectScene("r1"), true);
  f.applyEdit(scriptOf(["r2", "r1", "r3"], [
    { id: "s1", name: "Intro", firstSceneId: "r2" }, { id: "s2", name: "Outro", firstSceneId: "r3" }
  ]));
  assert.deepEqual([...(f.screen.scope()?.rowIds ?? [])], ["r2", "r1"]);
  assert.match(f.badge() ?? "", /Intro$/);
});

test("the filter follows tab changes and Production to Post, and Clear removes it", (t) => {
  const f = fixture(t);
  f.screen.open("production", "items");
  f.screen.selectScene("r1");
  (f.host.querySelector('.sheet-tab[data-view-id="broll"]') as HTMLElement).click();
  assert.equal(f.host.querySelector(".sheet-list")?.textContent, "B-roll for r1,r2");
  f.screen.open("post");
  assert.equal(f.badge(), "Scene A — Intro");
  assert.equal(f.host.querySelector(".sheet-list")?.textContent, "All post for r1,r2");
  const clear = Array.from(f.host.querySelectorAll<HTMLButtonElement>(".active-bar .sheet-button")).find((b) => b.textContent === "Clear");
  assert.ok(clear);
  assert.equal(clear.disabled, false);
  clear.click();
  assert.equal(f.screen.scope(), null);
  assert.equal(f.badge(), null);
  assert.equal(f.host.querySelector(".sheet-list")?.textContent, "All post");
});

test("leaving the workspace or replacing the document drops the filter", (t) => {
  const f = fixture(t);
  f.screen.open("production");
  f.screen.selectBeat("r2");
  f.screen.close();
  assert.equal(f.screen.scope(), null);
  f.screen.open("production");
  assert.equal(f.badge(), null, "reopening starts unfiltered");
  f.screen.selectBeat("r2");
  f.replaceDocument(scriptOf(["r2"]));
  assert.equal(f.screen.scope(), null);
  assert.equal(f.badge(), null);
});

test("replacing an open script clears sheet selection and disarms a same-named item", { timeout: 5000 }, (t) => {
  const h = sheetFixture();
  const host = h.win.document.createElement("section");
  h.win.document.body.append(host);
  const saved = new Map<WorkspaceId, string>();
  const workspace = createWorkspace({
    writerOpen: () => false, onWriterChange: () => () => {}, readView: (of) => saved.get(of) ?? null, saveView: (of, id) => { saved.set(of, id); }
  });
  const set = createProductionSheetViews(h.ports);
  const screen = createWorkspaceScreen({
    host, workspace, document: h.document.document, scopeChanged() {}, views: () => set.views,
    closeFind() {}, keepScriptPlace: () => () => {}, panels: { closeAll() {} }, writer: { isOpen: () => false, close() {} },
    exportCsv() {}, print() {}, shell: createWorkspaceShell
  });
  t.after(() => { screen.dispose(); set.dispose(); workspace.dispose(); h.win.close(); });
  const button = (label: string) => [...host.querySelectorAll(".sheet-bar button")].find(el => el.textContent === label);
  const remove = () => host.querySelector('[data-act="remove"]');
  screen.open("production", "items");
  screen.inspectItem("gear drone");
  click(remove());
  assert.equal(remove()?.textContent, "Confirm remove");
  click(button("Select"));
  click(host.querySelector('[data-select-key="gear drone"]'));
  assert.equal(host.querySelector(".bulk-bar strong")?.textContent, "1 selected");

  h.document.replace({ ...h.doc, title: "Second script", docId: "second-script" });
  assert.ok(button("Select"));
  assert.equal(host.querySelector(".bulk-bar, .sheet-insp, .is-picked"), null);
  screen.inspectItem("gear drone");
  click(remove());
  assert.equal(remove()?.textContent, "Confirm remove");
  assert.deepEqual(h.calls, []);
});

test("a filter that leaves the inspected item out closes the inspector, and inspecting outside the filter drops it", (t) => {
  const f = fixture(t);
  f.screen.open("production", "items");
  f.screen.inspectItem("prop kettle");
  assert.equal(f.host.querySelector(".sheet-insp-body")?.textContent, "Items:prop kettle");
  f.screen.selectBeat("r2");
  assert.equal(f.host.querySelector(".sheet-insp-body")?.textContent, "Items:prop kettle", "the kettle is in beat A.2");
  f.screen.selectBeat("r1");
  assert.equal(f.host.querySelector(".sheet-insp"), null);
  f.screen.inspectItem("prop kettle");
  assert.equal(f.screen.scope(), null);
  assert.equal(f.host.querySelector(".sheet-insp-body")?.textContent, "Items:prop kettle");
});
