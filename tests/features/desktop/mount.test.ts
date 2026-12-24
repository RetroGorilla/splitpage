import type { MalformedDesktopReply } from "../../../src/adapters/desktop/desktop-port.ts";
import type { DesktopAnswer } from "../../../src/application/desktop/shell.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { jsdomWindow } from "../editing/jsdom.mjs";
import { startDesktopView } from "../../../src/features/desktop/desktop.ts";
import { desktopActions } from "../../../src/features/desktop/actions.ts";
import type { DesktopMount, DesktopPorts, DesktopOpening } from "../../../src/features/desktop/ports.ts";
import type { DesktopOpenedFile, DesktopReassign, DesktopRestoreNotice } from "../../../src/application/desktop/shell.ts";
import { fakeNotices, fakeScreen } from "../fakes.ts";
import { migrateRows } from "../../../src/core/migrate.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";

const pilot = migrateRows({ title: "Pilot", rows: [] }, fakeMigration().ports);

const win = jsdomWindow() as unknown as Window & typeof globalThis;
const realm = globalThis as unknown as Record<string, unknown>;
realm.window = win;
realm.document = win.document;

function mount(ports: DesktopPorts): DesktopMount {
  return startDesktopView(ports) as DesktopMount;
}

async function settled() {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

function harness(start: { running?: boolean; intent?: string; doc?: boolean } = {}) {
  const handlers: {
    openFile?: (entry: DesktopOpenedFile) => void;
    openFileStarted?: (requestId: number) => void;
    openFileFailed?: (failure: { readonly name: string; readonly requestId: number }) => void;
    failedHeardBeforeReady?: boolean;
    restore?: (notice: DesktopRestoreNotice) => void;
    reassign?: (msg: DesktopReassign | null) => void;
    menu?: (command: string) => void;
    flush?: (request: { readonly keep: boolean }) => unknown;
  } = {};
  const log: string[] = [];
  const opened: (Pick<DesktopOpening, "kind" | "handle"> & { file: Awaited<ReturnType<DesktopOpening["read"]>> })[] = [];
  const state = { running: start.running ?? true, doc: start.doc ?? true, unsaved: false, menuTaken: false, reassigned: true, onDisk: true, shared: false };
  const shell = {
    launchIntent: { type: start.intent ?? "blank" },
    onOpenFile: (cb: (entry: DesktopOpenedFile) => void) => { handlers.openFile = cb; handlers.failedHeardBeforeReady = !!handlers.openFileFailed; },
    onOpenFileStarted: (cb: (requestId: number) => void) => { handlers.openFileStarted = cb; },
    onOpenFileFailed: (cb: (failure: { readonly name: string; readonly requestId: number }) => void) => { handlers.openFileFailed = cb; },
    onRestoreNotice: (cb: (notice: DesktopRestoreNotice) => void) => { handlers.restore = cb; },
    onReassignDocId: (cb: (msg: DesktopReassign | null) => void) => { handlers.reassign = cb; },
    onMenuCommand: (cb: (command: string) => void) => { handlers.menu = cb; },
    onDraftFlush: (cb: (request: { readonly keep: boolean }) => unknown) => { handlers.flush = cb; },
    openPrompterInBrowser: () => { log.push("browser"); return Promise.resolve({ ok: true, voice: "relay" } as unknown as MalformedDesktopReply<DesktopAnswer>); },
    openPrompterInChromium: () => { log.push("chromium"); return Promise.resolve({ ok: true, browser: "Edge" } as unknown as MalformedDesktopReply<DesktopAnswer>); }
  };
  const notices = fakeNotices();
  const flushDraft = (request: { readonly keep: boolean }) => { log.push("flush:" + request.keep); return "flushed"; };
  const ports: DesktopPorts = {
    entry: { before: () => null },
    opening: { track: work => work(), protect: () => () => null },
    running: () => state.running,
    shell: () => (state.running ? shell : null),
    canOpenPrompterInBrowser: () => state.running,
    sharedScript: () => state.shared,
    makeHandle: (entry) => ({ getFile: () => Promise.resolve(new File([], "file:" + entry.name, { lastModified: 0 })) }),
    wireBlobs: () => { log.push("blobs"); },
    document: { current: () => (state.doc ? pilot : null) },
    place: {
      fileHome: () => (state.onDisk ? { kind: "file", handle: { _desktopId: "file-1" }, format: "md" } : null)
    },
    notices: notices.notices,
    documents: { open: async (opening) => {
      const file = await opening.read();
      if (!file) return false;
      opened.push({ kind: opening.kind, handle: opening.handle, file });
      return true;
    } },
    saves: { unsaved: () => state.unsaved, save: () => { log.push("save"); state.unsaved = false; return Promise.resolve(); } },
    startup: { ready: () => null },
    flushDraft: flushDraft,
    reassignDocId: (toId) => { log.push("reassign:" + toId); return state.reassigned; },
    documentState: {
      notify: () => { log.push("notify"); },
      settled: () => { log.push("settled"); },
      awaitHanded: (intent) => { log.push("await:" + intent); }
    },
    menuCommands: { run: (command) => { log.push("runner:" + command); return state.menuTaken; } }
  };
  return { ports, handlers, log, opened, notices, state, flushDraft };
}

function page() {
  win.document.body.innerHTML = '<div id="file-menu"><button data-file-action="save-as">Save as</button></div>';
}

test("starting the desktop wires pictures, menus and every shell event in the old order, then reports the document", async () => {
  page();
  const h = harness({ intent: "open-file" });
  const mounted = mount(h.ports);
  try {
    mounted.initDesktop();
    assert.deepEqual(h.log, ["blobs", "await:open-file", "notify"]);
    assert.equal(h.handlers.flush, h.flushDraft);
    await settled();
    assert.deepEqual(h.log, ["blobs", "await:open-file", "notify"], "nothing more runs once the shell answers");
  } finally {
    mounted.dispose();
  }
});

test("an opened file goes through the document sources and settles the handed document", async () => {
  page();
  const h = harness();
  const mounted = mount(h.ports);
  try {
    mounted.initDesktop();
    h.log.length = 0;
    h.handlers.openFile?.({ id: "f1", name: "Pilot.md" });
    await settled();
    assert.deepEqual(h.opened, [{ kind: "file", file: new File([], "file:Pilot.md", { lastModified: 0 }), handle: h.opened[0] && (h.opened[0] as { handle: unknown }).handle }]);
    assert.deepEqual(h.log, ["settled"]);
  } finally {
    mounted.dispose();
  }
});

test("words are protected from the moment the shell starts reading the file, unless something is still being typed in", async () => {
  page();
  for (const blocked of [false, true]) {
    const h = harness();
    const taken: string[] = [], passed: unknown[] = [];
    let refusing = blocked;
    const mounted = mount({ ...h.ports,
      entry: { before: () => refusing ? { refused: "buffer-composition" } : null },
      opening: { ...h.ports.opening, protect: () => { const name = "protection " + (taken.length + 1); taken.push(name); return Object.assign(() => null, { label: name }); } },
      documents: { open: async (opening) => { passed.push((opening.protection as unknown as { label: string }).label); return true; } } });
    try {
      mounted.initDesktop();
      h.handlers.openFileStarted?.(1);
      assert.equal(taken.length, blocked ? 0 : 1);
      refusing = false;
      (h.handlers.openFile as unknown as (entry: DesktopOpenedFile, requestId: number) => void)({ id: "f1", name: "Pilot.md" }, 1);
      await settled();
      assert.deepEqual([taken, passed], [["protection 1"], ["protection 1"]]);
    } finally { mounted.dispose(); }
  }
});

test("a file the shell could not read is reported and settles the handed document, once the page is ready", async () => {
  page();
  const h = harness({ intent: "open-file" });
  let ready: () => void = () => {};
  h.state.doc = false;
  const mounted = mount({ ...h.ports, startup: { ready: () => new Promise<void>((resolve) => { ready = resolve; }) } });
  try {
    mounted.initDesktop();
    assert.equal(h.handlers.failedHeardBeforeReady, true, "listening for a failed read starts before the shell is told the page is ready");
    h.handlers.openFileStarted?.(1);
    h.log.length = 0;
    h.handlers.openFileFailed?.({ name: "Shots.csv", requestId: 1 });
    await settled();
    assert.deepEqual(h.log, []);
    ready();
    await settled();
    assert.deepEqual(h.log, ["settled"]);
    assert.deepEqual(h.notices.shown.map((n) => [n.message, n.kind]), [["Could not read Shots.csv.", "error"]]);
    assert.deepEqual(h.opened, []);
  } finally {
    mounted.dispose();
  }
});

test("C8 refused desktop open-with settles the handoff before creating a handle or reading", async () => {
  page(); const h = harness();
  const mounted = mount({ ...h.ports, entry: { before: () => ({ refused: "buffer-composition" }) },
    makeHandle: () => { assert.fail("refused open created a handle"); } });
  try {
    mounted.initDesktop(); h.log.length = 0;
    h.handlers.openFile?.({ id: "f1", name: "Refused.splitpage" }); await settled();
    assert.deepEqual(h.opened, []); assert.deepEqual(h.log, ["settled"]); assert.deepEqual(h.notices.shown, []);
  } finally { mounted.dispose(); }
});

test("only the current failed open can report or settle after startup", { timeout: 2000 }, async () => {
  page();
  const h = harness({ intent: "open-file", doc: false });
  let ready: () => void = () => {};
  const startup = new Promise<void>(resolve => { ready = resolve; });
  const mounted = mount({ ...h.ports, startup: { ready: () => startup } });
  try {
    mounted.initDesktop();
    h.handlers.openFileStarted?.(1);
    h.handlers.openFileFailed?.({ name: "First.md", requestId: 1 });
    h.handlers.openFileStarted?.(2);
    h.handlers.openFileFailed?.({ name: "First.md", requestId: 1 });
    h.log.length = 0;
    ready();
    await settled();
    assert.deepEqual(h.log, []);
    assert.equal(h.notices.shown.length, 0);

    h.handlers.openFileFailed?.({ name: "Second.md", requestId: 2 });
    await settled();
    assert.deepEqual(h.log, ["settled"]);
    assert.deepEqual(h.notices.shown.map(n => n.message), ["Could not read Second.md."]);
  } finally {
    mounted.dispose();
  }
});

test("a reassigned id reports the document only when the reassignment took", () => {
  page();
  const h = harness();
  const mounted = mount(h.ports);
  try {
    mounted.initDesktop();
    h.log.length = 0;
    h.handlers.reassign?.({ toId: "doc-2" });
    h.state.reassigned = false;
    h.handlers.reassign?.({ toId: "doc-3" });
    h.handlers.reassign?.(null);
    assert.deepEqual(h.log, ["reassign:doc-2", "notify", "reassign:doc-3"]);
  } finally {
    mounted.dispose();
  }
});

test("a native menu command goes to the runner first, and clicks the file menu item only when the runner declines", () => {
  page();
  const h = harness();
  const mounted = mount(h.ports);
  let clicks = 0;
  win.document.querySelector('[data-file-action="save-as"]')?.addEventListener("click", () => { clicks++; });
  try {
    mounted.initDesktop();
    h.handlers.menu?.("save-as");
    h.state.menuTaken = true;
    h.handlers.menu?.("save-as");
    assert.equal(clicks, 1);
    assert.deepEqual(h.log.filter((entry) => entry.startsWith("runner:")), ["runner:save-as", "runner:save-as"]);
  } finally {
    mounted.dispose();
  }
});

test("a restore notice lists what was skipped, sticky", () => {
  page();
  const h = harness();
  const mounted = mount(h.ports);
  try {
    mounted.initDesktop();
    h.handlers.restore?.({ skipped: [{ name: "Pilot", reason: "missing" }, { name: "Cut", reason: "unreadable" }, { reason: "odd" }] });
    h.handlers.restore?.({ skipped: [] });
    assert.deepEqual(h.notices.shown.map((n) => [n.message, n.kind, n.sticky]), [["Could not restore: Pilot (missing), Cut (unreadable), a document (odd).", "warn", true]]);
  } finally {
    mounted.dispose();
  }
});

test("presenting in the browser saves unsaved work first and reports the shell's answer", async () => {
  page();
  const h = harness();
  h.state.unsaved = true;
  const mounted = mount(h.ports);
  try {
    const result = await mounted.openPrompterInBrowser();
    assert.deepEqual(h.log, ["save", "browser"]);
    assert.equal(result.ok, true);
    assert.match(result.message, /listens through this app/);
  } finally {
    mounted.dispose();
  }
});

test("presenting in the browser refuses a script that is not saved to a file", async () => {
  page();
  const h = harness();
  h.state.onDisk = false;
  const mounted = mount(h.ports);
  try {
    const result = await mounted.openPrompterInBrowser();
    assert.equal(result.ok, false);
    assert.match(result.message, /Save this script first/);
    assert.deepEqual(h.log, []);
  } finally {
    mounted.dispose();
  }
});

test("presenting a shared script in the browser says it cannot, and never asks for a save", async () => {
  page();
  const h = harness();
  h.state.shared = true;
  h.state.onDisk = false;
  const mounted = mount(h.ports);
  try {
    const result = await mounted.openPrompterInBrowser();
    assert.deepEqual(result, { ok: false, message: "A shared script can't be presented in the browser." });
    assert.deepEqual(h.log, []);
  } finally {
    mounted.dispose();
  }
});

test("off the desktop, starting does nothing", () => {
  page();
  const h = harness({ running: false });
  const mounted = mount(h.ports);
  try {
    mounted.initDesktop();
    assert.deepEqual(h.log, []);
  } finally {
    mounted.dispose();
  }
});

test("the one prompter action is refused until mounted, then follows the screen and what the shell offers", async () => {
  const screen = fakeScreen();
  let current: DesktopMount | null = null;
  let running = true;
  let offered = true;
  let shared = false;
  const definitions = desktopActions(() => current, {
    screen: screen.screen,
    running: () => running,
    canOpenPrompterInBrowser: () => offered,
    sharedScript: () => shared
  });
  assert.deepEqual(definitions.map((d) => d.id), ["prompter-open-in-browser"]);
  const [browser] = definitions;
  assert.equal(browser?.label, "Present in browser…");
  assert.deepEqual(browser?.availability?.("menu"), { enabled: false });
  const h = harness();
  current = mount(h.ports);
  try {
    assert.deepEqual(browser?.availability?.("menu"), { enabled: true });
    offered = false;
    assert.deepEqual(browser?.availability?.("menu"), { enabled: true, visible: false });
    offered = true;
    shared = true;
    assert.deepEqual(browser?.availability?.("menu"), { enabled: true, visible: false });
    shared = false;
    const keys = browser?.keys;
    assert.deepEqual(typeof keys === "function" ? keys() : keys, ["mod+shift+p"]);
    running = false;
    assert.deepEqual(typeof keys === "function" ? keys() : keys, []);
    running = true;
    await browser?.run?.("menu", undefined);
    assert.deepEqual(h.log, ["browser"]);
  } finally {
    current.dispose();
  }
});
