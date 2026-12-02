import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createWorkspace } from "../../src/application/workspace.ts";
import type { WorkspaceId } from "../../src/application/workspace.ts";
import {
  POST_VIEW_ORDER, PRODUCTION_VIEW_ORDER, createWorkspaceScreen, orderedViews, workspaceExport, workspacePrint
} from "../../src/bootstrap/wiring/workspace-screen.ts";
import { createSidePanels } from "../../src/features/panels/side-panels.ts";
import type { WorkspaceKind, WorkspaceShellPorts, WorkspaceView } from "../../src/features/workspace/ports.ts";
import { createWorkspaceShell } from "../../src/features/workspace/shell.ts";
import { jsdomWindow } from "../features/editing/jsdom.mjs";

function view(id: string, label: string, items: readonly string[] = [], log: string[] = []): WorkspaceView {
  return {
    id,
    label,
    render: (host) => { log.push(id); host.textContent = label; },
    hasItem: (item) => items.includes(item),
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
  const log: string[] = [];
  let shellRenders = 0;
  const panels = createSidePanels(document, {
    ids: ["beat-panel", "comments-panel"],
    buttons: [],
    readWidth: () => 360,
    holdPlace: () => { screen.close(); },
    opening: () => {}
  });
  const screen = createWorkspaceScreen({
    closeFind() {},
    host,
    workspace,
    views: (kind) => { viewCalls.push(kind); return kind === "production" ? production : post; },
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
  return {
    window, document, host, workspace, screen, panels, log, rendered, viewCalls, savedViews, tabs, selected, setWriter,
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

test("opening a workspace closes the writer and every side panel, then fills the page", (t) => {
  const f = fixture(t);
  f.panels.open("beat-panel");
  f.setWriter(true);
  assert.equal(f.workspace.current(), "write");
  f.screen.open("production", "broll");
  assert.deepEqual(f.log, ["closeWriter", "closeAll"]);
  assert.equal(f.document.getElementById("beat-panel")?.hidden, true);
  assert.equal(f.document.body.classList.contains("panel-open"), false);
  assert.equal(f.shown(), true);
  assert.equal(f.workspace.current(), "production");
  assert.equal(f.savedViews.get("production"), "broll");
  assert.equal(f.selected(), "broll");
  assert.equal(f.host.hasAttribute("role"), false);
  assert.equal(f.host.hasAttribute("aria-modal"), false);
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
