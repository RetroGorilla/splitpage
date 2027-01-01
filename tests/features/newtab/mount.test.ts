import type { MalformedDesktopReply } from "../../../src/adapters/desktop/desktop-port.ts";
import type { RecentFileData } from "../../../src/application/files/recent-files.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { jsdomWindow } from "../editing/jsdom.mjs";
import { startNewTab } from "../../../src/features/newtab/newtab.ts";
import { createCollaborationState } from "../../../src/application/collaboration/state.ts";
import { startScreenAction } from "../../../src/features/newtab/actions.ts";
import type { NewTabPorts } from "../../../src/features/newtab/ports.ts";
import { NO_DESTINATION } from "../../../src/application/transitions/ports.ts";
import { migrateRows } from "../../../src/core/migrate.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";
import { fakeActions, fakeEntry,fakeNotices, fakeScreen, fakeSharedScriptCatalogue } from "../fakes.ts";

const win = jsdomWindow() as unknown as Window & typeof globalThis;
const realm = globalThis as unknown as Record<string, unknown>;
realm.window = win;
realm.document = win.document;

function page() {
  win.document.body.innerHTML = '<div id="newtab-page" hidden><div id="newtab-cards">' +
    ['new', 'paste', 'open', 'gdoc', 'dismiss'].map((action) => '<button data-newtab-action="' + action + '">' + action + '</button>').join('') +
    '</div><div id="newtab-drop"></div><div class="newtab-main"></div><div id="newtab-recents"><h3 id="newtab-recents-label">Recent</h3><div id="newtab-recents-list"></div>' +
    '<button id="newtab-recents-clear" data-newtab-action="clear-recents"></button></div><div id="newtab-continue">' +
    '<button id="newtab-continue-btn"><span id="newtab-continue-title"></span><span id="newtab-continue-when"></span></button></div></div>';
}

test("New Tab lists browser copies only when supplied, with storage guidance and a shared opener", async () => {
  page();
  const h = harness();
  const catalogue = fakeSharedScriptCatalogue([{
    deployment: "relay", script: "production", title: "Shared production", relayUrl: "wss://relay.example/", at: 5
  }]);
  const opened: string[] = [];
  const mounted = startNewTab({ ...h.ports, browserSharedScripts: {
    list: catalogue.list,
    heading: "Shared scripts on this device",
    storageNotice: "Your browser can clear local copies. To reopen one, you need to be able to load this app.",
    open: async id => { opened.push(id); }
  } });
  try {
    await settled();
    assert.equal(win.document.getElementById("newtab-recents-label")?.textContent, "Shared scripts on this device");
    assert.match(win.document.getElementById("newtab-recents-list")?.textContent ?? "", /Your browser can clear local copies.*load this app/);
    assert.equal(win.document.getElementById("newtab-recents-clear")?.hidden, true);
    click("open-recent");
    assert.deepEqual(opened, ["relay/production"]);
  } finally { mounted.dispose(); }
});

test("Clear recent leaves shared scripts alone while they show in their own section", async () => {
  for (const listed of [true, false]) {
    page();
    const h = harness(); h.state.desktop = true;
    let entries = [{ shared: true as const, fileId: "shared:relay/one", name: "One", title: "One", at: 9 },
      { fileId: "f1", name: "A.md", title: "A", at: 5 }, { fileId: "f2", name: "B.md", title: "B", at: 4 }];
    const calls: string[] = [];
    const mounted = startNewTab({ ...h.ports, recents: { ...h.ports.recents, list: async () => entries,
      remove: async id => { calls.push(id); entries = entries.filter(entry => entry.fileId !== id); return entries; },
      clear: async () => { calls.push("all"); return []; } },
    accountScripts: { ...unusedCopies, join: () => {}, onAccountChange: () => () => {}, load: async show => { show(listed ? { offline: false, scripts: [] } : null); } } });
    try {
      await settled();
      click("clear-recents");
      await settled(); await settled();
      assert.deepEqual(calls, listed ? ["f1", "f2"] : ["all"]);
      if (listed) assert.equal(win.document.getElementById("newtab-continue-title")?.textContent, "One");
    } finally { mounted.dispose(); }
  }
});

test("while the account's scripts show, Recent keeps only files, Continue can still offer a shared one, and Escape clears a search first", async () => {
  page();
  const main = win.document.querySelector<HTMLElement>(".newtab-main");
  assert.ok(main);
  const h = harness(); h.state.desktop = true;
  const joined: string[] = [];
  let refused = false;
  const mounted = startNewTab({ ...h.ports, entry: fakeEntry(() => refused ? { refused: "buffer-composition" } : null),
    recents: { ...h.ports.recents, list: async () => [
      { shared: true, fileId: "shared:relay/one", name: "One", title: "One", at: 9 }, { fileId: "f1", name: "File.md", title: "File", at: 5 }] },
    accountScripts: { ...unusedCopies, join: key => { joined.push(key); }, onAccountChange: () => () => {},
      load: async show => { show({ offline: false, scripts: [{ key: "relay/two", title: "Two", level: "owner", at: 7, openId: null }] }); } } });
  try {
    await settled();
    assert.deepEqual(Array.from(win.document.querySelectorAll("#newtab-recents-list .newtab-recent-title"), item => item.textContent), ["File"]);
    assert.equal(win.document.getElementById("newtab-recents-label")?.textContent, "Recent on this computer");
    assert.equal(win.document.getElementById("newtab-continue-title")?.textContent, "One");
    refused = true; click("join-account-script");
    refused = false; click("join-account-script");
    assert.deepEqual(joined, ["relay/two"]);
    const search = main.querySelector("input") as HTMLInputElement;
    search.value = "Two";
    const escape = () => search.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    main.querySelector<HTMLElement>("[data-script-menu]")?.click();
    assert.equal(main.querySelector<HTMLElement>(".newtab-menu")?.hidden, false);
    escape();
    assert.deepEqual([main.querySelector<HTMLElement>(".newtab-menu")?.hidden, search.value], [true, "Two"]);
    escape();
    assert.deepEqual([search.value, win.document.getElementById("newtab-page")?.hidden], ["", false]);
    escape();
    assert.equal(win.document.getElementById("newtab-page")?.hidden, true);
  } finally { mounted.dispose(); }
  assert.equal(main.querySelector("#newtab-shared"), null);
});

function click(action: string) {
  const button = win.document.querySelector('[data-newtab-action="' + action + '"]');
  assert.ok(button);
  button.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true }));
}

const unusedCopies: Pick<NonNullable<NewTabPorts["accountScripts"]>, "checkCopy" | "standing" | "leave"> =
  { checkCopy: async () => "failed", standing: async () => "unknown", leave: async () => "failed" };

async function settled() {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

function harness() {
  const calls: unknown[][] = [];
  const arrivals: Parameters<NewTabPorts["transitions"]["startNew"]>[0][] = [];
  const state = { home: { kind: "none" } as ReturnType<NewTabPorts["place"]["home"]>, desktop: false, seed: true, pending: false, draft: false, shared: false, intent: { type: "blank" }, last: null as unknown, ending: null as string | null };
  const actions = fakeActions();
  const notices = fakeNotices();
  const view = fakeScreen();
  let pasted: Parameters<NewTabPorts["importText"]>[0] | null = null;
  const starter = { id: "sample", name: "Sample", desc: "A starter", state: { title: "Starter", rows: [{ id: "s", audioText: "Hello" }] } };
  const ports: NewTabPorts = {
    entry: fakeEntry(),
    openingActivity: { track: work => work(), protect: () => () => null },
    screen: view.screen,
    collaboration: { snapshot: () => ({ ...createCollaborationState().snapshot(), active: state.shared }) },
    document: { current: () => null },
    place: { home: () => state.home },
    desktop: () => state.desktop,
    recents: { available: () => true, canRemove: () => true, canClear: () => true, list: async () => [], remove: async () => [], clear: async () => [], read: async (id) => ({ id, name: "Recent.splitpage" } as MalformedDesktopReply<RecentFileData>), routeOpen: async () => ({ where: "this-tab" }),
      openFailed: () => { calls.push(["openFailed"]); } },
    launch: { launchIntent: () => state.intent, hasDraftToRestore: () => state.draft },
    lastFile: { load: async () => state.last },
    seedCheck: { passes: () => state.seed },
    draftResume: { restorePending: () => state.pending },
    startup: { ready: () => null },
    transitions: { startNew: (arrival) => { arrivals.push(arrival); calls.push(["startNew", arrival]); assert.ok("document" in arrival.from); return { document: arrival.from.document, forkedFrom: null, kept: Promise.resolve(false) }; } },
    opening: { open: async (opening) => {
      const file = opening.read ? await opening.read() : opening.file;
      if (!file) return false;
      calls.push(["openDocument", { kind: opening.kind, file, handle: opening.handle }]);
      return true;
    } },
    text: { productionReaders: { wordCount: () => 1 } },
    notices: notices.notices,
    confirm: () => false,
    actions: actions.actions,
    preferences: { defaultWpm: () => 180, usualEnding: () => state.ending },
    saving: { confirmSavedNow: () => { calls.push(["confirmSavedNow"]); } },
    resetProductionPanel: () => { calls.push(["resetProductionPanelState"]); },
    ids: { id: (prefix) => { calls.push(["makeId", prefix]); return "r-new"; } },
    prepareDocument: (raw) => { const snapshot: unknown = JSON.parse(JSON.stringify(raw)); calls.push(["migrateRows", snapshot]); return migrateRows(raw, fakeMigration().ports); },
    syncIdentity: () => { calls.push(["syncDocIdentity"]); },
    importText: (options) => { pasted = options; },
    openFile: async () => { calls.push(["openLocalFile"]); },
    openDroppedFile: async () => false,
    desktopDownload: { offered: () => false, url: () => "https://example.test" },
    starters: [starter], findStarter: (id) => id === "sample" ? starter : null,
    recentHandle: (entry) => { calls.push(["makeDesktopHandle", entry]); return { getFile: async () => new win.File(["file"], entry.name) }; }
  };
  return { ports, state, calls, arrivals, actions, notices, view, starter, pasted: () => pasted };
}

test("new-tab Escape yields to overlays reported by the screen", async () => {
  page();
  const h = harness();
  const mounted = startNewTab(h.ports);
  try {
    await settled();
    for (const blocker of ["dialog", "launcher", "tour", "prompter", "writer", "shotlist"] as const) {
      h.view.state[blocker] = true;
      win.document.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      assert.equal(win.document.getElementById("newtab-page")?.hidden, false, blocker);
      h.view.state[blocker] = false;
    }
    h.view.state.newtab = true;
    win.document.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    assert.equal(win.document.getElementById("newtab-page")?.hidden, true);
  } finally { mounted.dispose(); }
});

test("blank and starter creation keep preparation, reset, transition, confirmation and identity call order", async () => {
  for (const kind of ["none", "file", "import"] as const) {
    page();
    const h = harness();
    h.state.home = kind === "import" ? { kind, name: "fixture.txt", format: null, dirty: false, lastModified: null } : { kind };
    const mounted = startNewTab(h.ports);
    try {
      await settled();
      click("new");
      assert.deepEqual(h.calls.map((call) => call[0]), ["makeId", "migrateRows", "resetProductionPanelState", "startNew", "confirmSavedNow", "syncDocIdentity"]);
      assert.deepEqual(h.calls[0], ["makeId", "r"]);
      assert.deepEqual(h.calls[1], ["migrateRows", { title: "Untitled Script", rows: [{ id: "r-new", visualText: "", imageRef: null, audioText: "" }], wordsPerMinute: 180 }]);
      const transition = h.arrivals[0];
      assert.ok(transition);
      assert.equal(transition.reason, "startBlankScript: a new blank document");
      assert.equal(transition.destination, kind === "none" ? undefined : NO_DESTINATION);
      h.calls.length = 0;
      click("starter");
      assert.deepEqual(h.calls.map((call) => call[0]), ["migrateRows", "resetProductionPanelState", "startNew", "confirmSavedNow", "syncDocIdentity"]);
      assert.deepEqual(h.calls[0]?.[1], h.starter.state);
      assert.notEqual(h.calls[0]?.[1], h.starter.state);
      assert.equal(h.arrivals[1]?.reason, "startStarterScript: a new document from the sample starter");
    } finally { mounted.dispose(); }
  }
});

test("blank and pasted scripts start with the usual ending, and starters keep their own", async () => {
  for (const action of ["new", "paste", "starter"]) {
    page();
    const h = harness();
    h.state.ending = "Bye";
    const mounted = startNewTab(h.ports);
    try {
      await settled();
      click(action);
      if (action === "paste") h.pasted()?.intoNewDocument([{ id: "p", audioText: "Pasted" }], () => {});
      const from = h.arrivals[0]?.from;
      assert.ok(from && "document" in from);
      assert.deepEqual(from.document.packaging?.publish, action === "starter" ? undefined : { ending: "Bye" }, action);
    } finally { mounted.dispose(); }
  }
});

test("opened over a script, the page keeps that script when a new one starts and says where it went", async () => {
  for (const action of ["new", "starter", "paste"]) {
    page();
    const h = harness();
    h.state.seed = false;
    h.state.shared = action === "new";
    const mounted = startNewTab({ ...h.ports, transitions: { startNew: arrival => ({ ...h.ports.transitions.startNew(arrival), kept: Promise.resolve(true) }) } });
    try {
      await settled();
      mounted.openOverScript();
      click(action);
      if (action === "paste") h.pasted()?.intoNewDocument([{ id: "p", audioText: "Pasted" }], () => {});
      const { keep, carry, destination } = h.arrivals[0] ?? {};
      assert.deepEqual({ keep, carry, destination }, { keep: "Before starting a new script", carry: true, destination: NO_DESTINATION }, action);
      await settled();
      assert.deepEqual(h.notices.shown.map(notice => notice.message), ["New script — the one before is in Version history." +
        (action === "new" ? " The shared script is still in the list of shared scripts." : "")]);
    } finally { mounted.dispose(); }
  }
});

test("a page that showed by itself keeps nothing, even after one was opened over a script", async () => {
  page();
  const h = harness();
  const mounted = startNewTab(h.ports);
  try {
    await settled();
    mounted.closeNewTabPage();
    mounted.openOverScript();
    mounted.closeNewTabPage();
    (win as unknown as { __newTab: { open: () => void } }).__newTab.open();
    assert.equal(win.document.querySelector('[data-newtab-action="dismiss"]')?.textContent, "Look at the example script");
    click("new");
    assert.equal(h.arrivals[0]?.keep, undefined);
  } finally { mounted.dispose(); }
});

test("dismissing the page over a script goes back to it with the focus where it was", async () => {
  page();
  win.document.body.insertAdjacentHTML("beforeend", '<button id="file">File</button>');
  const h = harness();
  h.state.seed = false;
  h.state.home = { kind: "file" };
  const mounted = startNewTab(h.ports);
  const file = win.document.getElementById("file") as HTMLElement;
  const shown = () => !win.document.getElementById("newtab-page")?.hidden;
  try {
    await settled();
    for (const leave of [() => { click("dismiss"); }, () => {
      win.document.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    }]) {
      file.focus();
      mounted.openOverScript();
      assert.equal(win.document.querySelector('[data-newtab-action="dismiss"]')?.textContent, "Back to your script");
      assert.equal(win.document.activeElement?.getAttribute("data-newtab-action"), "new");
      click("open");
      await settled();
      assert.equal(shown(), true, "a cancelled file picker leaves the page up");
      leave();
      assert.deepEqual([shown(), win.document.activeElement?.id], [false, "file"]);
    }
    assert.deepEqual(h.arrivals, []);
  } finally { mounted.dispose(); }
});

test("Start screen is offered in a browser only, and not while something covers the script", () => {
  const view = fakeScreen();
  let desktop = false, opened = 0;
  const action = startScreenAction(() => ({ openOverScript: () => { opened++; } }), { screen: view.screen, desktop: () => desktop });
  const offered = () => { const now = action.availability?.("menu"); return [now?.enabled, now?.visible]; };
  assert.deepEqual(offered(), [true, true]);
  void action.run("menu");
  assert.equal(opened, 1);
  view.state.writer = true;
  assert.deepEqual(offered(), [false, true]);
  view.state.writer = false; desktop = true;
  assert.deepEqual(offered(), [false, false]);
});

test("a redraw keeps the focus on a Forget button", async () => {
  page();
  const h = harness(); h.state.desktop = true;
  let title = "A";
  const mounted = startNewTab({ ...h.ports, recents: { ...h.ports.recents, list: async () => [{ fileId: "f1", name: "A.md", title, at: 5 }] } });
  const forget = () => win.document.querySelector<HTMLElement>("[data-newtab-action=forget-recent]");
  try {
    await settled();
    forget()?.focus();
    title = "B";
    await (win as unknown as { __newTab: { refreshRecents: () => Promise<void> } }).__newTab.refreshRecents();
    assert.equal(forget()?.getAttribute("aria-label"), "Forget B");
    assert.equal(win.document.activeElement, forget());
  } finally { mounted.dispose(); }
});

test("C8 new-tab admission refuses blank, starter and paste before adoption or opening the import dialog", async () => {
  page(); const h = harness();
  const mounted = startNewTab({ ...h.ports, entry: fakeEntry(() => ({ refused: "buffer-composition" })) });
  try {
    await settled(); h.calls.length = 0;
    click("new"); click("starter"); click("paste");
    assert.deepEqual(h.arrivals, []); assert.equal(h.pasted() === null, true);
    assert.deepEqual(h.calls.map(call => call[0]), ["makeId", "migrateRows", "migrateRows"]);
  } finally { mounted.dispose(); }
});

test("paste scans its migrated document before adoption and dropped files keep their source arguments", async () => {
  page();
  const h = harness();
  const mounted = startNewTab(h.ports);
  try {
    await settled();
    click("paste");
    const paste = h.pasted();
    assert.ok(paste);
    const rows = [{ id: "p", audioText: "Pasted" }];
    paste.intoNewDocument(rows, (doc) => { h.calls.push(["scan", doc]); });
    assert.deepEqual(h.calls.map((call) => call[0]), ["migrateRows", "scan", "resetProductionPanelState", "startNew", "confirmSavedNow", "syncDocIdentity"]);
    assert.deepEqual(h.calls[0], ["migrateRows", { schema: 3, title: "Untitled Script", rows: [{ id: "p", audioText: "Pasted" }], wordsPerMinute: 180 }]);
    const file = new win.File(["Document"], "Doc.txt");
    dropOn({ files: [file] });
    assert.deepEqual(h.calls.at(-1), ["openDocument", { kind: "file", file, handle: null }]);
  } finally { mounted.dispose(); }
});

function dropOn(data: { readonly files: File[]; readonly items?: readonly unknown[] }) {
  const drop = new win.Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(drop, "dataTransfer", { value: { types: ["Files"], ...data } });
  win.document.getElementById("newtab-page")?.dispatchEvent(drop);
}

test("a dropped file on the desktop is opened by its path, and only a file with no path is opened as bytes", async () => {
  for (const hasPath of [true, false]) {
    page();
    const h = harness();
    h.state.desktop = true;
    const file = new win.File(["Document"], "Doc.splitpage");
    const handled: File[] = [];
    const mounted = startNewTab({ ...h.ports, openDroppedFile: async (dropped) => { handled.push(dropped); return hasPath; } });
    try {
      await settled(); h.calls.length = 0;
      dropOn({ files: [file], items: [{ kind: "file", getAsFileSystemHandle: () => { throw new Error("the desktop opens by path"); } }] });
      await settled();
      assert.deepEqual(handled, [file]);
      assert.deepEqual(h.calls, hasPath ? [] : [["openDocument", { kind: "file", file, handle: null }]]);
    } finally { mounted.dispose(); }
  }
});

test("a dropped file is opened with the script that was on screen when it was dropped, not when its handle arrives", async () => {
  const h = harness(), found = Promise.withResolvers<null>(), chosen = () => null, opened: unknown[] = []; let asked = 0;
  const mounted = startNewTab({ ...h.ports, openingActivity: { track: work => work(), protect: () => { asked++; return chosen; } },
    opening: { open: async opening => { opened.push(opening.protection); return true; } } });
  try {
    dropOn({ files: [new File(["{}"], "Dropped.splitpage")], items: [{ kind: "file", getAsFileSystemHandle: () => found.promise }] });
    assert.deepEqual([asked, opened.length], [1, 0]);
    found.resolve(null); await new Promise(resolve => { setTimeout(resolve, 0); });
    assert.deepEqual([asked, opened.length, opened[0] === chosen], [1, 1, true]);
  } finally { mounted.dispose(); }
});

test("a dropped file in a browser that gives its handle is opened with it", async () => {
  const handle = { kind: "file", name: "Doc.splitpage" };
  for (const [found, expected] of [
    [async () => handle, handle], [async () => null, null],
    [async () => ({ kind: "directory" }), null], [async () => { throw new Error("refused"); }, null]
  ] as const) {
    page();
    const h = harness();
    const file = new win.File(["Document"], "Doc.splitpage");
    let asked = false;
    const mounted = startNewTab(h.ports);
    try {
      await settled(); h.calls.length = 0;
      dropOn({ files: [file], items: [{ kind: "string" }, { kind: "file", getAsFileSystemHandle: () => { asked = true; return found(); } }] });
      assert.equal(asked, true, "asked during the drop event");
      await settled();
      assert.deepEqual(h.calls, [["openDocument", { kind: "file", file, handle: expected }]]);
    } finally { mounted.dispose(); }
  }
});

test("a script pasted as a new document is timed at the reading speed set for new scripts", async () => {
  page();
  const h = harness();
  const mounted = startNewTab(h.ports);
  try {
    await settled();
    click("paste");
    const paste = h.pasted();
    assert.ok(paste);
    paste.intoNewDocument([{ id: "p", audioText: "Pasted" }], () => {});
    const arrival = h.arrivals.at(-1);
    assert.ok(arrival && "document" in arrival.from);
    assert.equal(arrival.from.document.wordsPerMinute, 180);
    assert.equal(arrival.baseline, null, "pasted words are the writer's, so they do not count as unchanged");
    click("new");
    assert.equal(h.arrivals.at(-1)?.baseline, undefined, "a blank script is its own baseline");
  } finally { mounted.dispose(); }
});

for (const refused of [false, true]) test("C8 New tab Recent " + (refused ? "refuses before routing or reading" : "admits before tracking its asynchronous read"), async () => {
  page(); const h = harness(); h.state.desktop = true;
  let release!: (value: { where: "this-tab" }) => void, pending: Promise<unknown> | null = null, tracked = 0;
  const route = new Promise<{ where: "this-tab" }>(resolve => { release = resolve; });
  const mounted = startNewTab({ ...h.ports, entry: fakeEntry(() => { h.calls.push(["entry"]); return refused ? { refused: "buffer-composition" } : null; }),
    openingActivity: { ...h.ports.openingActivity, track: work => { tracked++; const result = work(); pending = Promise.resolve(result); return result; } },
    recents: { ...h.ports.recents, routeOpen: () => { h.calls.push(["routeOpen"]); return route; },
      read: async id => { h.calls.push(["readFile"]); return { id, name: "Recent.splitpage" } as MalformedDesktopReply<RecentFileData>; } } });
  try {
    await settled(); h.calls.length = 0;
    win.document.getElementById("newtab-cards")?.insertAdjacentHTML("beforeend", '<button data-newtab-action="open-recent" data-file-id="f1">Recent</button>');
    click("open-recent");
    assert.deepEqual(h.calls.map(call => call[0]), refused ? ["entry"] : ["entry", "routeOpen"]); assert.equal(tracked, refused ? 0 : 1);
    release({ where: "this-tab" }); if (pending) await pending;
    assert.deepEqual(h.calls.map(call => call[0]), refused ? ["entry"] : ["entry", "routeOpen", "readFile", "makeDesktopHandle", "openDocument"]);
  } finally { release({ where: "this-tab" }); if (pending) await pending; mounted.dispose(); }
});

test("a recent file that cannot be read after a this-tab answer says so and reports that the page opened nothing", async () => {
  page(); const h = harness(); h.state.desktop = true;
  const mounted = startNewTab({ ...h.ports, recents: { ...h.ports.recents,
    routeOpen: async () => { h.calls.push(["routeOpen"]); return { where: "this-tab" }; },
    read: async () => { h.calls.push(["readFile"]); throw new Error("EBUSY: resource busy or locked"); } } });
  try {
    await settled(); h.calls.length = 0;
    win.document.getElementById("newtab-cards")?.insertAdjacentHTML("beforeend", '<button data-newtab-action="open-recent" data-file-id="f1">Recent</button>');
    click("open-recent");
    await settled();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(h.calls.map(call => call[0]), ["routeOpen", "readFile", "openFailed"]);
    assert.equal(h.notices.shown.length, 1);
    assert.equal(h.notices.shown[0]?.kind, "warn");
  } finally { mounted.dispose(); }
});

for (const outcome of ["refused", "unreadable", "opened"]) {
  test("a recent file read after a this-tab answer " + (outcome === "opened" ? "that opens keeps its file claimed"
    : outcome === "refused" ? "that the page refuses reports that it opened nothing"
    : "whose bytes cannot be read says so and reports that the page opened nothing"), async () => {
    page(); const h = harness(); h.state.desktop = true;
    const mounted = startNewTab({ ...h.ports,
      recents: { ...h.ports.recents,
        routeOpen: async () => { h.calls.push(["routeOpen"]); return { where: "this-tab" }; },
        read: async (id) => { h.calls.push(["readFile"]); return { id, name: "Recent.splitpage" } as MalformedDesktopReply<RecentFileData>; } },
      opening: { open: async (opening) => (await h.ports.opening.open(opening)) === true && outcome === "opened" },
      recentHandle: (entry) => { h.calls.push(["makeDesktopHandle", entry]);
        return { getFile: () => outcome === "unreadable" ? Promise.reject(new Error("EBUSY")) : Promise.resolve(new win.File(["file"], entry.name)) }; } });
    const failures: unknown[] = [];
    const onFailure = (reason: unknown): void => { failures.push(reason); };
    process.on("unhandledRejection", onFailure);
    try {
      await settled(); h.calls.length = 0;
      win.document.getElementById("newtab-cards")?.insertAdjacentHTML("beforeend", '<button data-newtab-action="open-recent" data-file-id="f1">Recent</button>');
      click("open-recent");
      await settled();
      await new Promise((resolve) => setTimeout(resolve, 20));
    } finally {
      process.off("unhandledRejection", onFailure);
      mounted.dispose();
    }
    assert.deepEqual(failures, []);
    const reported = h.calls.map(call => call[0]).filter(name => name !== "listRecents");
    assert.deepEqual(reported, {
      opened: ["routeOpen", "readFile", "makeDesktopHandle", "openDocument"],
      refused: ["routeOpen", "readFile", "makeDesktopHandle", "openDocument", "openFailed"],
      unreadable: ["routeOpen", "readFile", "makeDesktopHandle", "openFailed"]
    }[outcome]);
    assert.deepEqual(h.notices.shown.map(n => n.kind), outcome === "unreadable" ? ["warn"] : []);
  });
}

test("auto-show observes location, seed, last file, desktop launch and draft facts", async () => {
  const cases: [string, (h: ReturnType<typeof harness>) => void, boolean][] = [
    ["blank", () => {}, false], ["seed", (h) => { h.state.seed = false; }, true],
    ["file", (h) => { h.state.home = { kind: "file" }; }, true],
    ["last file", (h) => { h.state.last = {}; }, true], ["desktop", (h) => { h.state.desktop = true; }, false],
    ["pending restore", (h) => { h.state.desktop = true; h.state.pending = true; }, true],
    ["draft", (h) => { h.state.desktop = true; h.state.draft = true; }, true],
    ["file launch", (h) => { h.state.desktop = true; h.state.intent.type = "file"; }, true]
  ];
  for (const [name, configure, hidden] of cases) {
    page();
    const h = harness();
    configure(h);
    const mounted = startNewTab(h.ports);
    try { await settled(); assert.equal(win.document.getElementById("newtab-page")?.hidden, hidden, name); }
    finally { mounted.dispose(); }
  }
});

test("disposal removes handlers, closes the page and permits remounting without duplicate actions", async () => {
  page();
  const h = harness();
  const first = startNewTab(h.ports);
  await settled();
  first.dispose();
  first.dispose();
  click("new");
  assert.deepEqual(h.calls, []);
  assert.equal(win.document.getElementById("newtab-page")?.hidden, true);
  const next = startNewTab(h.ports);
  try {
    await settled();
    first.dispose();
    click("gdoc");
    assert.deepEqual(h.actions.calls, [{ id: "show-gdoc-import", source: "button" }]);
    win.document.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal(win.document.getElementById("newtab-page")?.hidden, true);
  } finally { next.dispose(); }
});

test("disposed startup and last-file reads cannot create or reopen a replacement mount", async () => {
  page();
  const h = harness();
  let resolveReady: (value?: unknown) => void = () => {};
  let resolveLast: (value: unknown) => void = () => {};
  const ready = new Promise<unknown>((done) => { resolveReady = done; });
  const last = new Promise<unknown>((done) => { resolveLast = done; });
  const first = startNewTab({ ...h.ports, startup: { ready: () => ready }, lastFile: { load: () => last } });
  click("paste");
  const paste = h.pasted();
  assert.ok(paste);
  const probe = (win as unknown as { __newTab: { open: () => void; blankState: () => unknown; starterState: (id: string) => unknown; refreshRecents: () => Promise<void> } }).__newTab;
  click("new");
  first.dispose();
  const replacement = harness();
  replacement.state.seed = false;
  const next = startNewTab(replacement.ports);
  try {
    resolveReady();
    resolveLast(null);
    paste.intoNewDocument([], () => { throw new Error("a stale import must not scan"); });
    probe.open();
    assert.equal(probe.blankState(), null);
    assert.equal(probe.starterState("sample"), null);
    await probe.refreshRecents();
    await settled();
    assert.deepEqual(h.calls, []);
    assert.deepEqual(replacement.calls, []);
    assert.equal(win.document.getElementById("newtab-page")?.hidden, true);
  } finally { next.dispose(); }
});
