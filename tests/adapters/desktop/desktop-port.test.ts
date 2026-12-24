import type { MalformedDesktopReply } from "../../../src/adapters/desktop/desktop-port.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import {
  DESKTOP_PORT_MEMBERS, UNUSED_DESKTOP_MEMBERS, attachDesktop, canOpenPrompterInBrowser, desktopPort, onDesktopChange,
  pickAssetPath, restoreDesktop, revealPath, runningOnDesktop, useDesktopForTest
} from "../../../src/adapters/desktop/desktop-port.ts";
import type { DesktopMember, DesktopPort } from "../../../src/adapters/desktop/desktop-port.ts";

const require = createRequire(import.meta.url);
const PRELOAD = fileURLToPath(new URL("../../../desktop/preload.js", import.meta.url));
const { APP_ORIGIN, channelsForOrigin } = require("../../../desktop/ipc-channels.ts") as {
  APP_ORIGIN: string;
  channelsForOrigin: (origin: string) => readonly { name: string; direction: string }[];
};

interface Wire {
  readonly direction: "invoke" | "send";
  readonly name: string;
  readonly args: readonly unknown[];
}

interface Loaded {
  readonly bridge: Record<string, unknown>;
  readonly wires: Wire[];
  readonly deliver: (name: string, ...args: unknown[]) => void;
}

const BOOT = {
  tabId: "tab-1",
  windowId: "win-1",
  launchIntent: { type: "open-file" },
  hadPriorSession: true,
  firstTabOfLaunch: true,
  hasDraftToRestore: true
};

function loadPreload(testMode: boolean, answers: Record<string, unknown> = {}): Loaded {
  const wires: Wire[] = [];
  const receivers = new Map<string, (event: unknown, ...args: unknown[]) => void>();
  let exposed: Record<string, unknown> | null = null;
  const sync: Record<string, unknown> = {
    "splitpage:ipc-table-sync": channelsForOrigin(APP_ORIGIN),
    "splitpage:get-app-version-sync": "4.1.0-test",
    "splitpage:tab-boot-sync": BOOT,
    "splitpage:is-test-mode-sync": testMode
  };
  const electron = {
    contextBridge: { exposeInMainWorld: (key: string, value: Record<string, unknown>) => { if (key === "splitpageDesktop") exposed = value; } },
    webUtils: { getPathForFile: (file: { path?: string }) => file.path || "" },
    ipcRenderer: {
      sendSync: (name: string) => sync[name],
      invoke: (name: string, ...args: unknown[]) => { wires.push({ direction: "invoke", name, args }); return Promise.resolve(name in answers ? answers[name] : null); },
      send: (name: string, ...args: unknown[]) => { wires.push({ direction: "send", name, args }); },
      on: (name: string, handler: (event: unknown, ...args: unknown[]) => void) => { receivers.set(name, handler); }
    }
  };
  vm.runInNewContext(readFileSync(PRELOAD, "utf8"), {
    require: (id: string) => { assert.equal(id, "electron"); return electron; },
    location: { origin: APP_ORIGIN },
    process: { platform: "testos" },
    Uint8Array
  });
  assert.ok(exposed, "the preload script exposes splitpageDesktop");
  return {
    bridge: exposed,
    wires,
    deliver: (name, ...args) => {
      const handler = receivers.get(name);
      assert.ok(handler, "the preload script listens on " + name);
      handler({}, ...args);
    }
  };
}

const sorted = (names: Iterable<string>): string[] => [...names].sort();

test("every member the preload script exposes is on the port or listed as unused, and nothing else is", () => {
  const exposed = Object.keys(loadPreload(true).bridge);
  assert.deepEqual(sorted(exposed), sorted([...DESKTOP_PORT_MEMBERS, ...UNUSED_DESKTOP_MEMBERS]));
  assert.equal(new Set(DESKTOP_PORT_MEMBERS).size, DESKTOP_PORT_MEMBERS.length);
  for (const name of UNUSED_DESKTOP_MEMBERS) assert.equal((DESKTOP_PORT_MEMBERS as readonly string[]).includes(name), false, name);
});

test("outside test mode the preload script exposes exactly the port", () => {
  assert.deepEqual(sorted(Object.keys(loadPreload(false).bridge)), sorted(DESKTOP_PORT_MEMBERS));
});

test("the port's values come from the tab's boot answer", () => {
  const b = loadPreload(false).bridge as unknown as DesktopPort;
  assert.equal(b.isDesktop, true);
  assert.equal(b.platform, "testos");
  assert.equal(b.appVersion, "4.1.0-test");
  assert.equal(b.tabId, "tab-1");
  assert.equal(b.windowId, "win-1");
  assert.deepEqual({ ...b.launchIntent }, { type: "open-file" });
  assert.equal(b.hadPriorSession, true);
  assert.equal(b.firstTabOfLaunch, true);
  assert.equal(b.hasDraftToRestore, true);
});

type Call = {
  readonly args: readonly unknown[];
  readonly direction: "invoke" | "send";
  readonly channel: string;
  readonly wire?: readonly unknown[];
};

const CALLS: Partial<Record<DesktopMember, Call>> = {
  openFileDialog: { args: [], direction: "invoke", channel: "splitpage:open-file-dialog" },
  openDroppedScript: { args: [{ path: "/scripts/a.splitpage" }], direction: "invoke", channel: "splitpage:dropped-script", wire: ["/scripts/a.splitpage"] },
  saveFileDialog: { args: [{ suggestedName: "a.splitpage" }], direction: "invoke", channel: "splitpage:save-file-dialog" },
  readFile: { args: ["f1"], direction: "invoke", channel: "splitpage:read-file" },
  writeFile: { args: ["f1", new Uint8Array([1])], direction: "invoke", channel: "splitpage:write-file" },
  statFile: { args: ["f1"], direction: "invoke", channel: "splitpage:stat-file" },
  sameFile: { args: ["f1", "f2"], direction: "invoke", channel: "splitpage:same-file" },
  holdSaveFile: { args: ["f1"], direction: "send", channel: "splitpage:hold-save-file" },
  releaseSavePick: { args: ["f1"], direction: "send", channel: "splitpage:release-save-pick" },
  routeOpen: { args: [{ kind: "file", fileId: "f1" }], direction: "invoke", channel: "splitpage:route-open" },
  listRecents: { args: [], direction: "invoke", channel: "splitpage:recents-list" },
  removeRecent: { args: ["f1"], direction: "invoke", channel: "splitpage:recents-remove" },
  clearRecents: { args: [], direction: "invoke", channel: "splitpage:recents-clear" },
  setDocumentState: { args: [{ title: "T" }], direction: "send", channel: "splitpage:set-document-state" },
  writeDraft: { args: [{ seq: 1 }], direction: "invoke", channel: "splitpage:draft-write" },
  discardDraft: { args: [4], direction: "invoke", channel: "splitpage:draft-discard", wire: [{ seq: 4 }] },
  takeDraft: { args: [], direction: "invoke", channel: "splitpage:draft-take" },
  draftRestoreDone: { args: ["restored"], direction: "send", channel: "splitpage:draft-restore-done", wire: [{ outcome: "restored" }] },
  historyPut: { args: ["d1", { at: 1 }, "{}", { protect: ["s1"], older: true, imported: true, spare: true }], direction: "invoke", channel: "splitpage:history-put", wire: ["d1", { at: 1 }, "{}", { protect: ["s1"], older: true, imported: true, spare: true }] },
  historyList: { args: ["d1"], direction: "invoke", channel: "splitpage:history-list" },
  historyGet: { args: [{ docId: "d1" }, "s1"], direction: "invoke", channel: "splitpage:history-get" },
  historyCopy: { args: ["d1", "d2"], direction: "invoke", channel: "splitpage:history-copy" },
  historyTouch: { args: ["d1", "Title"], direction: "invoke", channel: "splitpage:history-touch" },
  historyListDocs: { args: [], direction: "invoke", channel: "splitpage:history-list-docs" },
  blobPut: { args: ["sha", new Uint8Array([2])], direction: "invoke", channel: "splitpage:blob-put" },
  blobGet: { args: ["sha"], direction: "invoke", channel: "splitpage:blob-get" },
  blobMissing: { args: [["a", "b"]], direction: "invoke", channel: "splitpage:blob-missing" },
  printToPdf: { args: ["<!doctype html>"], direction: "invoke", channel: "splitpage:print-to-pdf" },
  nativeReplica: { args: [["write", "deployment/script", "a".repeat(32), 1, false, new Uint8Array([0, 0])]],
    direction: "invoke", channel: "splitpage:native-replica" },
  getSessionInfo: { args: [], direction: "invoke", channel: "splitpage:get-session-info" },
  openExternal: { args: ["https://example.com/"], direction: "send", channel: "splitpage:open-external" },
  setTheme: { args: ["dark"], direction: "send", channel: "splitpage:set-theme" },
  grantVideoFile: { args: [{ path: "/videos/a.mp4" }], direction: "invoke", channel: "splitpage:video-file-grant", wire: ["/videos/a.mp4"] },
  openVideoFile: { args: ["tok"], direction: "invoke", channel: "splitpage:video-file-open" },
  openVideoPath: { args: ["C:\\Videos\\a.mp4", 4096], direction: "invoke", channel: "splitpage:video-path-open" },
  revealPath: { args: ["edit/gfx/title-card.mogrt"], direction: "invoke", channel: "splitpage:reveal-path" },
  pickAssetPath: { args: [], direction: "invoke", channel: "splitpage:pick-asset-path" },
  bundleVideoFile: { args: ["tok", "bundle1"], direction: "invoke", channel: "splitpage:bundle-file" },
  moveVideoFile: { args: ["tok", "bundle1"], direction: "invoke", channel: "splitpage:bundle-move" },
  planCreateBundle: { args: [["C:\\Drops\\a.pdf"]], direction: "invoke", channel: "splitpage:bundle-create-plan" },
  bundlePath: { args: ["C:\\Drops\\a.pdf", "create1", "copy"], direction: "invoke", channel: "splitpage:bundle-path" },
  cancelBundle: { args: ["bundle1"], direction: "send", channel: "splitpage:bundle-cancel" },
  openBundledFile: { args: ["a (2).mp4"], direction: "invoke", channel: "splitpage:bundled-file-open" },
  planBundleSave: { args: ["fid1", ["a.mp4"]], direction: "invoke", channel: "splitpage:bundle-save-plan" },
  chooseBundleSave: { args: ["fid1", "copy"], direction: "invoke", channel: "splitpage:bundle-save-choice" },
  planBundleExport: { args: ["files1", "a.splitpage", new Uint8Array([123, 125]), "fid1"], direction: "invoke", channel: "splitpage:bundle-export-plan" },
  exportBundle: { args: ["files1", "fid1"], direction: "invoke", channel: "splitpage:bundle-export" },
  videoThumbnail: { args: ["youtube", "abc"], direction: "invoke", channel: "splitpage:video-thumbnail" },
  getUpdateStatus: { args: [], direction: "invoke", channel: "splitpage:update-status" },
  checkForUpdate: { args: [], direction: "invoke", channel: "splitpage:update-check" },
  downloadUpdate: { args: [], direction: "invoke", channel: "splitpage:update-download" },
  installUpdate: { args: [], direction: "invoke", channel: "splitpage:update-install" },
  openPrompterInBrowser: { args: [], direction: "invoke", channel: "splitpage:prompter-open-in-browser" },
  openPrompterInChromium: { args: [], direction: "invoke", channel: "splitpage:prompter-open-in-chromium" },
  voiceStatus: { args: [], direction: "invoke", channel: "splitpage:voice-status" },
  voiceStart: { args: ["{0.0.1.00000000}.{411c2754-d926-4a65-a6a6-702e8deb86e0}"], direction: "invoke", channel: "splitpage:voice-start" },
  voiceMicrophones: { args: [], direction: "invoke", channel: "splitpage:voice-microphones" },
  voiceStop: { args: [], direction: "invoke", channel: "splitpage:voice-stop" }
};

const LISTENERS: Partial<Record<DesktopMember, { readonly channel: string; readonly payload: readonly unknown[]; readonly heard: unknown }>> = {
  onRestoreNotice: { channel: "splitpage:restore-notice", payload: [{ skipped: [] }], heard: { skipped: [] } },
  onReassignDocId: { channel: "splitpage:reassign-doc-id", payload: [{ toId: "d2" }], heard: { toId: "d2" } },
  onOpenFileStarted: { channel: "splitpage:open-file-started", payload: [1], heard: 1 },
  onOpenFile: { channel: "splitpage:open-file", payload: [{ id: "f1", name: "a.splitpage" }, 1], heard: { id: "f1", name: "a.splitpage" } },
  onOpenFileFailed: { channel: "splitpage:open-file-failed", payload: [{ name: "a.csv", requestId: 1 }], heard: { name: "a.csv", requestId: 1 } },
  onBundleCarry: {
    channel: "splitpage:bundle-carry",
    payload: [{ job: "carry1", from: "A files", to: "B files", done: 1, total: 2 }],
    heard: { job: "carry1", from: "A files", to: "B files", done: 1, total: 2 }
  },
  onMenuCommand: { channel: "splitpage:menu-command", payload: ["save"], heard: "save" },
  onUpdateStatus: { channel: "splitpage:update-status", payload: [{ checking: true }], heard: { checking: true } },
  onVoiceEvent: { channel: "splitpage:voice-event", payload: [{ type: "start" }], heard: { type: "start" } },
  onDraftFlush: { channel: "splitpage:draft-flush", payload: [7, true], heard: { keep: true } }
};

const VALUES: readonly DesktopMember[] = [
  "isDesktop", "platform", "appVersion", "tabId", "windowId", "launchIntent",
  "hadPriorSession", "firstTabOfLaunch", "hasDraftToRestore"
];

const LOCAL: readonly DesktopMember[] = ["videoFilePath"];

test("Post asset path actions are unavailable without the desktop bridge and delegate when attached", async () => {
  try {
    useDesktopForTest(null);
    assert.deepEqual(await revealPath("sound.wav"), { ok: false, code: "UNAVAILABLE" });
    assert.equal(await pickAssetPath(), null);
    useDesktopForTest({
      revealPath: async (storedPath) => {
        assert.equal(storedPath, "sound.wav");
        return { ok: true };
      },
      pickAssetPath: async () => "edit/gfx/title-card.mogrt"
    });
    assert.deepEqual(await revealPath("sound.wav"), { ok: true });
    assert.equal(await pickAssetPath(), "edit/gfx/title-card.mogrt");
  } finally {
    restoreDesktop();
  }
});

test("every port member is a value, a call, a listener or a local read, and the tables name only port members", () => {
  const covered = [...VALUES, ...Object.keys(CALLS), ...Object.keys(LISTENERS), ...LOCAL];
  assert.deepEqual(sorted(covered), sorted(DESKTOP_PORT_MEMBERS));
});

test("videoFilePath reads a dropped file's path in the preload and sends nothing to main", () => {
  const { bridge, wires } = loadPreload(false);
  const pathOf = (bridge as unknown as DesktopPort).videoFilePath;
  assert.equal(pathOf({ path: "C:\\Videos\\a.mp4" }), "C:\\Videos\\a.mp4");
  assert.equal(pathOf({}), null, "a File the page made itself has no path");
  assert.equal(pathOf(null), null);
  assert.deepEqual(wires.filter((w) => w.name !== "splitpage:renderer-ready"), []);
});

test("a bundle job's progress reaches only that job's listener, and only while it runs", async () => {
  let release: (value: unknown) => void = () => {};
  const { bridge, deliver } = loadPreload(false, { "splitpage:bundle-file": new Promise((resolve) => { release = resolve; }) });
  const port = bridge as unknown as DesktopPort;
  const heard: unknown[] = [];
  const running = port.bundleVideoFile("tok", "bundle1", (p) => { heard.push(p); });
  deliver("splitpage:bundle-progress", { job: "bundle1", done: 3, total: 9 });
  deliver("splitpage:bundle-progress", { job: "bundle2", done: 5, total: 9 });
  release({ ok: true, name: "a.mp4" });
  await running;
  deliver("splitpage:bundle-progress", { job: "bundle1", done: 9, total: 9 });
  assert.deepEqual(structuredClone(heard), [{ done: 3, total: 9 }]);
});

test("voiceStop forwards a session for late cleanup and preserves the tab-wide no-argument call", async () => {
  const { bridge, wires } = loadPreload(false);
  const port = bridge as unknown as DesktopPort;
  await port.voiceStop(42);
  await port.voiceStop();
  assert.deepEqual(wires.filter((w) => w.name === "splitpage:voice-stop")
    .map((w) => structuredClone(w.args)), [[42], []]);
});

for (const [name, call] of Object.entries(CALLS) as [DesktopMember, Call][]) {
  test("port call " + name + " crosses on " + call.channel + " (" + call.direction + ")", async () => {
    const { bridge, wires } = loadPreload(false);
    const fn = bridge[name] as (...args: unknown[]) => unknown;
    assert.equal(typeof fn, "function");
    await fn(...call.args);
    const crossed = wires.filter((w) => w.name !== "splitpage:renderer-ready")
      .map((w) => ({ direction: w.direction, name: w.name, args: structuredClone(w.args) }));
    assert.deepEqual(crossed, [{ direction: call.direction, name: call.channel, args: call.wire || call.args }]);
  });
}

for (const [name, listener] of Object.entries(LISTENERS) as [DesktopMember, { channel: string; payload: unknown[]; heard: unknown }][]) {
  test("port listener " + name + " hears " + listener.channel, async () => {
    const { bridge, deliver } = loadPreload(false);
    const heard: unknown[] = [];
    (bridge[name] as (cb: (value: unknown) => void) => void)((value) => { heard.push(value); });
    deliver(listener.channel, ...listener.payload);
    await Promise.resolve();
    assert.deepEqual(structuredClone(heard), [listener.heard]);
  });
}

test("readFile, takeDraft, blobGet, videoThumbnail and printToPdf hand back bytes as a Uint8Array", async () => {
  const { bridge } = loadPreload(false, {
    "splitpage:read-file": { id: "f1", name: "a", bytes: [1, 2] },
    "splitpage:draft-take": { file: { id: "f1", name: "a", bytes: [3] } },
    "splitpage:blob-get": { bytes: [4] },
    "splitpage:video-thumbnail": { ok: true, bytes: [5] },
    "splitpage:print-to-pdf": { bytes: [37, 80, 68, 70], unavailablePictures: 1 }
  });
  const port = bridge as unknown as DesktopPort;
  const pdf = await port.printToPdf("<!doctype html>");
  assert.ok(pdf.bytes instanceof Uint8Array);
  assert.deepEqual([...pdf.bytes], [37, 80, 68, 70]);
  assert.equal(pdf.unavailablePictures, 1);
  assert.ok((await port.readFile("f1")).bytes instanceof Uint8Array);
  assert.ok((await port.takeDraft())?.file?.bytes instanceof Uint8Array);
  assert.ok((await port.blobGet("sha"))?.bytes instanceof Uint8Array);
  assert.ok((await port.videoThumbnail("youtube", "abc")).bytes instanceof Uint8Array);
});

test("a page with no desktop bridge has no port and is not running on desktop", () => {
  attachDesktop(undefined);
  assert.equal(desktopPort(), null);
  assert.equal(runningOnDesktop(), false);
});

test("the attached bridge is the port, and the test seam swaps it and restores it", () => {
  const real = loadPreload(false).bridge as unknown as DesktopPort;
  attachDesktop(real);
  assert.equal(desktopPort(), real);
  assert.equal(runningOnDesktop(), true);
  const fake = { readFile: async () => ({ id: "x", name: "x" } as unknown as MalformedDesktopReply) };
  useDesktopForTest(fake);
  assert.equal(desktopPort(), fake);
  assert.equal(runningOnDesktop(), true);
  useDesktopForTest(null);
  assert.equal(desktopPort(), null);
  assert.equal(runningOnDesktop(), false);
  useDesktopForTest(undefined);
  assert.equal(desktopPort(), null);
  assert.equal(runningOnDesktop(), false);
  restoreDesktop();
  assert.equal(desktopPort(), real);
  assert.equal(runningOnDesktop(), true);
  attachDesktop(null);
});

test("the prompter can open in a browser only when the attached desktop app offers it", () => {
  useDesktopForTest(null);
  assert.equal(canOpenPrompterInBrowser(), false);
  useDesktopForTest({ openPrompterInBrowser: () => Promise.resolve(null as unknown as MalformedDesktopReply) });
  assert.equal(canOpenPrompterInBrowser(), true);
  useDesktopForTest({ openPrompterInChromium: () => Promise.resolve(null as unknown as MalformedDesktopReply) });
  assert.equal(canOpenPrompterInBrowser(), false);
  restoreDesktop();
});

test("every change of desktop bridge is announced until the listener stops", () => {
  let heard = 0;
  const stop = onDesktopChange(() => { heard++; });
  useDesktopForTest(null);
  useDesktopForTest({ openPrompterInBrowser: () => Promise.resolve(null as unknown as MalformedDesktopReply) });
  restoreDesktop();
  assert.equal(heard, 3);
  stop();
  useDesktopForTest(null);
  restoreDesktop();
  assert.equal(heard, 3);
});
