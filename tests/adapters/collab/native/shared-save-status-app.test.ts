import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { messageYjsSyncStep2, messageYjsUpdate } from "y-protocols/sync";
import { MessageType } from "@hocuspocus/provider";
import { IDBObjectStore } from "fake-indexeddb";
import { createDecoder, readVarString, readVarUint } from "lib0/decoding";
import { openWriter } from "../../../../collab-server/storage.ts";
import { DURABLE_ACK, DURABLE_ACKS, STORAGE_UNAVAILABLE } from "../../../../shared/collaboration-durability.ts";
import { bootApp, closeApp } from "../../../../src/test/_app-boot.mjs";
import { createMemoryBackend, has, hydrateBlobImages, intern, persist, setBackend } from "../../../../src/adapters/storage/02c-blobs.ts";
import { pictureArrivals } from "../../../../src/bootstrap/wiring/ports/pictures.ts";
import { image } from "../../../../src/test/golden-helpers.mjs";
import { documentToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import { convertJoinHead } from "../../../../src/adapters/collab/native/convert-joins.ts";
import { parseSplitpageFile } from "../../../../src/adapters/formats/splitpage-file.ts";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { fileDelivery } from "../../../../src/bootstrap/wiring/ports/files.ts";
import { anchor, open, seed, written } from "./restore-harness.ts";
import { openNativeSession } from "../../../../src/adapters/collab/native/session.ts";
import { StateFirstProvider } from "../../../../src/adapters/collab/native/state-first-provider.ts";
import { localWriteErrorMessage, MERGE_TOO_LARGE_MESSAGE } from "../../../../src/application/collaboration/state.ts";
import { sharedSaveStatus } from "../../../../src/application/save/status.ts";
import { openSettings } from "../../../../src/application/settings-actions.ts";
import { addGalleryPicture, removeGallerySlot } from "../../../../src/core/document/gallery.ts";
import { setCellSelection } from "../../../../src/features/common/cell-selection.ts";
import { collaborationState } from "../../../../src/bootstrap/wiring/collaboration-owner.ts";
import { toggleFileMenu } from "../../../../src/bootstrap/wiring/file-menu-controls.ts";
import { localFileMenuControls } from "../../../../src/bootstrap/wiring/local-files.ts";
import { openingStatus } from "../../../../src/bootstrap/wiring/ports/transitions.ts";
import { documentEntry } from "../../../../src/bootstrap/wiring/ports/document-entry.ts";
import { notices } from "../../../../src/bootstrap/wiring/ports/effects.ts";
import { autoSavePolicy } from "../../../../src/bootstrap/wiring/save-owners.ts";
import { currentDocument, sharedSession } from "../../../../src/bootstrap/wiring/session-owner.ts";
import { leaveRunningSharedSession } from "../../../../src/bootstrap/wiring/shared-session.ts";
import { writerControls } from "../../../../src/bootstrap/wiring/writer.ts";
import { capture, REPLICAS, seedSession, typeAt } from "./local-store-fixture.ts";
import { cells, png } from "./helpers.ts";
import { sharedHook as hook } from "./shared-hook.ts";
import { eventResult } from "./indexeddb-fixture.ts";
import { NAME, ORIGIN, serverHarness } from "./server-harness.ts";
import { relayFrameType, RelayBridge, RelaySignals } from "./relay-harness.ts";

function el(id: string): HTMLElement {
  return document.getElementById(id) as HTMLElement;
}

async function waitUntil(check: () => boolean, signal?: AbortSignal): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (check()) return;
    await delay(10, undefined, { signal });
  }
  assert.fail("Timed out waiting for condition");
}

function observeStateless(t: TestContext, receive: (payload: string, forward: () => void) => void) {
  const onMessage = StateFirstProvider.prototype.onMessage;
  t.mock.method(StateFirstProvider.prototype, "onMessage", function (this: StateFirstProvider, event: MessageEvent) {
    const frame = createDecoder(new Uint8Array(event.data as ArrayBuffer));
    readVarString(frame);
    if (readVarUint(frame) === MessageType.Stateless) {
      receive(readVarString(frame), () => onMessage.call(this, event));
    } else {
      onMessage.call(this, event);
    }
  });
}

function assertSaveLabels(label: string) {
  assert.equal(el("btn-save").textContent, label);
  assert.equal(el("fm-card-meta").textContent, label + " · Shared script");
}

before(async () => {
  await bootApp();
  setBackend({ ...createMemoryBackend(), persistent: true });
});

after(async () => {
  if (sharedSession()) await hook().leave();
  closeApp();
});

test("relay join renders Saved to server on all surfaces, withholds it during picture upload, and hides file-only controls", { timeout: 20_000 }, async t => {
  const kit = serverHarness(t);
  kit.seed();
  const run = kit.launch();
  const port = await run.port();
  const token = kit.invitation().token;
  const putStarted = eventResult<undefined>(), putFinish = eventResult<Response>();
  const realFetch = globalThis.fetch;
  let heldPut = false;
  t.mock.method(globalThis, "fetch", (input: string | URL | Request, init?: RequestInit) => {
    if (init?.method === "PUT" && !heldPut) {
      heldPut = true;
      putStarted.resolve(undefined);
      return putFinish.promise.then(() => realFetch(input, init));
    }
    return realFetch(input, init);
  });

  let connected = false;
  const result = await hook().enterRetained({
    deployment: "status-pictures",
    script: NAME,
    relayUrl: "ws://127.0.0.1:" + port,
    invitation: { token },
    onRelayConnected: ready => { connected = ready; }
  });
  assert.deepEqual(result, { ok: true });
  t.after(async () => {
    putFinish.resolve(new Response(null, { status: 201 }));
    writerControls()?.closeWriter();
    if (sharedSession()) await hook().leave();
  });

  await waitUntil(() => connected && el("btn-save").textContent === "Saved to server", t.signal);
  assert.equal(el("btn-save").getAttribute("data-state"), "ok");
  assert.equal((el("btn-save") as HTMLButtonElement).disabled, true);

  writerControls()?.openWriter();
  assert.equal(el("writer").hidden, false);
  toggleFileMenu(true);
  assert.equal(el("menu-autosave").hidden, true);
  const createBundle = document.querySelector<HTMLElement>('#file-menu [data-file-action="create-bundle"]');
  assert.equal(createBundle?.hidden, true);
  assertSaveLabels("Saved to server");

  const picture = intern(png);
  assert.ok(picture);
  assert.deepEqual(await persist([picture.sha256]), []);
  const { nativeEditorRecords } = await import("../../../../src/bootstrap/wiring/shared-session.ts");
  const row = currentDocument()?.rows[0];
  assert.ok(row);
  const added = nativeEditorRecords()?.gallery(row.id, "Picture added", r => { addGalleryPicture(r, picture, "pixel.png"); return true; });
  assert.equal(added?.changed, true);

  await putStarted.promise;
  await waitUntil(() => el("btn-save").textContent === "Saved on this device · uploading pictures", t.signal);
  assert.equal(el("btn-save").getAttribute("data-state"), "pending");
  assertSaveLabels("Saved on this device · uploading pictures");

  putFinish.resolve(new Response(null, { status: 201 }));
  await waitUntil(() => el("btn-save").textContent === "Saved to server", t.signal);
  assert.equal(el("btn-save").getAttribute("data-state"), "ok");
  assertSaveLabels("Saved to server");

  toggleFileMenu(false);
  writerControls()?.closeWriter();
  assert.deepEqual(await hook().leave(), { ok: true });
});

for (const cause of ["old relay", "quarantined script", "pending barrier", "storage-unavailable"] as const) {
  test(`the app uses device-only wording with ${cause}`, { timeout: 20_000 }, async t => {
    const kit = serverHarness(t);
    const state = kit.seed();
    kit.provision(NAME);
    using db = openWriter(kit.directory);
    if (cause === "quarantined script") {
      db.prepare("INSERT INTO update_quarantine VALUES (?, 1, ?, 1, NULL, 0, 'uncovered', 2, NULL)")
        .run(NAME, Uint8Array.of(0, 0));
    }
    let releaseReceipt: (() => void) | undefined;
    let refused = false;
    let announced = false;
    observeStateless(t, (payload, forward) => {
      if (payload === DURABLE_ACKS) {
        announced = true;
        if (cause === "old relay") return;
      }
      if (cause === "pending barrier" && payload.includes(JSON.stringify(DURABLE_ACK))) {
        releaseReceipt = forward;
        return;
      }
      forward();
      if (payload === STORAGE_UNAVAILABLE) refused = true;
    });
    const port = await kit.launch().port();
    assert.deepEqual(await hook().enterRetained({
      deployment: "status-" + cause.replaceAll(" ", "-"), script: NAME, relayUrl: "ws://127.0.0.1:" + port,
      invitation: { token: kit.invitation().token, state }
    }), { ok: true });
    t.after(async () => {
      toggleFileMenu(false);
      if (sharedSession()) await hook().leave();
    });
    toggleFileMenu(true);

    if (cause === "storage-unavailable") {
      await waitUntil(() => el("btn-save").textContent === "Saved to server", t.signal);
      db.exec("CREATE TRIGGER refuse_receipt BEFORE INSERT ON update_journal BEGIN SELECT RAISE(ABORT, 'receipt test'); END");
      const title = el("doc-title") as HTMLInputElement;
      title.focus();
      title.setSelectionRange(0, 0);
      assert.equal(title.dispatchEvent(new window.InputEvent("beforeinput", {
        bubbles: true, cancelable: true, inputType: "insertText", data: "Edit under failed journal write"
      })), false);
      await waitUntil(() => refused, t.signal);
    } else if (cause === "pending barrier") {
      await waitUntil(() => releaseReceipt !== undefined, t.signal);
    }
    const deviceLabel = cause === "storage-unavailable" ? "Saved on this device · syncing" : "Saved on this device";
    await waitUntil(() => el("btn-save").textContent === deviceLabel, t.signal);
    assertSaveLabels(deviceLabel);
    assert.equal(collaborationState().snapshot().relay.serverSaved, false);
    assert.equal(announced, cause !== "quarantined script");

    if (releaseReceipt) {
      releaseReceipt();
      await waitUntil(() => el("btn-save").textContent === "Saved to server", t.signal);
      assertSaveLabels("Saved to server");
    }
    toggleFileMenu(false);
    assert.deepEqual(await hook().leave(), { ok: true });
  });
}

test("a real picture quota refusal withholds the server label before and after reconnect", { timeout: 20_000 }, async t => {
  const kit = serverHarness(t);
  const state = kit.seed();
  kit.provision(NAME);
  {
    using db = openWriter(kit.directory);
    db.prepare("INSERT INTO script_pictures VALUES (?, ?, ?, ?)")
      .run(NAME, "0".repeat(64), 200 * 1024 * 1024, "image/png");
  }
  const port = await kit.launch().port();
  const bridge = new RelayBridge(`ws://127.0.0.1:${port}`, new RelaySignals(t.signal), ORIGIN);
  t.after(() => bridge.close());
  const relayUrl = await bridge.listen();
  const bridgeOrigin = new URL(relayUrl).host;
  let receipts = 0;
  observeStateless(t, (payload, forward) => {
    forward();
    if (payload.includes(JSON.stringify(DURABLE_ACK))) receipts++;
  });
  const uploads: number[] = [];
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const response = await realFetch(String(input).replace(`http://${bridgeOrigin}/`, `http://127.0.0.1:${port}/`), init);
    if (init?.method === "PUT") uploads.push(response.status);
    return response;
  });
  const told: string[] = [];
  const toasts = new window.MutationObserver(records => {
    for (const record of records) for (const node of record.addedNodes) {
      if (/shared pictures are full/.test(node.textContent ?? "")) told.push(node.textContent ?? "");
    }
  });
  toasts.observe(el("toast-host"), { childList: true, subtree: true });
  t.after(() => toasts.disconnect());
  const FULL = "This script’s shared pictures are full. A picture is only on this device, so co-writers can’t see it.";
  const UNSHARED = "Saved on this device · picture not shared";
  assert.deepEqual(await hook().enterRetained({
    deployment: "status-picture-quota", script: NAME, relayUrl, invitation: { token: kit.invitation().token, state }
  }), { ok: true });
  t.after(async () => {
    toggleFileMenu(false);
    if (sharedSession()) await hook().leave();
  });
  toggleFileMenu(true);
  await waitUntil(() => el("btn-save").textContent === "Saved to server", t.signal);
  const seen: string[] = [];
  t.after(collaborationState().onChange(snapshot => { if (snapshot.active) seen.push(sharedSaveStatus(snapshot).label); }));
  const beforeEdit = receipts;
  const picture = intern(png);
  assert.ok(picture);
  assert.deepEqual(await persist([picture.sha256]), []);
  const row = currentDocument()?.rows[0];
  assert.ok(row);
  const { nativeEditorRecords } = await import("../../../../src/bootstrap/wiring/shared-session.ts");
  assert.equal(nativeEditorRecords()?.gallery(row.id, "Picture added", r => {
    addGalleryPicture(r, picture, "pixel.png");
    return true;
  }).changed, true);

  await waitUntil(() => uploads.length === 1 && receipts > beforeEdit && el("btn-save").textContent === UNSHARED, t.signal);
  assertSaveLabels(UNSHARED);
  assert.equal(el("btn-save").getAttribute("data-state"), "warn");
  assert.equal(el("save-status").title, "Written on this device. " + FULL);
  assert.equal(told.length, 1, JSON.stringify(told));
  assert.ok(told[0]?.includes(FULL), told[0]);
  const beforeReconnect = receipts;
  bridge.links[0]?.cut();
  await waitUntil(() => el("btn-save").textContent === "Offline · saved on this device", t.signal);
  assertSaveLabels("Offline · saved on this device");
  await waitUntil(() => uploads.length === 2 && receipts > beforeReconnect && el("btn-save").textContent === UNSHARED, t.signal);
  assertSaveLabels(UNSHARED);
  assert.deepEqual(uploads, [413, 413]);
  assert.equal(seen.includes("Saved to server"), false, JSON.stringify(seen));
  assert.equal(told.length, 1, JSON.stringify(told));

  const gallery = (change: Parameters<NonNullable<ReturnType<typeof nativeEditorRecords>>["gallery"]>[2]) =>
    assert.equal(nativeEditorRecords()?.gallery(row.id, "Gallery changed", change).changed, true);
  gallery(r => removeGallerySlot(r, 0));
  await waitUntil(() => el("btn-save").textContent === "Saved to server", t.signal);
  assertSaveLabels("Saved to server");
  gallery(r => { addGalleryPicture(r, picture, "pixel.png"); return true; });
  await waitUntil(() => el("btn-save").textContent === UNSHARED, t.signal);
  assert.equal(told.length, 1, JSON.stringify(told));

  toggleFileMenu(false);
  assert.deepEqual(leaveRunningSharedSession(false), { ok: true });
  const beforeReopen = uploads.length;
  assert.deepEqual(await hook().enterRetained({ deployment: "status-picture-quota", script: NAME, relayUrl }), { ok: true });
  toggleFileMenu(true);
  await waitUntil(() => uploads.length > beforeReopen && el("btn-save").textContent === UNSHARED, t.signal);
  assertSaveLabels(UNSHARED);
  assert.deepEqual(uploads.slice(beforeReopen), [413]);
  assert.equal(told.length, 1, JSON.stringify(told));
  toggleFileMenu(false);
  assert.deepEqual(await hook().leave(), { ok: true });
});

test("a picture added offline to a full script is shared once the relay hears that another was removed", { timeout: 20_000 }, async t => {
  const kit = serverHarness(t);
  const document = migrateRows({ schema: 2, title: "Full", docId: "full-offline", rows: [{ id: "R", audioText: "Beat" }] });
  const state = documentToFormat4(document, cells);
  kit.provision(NAME);
  {
    using db = openWriter(kit.directory);
    db.prepare("INSERT INTO documents (name, state) VALUES (?, ?)").run(NAME, state);
  }
  const port = await kit.launch().port();
  const bridge = new RelayBridge(`ws://127.0.0.1:${port}`, new RelaySignals(t.signal), ORIGIN);
  t.after(() => bridge.close());
  const relayUrl = await bridge.listen();
  const bridgeOrigin = new URL(relayUrl).host;
  const uploads: number[] = [];
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const response = await realFetch(String(input).replace(`http://${bridgeOrigin}/`, `http://127.0.0.1:${port}/`), init);
    if (init?.method === "PUT") uploads.push(response.status);
    return response;
  });
  assert.deepEqual(await hook().enterRetained({
    deployment: "status-offline-room", script: NAME, relayUrl, invitation: { token: kit.invitation().token, state }
  }), { ok: true });
  t.after(async () => { if (sharedSession()) await hook().leave(); });
  const removed = intern(Uint8Array.from([...png, 1])), added = intern(Uint8Array.from([...png, 2]));
  assert.ok(removed && added);
  assert.deepEqual(await persist([removed.sha256, added.sha256]), []);
  const { nativeEditorRecords } = await import("../../../../src/bootstrap/wiring/shared-session.ts");
  const row = currentDocument()?.rows[0];
  assert.ok(row);
  const gallery = (change: Parameters<NonNullable<ReturnType<typeof nativeEditorRecords>>["gallery"]>[2]) =>
    assert.equal(nativeEditorRecords()?.gallery(row.id, "Gallery changed", change).changed, true);
  gallery(r => { addGalleryPicture(r, removed, "removed.png"); return true; });
  await waitUntil(() => uploads.length === 1 && el("btn-save").textContent === "Saved to server", t.signal);
  {
    using db = openWriter(kit.directory);
    db.prepare("UPDATE script_pictures SET bytes = ? WHERE script = ?").run(200 * 1024 * 1024, NAME);
  }

  const heldBack: (() => void)[] = [];
  let holding = true;
  bridge.configure = link => {
    link.upload = (data, forward) => {
      const type = relayFrameType(data);
      if (holding && (type === messageYjsSyncStep2 || type === messageYjsUpdate)) heldBack.push(forward);
      else forward();
    };
  };
  bridge.links[0]?.cut();
  await waitUntil(() => el("btn-save").textContent === "Offline · saved on this device", t.signal);
  gallery(r => removeGallerySlot(r, 0));
  await waitUntil(() => !currentDocument()?.rows[0]?.imageRef, t.signal);
  gallery(r => { addGalleryPicture(r, added, "added.png"); return true; });
  await waitUntil(() => uploads.length === 2 && heldBack.length > 0
    && collaborationState().snapshot().pictures.refused === "in-use-full", t.signal);
  assert.deepEqual(uploads, [201, 413]);
  holding = false;
  for (const forward of heldBack) forward();
  await waitUntil(() => el("btn-save").textContent === "Saved to server", t.signal);
  assert.deepEqual(uploads, [201, 413, 201]);
  assert.deepEqual(await hook().leave(), { ok: true });
});

test("removing one of two differently refused pictures leaves the other one's reason in the title", { timeout: 20_000 }, async t => {
  const session = seedSession({ A: "One", B: "Two" });
  const first = intern(png), second = intern(Uint8Array.from([...png, 0]));
  assert.ok(first && second);
  assert.deepEqual(await persist([first.sha256, second.sha256]), []);
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (input: string | URL | Request, init?: RequestInit) => init?.method === "PUT"
    ? Promise.resolve(new Response(null, { status: String(input).endsWith(first.sha256) ? 413 : 415 }))
    : realFetch(input, init));
  collaborationState().enter({ relay: { connected: true, firstSyncDone: true, pendingChangeCount: 0, serverSaved: false } });
  const { createRetainedPictureBinding } = await import("../../../../src/bootstrap/wiring/retained-shared-script.ts");
  const binding = createRetainedPictureBinding({
    pictureOrigin: "http://127.0.0.1:19998", script: NAME, token: "fixture-token",
    sessionCurrent: () => true, onLocalError: () => {}
  });
  t.after(() => { binding.detach(); session.close(); collaborationState().leave(); });
  binding.bindCopy({ session });
  binding.activate();
  const [a, b] = session.document().rows;
  assert.ok(a && b);
  assert.equal(session.commands.setField({ kind: "gallery", id: a.id }, { imageRef: first }).kind, "written");
  assert.equal(session.commands.setField({ kind: "gallery", id: b.id }, { imageRef: second }).kind, "written");
  await waitUntil(() => collaborationState().snapshot().pictures.uploading === 0
    && el("btn-save").title.includes("shared pictures are full"), t.signal);
  assert.equal(session.commands.setField({ kind: "gallery", id: a.id }, { imageRef: null }).kind, "written");
  await waitUntil(() => el("btn-save").title === "Written on this device. The relay refused a picture. It is only on this device, so co-writers can’t see it.", t.signal);
  assert.equal(el("save-status").title, el("btn-save").title);
});

test("the Settings Autosave switch stays off in a shared script and keeps the standalone preference", { timeout: 15_000 }, async t => {
  const source = seedSession({ A: "Shared script" });
  const state = source.encodeState();
  source.close();
  const old = localStorage.getItem("splitpage-autosave");
  t.after(async () => {
    document.getElementById("settings-modal")?.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    if (sharedSession()) await hook().leave();
    if (old === null) localStorage.removeItem("splitpage-autosave");
    else localStorage.setItem("splitpage-autosave", old);
  });
  await waitUntil(() => !openingStatus.openingPending(), t.signal);
  assert.deepEqual(await hook().enterRetained({
    deployment: "settings-autosave",
    script: "settings-autosave",
    invitation: { token: randomBytes(32).toString("base64url"), state },
    connect: capture().connect
  }), { ok: true });

  for (const saved of ["0", "1"]) {
    localStorage.setItem("splitpage-autosave", saved);
    openSettings();
    const control = el("settings-autosave") as HTMLInputElement;
    const before = control.checked;
    control.click();
    assert.deepEqual({ before, after: control.checked, effective: autoSavePolicy().enabled(), saved: localStorage.getItem("splitpage-autosave") },
      { before: false, after: false, effective: false, saved });
    el("settings-modal").dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  }
});

test("local write failure is visible and recoverable by Try again from inside Writer", { timeout: 15_000 }, async t => {
  const source = seedSession({ A: "Writer save recovery" });
  const state = source.encodeState();
  source.close();
  const opened = capture();
  let fail = false;
  const add = IDBObjectStore.prototype.add;
  t.mock.method(IDBObjectStore.prototype, "add", function (this: IDBObjectStore, value: unknown) {
    if (fail && this.name === REPLICAS) throw new DOMException("Storage limit reached", "QuotaExceededError");
    return add.call(this, value);
  });

  const result = await hook().enterRetained({
    deployment: "writer-save-fail",
    script: "writer-save-fail",
    invitation: { token: randomBytes(32).toString("base64url"), state },
    connect: opened.connect
  });
  assert.deepEqual(result, { ok: true });
  t.after(async () => {
    writerControls()?.closeWriter();
    if (sharedSession()) await hook().leave();
  });

  const replica = opened.replica();
  assert.equal((await replica.flush()).kind, "stored");
  writerControls()?.openWriter();
  assert.equal(el("writer").hidden, false);

  fail = true;
  typeAt(replica.session, 0, "Edit under quota failure: ");
  const failed = await replica.flush();
  assert.equal(failed.kind, "failed");

  await waitUntil(() => el("btn-save").textContent === "Could not save on this device", t.signal);
  assert.equal(el("btn-save").getAttribute("data-state"), "warn");
  assert.equal(el("btn-save").getAttribute("data-actionable"), "true");
  assert.equal((el("btn-save") as HTMLButtonElement).disabled, false);
  assert.equal(el("save-error-banner").hidden, false);
  assert.equal(el("writer").contains(el("save-error-banner")), true);

  el("save-error-dismiss").click();
  assert.equal(el("save-error-banner").hidden, true);
  el("btn-save").click();
  assert.equal(el("save-error-banner").hidden, false);
  assert.equal(el("writer").contains(el("save-error-banner")), true);

  fail = false;
  el("save-error-retry").click();
  await waitUntil(() => el("btn-save").textContent === "Offline · saved on this device", t.signal);
  assert.equal(el("save-error-banner").hidden, true);
  assert.equal(replica.hasUnstoredChanges(), false);

  writerControls()?.closeWriter();
  assert.deepEqual(await hook().leave(), { ok: true });
});

test("opening another script says the words are still being saved only until a write on this device fails", { timeout: 15_000 }, async t => {
  const source = seedSession({ A: "Writer switching scripts" });
  const state = source.encodeState();
  source.close();
  const opened = capture();
  let fail = false;
  const add = IDBObjectStore.prototype.add;
  t.mock.method(IDBObjectStore.prototype, "add", function (this: IDBObjectStore, value: unknown) {
    if (fail && this.name === REPLICAS) throw new DOMException("Storage limit reached", "QuotaExceededError");
    return add.call(this, value);
  });
  const said: string[] = [];
  t.mock.method(notices, "show", (message: string) => { said.push(message); });

  assert.deepEqual(await hook().enterRetained({
    deployment: "switch-save-fail",
    script: "switch-save-fail",
    invitation: { token: randomBytes(32).toString("base64url"), state },
    connect: opened.connect
  }), { ok: true });
  t.after(async () => { if (sharedSession()) await hook().leave(); });
  const replica = opened.replica();
  assert.equal((await replica.flush()).kind, "stored");

  typeAt(replica.session, 0, "Pending: ");
  assert.deepEqual(documentEntry.before(), { refused: "shared-copy-unsaved" });
  assert.equal(said.at(-1), "Your last words are still being saved on this device. Try again in a moment.");
  assert.equal((await replica.flush()).kind, "stored");

  fail = true;
  typeAt(replica.session, 0, "Failed: ");
  assert.equal((await replica.flush()).kind, "failed");
  await waitUntil(() => el("btn-save").textContent === "Could not save on this device", t.signal);
  el("save-error-dismiss").click();
  assert.deepEqual(documentEntry.before(), { refused: "shared-copy-unsaved" });
  assert.equal(said.at(-1), "Your last words could not be saved on this device. " + localWriteErrorMessage("quota"));
  assert.equal(el("save-error-banner").hidden, false, "the banner with Try again and Export a copy is back");

  fail = false;
  el("save-error-retry").click();
  await waitUntil(() => el("btn-save").textContent === "Offline · saved on this device", t.signal);
});

test("access removed stops syncing, shows banner inside Writer, keeps copy exportable, and Leave lands standalone", { timeout: 20_000 }, async t => {
  const kit = serverHarness(t);
  kit.seed();
  const run = kit.launch();
  const port = await run.port();
  const token = kit.invitation().token;
  let connected = false;
  const result = await hook().enterRetained({
    deployment: "writer-access-removed",
    script: NAME,
    relayUrl: "ws://127.0.0.1:" + port,
    invitation: { token },
    onRelayConnected: ready => { connected = ready; }
  });
  assert.deepEqual(result, { ok: true });
  t.after(async () => {
    writerControls()?.closeWriter();
    if (sharedSession()) await hook().leave();
  });

  await waitUntil(() => connected && collaborationState().snapshot().relay.serverSaved
    && el("btn-save").textContent === "Saved to server", t.signal);
  writerControls()?.openWriter();
  assert.equal(el("writer").hidden, false);

  const seenLabels: string[] = [];
  const stopSeen = collaborationState().onChange(snap => {
    if (snap.active) seenLabels.push(sharedSaveStatus(snap).label);
  });
  t.after(stopSeen);

  run.send("revoke:" + kit.invitation().id);
  await waitUntil(() => el("btn-save").textContent === "Access removed · local work kept", t.signal);
  assert.equal(seenLabels.every(label => !label.startsWith("Offline") && !label.startsWith("Saved")), true, JSON.stringify(seenLabels));
  assert.equal(collaborationState().snapshot().relay.serverSaved, false);
  assert.deepEqual(collaborationState().snapshot().pictures, { checking: 0, uploading: 0, downloading: 0 });
  assert.equal(el("btn-save").getAttribute("data-state"), "warn");
  assert.equal(el("btn-save").getAttribute("data-actionable"), "true");
  assert.equal(el("collab-access-banner").hidden, false);
  assert.equal(el("writer").contains(el("collab-access-banner")), true);

  const exported = await localFileMenuControls().buildFileData("splitpage", "Access removed copy");
  assert.equal(typeof exported.data, "string");
  assert.ok(String(exported.data).includes("word"));

  el("collab-access-dismiss").click();
  assert.equal(el("collab-access-banner").hidden, true);
  el("btn-save").click();
  assert.equal(el("collab-access-banner").hidden, false);

  el("collab-access-leave").click();
  await waitUntil(() => !sharedSession(), t.signal);
  assert.equal(el("collab-access-banner").hidden, true);
  assert.equal(el("btn-save").hasAttribute("data-shared"), false);
  writerControls()?.closeWriter();
});

test("a removed member can export the local edit that the relay refused", { timeout: 20_000 }, async t => {
  const kit = serverHarness(t);
  kit.seed();
  const run = kit.launch();
  const owner = kit.invitation().token;
  const port = await run.port();
  const post = (path: string, data: object, token?: string) =>
    run.owner(path, { method: "POST", headers: { Origin: ORIGIN }, body: JSON.stringify(data) }, token);
  const device = await run.enrol("Writer");
  const { accountId } = device;
  const member = (role: "editor" | null) => run.owner(`scripts/${NAME}/sharing-people`, {
    method: "PATCH", body: JSON.stringify(["member", accountId, role])
  }, owner);
  assert.equal((await member("editor")).status, 200);
  const issued = await post(`scripts/${NAME}/account-credential`, {}, device.token);
  assert.equal(issued.status, 201);
  const { token } = await issued.json() as { token: string };
  kit.redact(token);
  const witness = kit.copy(port);
  assert.deepEqual(await hook().enterRetained({
    deployment: "member-access-removed", script: NAME, relayUrl: "ws://127.0.0.1:" + port,
    invitation: { token }
  }), { ok: true });
  t.after(async () => { if (sharedSession()) await hook().leave(); });
  await waitUntil(() => collaborationState().snapshot().relay.serverSaved && witness.text() === "word", t.signal);
  run.send({ holdSyncType: messageYjsUpdate });
  await kit.until(() => run.messages.includes("traffic-armed") || undefined);
  const previousTitle = witness.session.document().title;
  const title = el("doc-title") as HTMLInputElement;
  try {
    title.focus();
    title.setSelectionRange(0, 0);
    assert.equal(title.dispatchEvent(new window.InputEvent("beforeinput", {
      bubbles: true, cancelable: true, inputType: "insertText", data: "Unsent member title "
    })), false);
    await kit.until(() => run.messages.includes("edit-queued") || undefined);
    assert.equal((await member(null)).status, 200);
    await waitUntil(() => collaborationState().snapshot().refusal === "access-removed", t.signal);
  } finally { run.send("release-traffic"); }
  await kit.until(() => run.messages.includes("traffic-released") || undefined);
  assert.equal(witness.session.document().title, previousTitle);
  const exported = await localFileMenuControls().buildFileData("splitpage", "Removed member");
  assert.equal(typeof exported.data, "string");
  assert.ok(String(exported.data).includes("Unsent member title " + previousTitle));
});

test("merge over 15 MB limit via relay onStateless never shows offline or saved, clears picture counts, and opens banner", { timeout: 20_000 }, async t => {
  const kit = serverHarness(t);
  kit.seed();
  const run = kit.launch();
  const port = await run.port();
  const token = kit.invitation().token;
  let triggerStateless: (() => void) | undefined;
  const origAttach = StateFirstProvider.prototype.attach;
  t.mock.method(StateFirstProvider.prototype, "attach", function (this: StateFirstProvider) {
    const config = this.configuration;
    triggerStateless = () => { void config.onStateless?.({ payload: "merge-too-large" }); };
    return origAttach.call(this);
  });
  const realFetch = globalThis.fetch;
  const putStarted = eventResult<undefined>(), putFinish = eventResult<Response>();
  t.mock.method(globalThis, "fetch", (input: string | URL | Request, init?: RequestInit) => {
    if (init?.method === "PUT") {
      putStarted.resolve(undefined);
      return putFinish.promise;
    }
    return realFetch(input, init);
  });

  let connected = false;
  const result = await hook().enterRetained({
    deployment: "merge-limit-relay",
    script: NAME,
    relayUrl: "ws://127.0.0.1:" + port,
    invitation: { token },
    onRelayConnected: ready => { connected = ready; }
  });
  assert.deepEqual(result, { ok: true });
  t.after(async () => {
    putFinish.resolve(new Response(null, { status: 201 }));
    if (sharedSession()) await hook().leave();
  });

  await waitUntil(() => connected && el("btn-save").textContent === "Saved to server", t.signal);
  const picture = intern(png);
  assert.ok(picture);
  assert.deepEqual(await persist([picture.sha256]), []);
  const { nativeEditorRecords } = await import("../../../../src/bootstrap/wiring/shared-session.ts");
  const row = currentDocument()?.rows[0];
  assert.ok(row);
  nativeEditorRecords()?.gallery(row.id, "Picture added", r => { addGalleryPicture(r, picture, "pixel.png"); return true; });
  await putStarted.promise;
  await waitUntil(() => collaborationState().snapshot().pictures.uploading === 1, t.signal);

  const seenLabels: string[] = [];
  const stopSeen = collaborationState().onChange(snap => {
    if (snap.active) seenLabels.push(sharedSaveStatus(snap).label);
  });
  t.after(stopSeen);

  assert.ok(triggerStateless);
  triggerStateless();
  await waitUntil(() => el("btn-save").textContent === "Too large to sync · local work kept", t.signal);

  assert.equal(seenLabels.every(label => !label.startsWith("Offline") && !label.startsWith("Saved")), true, JSON.stringify(seenLabels));
  assert.deepEqual(collaborationState().snapshot().pictures, { checking: 0, uploading: 0, downloading: 0 });
  assert.equal(el("btn-save").getAttribute("data-state"), "warn");
  assert.equal(el("btn-save").getAttribute("data-actionable"), "true");
  assert.equal(el("collab-size-banner").hidden, false);
  assert.equal(el("collab-size-text").textContent, MERGE_TOO_LARGE_MESSAGE);

  el("collab-size-leave").click();
  await waitUntil(() => !sharedSession(), t.signal);
  assert.equal(el("collab-size-banner").hidden, true);
});

test("picture persist failure shows Could not save on this device, opens banner, and clears on Try again", { timeout: 20_000 }, async t => {
  const kit = serverHarness(t);
  kit.seed();
  const run = kit.launch();
  const port = await run.port();
  const token = kit.invitation().token;
  let failBlobPersist = true;
  const mem = createMemoryBackend();
  setBackend({
    ...mem,
    persistent: true,
    put: (sha, bytes, mime, replaceDamaged) =>
      failBlobPersist ? Promise.reject(new DOMException("Disk full", "QuotaExceededError")) : mem.put(sha, bytes, mime, replaceDamaged)
  });
  const realFetch = globalThis.fetch;
  const putFinish = eventResult<Response>();
  t.mock.method(globalThis, "fetch", (input: string | URL | Request, init?: RequestInit) => {
    if (init?.method === "PUT") return putFinish.promise;
    return realFetch(input, init);
  });

  t.after(() => { setBackend({ ...createMemoryBackend(), persistent: true }); });

  let connected = false;
  const result = await hook().enterRetained({
    deployment: "pic-persist-fail",
    script: NAME,
    relayUrl: "ws://127.0.0.1:" + port,
    invitation: { token },
    onRelayConnected: ready => { connected = ready; }
  });
  assert.deepEqual(result, { ok: true });
  t.after(async () => {
    putFinish.resolve(new Response(null, { status: 201 }));
    if (sharedSession()) await hook().leave();
  });

  await waitUntil(() => connected && el("btn-save").textContent === "Saved to server", t.signal);
  const picture = intern(png);
  assert.ok(picture);
  const { nativeEditorRecords } = await import("../../../../src/bootstrap/wiring/shared-session.ts");
  const row = currentDocument()?.rows[0];
  assert.ok(row);
  nativeEditorRecords()?.gallery(row.id, "Picture added", r => { addGalleryPicture(r, picture, "pixel.png"); return true; });

  await waitUntil(() => el("btn-save").textContent === "Could not save on this device", t.signal);
  assert.equal(el("save-error-banner").hidden, false);

  const said: string[] = [];
  t.mock.method(notices, "show", (message: string) => { said.push(message); });
  const narration = document.querySelector<HTMLElement>('#rows .cell-editable[data-field="audioText"]');
  assert.ok(narration);
  narration.focus();
  setCellSelection(narration, 0);
  narration.dispatchEvent(new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: "Unstored " }));
  assert.match(narration.textContent ?? "", /^Unstored /);
  assert.deepEqual(documentEntry.before(), { refused: "shared-copy-unsaved" });
  assert.equal(said.at(-1), "Your last words are still being saved on this device. Try again in a moment.",
    "only the picture failed, so the words are not said to be lost");

  failBlobPersist = false;
  putFinish.resolve(new Response(null, { status: 201 }));
  el("save-error-retry").click();
  await waitUntil(() => el("save-error-banner").hidden && el("btn-save").textContent === "Saved to server", t.signal);
  assert.deepEqual(await hook().leave(), { ok: true });
});

test("offline picture placeholders survive admission, disconnect and credential replacement without uploads", async t => {
  const session = seedSession({ A: "Waiting for admission" });
  const { createRetainedPictureBinding } = await import("../../../../src/bootstrap/wiring/retained-shared-script.ts");
  const binding = createRetainedPictureBinding({
    pictureOrigin: "http://127.0.0.1:19999", script: NAME, token: "old", waitForAdmission: true,
    sessionCurrent: () => true, onLocalError: () => {}
  });
  const fetch = t.mock.method(globalThis, "fetch", () => Promise.reject(new Error("Unexpected network access")));
  t.after(() => { binding.detach(); session.close(); collaborationState().leave(); });
  async function placeholder() {
    const img = document.createElement("img");
    img.setAttribute("data-blob", "f".repeat(64));
    document.body.appendChild(img);
    try {
      await hydrateBlobImages(img);
      return img.alt;
    } finally { img.remove(); }
  }
  collaborationState().enter();
  binding.activate();
  assert.equal(await placeholder(), "Picture not uploaded yet");
  binding.reconnect(session);
  assert.equal(await placeholder(), "Picture not uploaded yet");
  binding.onRelayEvent({ kind: "status", status: {
    connected: false, firstSyncDone: true, serverSaved: false, pendingChangeCount: 0
  } });
  assert.equal(await placeholder(), "Picture not uploaded yet");
  binding.replaceToken(session, "new");
  assert.equal(await placeholder(), "Picture not uploaded yet");
  binding.detach();
  assert.equal(await placeholder(), "Image unavailable");
  assert.equal(fetch.mock.callCount(), 0);
});

test("changing the invitation rebinds pictures to the new credential on the same session", { timeout: 20_000 }, async t => {
  const session = seedSession({ A: "Keep this session" });
  const put = eventResult<string | null>();
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (input: string | URL | Request, init?: RequestInit) => {
    if (init?.method === "PUT") {
      put.resolve(new Headers(init.headers).get("Authorization"));
      return Promise.resolve(new Response(null, { status: 201 }));
    }
    return realFetch(input, init);
  });

  const { createRetainedPictureBinding } = await import("../../../../src/bootstrap/wiring/retained-shared-script.ts");
  const binding = createRetainedPictureBinding({
    pictureOrigin: "http://127.0.0.1:19999",
    script: NAME,
    token: "guest-fixture",
    sessionCurrent: () => true,
    onLocalError: () => {}
  });
  t.after(() => { binding.detach(); session.close(); collaborationState().leave(); });
  collaborationState().enter();
  binding.bindCopy({ session });
  binding.activate();
  binding.replaceToken(session, "owner-fixture");

  const picture = intern(png);
  assert.ok(picture);
  assert.deepEqual(await persist([picture.sha256]), []);
  const row = session.document().rows[0];
  assert.ok(row);
  assert.equal(session.commands.setField({ kind: "gallery", id: row.id }, { imageRef: picture }).kind, "written");
  assert.equal(await put.promise, "Bearer owner-fixture");
});

test("a downloaded shared picture is announced to the views that asked for it", { timeout: 20_000 }, async t => {
  const session = seedSession({ A: "Waiting for a picture" });
  const wanted = image("png", 31, 19);
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (input: string | URL | Request, init?: RequestInit) =>
    String(input).endsWith("/pictures/" + wanted.sha256)
      ? Promise.resolve(new Response(Uint8Array.from(wanted.bytes), { status: 200 })) : realFetch(input, init));

  const { createRetainedPictureBinding } = await import("../../../../src/bootstrap/wiring/retained-shared-script.ts");
  const binding = createRetainedPictureBinding({
    pictureOrigin: "http://127.0.0.1:19999", script: NAME, token: "fixture-token",
    sessionCurrent: () => true, onLocalError: () => {}
  });
  const announced = eventResult<boolean>();
  t.after(pictureArrivals.subscribe(() => announced.resolve(has(wanted.sha256))));
  t.after(() => { binding.detach(); session.close(); collaborationState().leave(); });
  collaborationState().enter();
  binding.bindCopy({ session });
  binding.activate();
  const row = session.document().rows[0];
  assert.ok(row);
  assert.equal(session.commands.setField({ kind: "gallery", id: row.id }, { imageRef: wanted.record }).kind, "written");
  assert.equal(await announced.promise, true);
});

test("session-replaced rebinds picture session so subsequent pictures keep uploading", { timeout: 20_000 }, async t => {
  const firstSession = seedSession({ A: "Before replace" });
  const secondSession = openNativeSession({ kind: "state", state: firstSession.encodeState() }, { actor: "tester", sanitize: v => String(v ?? "") });
  t.after(() => { firstSession.close(); secondSession.close(); });

  const putStarted = eventResult<undefined>(), putFinish = eventResult<Response>();
  const uploadedUrls: string[] = [];
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (input: string | URL | Request, init?: RequestInit) => {
    if (init?.method === "PUT") {
      uploadedUrls.push(String(input));
      putStarted.resolve(undefined);
      return putFinish.promise;
    }
    return realFetch(input, init);
  });

  collaborationState().enter({ relay: { connected: true, firstSyncDone: true, pendingChangeCount: 0, serverSaved: false } });
  const { createRetainedPictureBinding } = await import("../../../../src/bootstrap/wiring/retained-shared-script.ts");
  let active = true;
  const binding = createRetainedPictureBinding({
    pictureOrigin: "http://127.0.0.1:19999",
    script: NAME,
    token: "fixture-token",
    sessionCurrent: () => active,
    onLocalError: err => { collaborationState().setLocalWriteError(err); }
  });
  t.after(() => {
    active = false;
    putFinish.resolve(new Response(null, { status: 201 }));
    binding.detach();
    collaborationState().leave();
  });

  binding.bindCopy({ session: firstSession });
  binding.activate();
  assert.equal(el("btn-save").textContent, "Saved on this device");

  firstSession.close();
  binding.onRelayEvent({ kind: "session-replaced", session: secondSession, undoHistory: "fresh" });
  binding.onRelayEvent({ kind: "status", status: { connected: true, firstSyncDone: true, pendingChangeCount: 0, serverSaved: false } });

  const picture = intern(png);
  assert.ok(picture);
  assert.deepEqual(await persist([picture.sha256]), []);
  const row = secondSession.document().rows[0];
  assert.ok(row);
  assert.equal(secondSession.commands.setField({ kind: "gallery", id: row.id }, { imageRef: picture }).kind, "written");

  await putStarted.promise;
  await waitUntil(() => el("btn-save").textContent === "Saved on this device · uploading pictures", t.signal);
  assert.equal(uploadedUrls.length, 1);

  putFinish.resolve(new Response(null, { status: 201 }));
  await waitUntil(() => el("btn-save").textContent === "Saved on this device", t.signal);
  assert.deepEqual(collaborationState().snapshot().pictures, { checking: 0, uploading: 0, downloading: 0 });
});

for (const path of ["covered", "unsent", "invitation", "older-seed", "missing-picture"]) test(`retained device meets an upgraded relay via ${path}`, { timeout: 25_000 }, async t => {
  const kit = serverHarness(t), deployment = "return-joined-" + path;
  const localOnly = path !== "covered";
  const source = open(seed({ rows: [{ id: "A", audioText: "ab" }, { id: "B", audioText: "cd" }] }));
  written(source.commands.joinRow("B", "A", " / "));
  const seedBeforeUpgrade = source.encodeState();
  const converted = convertJoinHead(seedBeforeUpgrade);
  const picture = intern(png);
  assert.ok(picture);
  assert.deepEqual(await persist([picture.sha256]), []);
  const expectedPicture = path === "missing-picture" ? { ...picture, sha256: "f".repeat(64) } : picture;
  if (localOnly) {
    written(source.commands.typeText(anchor(source, 0), "X", {}));
    assert.equal(source.commands.setField({ kind: "gallery", id: "A" }, { imageRef: expectedPicture }).kind, "written");
  }
  const uploads: string[] = [], realFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (input: string | URL | Request, init?: RequestInit) => {
    if (init?.method === "PUT") uploads.push(String(input));
    return realFetch(input, init);
  });
  const state = source.encodeState();
  source.close();
  {
    using db = openWriter(kit.directory);
    db.prepare("INSERT INTO documents(name,state) VALUES (?,?)").run(NAME, converted.state);
  }
  const run = kit.launch(), relayUrl = "ws://127.0.0.1:" + await run.port(), token = kit.invitation().token;
  const files: string[] = [];
  let notice = "";
  t.mock.method(fileDelivery, "deliver", async (name: string, data: unknown, options: { savedMsg: string }) => {
    notice = options.savedMsg;
    assert.equal(name, "Recovered script.splitpage");
    assert.equal(typeof data, "string");
    files.push(String(data));
    return true;
  });
  t.after(async () => { if (sharedSession()) await hook().leave(); });
  const opened = capture();
  assert.deepEqual(await hook().enterRetained({
    deployment, script: NAME, invitation: { token, state }, connect: opened.connect
  }), { ok: true });
  assert.equal((await opened.replica().flush()).kind, "stored");
  const original = opened.replica().session.encodeState();
  assert.deepEqual(leaveRunningSharedSession(false), { ok: true });
  assert.deepEqual(await hook().enterRetained({
    deployment, script: NAME, relayUrl, ...(path === "invitation" && { invitation: { token } }),
    ...(path === "older-seed" && { invitation: { token, state: seedBeforeUpgrade } })
  }), { ok: true });
  if (localOnly) {
    await waitUntil(() => el("collab-size-text").textContent?.includes("separate recovery copy") === true, t.signal);
    assert.equal(files.length, 1);
    const file = files[0];
    assert.ok(file);
    const recovered = migrateRows(parseSplitpageFile(file));
    assert.equal(recovered.rows[0]?.audioText, "Xab / cd");
    assert.deepEqual(recovered.rows[0]?.imageRef, expectedPicture);
    if (path === "missing-picture") assert.match(notice, /missing picture/i);
    else assert.ok(file.includes(Buffer.from(png).toString("base64")));
    assert.match(notice, /check your downloads/i);
    assert.deepEqual(uploads, []);
    assert.notEqual(recovered.docId, currentDocument()?.docId);
    assert.equal(collaborationState().snapshot().relay.serverSaved, false);
    assert.equal(currentDocument()?.rows[0]?.audioText, "Xab / cd");
    assert.deepEqual(leaveRunningSharedSession(false), { ok: true });
    const next = capture();
    assert.deepEqual(await hook().enterRetained({ deployment, script: NAME, connect: next.connect }), { ok: true });
    assert.deepEqual(next.replica().session.encodeState(), original);
  } else {
    await waitUntil(() => collaborationState().snapshot().relay.serverSaved, t.signal);
    assert.equal(files.length, 0);
    assert.equal(currentDocument()?.rows[0]?.audioText, "ab / cd");
    assert.deepEqual(leaveRunningSharedSession(false), { ok: true });
    const next = capture();
    assert.deepEqual(await hook().enterRetained({ deployment, script: NAME, connect: next.connect }), { ok: true });
    assert.equal(next.replica().session.ydoc.getMap("meta").get("format"), 3);
    assert.equal(currentDocument()?.rows[0]?.audioText, "ab / cd");
  }
});
