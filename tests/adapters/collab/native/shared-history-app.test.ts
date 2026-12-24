import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Worker as Thread } from "node:worker_threads";
import { historyWorkerJs } from "../../../../build.mjs";
import { bootApp, closeApp } from "../../../../src/test/_app-boot.mjs";
import { currentDocument, editAllowed, sharedSession } from "../../../../src/bootstrap/wiring/session-owner.ts";
import { historyOwner } from "../../../../src/bootstrap/wiring/history.ts";
import { collaborationState } from "../../../../src/bootstrap/wiring/collaboration-owner.ts";
import { cycleRowStatus } from "../../../../src/bootstrap/wiring/beat-status.ts";
import { localFileMenuControls } from "../../../../src/bootstrap/wiring/local-files.ts";
import { sharedUndoRoute } from "../../../../src/bootstrap/wiring/undo.ts";
import { openDocument } from "../../../../src/bootstrap/wiring/transition-owners.ts";
import { openBoxes } from "../../../../src/bootstrap/wiring/save-owners.ts";
import { toggleFileMenu } from "../../../../src/bootstrap/wiring/file-menu-controls.ts";
import { exportDocumentOf } from "../../../../src/bootstrap/wiring/export-capture.ts";
import type { RetainedSharedScript } from "../../../../src/bootstrap/wiring/retained-shared-script.ts";
import type { SharedSwitchOutcome } from "../../../../src/bootstrap/wiring/shared-session.ts";
import { buildSplitpageFile } from "../../../../src/adapters/formats/project-file.ts";
import { createMemoryBackend, has, setBackend } from "../../../../src/adapters/storage/02c-blobs.ts";
import { createBrowserNativeLocalStore } from "../../../../src/adapters/collab/native/browser-local-store.ts";
import { applyNativePeerUpdate } from "../../../../src/adapters/collab/native/peer-update.ts";
import { sharedPictureHttp } from "../../../../src/adapters/collab/native/picture-http.ts";
import { sharedHistoryHttp } from "../../../../src/adapters/collab/native/version-http.ts";
import { prepareNativeHistoryRestore } from "../../../../src/adapters/collab/native/restore.ts";
import type { HistoryWorkerReply } from "../../../../src/adapters/collab/native/history-worker-entry.ts";
import { seedSession, STORE_OPTIONS, typeAt } from "./local-store-fixture.ts";
import { imageRecordOf } from "../../../../src/core/document/media.ts";
import { eventResult } from "./indexeddb-fixture.ts";
import { serverHarness } from "./server-harness.ts";

const png = Uint8Array.from(Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/Z7cAAAAASUVORK5CYII=", "base64"
));

function click(selector: string) {
  const button = document.querySelector<HTMLButtonElement>(selector);
  assert.ok(button, selector);
  assert.equal(button.hidden || button.disabled, false, selector);
  button.click();
}

test("shared history reads and compares relay versions, saves copies and enforces permissions", { timeout: 30_000 }, async t => {
  Reflect.set(globalThis, "SPLITPAGE_COLLAB_UI", true);
  const bundle = historyWorkerJs();
  Reflect.set(globalThis, "SPLITPAGE_HISTORY_WORKER", bundle);
  let workersStarted = 0, workersClosed = 0;
  let failWorker: (() => void) | undefined;
  let openedState: Extract<HistoryWorkerReply, { kind: "opened" }>["projection"]["state"] | undefined;
  const threads = new Set<Thread>();
  class VersionWorker {
    onmessage?: (event: { data: unknown }) => void;
    onerror?: (error: Error) => void;
    readonly thread = new Thread(`
      const { parentPort } = require("node:worker_threads");
      globalThis.postMessage = data => parentPort.postMessage(data);
      ${bundle}
      parentPort.on("message", data => globalThis.onmessage({data}));
    `, { eval: true });
    constructor() {
      workersStarted++;
      threads.add(this.thread);
      failWorker = () => this.onerror?.(new Error("Preview worker stopped."));
      this.thread.on("message", (data: HistoryWorkerReply) => {
        if (data.kind === "opened") openedState = data.projection.state;
        this.onmessage?.({ data });
      });
      this.thread.on("error", (error: Error) => this.onerror?.(error));
    }
    postMessage(value: unknown) { this.thread.postMessage(value); }
    terminate() {
      workersClosed++;
      void this.thread.terminate();
    }
  }
  Reflect.set(globalThis, "Worker", VersionWorker);
  t.after(async () => {
    await Promise.all([...threads].map(thread => thread.terminate()));
    Reflect.deleteProperty(globalThis, "Worker");
    Reflect.deleteProperty(globalThis, "SPLITPAGE_HISTORY_WORKER");
  });
  await bootApp();
  window.requestAnimationFrame = callback => Number(setTimeout(() => callback(performance.now()), 16));
  window.cancelAnimationFrame = id => clearTimeout(id);
  window.Element.prototype.scrollBy = () => {};
  window.Element.prototype.scrollIntoView = () => {};
  Object.defineProperty(window.HTMLElement.prototype, "offsetParent", {
    configurable: true, get(this: HTMLElement) { return this.parentElement; }
  });
  setBackend({ ...createMemoryBackend(), persistent: true });
  const hook = (window as unknown as { __sharedTest: {
    enterRetained: (entry: RetainedSharedScript) => Promise<SharedSwitchOutcome>;
    leave: () => Promise<SharedSwitchOutcome>;
  } }).__sharedTest;
  const kit = serverHarness(t);
  let requestedPicture = false;
  const releasePicture = eventResult<undefined>();
  t.after(async () => {
    releasePicture.resolve(undefined);
    if (sharedSession()) await hook.leave();
    Reflect.deleteProperty(globalThis, "SPLITPAGE_COLLAB_UI");
    closeApp();
  });
  async function wait(check: () => boolean | Promise<boolean>) {
    const deadline = Date.now() + 5000;
    do {
      if (await check()) return;
      await delay(10, undefined, { signal: t.signal });
    } while (Date.now() < deadline);
    assert.fail("Timed out waiting for " + check.toString() + " — " + document.getElementById("history-list")?.textContent);
  }

  const source = currentDocument();
  assert.ok(source);
  const originalFile = new File([buildSplitpageFile(exportDocumentOf(source))], "original.splitpage");
  const local = historyOwner().captureSnapshot("Before sharing on this device", source, { allowSeedSkip: false });
  assert.ok(local);
  assert.equal((await local.done).stored, true);

  const picture = imageRecordOf(png);
  assert.ok(picture);
  const historical = seedSession({ A: "Live beat", B: "Old pictured beat" });
  assert.equal(historical.commands.setField({ kind: "gallery", id: "B" }, { imageRef: picture }).kind, "written");
  const stored = historical.encodeState(), scriptDocId = historical.document().docId;
  historical.close();
  const run = kit.launch();
  const port = await run.port();
  const { scriptId, owner, guest } = await run.createScriptWithCredentials(randomUUID(), stored);
  assert.ok(owner && guest);
  const { id: oldId } = kit.seedLegacyVersion(scriptId, stored, 1);
  const pictureHttp = sharedPictureHttp("http://127.0.0.1:" + port, scriptId, owner.token);
  assert.equal(await pictureHttp.upload(picture.sha256, png, picture.mime, t.signal), "stored");

  const peer = kit.copy(port, { kind: "empty" }, scriptId, owner.token);
  await kit.until(() => peer.session.document().rows.length === 2 || undefined);
  const initialCut = peer.session.document();
  assert.equal(peer.session.commands.removeRows(["B"]).kind, "written");
  const editedCut = peer.session.document();
  await kit.until(() => run.messages.includes(`stored:${scriptId}`) || undefined);
  kit.seedLegacyVersion(scriptId, peer.session.encodeState(), 2);

  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: URL | string | Request, options?: RequestInit) => {
    if (String(input).endsWith("/pictures/" + picture.sha256)) {
      requestedPicture = true;
      await releasePicture.promise;
    }
    return realFetch(input, options);
  });
  let downloaded: Blob | undefined;
  const urls = new Map<string, Blob>();
  t.mock.method(URL, "createObjectURL", (blob: Blob) => {
    const url = "blob:https://splitpage.test/" + randomUUID();
    urls.set(url, blob);
    return url;
  });
  t.mock.method(window.HTMLAnchorElement.prototype, "click", function (this: HTMLAnchorElement) {
    if (this.download.endsWith(".splitpage")) {
      const blob = urls.get(this.href);
      assert.ok(blob);
      downloaded = blob;
    }
  });

  const list = document.getElementById("history-list");
  assert.ok(list);
  for (const membership of [owner, guest]) {
    const entered = await hook.enterRetained({
      deployment: "history-" + membership.role, script: scriptId, relayUrl: "ws://127.0.0.1:" + port,
      invitation: { token: membership.token }
    });
    assert.deepEqual(entered, { ok: true });
    await wait(() => collaborationState().snapshot().relay.connected);
    toggleFileMenu(true);
    click('#file-menu [data-file-action="history"]');
    await wait(() => list.querySelectorAll("[data-shared-version]").length === 4);
    assert.doesNotMatch(list.textContent ?? "", /Before sharing on this device/);
    assert.equal(document.getElementById("history-older")?.hidden, true);
    if (membership.role === "owner") {
      click('[data-cut="2"]');
      const name = list.querySelector<HTMLInputElement>(".shared-history-name input");
      assert.ok(name);
      name.value = "Picture review";
      click('.shared-history-name button[type="submit"]');
      await wait(() => list.querySelector('[data-shared-version="2"] strong')?.textContent === "Picture review");
      click("#history-close");
      assert.deepEqual(await hook.leave(), { ok: true });
    } else {
      assert.equal(list.querySelector("[data-cut]"), null);
      assert.equal(list.querySelector('[data-shared-version="2"] strong')?.textContent, "Picture review");
    }
  }

  assert.equal(workersStarted, 0);
  const liveBeforePreview = currentDocument();
  for (const [sequence, expected] of [["2", editedCut], ["1", initialCut]] as const) {
    click(`[data-shared-version="${sequence}"]`);
    await wait(() => !!list.querySelector(".shared-history-preview"));
    assert.deepEqual(openedState, expected);
    assert.equal(list.querySelector<HTMLButtonElement>('[data-shared-history="restore"]')?.disabled, true);
    assert.deepEqual(Array.from(list.querySelectorAll("article > div:nth-child(2)"), row => row.textContent),
      expected.rows.map(row => row.audioText));
    assert.deepEqual(currentDocument(), liveBeforePreview);
    if (sequence === "1") {
      const range = peer.session.commands.anchorText({ beat: "A", cell: "narration" }, 9);
      assert.equal(range.kind, "anchored");
      assert.equal(peer.session.commands.typeText(range.range, " updated", {}).kind, "written");
      await kit.until(() => run.messages.filter(message => message === `stored:${scriptId}`).length === 2 || undefined);
    }
    click('[data-shared-history="back"]');
    await wait(() => list.querySelectorAll("[data-shared-version]").length === (sequence === "1" ? 5 : 4));
  }
  const refreshedCut = peer.session.document();
  await wait(() => currentDocument()?.rows[0]?.audioText === "Live beat updated");
  const live = currentDocument();
  click('[data-shared-version="3"]');
  await wait(() => !!list.querySelector(".shared-history-preview"));
  assert.deepEqual(openedState, refreshedCut);
  assert.deepEqual(currentDocument(), live);
  click('[data-shared-history="changes"]');
  await wait(() => list.querySelector("ins.diff-add")?.textContent === " updated");
  assert.equal(list.querySelector('[data-shared-history="changes"]')?.getAttribute("aria-pressed"), "true");
  assert.match(list.querySelector(".shared-history-compare-meta")?.textContent ?? "", /Changes since/);
  assert.deepEqual(currentDocument(), live);
  click('[data-shared-history="changes"]');
  assert.equal(list.querySelector("ins.diff-add"), null);
  assert.equal(workersStarted, 1);
  assert.equal(workersClosed, 0);
  click("#history-close");
  assert.equal(workersClosed, 1);
  toggleFileMenu(true);
  click('#file-menu [data-file-action="history"]');
  await wait(() => list.querySelectorAll("[data-shared-version]").length === 5);
  click(`[data-shared-version="${oldId}"]`);
  await wait(() => !!list.querySelector(".shared-history-preview"));
  assert.deepEqual(openedState, initialCut);
  assert.equal(list.querySelector(".shared-history-preview")?.getAttribute("contenteditable"), "false");
  assert.match(list.textContent ?? "", /Old pictured beat/);
  assert.deepEqual(currentDocument(), live);
  await wait(() => requestedPicture);
  assert.equal(has(picture.sha256), false);
  const oldBeat = Array.from(list.querySelectorAll("article")).find(beat => beat.textContent?.includes("Old pictured beat"));
  assert.ok(oldBeat);
  (oldBeat.querySelector("button") as HTMLButtonElement).click();
  await wait(() => currentDocument()?.rows.length === 2 && peer.session.document().rows.length === 2);
  const restored = currentDocument()?.rows.find(row => row.audioText === "Old pictured beat");
  assert.ok(restored);
  assert.notEqual(restored.id, "B");
  assert.deepEqual(restored.imageRef, picture);
  assert.equal(has(picture.sha256), false);
  releasePicture.resolve(undefined);
  await wait(() => has(picture.sha256));

  click('[data-shared-history="save"]');
  await wait(() => !!downloaded);
  assert.ok(downloaded);
  const savedText = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(downloaded as Blob);
  });
  const saved = JSON.parse(savedText) as { docId: string; rows: { id: string; visualImage: string }[] };
  assert.match(saved.docId, /^d[0-9a-f]{32}$/);
  assert.notEqual(saved.docId, source.docId);
  assert.notEqual(saved.docId, scriptDocId);
  assert.equal(saved.rows[1]?.id, "B");
  assert.match(saved.rows[1]?.visualImage ?? "", /^data:image\/png;/);
  assert.equal(currentDocument()?.docId, scriptDocId);
  (oldBeat.querySelector("button") as HTMLButtonElement).click();
  await wait(() => currentDocument()?.rows.length === 3 && peer.session.document().rows.length === 3);
  sharedUndoRoute()?.replay?.("undo");
  await wait(() => currentDocument()?.rows.length === 2 && peer.session.document().rows.length === 2);
  const liveBeforeCompareWithUndo = currentDocument();
  click('[data-shared-history="back"]');
  await wait(() => !!list.querySelector('[data-shared-version="2"]'));
  click('[data-shared-version="2"]');
  await wait(() => !!list.querySelector('[data-shared-history="changes"]'));
  click('[data-shared-history="changes"]');
  await wait(() => !!list.querySelector('article[data-change="removed"]'));
  assert.match(list.querySelector('article[data-change="removed"]')?.textContent ?? "", /Old pictured beat/);
  assert.deepEqual(currentDocument(), liveBeforeCompareWithUndo);
  sharedUndoRoute()?.replay?.("redo");
  await wait(() => currentDocument()?.rows.length === 3 && peer.session.document().rows.length === 3);
  sharedUndoRoute()?.replay?.("undo");
  await wait(() => currentDocument()?.rows.length === 2 && peer.session.document().rows.length === 2);
  sharedUndoRoute()?.replay?.("undo");
  await wait(() => currentDocument()?.rows.length === 1 && peer.session.document().rows.length === 1);
  assert.equal(currentDocument()?.rows[0]?.audioText, "Live beat updated");

  click('[data-shared-history="back"]');
  await wait(() => !!list.querySelector(`[data-shared-version="${oldId}"]`));
  assert.ok(failWorker);
  failWorker();
  click(`[data-shared-version="${oldId}"]`);
  await wait(() => !!list.querySelector(".shared-history-preview"));
  assert.equal(workersStarted, 3);
  assert.equal(workersClosed, 2);

  const relay = collaborationState().snapshot().relay;
  collaborationState().setRelay({ ...relay, connected: false });
  await wait(() => /You are offline\./.test(list.textContent ?? ""));
  assert.equal(workersStarted, 3);
  assert.equal(workersClosed, 3);
  assert.equal(list.querySelectorAll("[data-shared-version]").length, 0);
  click("#history-close");
  assert.deepEqual(await hook.leave(), { ok: true });
  const guestEntry = await hook.enterRetained({
    deployment: "history-guest-return", script: scriptId, relayUrl: "ws://127.0.0.1:" + port, invitation: { token: guest.token }
  });
  assert.deepEqual(guestEntry, { ok: true });
  await wait(() => collaborationState().snapshot().relay.firstSyncDone);
  const http = sharedHistoryHttp("http://127.0.0.1:" + port, scriptId, owner.token);
  const proposal = prepareNativeHistoryRestore(await peer.relay.readHistoryBase(t.signal), await http.read(2, t.signal));
  assert.equal(await http.restore(2, proposal, "Ada", t.signal), "restored");
  await wait(() => currentDocument()?.rows[0]?.audioText === "Live beat");
  const guestBackup = collaborationState().snapshot().restoredSequence;
  assert.ok(guestBackup);
  const banner = document.getElementById("shared-restore-banner");
  assert.equal(banner?.hidden, false);
  click("#shared-restore-before");
  await wait(() => list.querySelector(".shared-history-preview")?.textContent?.includes("Live beat updated") ?? false);
  assert.match(list.textContent ?? "", /Before restore/);
  click("#shared-restore-dismiss");
  assert.equal(banner?.hidden, true);
  click("#history-close");
  assert.deepEqual(await hook.leave(), { ok: true });

  const ownerEntry = await hook.enterRetained({
    deployment: "history-owner-return", script: scriptId, relayUrl: "ws://127.0.0.1:" + port, invitation: { token: owner.token }
  });
  assert.deepEqual(ownerEntry, { ok: true });
  await wait(() => collaborationState().snapshot().relay.firstSyncDone);
  toggleFileMenu(true);
  click('#file-menu [data-file-action="history"]');
  await wait(() => !!list.querySelector('[data-shared-version="1"]'));
  click('[data-shared-version="1"]');
  await wait(() => !!list.querySelector('[data-shared-history="restore"]'));
  const statusBefore = currentDocument()?.rows[0]?.status;
  let boxOpen = true;
  const removeBox = openBoxes.add({
    open: () => boxOpen,
    names: () => boxOpen ? ["the box"] : [],
    commit: () => {
      boxOpen = false;
      cycleRowStatus("A");
    }
  });
  click('[data-shared-history="restore"]');
  click("[data-restore-confirm]");
  await wait(() => currentDocument()?.rows[1]?.audioText === "Old pictured beat"
    && peer.session.document().rows[1]?.audioText === "Old pictured beat");
  const ownerBackup = collaborationState().snapshot().restoredSequence;
  assert.ok(ownerBackup && ownerBackup > guestBackup);
  assert.equal(banner?.hidden, false);
  await wait(() => !!list.querySelector('[aria-label="Recent restore backups"] [data-shared-version="' + ownerBackup + '"]'));
  click("#shared-restore-before");
  await wait(() => !!list.querySelector(".shared-history-preview"));
  assert.match(list.textContent ?? "", /Before restore/);
  assert.doesNotMatch(list.textContent ?? "", /Old pictured beat/);
  removeBox();
  assert.equal(boxOpen, false);
  assert.notEqual(openedState?.rows[0]?.status, statusBefore, "the Before restore copy has what was still in an open box");
  assert.equal(currentDocument()?.rows[0]?.status, statusBefore, "the restored version is the chosen one");
  click("#history-close");
  assert.deepEqual(await hook.leave(), { ok: true });
  assert.equal(banner?.hidden, true);
  const issued = await run.owner(`scripts/${scriptId}/invitations`, {
    method: "POST", body: JSON.stringify({ role: "viewer", label: "Screening" })
  });
  assert.equal(issued.status, 201);
  const { token: viewerToken } = await issued.json() as { token: string };
  kit.redact(viewerToken);
  const editorCopy = await createBrowserNativeLocalStore().open("history-viewer/" + scriptId, { ...STORE_OPTIONS, noticeJournal: true });
  assert.equal(editorCopy.kind, "opened");
  try {
    assert.ok(editorCopy.membership);
    assert.equal(applyNativePeerUpdate(editorCopy.session, peer.session.encodeState()), true);
    await editorCopy.membership.join(guest.token);
    typeAt(editorCopy.session, 0, "Local-only draft: ", "B");
    assert.equal(editorCopy.session.pendingEdits?.hasPending(), true);
    assert.equal((await editorCopy.flush()).kind, "stored");
  } finally {
    editorCopy.session.close();
    await editorCopy.closed;
  }
  const viewerEntry = await hook.enterRetained({
    deployment: "history-viewer", script: scriptId, relayUrl: "ws://127.0.0.1:" + port, invitation: { token: viewerToken }
  });
  assert.deepEqual(viewerEntry, { ok: true });
  await wait(() => collaborationState().snapshot().relay.firstSyncDone);
  assert.equal(collaborationState().snapshot().relay.pendingChangeCount, 0);
  assert.equal(editAllowed(), false);
  const row = currentDocument()?.rows[0];
  assert.ok(row);
  cycleRowStatus(row.id);
  assert.equal(currentDocument()?.rows[0]?.status, row.status);
  assert.equal(sharedUndoRoute()?.actions.undo().ok, false);
  assert.match(document.querySelector("#shared-popover [data-connection]")?.textContent ?? "", /Viewer \(read-only\)/);
  const localEdits = document.getElementById("shared-local-edits");
  assert.equal(localEdits?.hidden, false);
  assert.match(localEdits?.textContent ?? "", /cannot sync.*Save a copy/);
  assert.equal(document.querySelector('[data-sharing="save"]')?.getAttribute("aria-describedby"), localEdits?.id);
  assert.equal(peer.session.document().rows.find(row => row.id === "B")?.audioText, "Old pictured beat");
  toggleFileMenu(true);
  click('#file-menu [data-file-action="history"]');
  await wait(() => !!list.querySelector('[data-shared-version="1"]'));
  const listedCount = list.querySelectorAll("[data-shared-version]").length;
  const latest = peer.session.commands.anchorText({ beat: "A", cell: "narration" }, 9);
  assert.equal(latest.kind, "anchored");
  assert.equal(peer.session.commands.typeText(latest.range, " for viewers", {}).kind, "written");
  await wait(() => currentDocument()?.rows[0]?.audioText === "Live beat for viewers");
  const viewerCopy = await localFileMenuControls().buildFileData("splitpage", "Viewer copy");
  assert.match(String(viewerCopy.data), /Live beat for viewers/);
  assert.match(String(viewerCopy.data), /Local-only draft: Old pictured beat/);

  await wait(() => list.querySelectorAll("[data-shared-version]").length > listedCount);
  assert.equal(list.querySelector('[data-shared-history="name"]'), null);
  click('[data-shared-version="1"]');
  await wait(() => !!list.querySelector(".shared-history-preview"));
  assert.match(list.textContent ?? "", /Old pictured beat/);
  assert.equal(list.querySelector<HTMLButtonElement>('[data-shared-history="restore"]')?.disabled, true);
  assert.equal(list.querySelector('[data-shared-history="put-back"]'), null);
  assert.ok(list.querySelector('[data-shared-history="save"]'));
  click("#history-close");
  assert.deepEqual(await hook.leave(), { ok: true });
  assert.equal(editAllowed(), true);
  await openDocument({ kind: "file", file: originalFile, handle: null, options: { skipSnapshot: true } });
  assert.equal(currentDocument()?.docId, source.docId);
  toggleFileMenu(true);
  click('#file-menu [data-file-action="history"]');
  await wait(() => /Before sharing on this device/.test(list.textContent ?? ""));
});
