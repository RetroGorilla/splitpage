import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp, rewireRunningApp, until } from "./_app-boot.mjs";
import { captureNotices, settle, splitCell, textOf, typeAt } from "./_solo-format4.mjs";
import { makeFakeDesktopBackend } from "../adapters/desktop/fake-desktop.ts";
import { restoreDesktop, useDesktopForTest } from "../adapters/desktop/desktop-port.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { collaborationState } from "../bootstrap/wiring/collaboration-owner.ts";
import { toggleFileMenu, toggleSubmenu } from "../bootstrap/wiring/file-menu-controls.ts";
import { localFileMenuControls, localFilesOwner } from "../bootstrap/wiring/local-files.ts";
import { fileHome, setHome } from "../bootstrap/wiring/location-owner.ts";
import { appActions } from "../bootstrap/wiring/ports/actions.ts";
import { confirmSavedNow } from "../bootstrap/wiring/save-owners.ts";
import { adoptReplacement, currentDocument, sharedRecoverySession, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { documentOpenings } from "../bootstrap/wiring/transition-owners.ts";

await bootApp(undefined, { onboarded: true });
after(() => { restoreDesktop(); closeApp(); });

const hook = () => window.__sharedTest;
const peerText = () => hook().read().peer.rows.find(row => row.id === "r1").audioText;
const scriptFile = (name = "Other.splitpage", title = "Other") =>
  new File([JSON.stringify({ schema: 2, docId: "d" + "7".repeat(32), title, rows: [{ id: "o1", audioText: "Other words" }] })], name, { lastModified: 1 });
const handleOf = file => ({ kind: "file", name: file.name, getFile: async () => file });
const cancelled = () => Object.assign(new Error("cancelled"), { name: "AbortError" });
const idle = () => until(() => !documentOpenings.openingPending(), "the opening to end", 5000);

async function share(t, { desktop = false } = {}) {
  const fake = desktop ? makeFakeDesktopBackend() : null, forgotten = [];
  if (fake) {
    fake.sharedReference = async request => { forgotten.push(request); return true; };
    useDesktopForTest(fake);
    await rewireRunningApp({});
  }
  adoptReplacement(migrateRows({ title: "Shared", rows: [{ id: "r1", audioText: "Hello", visualText: "" }] }));
  setHome("none");
  confirmSavedNow();
  assert.deepEqual(await hook().enter(), { ok: true });
  const session = sharedRecoverySession(), docId = currentDocument().docId;
  t.after(async () => {
    delete window.showOpenFilePicker;
    await idle();
    if (sharedSession()) await hook().leave();
    window.__newTab.close?.();
    localFileMenuControls().hideResumeBanner();
    if (fake) { restoreDesktop(); await rewireRunningApp({}); }
    document.getElementById("toast-host").textContent = "";
  });
  return {
    fake,
    async kept() {
      await settle();
      assert.deepEqual([sharedSession(), sharedRecoverySession() === session, currentDocument().docId === docId, collaborationState().snapshot().active, forgotten],
        [true, true, true, true, []], "the tab is still in the same shared session");
      const before = textOf();
      typeAt(splitCell(), before.length, " mine");
      await settle();
      assert.equal(peerText(), before + " mine", "words typed here reach the others");
      hook().nativePeer.type("r1", 0, "Theirs ");
      await settle();
      assert.equal(textOf(), "Theirs " + before + " mine", "their words arrive here");
    }
  };
}

function drop(file) {
  const event = new window.Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: { types: ["Files"], files: [file], items: [] } });
  document.getElementById("newtab-page").dispatchEvent(event);
}

function choose(inputId, file) {
  const input = document.getElementById(inputId);
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  try { input.dispatchEvent(new window.Event("change", { bubbles: true })); } finally { delete input.files; }
}

async function open() {
  assert.equal(appActions.invoke("open", "menu").kind, "ran");
  await idle();
}

const picks = file => { window.showOpenFilePicker = async () => [handleOf(file)]; };

const browserRoutes = {
  "Open that is cancelled": async () => {
    window.showOpenFilePicker = async () => { throw cancelled(); };
    await open();
  },
  "Open whose picker fails": async t => {
    window.showOpenFilePicker = async () => { throw new Error("the picker failed"); };
    const fallback = t.mock.method(document.getElementById("open-file-input"), "click", () => {});
    await open();
    assert.equal(fallback.mock.callCount(), 1);
  },
  "Open without a picker of its own": async t => {
    const fallback = t.mock.method(document.getElementById("open-file-input"), "click", () => {});
    await open();
    assert.equal(fallback.mock.callCount(), 1);
  },
  "Open twice, cancelled both times": async () => {
    window.showOpenFilePicker = async () => { throw cancelled(); };
    await open();
    await open();
  },
  "Open of a file that cannot be read": async () => {
    window.showOpenFilePicker = async () => [{ ...handleOf(scriptFile()), getFile: async () => { throw new Error("gone"); } }];
    await open();
  },
  "Open of a file that is not a script": async () => {
    picks(new File(["{}"], "Wrong.splitpage"));
    await open();
  },
  "Open of a file type that is not supported": async () => {
    picks(new File(["%PDF"], "Wrong.pdf"));
    await open();
  },
  "Open of a document without beats": async () => {
    picks(new File([""], "Empty.txt"));
    await open();
  },
  "Open of a damaged Word document": async () => {
    picks(new File(["not a zip"], "Damaged.docx"));
    await open();
  },
  "a dropped file that is not a script": async () => {
    window.__newTab.open();
    drop(new File(["{}"], "Wrong.splitpage"));
    await idle();
  },
  "a new script from pasted text that is cancelled": async () => {
    window.__newTab.open();
    document.querySelector('[data-newtab-action="paste"]').click();
    assert.equal(document.getElementById("import-modal").hidden, false);
    document.getElementById("import-cancel").click();
    assert.equal(document.getElementById("import-modal").hidden, true);
  },
  "a resumed file whose permission is refused": async () => {
    localFileMenuControls().showResumeBanner({ ...handleOf(scriptFile()), requestPermission: async () => "denied" });
    document.getElementById("resume-continue").click();
    await idle();
  },
  "a presenting link that has expired": async t => {
    t.mock.method(globalThis, "fetch", async () => new Response("", { status: 404 }));
    assert.equal(await window.__prompterTest.launchFromScript("1".repeat(64)), false);
  }
};

for (const [name, run] of Object.entries(browserRoutes)) test("browser: " + name + " leaves the shared script connected", async t => {
  const c = await share(t);
  await run(t);
  await c.kept();
});

const desktopRoutes = {
  "Open that is cancelled": async () => { await open(); },
  "Open twice, cancelled both times": async () => { await open(); await open(); },
  "Open whose dialog fails": async ({ fake }) => {
    fake.openFileDialog = async () => { throw new Error("the dialog failed"); };
    await assert.rejects(localFilesOwner().openLocalFile(), /the dialog failed/);
  },
  "Open into another tab": async ({ fake }) => {
    fake.openFileDialog = async () => ({ id: "other", name: "Other.splitpage" });
    fake.routeOpen = async () => ({ where: "new-tab" });
    await open();
  },
  "Open of the shared script's own file": async ({ fake }) => {
    fake.openFileDialog = async () => ({ id: "own", name: "Shared.splitpage" });
    fake.routeOpen = async () => ({ where: "already-open" });
    await open();
  },
  "Open of a file that is not there": async ({ fake }) => {
    fake.openFileDialog = async () => ({ id: "gone", name: "Gone.splitpage" });
    fake.routeOpen = async () => { throw new Error("ENOENT"); };
    await open();
  },
  "a recent file": async ({ fake }) => {
    const id = fake._addFile("Other.splitpage", "{}");
    fake._addRecent(id, "Other.splitpage");
    let routed = 0;
    fake.routeOpen = async () => { routed++; return { where: "other-tab" }; };
    toggleFileMenu(true);
    toggleSubmenu("recent", true);
    const item = () => document.querySelector(`[data-recent-id="${id}"]`);
    await until(item);
    item().click();
    await idle();
    assert.equal(routed, 1);
  },
  "a recent file on the start page": async ({ fake }) => {
    const id = fake._addFile("Other.splitpage", "{}");
    fake._addRecent(id, "Other.splitpage");
    let routed = 0;
    fake.routeOpen = async () => { routed++; return { where: "other-tab" }; };
    window.__newTab.open();
    await window.__newTab.refreshRecents();
    const item = () => document.querySelector(`[data-newtab-action="open-recent"][data-file-id="${id}"]`);
    await until(item);
    item().click();
    await idle();
    assert.equal(routed, 1);
  },
  "a dropped file": async ({ fake }) => {
    fake.openDroppedScript = async () => ({ id: "other", name: "Other.splitpage" });
    fake.routeOpen = async () => ({ where: "new-tab" });
    window.__newTab.open();
    drop(scriptFile());
    await idle();
  }
};

for (const chosen of [false, true]) test(`words typed on both sides while the picker is open stay in the shared script, then ${chosen ? "the chosen script takes its place" : "Cancel changes nothing"}`, async t => {
  const c = await share(t), picker = Promise.withResolvers(), asked = Promise.withResolvers(), file = scriptFile(), handle = handleOf(file);
  window.showOpenFilePicker = () => { asked.resolve(); return picker.promise; };
  assert.equal(appActions.invoke("open", "menu").kind, "ran");
  await asked.promise;
  typeAt(splitCell(), 5, " mine");
  hook().nativePeer.type("r1", 0, "Theirs ");
  await settle();
  assert.deepEqual([textOf(), peerText(), sharedSession()], ["Theirs Hello mine", "Theirs Hello mine", true]);
  if (!chosen) {
    picker.reject(cancelled());
    await idle();
    await c.kept();
    return;
  }
  picker.resolve([handle]);
  await idle();
  assert.deepEqual([sharedSession(), collaborationState().snapshot().active, currentDocument().title, fileHome()?.handle], [false, false, "Other", handle]);
});

for (const kind of ["script", "Markdown", "text"]) test(`words typed while a chosen ${kind} file is read are in the shared script until the file takes its place`, async t => {
  await share(t);
  const reading = Promise.withResolvers(), started = Promise.withResolvers();
  const text = kind === "script" ? await scriptFile().text() : "# Other\n\nOther words";
  const name = { script: "Other.splitpage", Markdown: "Other.md", text: "Other.txt" }[kind];
  const file = Object.assign(new File([text], name, { lastModified: 1 }), { text: async () => { started.resolve(); await reading.promise; return text; } });
  picks(file);
  assert.equal(appActions.invoke("open", "menu").kind, "ran");
  await started.promise;
  typeAt(splitCell(), 5, " mine");
  await settle();
  assert.deepEqual([sharedSession(), peerText()], [true, "Hello mine"]);
  reading.resolve();
  await idle();
  assert.deepEqual([sharedSession(), currentDocument().title], [false, "Other"]);
});

test("the second of two openings takes the shared script's place, and the first one cancelled afterwards changes nothing", async t => {
  await share(t);
  const first = Promise.withResolvers();
  window.showOpenFilePicker = () => first.promise;
  assert.equal(appActions.invoke("open", "menu").kind, "ran");
  picks(scriptFile("Second.splitpage", "Second"));
  assert.equal(appActions.invoke("open", "menu").kind, "ran");
  await until(() => currentDocument().title === "Second", undefined, 5000);
  assert.equal(sharedSession(), false);
  first.reject(cancelled());
  await idle();
  assert.equal(currentDocument().title, "Second");
});

for (const confirmed of [false, true]) test(`a document chosen in Import and then ${confirmed ? "imported" : "cancelled"} leaves the shared script connected`, async t => {
  const c = await share(t), told = captureNotices(t);
  assert.equal(appActions.invoke("paste", "menu").kind, "ran");
  choose("import-file-input", new File(["Imported words"], "Notes.txt"));
  await until(() => document.getElementById("import-textarea").value === "Imported words", "the preview", 5000);
  assert.equal(sharedSession(), true);
  document.getElementById(confirmed ? "import-confirm" : "import-cancel").click();
  assert.equal(told.length, confirmed ? 1 : 0, "a shared script does not take an import, and says so");
  await c.kept();
});

for (const [id, start] of [["new", /^New script/], ["long-demo", /^The long demo/]]) test(`"${id}" says the shared script is still in the list, and says nothing about it after an ordinary script`, async t => {
  await share(t);
  const host = document.getElementById("toast-host"), told = () => [...host.querySelectorAll(".toast")].map(toast => toast.textContent.trim()).find(text => start.test(text));
  for (const wasShared of [true, false]) {
    host.textContent = "";
    assert.equal(appActions.invoke(id, "menu").kind, "ran");
    await until(told, "the notice", 5000);
    assert.deepEqual([sharedSession(), told().includes("The shared script is still in the list of shared scripts.")], [false, wasShared]);
  }
});

test("pasted text that cannot take the shared script's place yet stays in its box", async t => {
  await share(t);
  const { documentEntry } = await import("../bootstrap/wiring/ports/document-entry.ts");
  window.__newTab.open();
  document.querySelector('[data-newtab-action="paste"]').click();
  document.getElementById("import-textarea").value = "Pasted words";
  const told = captureNotices(t);
  const refusing = t.mock.method(documentEntry, "replacing", () => ({ refused: "shared-copy-unsaved" }));
  document.getElementById("import-confirm").click();
  assert.deepEqual([document.getElementById("import-modal").hidden, document.getElementById("import-textarea").value, told], [false, "Pasted words", []]);
  assert.equal(sharedSession(), true);
  refusing.mock.restore();
  document.getElementById("import-confirm").click();
  assert.deepEqual([sharedSession(), currentDocument().rows.map(row => row.audioText)], [false, ["Pasted words"]]);
  assert.equal(document.getElementById("import-modal").hidden, true);
});

for (const [name, run] of Object.entries(desktopRoutes)) test("desktop: " + name + " leaves the shared script connected", async t => {
  const c = await share(t, { desktop: true });
  await run(c);
  await c.kept();
});
