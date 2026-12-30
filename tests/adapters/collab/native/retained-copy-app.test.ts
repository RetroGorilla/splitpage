import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { IDBObjectStore } from "fake-indexeddb";
import { WebSocketServer } from "ws";
import { scriptAccess } from "../../../../collab-server/access.ts";
import { refsIn } from "../../../../shared/blob-policy.ts";
import { bootApp, closeApp, rewireRunningApp } from "../../../../src/test/_app-boot.mjs";
import { capture, DB_NAME, invitation, REPLICAS, seedSession, STORE_OPTIONS, storedEntries, typeAt } from "./local-store-fixture.ts";
import { finishStartup, sharedHook as hook } from "./shared-hook.ts";
import { eventResult, idbResult } from "./indexeddb-fixture.ts";
import { openWriter } from "../../../../collab-server/storage.ts";
import { convertJoinHead } from "../../../../src/adapters/collab/native/convert-joins.ts";
import { upgradeNativeToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import { createBrowserNativeLocalStore } from "../../../../src/adapters/collab/native/browser-local-store.ts";
import type { DraftPayload } from "../../../../src/application/recovery/draft-origin.ts";
import { desktopFixture, desktopTestCipher, replicaFileFaults, replicasAt } from "./desktop-local-store-fixture.ts";
import { imageRecordOf } from "../../../../src/core/document/media.ts";
import { createMemoryBackend, intern, persist, setBackend } from "../../../../src/adapters/storage/02c-blobs.ts";
import { localFileMenuControls } from "../../../../src/bootstrap/wiring/local-files.ts";
import { notices } from "../../../../src/bootstrap/wiring/ports/effects.ts";
import { currentDocument, sessionEntryRefusal } from "../../../../src/bootstrap/wiring/session-owner.ts";
import { collaborationSnapshot, retrySharedLocalWrite } from "../../../../src/bootstrap/wiring/collaboration-owner.ts";
import { actions } from "../../../../src/bootstrap/wiring/ports/actions.ts";
import { sharedUndoRoute } from "../../../../src/bootstrap/wiring/undo.ts";
import { openDocument } from "../../../../src/bootstrap/wiring/transition-owners.ts";
import { screen } from "../../../../src/bootstrap/wiring/ports/screen.ts";
import { cycleRowStatus } from "../../../../src/bootstrap/wiring/beat-status.ts";
import { setCellSelection } from "../../../../src/features/common/cell-selection.ts";
import { NAME, ORIGIN, serverHarness } from "./server-harness.ts";
import { RelayBridge, RelaySignals } from "./relay-harness.ts";
import { sharedHistoryHttp } from "../../../../src/adapters/collab/native/version-http.ts";
import { prepareNativeHistoryRestore } from "../../../../src/adapters/collab/native/restore.ts";
import { StateFirstProvider } from "../../../../src/adapters/collab/native/state-first-provider.ts";
import { printDialog } from "../../../../src/bootstrap/wiring/ports/printing.ts";
import { restoreDesktop, useDesktopForTest } from "../../../../src/adapters/desktop/desktop-port.ts";

const identity = (script: string) => ({ deployment: "local-fixture", script });
const scope = (script: string) => "local-fixture/" + script;
const ok = { ok: true };
const abandonedPicture = { sha256: "f".repeat(64), width: 1, height: 1, mime: "image/png" };

type Signal = ReturnType<typeof eventResult<undefined>>;

function holdComplete(tx: IDBTransaction, reached: Signal, release: Signal) {
  tx.addEventListener("complete", event => {
    const complete = tx.oncomplete;
    tx.oncomplete = null;
    reached.resolve(undefined);
    void release.promise.then(() => { complete?.call(tx, event); });
  });
}

test("join uses the current picture references and export lists a later missing picture", { timeout: 10_000 }, async t => {
  const source = seedSession({ A: "Retained narration" });
  const row = source.document().rows[0];
  assert.ok(row);
  const target = { kind: "gallery", id: row.id } as const;
  assert.equal(source.commands.setField(target, { imageRef: abandonedPicture }).kind, "written");
  const state = source.encodeState();
  source.close();
  const png = Uint8Array.from(Buffer.from("89504e470d0a1a0a0000000d494844520000000100000001", "hex"));
  const replacement = imageRecordOf(png);
  assert.ok(replacement);
  let sawInitial = false, sawReplacement = false, replacementReady = false;
  let holdDownload = false, pendingDownload: AbortSignal | undefined;
  t.mock.method(globalThis, "fetch", (url: URL, init?: RequestInit) => {
    if (url.pathname.endsWith(replacement.sha256)) {
      sawReplacement = true;
      if (replacementReady) return Promise.resolve(new Response(png));
    } else {
      sawInitial = true;
      if (holdDownload && init?.signal) {
        pendingDownload = init.signal;
        const signal = pendingDownload;
        return new Promise<Response>(resolve => {
          signal.addEventListener("abort", () => resolve(new Response(null, { status: 404 })), { once: true });
        });
      }
    }
    return Promise.resolve(new Response(null, { status: 404 }));
  });
  const opened = capture();
  const joinLifetime = new AbortController();
  const entering = hook().enterRetained({
    ...identity("pictures"), pictureOrigin: window.location.origin, connect: opened.connect,
    signal: joinLifetime.signal,
    invitation: { state, token: randomBytes(32).toString("base64url") }
  });
  let joined = false;
  void entering.then(() => { joined = true; });
  while (!sawInitial) await delay(10, undefined, { signal: t.signal });
  assert.equal(joined, false);
  assert.equal(opened.replica().session.commands.setField(target, { imageRef: replacement }).kind, "written");
  while (!sawReplacement) await delay(10, undefined, { signal: t.signal });
  assert.equal(joined, false);
  replacementReady = true;
  assert.deepEqual(await entering, ok);
  joinLifetime.abort();
  t.after(async () => {
    if (!opened.replica().session.isClosingOrClosed()) {
      await opened.replica().flush();
      await hook().leave();
    }
  });

  assert.equal(opened.replica().session.commands.setField(target, {
    imageRef: abandonedPicture, imageName: "Pending reference.png"
  }).kind, "written");
  while (!refsIn(currentDocument()).includes(abandonedPicture.sha256)) {
    await delay(10, undefined, { signal: t.signal });
  }
  const warn = t.mock.method(notices, "show", () => {});
  const namesPicture = (warnings: readonly string[]) => warnings.some(text => /Pending reference\.png/.test(text));
  const exported = await localFileMenuControls().buildFileData("splitpage", "Retained copy");
  assert.equal(typeof exported.data, "string");
  const saved = JSON.parse(String(exported.data)) as { rows: { imageRef?: { sha256: string }; visualImage?: string }[] };
  assert.equal(saved.rows[0]?.imageRef?.sha256, abandonedPicture.sha256);
  assert.ok(!saved.rows[0]?.visualImage);
  const warnsAboutPicture = () => namesPicture(warn.mock.calls.filter(call => call.arguments[1] === "warn").map(call => String(call.arguments[0])));
  assert.ok(namesPicture(exported.warnings));
  for (const format of ["html", "docx", "md", "md-table", "csv"]) {
    const { warnings } = await localFileMenuControls().buildFileData(format, "Retained copy");
    assert.equal(namesPicture(warnings), format !== "csv", format);
  }
  assert.equal(warnsAboutPicture(), false);
  t.mock.method(printDialog, "reserve", () => ({
    ended: new Promise<never>(() => {}),
    close() {},
    print() { assert.ok(warnsAboutPicture()); return Promise.resolve({ opened: true, unavailablePictures: 0 }); }
  }));
  await localFileMenuControls().runExport("export-pdf");
  assert.ok(warnsAboutPicture());
  const delivery: string[] = [];
  let cancelled = false;
  useDesktopForTest({
    async printToPdf(html) {
      assert.match(html, /id="script"/);
      delivery.push("print");
      return { bytes: new TextEncoder().encode("%PDF-1.7"), unavailablePictures: 0 };
    },
    async saveFileDialog({ suggestedName }) {
      assert.ok(suggestedName);
      assert.equal(warnsAboutPicture(), false, suggestedName);
      delivery.push(suggestedName.endsWith(".pdf") ? "choose-pdf" : "choose-file");
      if (cancelled) return null;
      return { id: "fixture", name: suggestedName };
    },
    async writeFile(_id, bytes) {
      assert.equal(warnsAboutPicture(), false);
      delivery.push("write");
      return { lastModified: 1, size: bytes.byteLength };
    }
  });
  try {
    for (const cancel of [false, true]) {
      cancelled = cancel;
      const written = cancel ? [] : ["write"];
      for (const format of ["splitpage", "html", "docx", "md", "md-table", "csv"]) {
        warn.mock.resetCalls();
        assert.equal(await localFileMenuControls().runExport("export-" + format), true);
        assert.deepEqual(delivery.splice(0), ["choose-file", ...written], format);
        assert.equal(warnsAboutPicture(), !cancel && format !== "csv", format);
      }
      warn.mock.resetCalls();
      assert.equal(await localFileMenuControls().runExport("export-pdf"), true);
      assert.deepEqual(delivery.splice(0), ["print", "choose-pdf", ...written]);
      assert.equal(warnsAboutPicture(), !cancel);
    }
  } finally { restoreDesktop(); }
  holdDownload = true;
  while (!pendingDownload) await delay(10, undefined, { signal: t.signal });
  assert.equal((await opened.replica().flush()).kind, "stored");
  assert.deepEqual(await hook().leave(), ok);
  assert.equal(pendingDownload.aborted, true);
});

before(async () => {
  await bootApp(undefined, { onboarded: true });
  await finishStartup();
});
after(closeApp);

test("joining from a relay invitation clears old Undo when a restore lands before the live sync", { timeout: 10_000 }, async t => {
  const kit = serverHarness(t);
  const run = kit.launch();
  const port = await run.port();
  const source = seedSession({ A: "alpha", B: "bravo", C: "charlie" });
  const state = source.encodeState();
  source.close();
  const { scriptId, owner, guest } = await run.createScriptWithCredentials(randomUUID(), state);
  assert.ok(owner && guest);
  const writer = kit.copy(port, { kind: "empty" }, scriptId, owner.token);
  await kit.until(() => writer.text() === "alpha" || undefined);
  typeAt(writer.session, 0, "new ");
  await kit.until(() => run.messages.includes(`stored:${scriptId}`) || undefined);
  const http = sharedHistoryHttp(`http://127.0.0.1:${port}`, scriptId, owner.token);
  const proposal = prepareNativeHistoryRestore(await writer.relay.readHistoryBase(t.signal), await http.read(1, t.signal));

  const signals = new RelaySignals(t.signal);
  const bridge = new RelayBridge(`ws://127.0.0.1:${port}`, signals, ORIGIN);
  const uploads: (() => void)[] = [];
  let held = true;
  bridge.configure = link => {
    if (bridge.links.length === 2) link.upload = (_, forward) => { if (held) uploads.push(forward); else forward(); };
  };
  t.after(async () => {
    try { await hook().leave(); }
    finally { await bridge.close(); }
  });
  const result = await hook().enterRetained({ ...identity(scriptId), relayUrl: await bridge.listen(), invitation: { token: guest.token } });
  assert.deepEqual(result, ok);
  await signals.until(() => uploads.length > 0 || undefined);
  assert.equal(currentDocument()?.rows[0]?.audioText, "new alpha");
  cycleRowStatus("B");
  cycleRowStatus("C");
  assert.equal(sharedUndoRoute()?.actions.undo().ok, true);

  assert.equal(await http.restore(1, proposal, "Owner", t.signal), "restored");
  held = false;
  uploads.forEach(forward => forward());
  while (currentDocument()?.rows[0]?.audioText !== "alpha") await delay(10, undefined, { signal: t.signal });
  assert.equal(currentDocument()?.rows[1]?.status, "ready");
  assert.deepEqual(sharedUndoRoute()?.actions.undo(), { ok: false, empty: true });
  assert.deepEqual(sharedUndoRoute()?.actions.redo(), { ok: false, empty: true });
  cycleRowStatus("C");
  assert.equal(sharedUndoRoute()?.actions.undo().ok, true);
});

async function currentText() {
  const { currentDocument } = await import("../../../../src/bootstrap/wiring/session-owner.ts");
  return currentDocument()?.rows[0]?.audioText ?? "";
}

async function openAfterCancelledJoin(name: string, signal: AbortSignal) {
  const store = createBrowserNativeLocalStore();
  for (;;) {
    const copy = await store.open(name, STORE_OPTIONS);
    if (copy.kind !== "failed" || copy.reason !== "locked") return copy;
    await delay(10, undefined, { signal });
  }
}

test("a retained invitation gets its first state from the existing relay provider", { timeout: 10_000 }, async t => {
  const kit = serverHarness(t);
  kit.seed();
  const port = await kit.launch().port();
  const token = kit.invitation().token;
  const connected = eventResult<undefined>();
  assert.deepEqual(await hook().enterRetained({
    deployment: "live-relay", script: NAME,
    relayUrl: "ws://127.0.0.1:" + port, invitation: { token }, signal: t.signal,
    onRelayConnected: ready => { if (ready) connected.resolve(undefined); }
  }), ok);
  await connected.promise;
  assert.equal(await currentText(), "word");
  assert.deepEqual(await hook().leave(), ok);
});

for (const result of ["delayed", "failed", "cancelled"] as const) {
  test(`real relay entry waits for its initial write receipt when storage is ${result}`, { timeout: 10_000 }, async t => {
    const kit = serverHarness(t);
    kit.seed();
    const port = await kit.launch().port();
    const deployment = "initial-" + result, name = deployment + "/" + NAME;
    const previous = randomBytes(32).toString("base64url");
    const store = createBrowserNativeLocalStore();
    const existing = await store.open(name, STORE_OPTIONS);
    assert.equal(existing.kind, "opened");
    assert.ok(existing.membership);
    await existing.membership.join(previous);
    existing.session.close();
    await existing.closed;
    const add = IDBObjectStore.prototype.add;
    const release = eventResult<undefined>(), reached = eventResult<undefined>(), connected = eventResult<undefined>();
    const original = JSON.stringify(currentDocument());
    const cancel = new AbortController();
    const gate = t.mock.method(IDBObjectStore.prototype, "add", function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
      if (this.name !== REPLICAS) return add.call(this, value, key);
      if (result === "failed") throw new DOMException("Fixture write failure", "QuotaExceededError");
      const tx = this.transaction;
      holdComplete(tx, reached, release);
      return add.call(this, value, key);
    });
    const token = kit.invitation().token;
    const joining = hook().enterRetained({
      deployment, script: NAME, relayUrl: "ws://127.0.0.1:" + port, invitation: { token }, signal: cancel.signal,
      onRelayConnected: ready => { if (ready) connected.resolve(undefined); }
    });
    try {
      if (result !== "failed") {
        await reached.promise;
        const database = await idbResult(window.indexedDB.open(DB_NAME));
        try {
          const current: unknown = await idbResult(database.transaction("invitations").objectStore("invitations").get(name));
          assert.deepEqual(current, { token: previous, role: "guest" });
        } finally { database.close(); }
        assert.equal(JSON.stringify(currentDocument()), original);
        if (result === "cancelled") {
          cancel.abort();
          assert.deepEqual(await joining, { ok: false, reason: "opening-pending" });
          assert.deepEqual(await store.open(name, STORE_OPTIONS), { kind: "failed", reason: "locked" });
        }
      } else assert.deepEqual(await joining, { ok: false, reason: "quota" });
    } finally {
      release.resolve(undefined);
      gate.mock.restore();
    }
    if (result === "delayed") {
      assert.deepEqual(await joining, ok);
      await connected.promise;
      assert.equal(await currentText(), "word");
      assert.deepEqual(await hook().leave(), ok);
    } else {
      const retained = await openAfterCancelledJoin(name, t.signal);
      assert.equal(retained.kind, "opened");
      try { assert.equal(await retained.membership?.token() === previous, true); }
      finally { retained.session.close(); await retained.closed; }
      if (result === "cancelled") {
        const reopened = capture();
        assert.deepEqual(await hook().enterRetained({ deployment, script: NAME, connect: reopened.connect }), ok);
        assert.equal(await reopened.replica().membership?.token() === previous, true);
        assert.equal(await currentText(), "word");
        assert.deepEqual(await hook().leave(), ok);
      }
    }
  });
}

test("an online retained reopen resumes a picture upload after temporary refusal and reconnect", { timeout: 20_000 }, async t => {
  const kit = serverHarness(t);
  const state = kit.seed();
  const port = await kit.launch({ SPLITPAGE_MAX_CONNECTIONS_PER_INVITATION: "1" }).port();
  const token = kit.invitation().token;
  const entry = { deployment: "resume-upload", script: NAME };
  const opened = capture();
  assert.deepEqual(await hook().enterRetained({ ...entry, invitation: { token, state }, connect: opened.connect }), ok);
  const local = opened.replica();
  const picture = intern(Uint8Array.from(Buffer.from("89504e470d0a1a0a0000000d494844520000001200000001", "hex")));
  assert.ok(picture);
  assert.deepEqual(await persist([picture.sha256]), []);
  const row = local.session.document().rows[0];
  assert.ok(row);
  assert.equal(local.session.commands.setField({ kind: "gallery", id: row.id }, { imageRef: picture }).kind, "written");
  assert.equal((await local.flush()).kind, "stored");
  await rewireRunningApp({});
  await finishStartup();
  await local.closed;

  const blocker = kit.copy(port);
  await kit.until(() => blocker.relay.status().firstSyncDone || undefined);
  const refused = eventResult<undefined>(), delivered = eventResult<undefined>();
  const attach = StateFirstProvider.prototype.attach;
  t.mock.method(StateFirstProvider.prototype, "attach", function (this: StateFirstProvider) {
    this.on("authenticationFailed", () => refused.resolve(undefined));
    return attach.call(this);
  });
  let online = false;
  const fetchPicture = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url: URL, init?: RequestInit) => {
    if (init?.method !== "PUT" || !url.pathname.endsWith(picture.sha256)) return fetchPicture(url, init);
    if (!online) return new Response(null, { status: 503 });
    const response = await fetchPicture(url, init);
    if (response.ok) delivered.resolve(undefined);
    return response;
  });
  assert.deepEqual(await hook().enterRetained({
    ...entry, relayUrl: "ws://127.0.0.1:" + port, onRelayConnected: connected => { online = connected; }
  }), ok);
  await refused.promise;
  assert.equal(online, false);
  blocker.close();
  await delivered.promise;
  assert.equal(online, true);
  assert.deepEqual(await hook().leave(), ok);
});

test("a reconnected or reopened shared script asks about its pictures instead of sending them again", { timeout: 20_000 },
  async t => {
    const kit = serverHarness(t);
    const state = kit.seed();
    const port = await kit.launch().port();
    const entry = { deployment: "picture-reopen", script: NAME };
    const opened = capture();
    assert.deepEqual(await hook().enterRetained({ ...entry, invitation: { token: kit.invitation().token, state },
      connect: opened.connect }), ok);
    const local = opened.replica();
    const picture = intern(Uint8Array.from(Buffer.from("89504e470d0a1a0a0000000d494844520000001300000001", "hex")));
    assert.ok(picture);
    assert.deepEqual(await persist([picture.sha256]), []);
    const row = local.session.document().rows[0];
    assert.ok(row);
    assert.equal(local.session.commands.setField({ kind: "gallery", id: row.id }, { imageRef: picture }).kind, "written");
    assert.equal((await local.flush()).kind, "stored");
    await rewireRunningApp({});
    await finishStartup();
    await local.closed;

    const methods: string[] = [];
    const request = globalThis.fetch;
    t.mock.method(globalThis, "fetch", (url: URL, init?: RequestInit) => {
      if (String(url).endsWith(picture.sha256)) methods.push(init?.method ?? "GET");
      return request(url, init);
    });
    let connection: StateFirstProvider["configuration"]["websocketProvider"] | undefined;
    const attach = StateFirstProvider.prototype.attach;
    t.mock.method(StateFirstProvider.prototype, "attach", function (this: StateFirstProvider) {
      connection = this.configuration.websocketProvider;
      return attach.call(this);
    });
    const until = async (ready: () => boolean) => {
      while (!ready()) await delay(10, undefined, { signal: t.signal });
    };
    const saved = () => collaborationSnapshot().relay.serverSaved;
    const open = async () => {
      assert.deepEqual(await hook().enterRetained({ ...entry, relayUrl: "ws://127.0.0.1:" + port }), ok);
      await until(saved);
    };

    await open();
    assert.deepEqual(methods.splice(0), ["HEAD", "PUT"]);
    const socket = connection?.webSocket;
    assert.ok(socket);
    socket.close();
    await until(() => !collaborationSnapshot().relay.connected);
    await until(saved);
    assert.deepEqual(methods.splice(0), ["HEAD"]);

    await rewireRunningApp({});
    await finishStartup();
    await navigator.locks.request(DB_NAME + ":" + entry.deployment + "/" + NAME, () => {});
    await open();
    assert.deepEqual(methods.splice(0), ["HEAD"]);

    await rm(join(kit.directory, "pictures", picture.sha256));
    const reopenedSocket = connection?.webSocket;
    assert.ok(reopenedSocket);
    reopenedSocket.close();
    await until(() => !collaborationSnapshot().relay.connected);
    await until(saved);
    assert.deepEqual(methods.splice(0), ["HEAD", "PUT"]);
    assert.deepEqual(await hook().leave(), ok);
  });

test("a stalled first sync can be cancelled without retaining the invitation", { timeout: 10_000 }, async t => {
  const kit = serverHarness(t);
  kit.seed();
  const run = kit.launch();
  const port = await run.port();
  run.send("hold-load");
  await kit.until(() => run.messages.includes("load-armed") || undefined);
  const cancel = new AbortController();
  const deployment = "cancelled-first-sync";
  const joining = hook().enterRetained({
    deployment, script: NAME, relayUrl: "ws://127.0.0.1:" + port,
    invitation: { token: kit.invitation().token }, signal: cancel.signal
  });
  await kit.until(() => run.messages.includes("loading") || undefined);
  cancel.abort();
  assert.deepEqual(await joining, { ok: false, reason: "opening-pending" });
  const copy = await openAfterCancelledJoin(deployment + "/" + NAME, t.signal);
  assert.equal(copy.kind, "opened");
  try { assert.equal(await copy.membership?.token(), null); }
  finally { copy.session.close(); await copy.closed; }
});

test("cancelling a real relay join waiting for a picture preserves the previous membership", { timeout: 10_000 }, async t => {
  const kit = serverHarness(t);
  kit.seed();
  const run = kit.launch();
  const port = await run.port();
  const writer = kit.copy(port), witness = kit.copy(port);
  await kit.until(() => writer.relay.status().firstSyncDone && witness.relay.status().firstSyncDone || undefined);
  const row = writer.session.document().rows[0];
  assert.ok(row);
  assert.equal(writer.session.commands.setField({ kind: "gallery", id: row.id }, { imageRef: abandonedPicture }).kind, "written");
  await kit.until(() => refsIn(witness.session.document()).includes(abandonedPicture.sha256) || undefined);

  const deployment = "cancelled-join";
  const scope = deployment + "/" + NAME;
  const store = createBrowserNativeLocalStore();
  const kept = await store.open(scope, STORE_OPTIONS);
  assert.equal(kept.kind, "opened");
  assert.ok(kept.membership);
  const previous = randomBytes(32).toString("base64url");
  await kept.membership.join(previous);
  kept.session.close();
  await kept.closed;

  const cancel = new AbortController();
  const request = globalThis.fetch;
  let wasPending = false;
  t.mock.method(globalThis, "fetch", async (url: URL, init?: RequestInit) => {
    const response = await request(url, init);
    if (url.pathname.endsWith(abandonedPicture.sha256) && response.status === 404) wasPending = true;
    return response;
  });
  const joining = hook().enterRetained({
    deployment, script: NAME, relayUrl: "ws://127.0.0.1:" + port,
    invitation: { token: kit.invitation().token }, signal: cancel.signal
  });
  while (!wasPending) await delay(10, undefined, { signal: t.signal });
  cancel.abort();
  assert.deepEqual(await joining, { ok: false, reason: "opening-pending" });
  const member = await openAfterCancelledJoin(scope, t.signal);
  assert.equal(member.kind, "opened");
  try { assert.equal(await member.membership?.token(), previous); }
  finally { member.session.close(); await member.closed; }
});

test("a picture held only in memory cannot complete a retained join", { timeout: 10_000 }, async t => {
  const source = seedSession({ A: "Retained narration" });
  const row = source.document().rows[0];
  assert.ok(row);
  const png = Uint8Array.from(Buffer.from("89504e470d0a1a0a0000000d494844520000000d00000001", "hex"));
  const ref = imageRecordOf(png);
  assert.ok(ref);
  assert.equal(source.commands.setField({ kind: "gallery", id: row.id }, { imageRef: ref }).kind, "written");
  const state = source.encodeState();
  source.close();
  t.mock.method(globalThis, "fetch", () => Promise.resolve(new Response(png)));
  setBackend(createMemoryBackend());
  t.after(() => setBackend(null));
  const entry = identity("nondurable-picture");
  const result = await hook().enterRetained({
    ...entry, pictureOrigin: window.location.origin, invitation: { state, token: randomBytes(32).toString("base64url") }
  });
  assert.deepEqual(result, { ok: false, reason: "pictures-unavailable" });
  const copy = await createBrowserNativeLocalStore().open(scope(entry.script), STORE_OPTIONS);
  assert.equal(copy.kind, "opened");
  try { assert.equal(await copy.membership?.token(), null); }
  finally { copy.session.close(); await copy.closed; }
});

test("a stalled Format 3 reopen preload times out and opens the retained copy", { timeout: 10_000 }, async t => {
  const entry = identity("preload-timeout"), opened = capture();
  const credential = invitation(), state = convertJoinHead(credential.state).state;
  assert.deepEqual(await hook().enterRetained({ ...entry, invitation: { ...credential, state }, connect: opened.connect }), ok);
  await rewireRunningApp({});
  await finishStartup();
  await opened.replica().closed;
  const server = new WebSocketServer({ port: 0 });
  await new Promise<void>(resolve => server.once("listening", resolve));
  t.after(() => {
    for (const socket of server.clients) socket.terminate();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const timeout = AbortSignal.timeout;
  let preloadSignal: AbortSignal | undefined;
  const deadlines: number[] = [];
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    deadlines.push(ms);
    preloadSignal = timeout(40);
    return preloadSignal;
  });
  const started = performance.now();
  assert.deepEqual(await hook().enterRetained({ ...entry, relayUrl: `ws://127.0.0.1:${address.port}`, signal: t.signal }), ok);
  assert.deepEqual(deadlines, [5000]);
  assert.equal(preloadSignal?.aborted, true);
  assert.ok(performance.now() - started < 3000);
  assert.equal(await currentText(), "Retained narration");
  await rewireRunningApp({});
  await finishStartup();
  const saved = capture();
  assert.deepEqual(await hook().enterRetained({ ...entry, connect: saved.connect }), ok);
  assert.equal(saved.replica().session.ydoc.getMap("meta").get("format"), 3);
  assert.equal(await saved.replica().membership?.token(), credential.token);
  assert.deepEqual(await hook().leave(), ok);
});

for (const cachedSnapshot of [false, true]) {
  test("a revoked saved owner falls back to a guest link" + (cachedSnapshot ? " with a snapshot" : ""),
    { timeout: 15_000 }, async t => {
      const kit = serverHarness(t), owner = kit.provision(NAME);
      const state = convertJoinHead(kit.seed()).state;
      let guestToken: string;
      {
        using db = openWriter(kit.directory);
        db.prepare("UPDATE documents SET state = ? WHERE name = ?").run(state, NAME);
        guestToken = scriptAccess(db).issue(NAME, "Guest link", "guest").token;
        db.prepare("UPDATE invitations SET revoked = 1, revocation_reason = 'access-removed' WHERE id = ?").run(owner.id);
      }
      const entry = { deployment: cachedSnapshot ? "revoked-owner-cached" : "revoked-owner", script: NAME };
      const opened = capture();
      assert.deepEqual(await hook().enterRetained({ ...entry, connect: opened.connect,
        invitation: { token: owner.token, accountLevel: "owner", state } }), ok);
      await rewireRunningApp({});
      await finishStartup();
      await opened.replica().closed;
      const port = await kit.launch().port(), online = eventResult<undefined>();
      const attempted: unknown[] = [], attach = StateFirstProvider.prototype.attach;
      t.mock.method(StateFirstProvider.prototype, "attach", function (this: StateFirstProvider) {
        attempted.push(this.configuration.token);
        return attach.call(this);
      });
      assert.deepEqual(await hook().enterRetained({ ...entry, relayUrl: `ws://127.0.0.1:${port}`, signal: t.signal,
        invitation: { token: guestToken, ...(cachedSnapshot && { state }) },
        onRelayConnected: connected => { if (connected) online.resolve(undefined); } }), ok);
      await online.promise;
      assert.deepEqual(attempted.slice(0, 2), [owner.token, guestToken]);
      assert.ok(attempted.slice(2).length > 0);
      assert.ok(attempted.slice(2).every(token => token === guestToken));
      assert.equal(collaborationSnapshot().refusal, null);
      assert.equal(await currentText(), "word");
      await rewireRunningApp({});
      await finishStartup();
      const saved = capture();
      assert.deepEqual(await hook().enterRetained({ ...entry, connect: saved.connect }), ok);
      assert.deepEqual(await saved.replica().membership?.record(), { role: "guest", token: guestToken });
      assert.deepEqual(await hook().leave(), ok);
    });
}

for (const route of ["catalogue", "guest link", "divergent copy"]) {
  test("a saved Format 3 owner returns after a Format 4 upgrade via " + route, { timeout: 15_000 }, async t => {
    const link = route === "guest link", divergent = route === "divergent copy";
    const kit = serverHarness(t), owner = kit.provision(NAME);
    const state = convertJoinHead(kit.seed()).state;
    const converted = upgradeNativeToFormat4(state);
    {
      using db = openWriter(kit.directory);
      db.prepare("UPDATE documents SET state = ? WHERE name = ?").run(converted, NAME);
    }
    const entry = { deployment: link ? "owner-link" : "owner-resume", script: NAME };
    const opened = capture();
    assert.deepEqual(await hook().enterRetained({ ...entry, connect: opened.connect,
      invitation: { token: owner.token, accountLevel: "owner", state } }), ok);
    assert.equal(opened.replica().session.ydoc.getMap("meta").get("format"), 3);
    if (divergent) {
      typeAt(opened.replica().session, 0, "Private ", "R");
      assert.equal((await opened.replica().flush()).kind, "stored");
    }
    await rewireRunningApp({});
    await finishStartup();
    await opened.replica().closed;
    const run = kit.launch(), port = await run.port();
    const guest = await run.owner("scripts/" + NAME + "/invitations", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role: "guest", label: "Shared link" })
    });
    assert.equal(guest.status, 201);
    const invitation = await guest.json() as { token: string };
    const online = eventResult<undefined>();
    assert.deepEqual(await hook().enterRetained({ ...entry, relayUrl: "ws://127.0.0.1:" + port,
      ...(link && { invitation: { token: invitation.token, state: converted } }), signal: t.signal,
      onRelayConnected: value => { if (value) online.resolve(undefined); } }), ok);
    if (divergent) {
      while (!collaborationSnapshot().mergeTooLarge) await delay(10, undefined, { signal: t.signal });
      assert.equal(collaborationSnapshot().mergeTooLarge,
        "This script was upgraded. This device copy is offline. Reopen this script to reconnect. If needed, save a separate copy to keep your local work.");
      assert.equal(collaborationSnapshot().relay.connected, false);
    } else await online.promise;
    assert.equal(await currentText(), divergent ? "Private word" : "word");
    await rewireRunningApp({});
    await finishStartup();
    const saved = capture();
    assert.deepEqual(await hook().enterRetained({ ...entry, connect: saved.connect }), ok);
    assert.equal(saved.replica().session.ydoc.getMap("meta").get("format"), divergent ? 3 : 4);
    assert.equal(await currentText(), divergent ? "Private word" : "word");
    const record = await saved.replica().membership?.record();
    assert.equal(record?.role, "owner");
    assert.ok(record.token === owner.token);
    assert.deepEqual(await hook().leave(), ok);
  });
}

test("a Format 4 invitation keeps its generation and offline edits through restart", async () => {
  const entry = identity("format4-restart"), opened = capture(), credential = invitation();
  const state = upgradeNativeToFormat4(credential.state);
  assert.deepEqual(await hook().enterRetained({ ...entry, invitation: { ...credential, state }, connect: opened.connect }), ok);
  const session = opened.replica().session;
  const generation = session.ydoc.getMap("meta").get("generation");
  assert.equal(typeof generation, "string");
  typeAt(session, 0, "Offline ");
  assert.equal((await opened.replica().flush()).kind, "stored");
  await rewireRunningApp({});
  await finishStartup();
  await opened.replica().closed;
  const reopened = capture();
  assert.deepEqual(await hook().enterRetained({ ...entry, connect: reopened.connect }), ok);
  assert.equal(reopened.replica().session.ydoc.getMap("meta").get("generation"), generation);
  assert.equal(await currentText(), "Offline Retained narration");
  assert.deepEqual(await hook().leave(), ok);
});

test("the mounted app reopens the retained script offline after restarting and Leave clears its device state", async () => {
  const entry = identity("restart"), opened = capture(), credential = invitation();
  assert.deepEqual(await hook().enterRetained({ ...entry, invitation: credential, connect: opened.connect }), ok);
  assert.ok(opened.replica().session.pendingEdits);
  typeAt(opened.replica().session, 0, "Offline ", "A");
  assert.equal((await opened.replica().flush()).kind, "stored");
  const journalBeforeRestart = opened.replica().session.pendingEdits?.data();
  assert.equal(journalBeforeRestart?.entries.length, 1);
  const oldHook = hook();
  await rewireRunningApp({});
  await finishStartup();
  await opened.replica().closed;
  assert.notEqual(hook(), oldHook);
  assert.deepEqual(await oldHook.enterRetained(entry), { ok: false, reason: "app-stopped" });
  const reopened = capture();
  assert.deepEqual(await hook().enterRetained({ ...entry, connect: reopened.connect }), ok);
  assert.deepEqual(reopened.replica().session.pendingEdits?.data(), journalBeforeRestart);
  assert.match(await currentText(), /Offline Retained narration/);
  assert.deepEqual(await hook().leave(), ok);
  assert.deepEqual(await storedEntries(window.indexedDB, scope(entry.script)), []);
  const database = await idbResult(window.indexedDB.open(DB_NAME));
  try {
    for (const store of ["memberships", "invitations", "journals"]) {
      assert.equal((await idbResult(database.transaction(store).objectStore(store).get(scope(entry.script)))) === undefined, true);
    }
  } finally { database.close(); }
  assert.deepEqual(await hook().enterRetained(entry), { ok: false, reason: "retained-shared-copy-unavailable" });
});

test("Leave keeps the writer and its copy when disconnect throws, then retries that disconnect before erasing", async t => {
  const entry = identity("disconnect-retry"), credential = invitation(), opened = capture();
  const log = t.mock.method(console, "error", () => {});
  let attempts = 0;
  const disconnect = t.mock.fn(() => {
    if (++attempts === 1) throw new Error(credential.token);
  });
  assert.deepEqual(await hook().enterRetained({ ...entry, invitation: credential, connect(replica, token) {
    opened.connect(replica, token);
    return disconnect;
  } }), ok);
  const copy = opened.replica();
  assert.equal((await copy.flush()).kind, "stored");
  assert.deepEqual(await hook().leave(), { ok: false, reason: "leave-failed" });
  assert.equal(disconnect.mock.callCount(), 1);
  assert.equal((await copy.membership?.token()) === credential.token, true);
  assert.deepEqual(await createBrowserNativeLocalStore().open(scope(entry.script), STORE_OPTIONS), { kind: "failed", reason: "locked" });
  assert.equal((await storedEntries(window.indexedDB, scope(entry.script))).length, 1);
  typeAt(copy.session, 0, "Still editing: ");
  assert.match(await currentText(), /Still editing/);
  assert.equal(JSON.stringify(log.mock.calls.map(call => call.arguments.map(String))).includes(credential.token), false);
  assert.deepEqual(await hook().leave(), ok);
  assert.equal(disconnect.mock.callCount(), 2);
  assert.match(await currentText(), /Still editing/);
  assert.deepEqual(await storedEntries(window.indexedDB, scope(entry.script)), []);
  assert.equal((await hook().enterRetained(entry)).ok, false);
});

test("an interrupted Leave cannot erase the next tab's saved copy even if the old command is repeated", async t => {
  const entry = identity("interrupted-erase"), credential = invitation(), opened = capture();
  let disconnected = false;
  assert.deepEqual(await hook().enterRetained({ ...entry, invitation: credential, connect(replica, token) {
    assert.equal(token === credential.token, true);
    opened.connect(replica, token);
    return () => { disconnected = true; };
  } }), ok);
  assert.equal((await opened.replica().flush()).kind, "stored");
  const remove = IDBObjectStore.prototype.delete;
  const fault = t.mock.method(IDBObjectStore.prototype, "delete", function (this: IDBObjectStore, query: IDBValidKey | IDBKeyRange) {
    const request = remove.call(this, query);
    if (this.name === REPLICAS) request.addEventListener("success", () => this.transaction.abort());
    return request;
  });
  assert.deepEqual(await hook().leave(), { ok: false, reason: "shared-copy-erase-failed" });
  assert.equal(disconnected, true);
  fault.mock.restore();

  const next = await createBrowserNativeLocalStore().open(scope(entry.script), STORE_OPTIONS);
  assert.equal(next.kind, "opened");
  assert.equal((await next.membership?.token()) === credential.token, true);
  typeAt(next.session, 0, "New writer: ");
  assert.equal((await next.flush()).kind, "stored");
  next.session.close();
  await next.closed;
  assert.deepEqual(await hook().leave(), { ok: false, reason: "not-shared" });
  assert.deepEqual(await hook().enterRetained(entry), ok);
  assert.match(await currentText(), /New writer: Retained narration/);
  assert.deepEqual(await hook().leave(), ok);
});

test("a refused entry leaves storage untouched and an interrupted membership transaction rolls both records back", async t => {
  const entry = identity("interrupted-membership"), credential = invitation(), opened = capture();
  const factory = window.indexedDB;
  const open = t.mock.method(factory, "open", factory.open.bind(factory));
  document.dispatchEvent(new window.Event("compositionstart", { bubbles: true }));
  try {
    assert.deepEqual(await hook().enterRetained({ ...entry, invitation: credential, connect: opened.connect }),
      { ok: false, reason: "buffer-composition" });
    assert.equal(open.mock.callCount(), 0);
  } finally {
    document.dispatchEvent(new window.Event("compositionend", { bubbles: true }));
    open.mock.restore();
  }
  const put = IDBObjectStore.prototype.put;
  const fault = t.mock.method(IDBObjectStore.prototype, "put", function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
    const request = put.call(this, value, key);
    if (this.name === "invitations") request.addEventListener("success", () => this.transaction.abort());
    return request;
  });
  assert.deepEqual(await hook().enterRetained({ ...entry, invitation: credential }), { ok: false, reason: "enter-failed" });
  fault.mock.restore();
  const database = await idbResult(factory.open(DB_NAME));
  try {
    for (const store of ["memberships", "invitations"]) {
      assert.equal((await idbResult(database.transaction(store).objectStore(store).get(scope(entry.script)))) === undefined, true);
    }
  } finally { database.close(); }
  assert.deepEqual(await hook().enterRetained({ ...entry, invitation: credential }), ok);
  assert.deepEqual(await hook().leave(), ok);
});

test("a competing opening settles an invitation while draft flush is held", { timeout: 5000 }, async t => {
  const { draftRecoveryPorts } = await import("../../../../src/bootstrap/wiring/drafts.ts");
  const { documentSources, openDocument } = await import("../../../../src/bootstrap/wiring/transition-owners.ts");
  const reached = eventResult<undefined>(), release = eventResult<{ ok: true }>();
  const flush = t.mock.method(draftRecoveryPorts().drafts, "flush", () => {
    reached.resolve(undefined);
    return release.promise;
  });
  const entry = identity("cancel-flush");
  const connect = t.mock.fn(() => () => {});
  const pending = hook().enterRetained({ ...entry, invitation: invitation(), connect });
  await reached.promise;
  const unregister = documentSources().register({ id: "cancel-invitation", takes: opening => opening.kind === "cancel-invitation", open: () => true });
  try { assert.equal(await openDocument({ kind: "cancel-invitation" }), true); }
  finally { unregister(); }
  assert.equal((await pending).ok, false);
  assert.equal(sessionEntryRefusal(), null);
  flush.mock.restore();
  assert.deepEqual(await hook().enterRetained({ ...entry, invitation: invitation() }), ok);
  release.resolve({ ok: true });
  assert.deepEqual(await hook().leave(), ok);
  assert.equal(connect.mock.callCount(), 0);
});

test("stopping the app settles entry while storage opens and the late lease closes independently", { timeout: 5000 }, async t => {
  const entry = identity("cancel-open");
  const factory = window.indexedDB, open = factory.open.bind(factory);
  const reached = eventResult<undefined>(), release = eventResult<undefined>();
  const gate = t.mock.method(factory, "open", (name: string, version?: number) => {
    const request = open(name, version);
    if (name === DB_NAME) request.addEventListener("success", event => {
      const success = request.onsuccess;
      request.onsuccess = null;
      reached.resolve(undefined);
      void release.promise.then(() => { success?.call(request, event); });
    });
    return request;
  });
  const connect = t.mock.fn(() => () => {});
  const pending = hook().enterRetained({ ...entry, invitation: invitation(), connect });
  await reached.promise;
  gate.mock.restore();
  await rewireRunningApp({});
  await finishStartup();
  assert.equal((await pending).ok, false);
  const next = identity("entry-after-stop");
  assert.deepEqual(await hook().enterRetained({ ...next, invitation: invitation() }), ok);
  release.resolve(undefined);
  const name = scope(entry.script);
  await navigator.locks.request(DB_NAME + ":" + name, () => {});
  assert.equal(connect.mock.callCount(), 0);
  assert.deepEqual(await storedEntries(factory, name), []);
  const replica = await createBrowserNativeLocalStore().open(name, STORE_OPTIONS);
  assert.equal(replica.kind, "opened");
  assert.equal(await replica.membership?.token(), null);
  replica.session.close();
  await replica.closed;
  assert.deepEqual(await hook().leave(), ok);
});

for (const phase of ["success", "complete"] as const) test(`cancellation at membership ${phase} leaves no credential`, { timeout: 5000 }, async t => {
  const entry = identity("cancel-write");
  const cancellation = new AbortController();
  const put = IDBObjectStore.prototype.put;
  const reached = eventResult<undefined>();
  const gate = t.mock.method(IDBObjectStore.prototype, "put", function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
    const request = put.call(this, value, key);
    const target = phase === "success" ? request : this.transaction;
    if (this.name === "invitations" && key === scope(entry.script)) target.addEventListener(phase, () => {
      reached.resolve(undefined);
      cancellation.abort();
    });
    return request;
  });
  const connect = t.mock.fn(() => () => {});
  const pending = hook().enterRetained({ ...entry, invitation: invitation(), connect }, cancellation.signal);
  await reached.promise;
  assert.equal((await pending).ok, false);
  gate.mock.restore();
  assert.equal((await hook().enterRetained(entry)).ok, false);
  assert.deepEqual(await storedEntries(window.indexedDB, scope(entry.script)), []);
  assert.equal(connect.mock.callCount(), 0);
});

test("a cancelled invitation waiting for the previous writer to close leaves that writer's data intact", { timeout: 5000 }, async t => {
  const entry = identity("cancel-prior-close"), credential = invitation(), opened = capture();
  assert.deepEqual(await hook().enterRetained({ ...entry, invitation: credential, connect: opened.connect }), ok);
  const replica = opened.replica();
  await replica.flush();
  const reached = eventResult<undefined>(), release = eventResult<undefined>();
  const add = IDBObjectStore.prototype.add;
  const gate = t.mock.method(IDBObjectStore.prototype, "add", function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
    const request = add.call(this, value, key);
    if (this.name === REPLICAS) {
      const tx = this.transaction;
      holdComplete(tx, reached, release);
    }
    return request;
  });
  typeAt(replica.session, 0, "Finishing writer: ");
  await reached.promise;
  gate.mock.restore();
  await rewireRunningApp({});
  await finishStartup();
  assert.deepEqual(await createBrowserNativeLocalStore().open(scope(entry.script), STORE_OPTIONS), { kind: "failed", reason: "locked" });
  const connect = t.mock.fn(() => () => {});
  const deadline = AbortSignal.timeout(10);
  const keepClockRunning = setTimeout(() => {}, 100);
  try {
    assert.equal((await hook().enterRetained({ ...entry, invitation: invitation(), connect }, deadline)).ok, false);
    assert.equal(deadline.aborted, true);
  } finally {
    clearTimeout(keepClockRunning);
    release.resolve(undefined);
  }
  await replica.closed;
  const reopened = capture();
  assert.deepEqual(await hook().enterRetained({ ...entry, connect: reopened.connect }), ok);
  assert.equal((await reopened.replica().membership?.token()) === credential.token, true);
  assert.match(await currentText(), /Finishing writer: Retained narration/);
  assert.equal(connect.mock.callCount(), 0);
  assert.deepEqual(await hook().leave(), ok);
});

for (const retained of [false, true]) {
  test(`cancellation during membership preparation preserves the ${retained ? "retained" : "fresh"} copy`, { timeout: 5000 }, async t => {
    const entry = identity(retained ? "cancel-retained" : "cancel-fresh");
    const original = invitation(), incoming = invitation();
    const store = createBrowserNativeLocalStore();
    const name = scope(entry.script);
    if (retained) {
      const opened = capture();
      assert.deepEqual(await hook().enterRetained({ ...entry, invitation: original, connect: opened.connect }), ok);
      typeAt(opened.replica().session, 0, "Previous writer: ");
      await opened.replica().flush();
      await rewireRunningApp({});
      await finishStartup();
      await opened.replica().closed;
    }
    const previous = await storedEntries(window.indexedDB, name);
    const reached = eventResult<undefined>(), release = eventResult<undefined>();
    const get = IDBObjectStore.prototype.get;
    const gate = t.mock.method(IDBObjectStore.prototype, "get", function (this: IDBObjectStore, key: IDBValidKey | IDBKeyRange) {
      const request = get.call(this, key);
      if (this.name === "invitations" && key === name) {
        const tx = this.transaction;
        holdComplete(tx, reached, release);
      }
      return request;
    });
    const cancellation = new AbortController();
    const connect = t.mock.fn(() => () => {});
    const pending = hook().enterRetained({ ...entry, invitation: incoming, connect }, cancellation.signal);
    await reached.promise;
    cancellation.abort();
    assert.equal((await pending).ok, false);
    gate.mock.restore();
    release.resolve(undefined);
    const database = await idbResult(window.indexedDB.open(DB_NAME));
    try {
      const tx = database.transaction(["memberships", "invitations"]);
      const [member, membership] = await Promise.all(["memberships", "invitations"].map(key => idbResult(tx.objectStore(key).get(name))));
      assert.equal(member, retained ? true : undefined);
      assert.deepEqual(membership, retained ? { token: original.token, role: "guest" } : undefined);
    } finally { database.close(); }
    assert.deepEqual(await storedEntries(window.indexedDB, name), previous);
    assert.equal(connect.mock.callCount(), 0);
    if (!retained) assert.equal((await hook().enterRetained(entry)).ok, false);
    assert.deepEqual(await hook().enterRetained(retained ? entry : { ...entry, invitation: original }), ok);
    assert.match(await currentText(), retained ? /Previous writer: Retained narration/ : /Retained narration/);
    assert.deepEqual(await hook().leave(), ok);
    assert.deepEqual(await store.delete(name), { kind: "stored" });
  });
}

for (const target of ["browser", "desktop"] as const) {
  test("persistent " + target + " storage failure keeps editing, switch and close safe", async t => {
    const opened = capture(), credential = invitation();
    const entry = identity(target + "-quota");
    let fail = false;
    const desktopStates: boolean[] = [];
    const draftBodies: string[] = [];
    const log = t.mock.method(console, "error", () => {});
    if (target === "desktop") {
      const { directory } = await desktopFixture(t);
      const { fileSystem } = replicaFileFaults();
      const { invoke } = replicasAt(directory, { ...fileSystem, open(...args) {
        if (fail && args[1] === "a+") return Promise.reject(Object.assign(new Error("Disk full"), { code: "ENOSPC" }));
        return fileSystem.open(...args);
      } }, desktopTestCipher(randomBytes(32))).window();
      useDesktopForTest({
        nativeReplica: invoke,
        setDocumentState: state => { desktopStates.push(state.dirty); },
        writeDraft: async payload => {
          const { stateJson, baseJson, seq } = payload as DraftPayload;
          draftBodies.push(stateJson, baseJson ?? "");
          return { ok: true, seq, bytes: 0 };
        },
        discardDraft: async () => ({ ok: true }), draftRestoreDone: () => {}
      });
    } else {
      const add = IDBObjectStore.prototype.add;
      t.mock.method(IDBObjectStore.prototype, "add", function (this: IDBObjectStore, value: unknown) {
        if (fail && this.name === REPLICAS) throw new DOMException("Storage limit reached", "QuotaExceededError");
        return add.call(this, value);
      });
    }
    try {
      assert.deepEqual(await hook().enterRetained({ ...entry, invitation: credential, connect: opened.connect }), ok);
      const replica = opened.replica();
      assert.equal((await replica.flush()).kind, "stored");
      fail = true;
      typeAt(replica.session, 0, "Only in memory: ");
      const failure = await replica.flush();
      assert.equal(failure.kind, "failed");
      assert.equal(failure.reason, "quota");
      assert.match(await currentText(), /Only in memory/);
      const { startNewScript } = await import("../../../../src/bootstrap/wiring/file-menu-controls.ts");
      assert.equal(startNewScript(), false);
      const unload = new window.Event("beforeunload", { cancelable: true });
      window.dispatchEvent(unload);
      assert.equal(unload.defaultPrevented, true);
      assert.match(await currentText(), /Only in memory/);
      if (target === "desktop") {
        assert.equal(desktopStates.at(-1), true);
        const { flushDraftNow } = await import("../../../../src/bootstrap/wiring/recovery-owners.ts");
        const writes = draftBodies.length;
        assert.deepEqual(await flushDraftNow(), { ok: false, code: "DETACHED" });
        assert.equal(draftBodies.length, writes);
      }
      assert.deepEqual(await hook().leave(), ok);
      assert.match(await currentText(), /Only in memory/);
      if (target === "desktop") {
        const { flushDraftNow } = await import("../../../../src/bootstrap/wiring/recovery-owners.ts");
        assert.equal((await flushDraftNow()).ok, true);
        assert.match(draftBodies.join("\n"), /Only in memory/);
      }
      const digest = createHash("sha256").update(credential.token).digest();
      const logged = JSON.stringify(log.mock.calls.map(call => call.arguments.map(String)));
      for (const value of [...draftBodies.filter(Boolean).map(body => JSON.stringify(JSON.parse(body))), logged]) {
        assert.equal([credential.token, digest.toString("hex"), digest.toString("base64url")].some(secret => value.includes(secret)), false);
      }
    } finally { if (target === "desktop") restoreDesktop(); }
  });
}

test("retained-shared-script delivers offline notice clashes before releasing the relay offline gate", { timeout: 20_000 }, async t => {
  const kit = serverHarness(t);
  const state = kit.seed();
  const port = await kit.launch().port();
  const token = kit.invitation().token;
  const entry = { deployment: "offline-gate", script: NAME };
  const opened = capture();
  const first = await hook().enterRetained({ ...entry, invitation: { token, state }, connect: opened.connect });
  assert.deepEqual(first, ok);
  const local = opened.replica();
  const row = local.session.document().rows[0];
  assert.ok(row);
  typeAt(local.session, 0, "offline ", row.id);
  assert.equal(local.session.pendingEdits?.data().entries.length, 1);
  assert.equal((await local.flush()).kind, "stored");
  await rewireRunningApp({});
  await finishStartup();
  await local.closed;

  const peer = kit.copy(port);
  await kit.until(() => peer.relay.status().firstSyncDone || undefined);
  assert.equal(peer.session.commands.removeRows([row.id]).kind, "written");
  await kit.until(() => peer.relay.status().pendingChangeCount === 0 || undefined);

  const observed: string[][] = [];
  const gateReached = eventResult<undefined>();
  const entered = await hook().enterRetained({
    ...entry,
    relayUrl: "ws://127.0.0.1:" + port,
    onOfflineNotice(clashes) {
      observed.push(clashes.map(clash => clash.id));
      gateReached.resolve(undefined);
    }
  });
  assert.deepEqual(entered, ok);
  await gateReached.promise;
  assert.deepEqual(observed, [[row.id]]);
  assert.deepEqual(collaborationSnapshot().offlineClashes.map(clash => clash.id), [row.id]);
  assert.equal(document.getElementById("collab-offline-banner")?.hidden, false);
  assert.deepEqual(await hook().leave(), ok);
});

test("ordinary online edits leave no offline notice after the retained relay reconnects", { timeout: 20_000 }, async t => {
  const kit = serverHarness(t);
  kit.seed();
  const port = await kit.launch().port();
  const peer = kit.copy(port);
  await kit.until(() => peer.relay.status().firstSyncDone || undefined);
  const row = peer.session.document().rows[0];
  assert.ok(row);
  let connection: StateFirstProvider["configuration"]["websocketProvider"] | undefined;
  const attach = StateFirstProvider.prototype.attach;
  t.mock.method(StateFirstProvider.prototype, "attach", function (this: StateFirstProvider) {
    connection = this.configuration.websocketProvider;
    return attach.call(this);
  });
  const notices: string[][] = [];
  try {
    assert.deepEqual(await hook().enterRetained({
      deployment: "online-review", script: NAME, relayUrl: "ws://127.0.0.1:" + port,
      invitation: { token: kit.invitation().token },
      onOfflineNotice: clashes => { notices.push(clashes.map(clash => clash.id)); }
    }), ok);
    const until = async (ready: () => boolean) => {
      while (!ready()) await delay(10, undefined, { signal: t.signal });
    };
    const settled = () => {
      const { connected, firstSyncDone, pendingChangeCount } = collaborationSnapshot().relay;
      return connected && firstSyncDone && pendingChangeCount === 0;
    };
    await until(() => settled() && notices.length > 0);
    cycleRowStatus(row.id);
    await kit.until(() => peer.session.document().rows[0]?.status === "ready" || undefined);
    await until(settled);
    assert.equal(peer.session.commands.setField({ kind: "beat", id: row.id, field: "status" }, "shot").kind, "written");
    await until(() => currentDocument()?.rows[0]?.status === "shot" && settled());
    const socket = connection?.webSocket;
    assert.ok(socket);
    const before = notices.length;
    socket.close();
    await until(() => !collaborationSnapshot().relay.connected);
    await until(() => settled() && notices.length > before);
    assert.deepEqual(notices.slice(before), [[]]);
    assert.deepEqual(collaborationSnapshot().offlineClashes, []);
    assert.equal(document.getElementById("collab-offline-banner")?.hidden, true);
  } finally {
    if (collaborationSnapshot().active) {
      while (collaborationSnapshot().localPending) await delay(10, undefined, { signal: t.signal });
      assert.deepEqual(await hook().leave(), ok);
    }
  }
});

test("words typed while a restore removes their beat reach the offline review without a reconnect", { timeout: 20_000 }, async t => {
  const kit = serverHarness(t);
  kit.seed();
  const port = await kit.launch().port();
  const owner = kit.invitation().token;
  const peer = kit.copy(port, undefined, NAME, owner);
  const http = sharedHistoryHttp("http://127.0.0.1:" + port, NAME, owner);
  const until = async (ready: () => boolean | Promise<boolean>) => {
    while (!await ready()) await delay(10, undefined, { signal: t.signal });
  };
  await until(() => peer.relay.status().firstSyncDone);
  const first = peer.session.document().rows[0];
  assert.ok(first);
  typeAt(peer.session, 0, "version ", first.id);
  await until(async () => (await http.list(t.signal)).cuts.length > 0);
  const cut = (await http.list(t.signal)).cuts[0];
  assert.ok(cut && cut.kind !== "legacy");
  const version = cut.sequence;
  const added = peer.session.commands.insertAdjacentBeat(first.id, "below");
  assert.equal(added.kind, "written");
  const newer = (added as { created: string }).created;
  const bridge = new RelayBridge("ws://127.0.0.1:" + port, new RelaySignals(t.signal), ORIGIN);
  t.after(() => bridge.close());
  let held: (() => void)[] | undefined;
  bridge.configure = link => { link.upload = (_, forward) => { if (held) held.push(forward); else forward(); }; };
  try {
    assert.deepEqual(await hook().enterRetained({ deployment: "restore-review", script: NAME, relayUrl: await bridge.listen(),
      invitation: { token: kit.invitation().token } }), ok);
    const cell = () => document.querySelector<HTMLElement>('#rows .cell-editable[data-id="' + newer + '"][data-field="audioText"]');
    await until(() => !!cell() && collaborationSnapshot().relay.firstSyncDone && peer.relay.status().serverSaved);
    const proposal = prepareNativeHistoryRestore(await peer.relay.readHistoryBase(t.signal),
      new Uint8Array(await http.read(version, t.signal) as Uint8Array));
    held = [];
    const target = cell();
    assert.ok(target);
    target.focus();
    setCellSelection(target, 0);
    target.dispatchEvent(new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: "late words" }));
    await until(() => !!held?.length);
    assert.equal(await http.restore(version, proposal, "Owner", t.signal), "restored");
    await until(() => collaborationSnapshot().restoredSequence !== null);
    assert.deepEqual(collaborationSnapshot().offlineClashes.map(clash => [clash.mine?.id, clash.mine?.narration.map(run => run.text).join("")]),
      [[newer, "late words"]]);
    assert.equal(document.getElementById("collab-offline-banner")?.hidden, false);
    assert.equal(document.getElementById("collab-offline-title")?.textContent, "A restore removed words you typed");
    const release = held;
    held = undefined;
    release.forEach(forward => forward());
    await until(() => collaborationSnapshot().relay.pendingChangeCount === 0);
    assert.equal(collaborationSnapshot().offlineClashes.length, 1);
  } finally {
    held = undefined;
    if (collaborationSnapshot().active) {
      while (collaborationSnapshot().localPending) await delay(10, undefined, { signal: t.signal });
      assert.deepEqual(await hook().leave(), ok);
    }
  }
});

for (const peerAction of ["edit", "remove"] as const) {
  test(`return after an offline restart reviews a peer ${peerAction} and restores the beat in one undo step`, { timeout: 20_000 }, async t => {
    const kit = serverHarness(t);
    kit.seed();
    const port = await kit.launch().port();
    const token = kit.invitation().token;
    const peer = kit.copy(port);
    await kit.until(() => peer.relay.status().firstSyncDone || undefined);
    const row = peer.session.document().rows[0];
    assert.ok(row);
    const previous = peer.session.commands.insertAdjacentBeat(row.id, "above", undefined, false, "Start ");
    assert.equal(previous.kind, "written");
    await kit.until(() => peer.relay.status().pendingChangeCount === 0 || undefined);

    const entry = { deployment: "review-" + peerAction, script: NAME };
    const opened = capture();
    assert.deepEqual(await hook().enterRetained({ ...entry, invitation: { token, state: peer.session.encodeState() },
      connect: opened.connect }), ok);
    const local = opened.replica();
    local.session.ydoc.clientID = 2;
    typeAt(local.session, 0, "offline ", row.id);
    const status = { kind: "beat", id: row.id, field: "status" } as const;
    assert.equal(local.session.commands.setField(status, "ready").kind, "written");
    assert.equal((await local.flush()).kind, "stored");
    await rewireRunningApp({});
    await finishStartup();
    await local.closed;

    peer.session.ydoc.clientID = 3;
    const changed = peerAction === "edit" ? peer.session.commands.setField(status, "shot")
      : peer.session.commands.removeRows([row.id]);
    assert.equal(changed.kind, "written");
    await kit.until(() => peer.relay.status().pendingChangeCount === 0 || undefined);

    const dialog = document.getElementById("offline-review");
    const banner = document.getElementById("collab-offline-banner");
    assert.ok(dialog && banner);
    const click = (selector: string) => {
      const button = document.querySelector<HTMLButtonElement>(selector);
      assert.ok(button);
      button.click();
      return button;
    };
    const observed = eventResult<undefined>();
    assert.deepEqual(await hook().enterRetained({
      ...entry, relayUrl: "ws://127.0.0.1:" + port,
      onOfflineNotice(clashes) {
        if (!clashes.length) return;
        assert.deepEqual(clashes.map(clash => clash.id), [row.id]);
        assert.deepEqual(collaborationSnapshot().offlineClashes.map(clash => clash.id), [row.id]);
        assert.equal(banner.hidden, false);
        observed.resolve(undefined);
      }
    }), ok);
    t.after(async () => {
      if (collaborationSnapshot().active) {
        while (collaborationSnapshot().localPending) await delay(10);
        await hook().leave();
      }
    });
    await observed.promise;

    assert.equal(document.getElementById("collab-offline-review")?.textContent, "Review changes");
    assert.equal(document.getElementById("collab-offline-dismiss")?.textContent, "Dismiss");
    click("#collab-offline-review");
    assert.equal(dialog.hidden, false);
    assert.equal(screen().dialog, true);
    const [mine, live] = dialog.querySelectorAll(".merge-side");
    assert.match(mine?.textContent ?? "", /offline word.*Ready/);
    if (peerAction === "edit") {
      assert.match(live?.textContent ?? "", /offline word.*Filmed/);
      const target = [...document.querySelectorAll("#rows .row")].find(element => element.getAttribute("data-id") === row.id);
      assert.ok(target);
      let scrolled = false;
      Object.assign(target, { scrollIntoView() { scrolled = true; } });
      const invoke = t.mock.method(actions, "invoke");
      click("#offline-review .jump-link");
      assert.equal(dialog.hidden, true);
      assert.equal(screen().dialog, false);
      assert.deepEqual(invoke.mock.calls[0]?.arguments, ["reveal-row", "button", row.id]);
      assert.equal(scrolled, true);
      click("#collab-offline-review");
    } else {
      assert.match(live?.textContent ?? "", /Removed while you were offline/);
      assert.equal(dialog.querySelector<HTMLButtonElement>(".jump-link")?.hidden, true);
      assert.match(currentDocument()?.rows[0]?.audioText ?? "", /offline /);
    }

    const before = currentDocument()?.rows.map(({ id, audioText }) => ({ id, audioText }));
    assert.ok(before);
    const button = click("#offline-review .offline-review-restore");
    const rendered = dialog.querySelector<HTMLButtonElement>(".offline-review-restore");
    assert.equal(rendered?.disabled, true);
    button.click();
    rendered?.click();
    await kit.until(() => peer.session.document().rows.length === before.length + 1 || undefined);
    const after = currentDocument()?.rows ?? [];
    const fresh = after.filter(beat => !before.some(({ id }) => id === beat.id));
    assert.equal(after.length, before.length + 1);
    assert.equal(fresh.length, 1);
    assert.notEqual(fresh[0]?.id, row.id);
    assert.equal(fresh[0]?.audioText, "offline word");
    assert.equal(fresh[0]?.status, "ready");
    if (peerAction === "remove") {
      assert.equal(after[0]?.audioText, before[0]?.audioText);
      assert.ok([after[0], fresh[0]].every(beat => beat?.audioText?.includes("offline ")));
    }
    const project = (rows: typeof after) => rows.map(({ id, audioText }) => ({ id, audioText }));
    assert.deepEqual(project(peer.session.document().rows), project(after));
    assert.equal(sharedUndoRoute()?.actions.undo().ok, true);
    assert.deepEqual(project(currentDocument()?.rows ?? []), before);
    await kit.until(() => JSON.stringify(project(peer.session.document().rows)) === JSON.stringify(before) || undefined);
    assert.deepEqual(sharedUndoRoute()?.actions.undo(), { ok: false, empty: true });

    if (peerAction === "edit") {
      click("#offline-review-close");
      assert.equal(screen().dialog, false);
      click("#collab-offline-dismiss");
      assert.equal(banner.hidden, true);
      assert.deepEqual(collaborationSnapshot().offlineClashes, []);
    } else {
      await kit.until(() => {
        const { firstSyncDone, pendingChangeCount } = collaborationSnapshot().relay;
        return firstSyncDone && pendingChangeCount === 0 || undefined;
      });
      // why: relay acknowledgement can enqueue a journal-only write after the local-save flag clears.
      await retrySharedLocalWrite();
      const rows = [{ id: "r1", audioText: "A new document" }];
      const file = new File([JSON.stringify({ schema: 2, title: "Replacement", rows })], "replacement.splitpage");
      assert.equal(await openDocument({ kind: "file", file, handle: null }), true);
      assert.equal(currentDocument()?.title, "Replacement");
      assert.equal(dialog.hidden, true);
      assert.equal(screen().dialog, false);
      assert.equal(banner.hidden, true);
      assert.deepEqual(collaborationSnapshot().offlineClashes, []);
    }
  });
}

for (const progressing of [true, false]) {
  test("retained picture loading " + (progressing ? "keeps going while bytes arrive" : "fails after inactivity"),
    { timeout: 10_000 }, async t => {
      const source = seedSession({ A: "Picture preview" });
      const bytes = Uint8Array.from(Buffer.from("89504e470d0a1a0a0000000d4948445200000020" + (progressing ? "0000000f" : "00000010"), "hex"));
      const picture = imageRecordOf(bytes);
      const row = source.document().rows[0];
      assert.ok(picture && row);
      assert.equal(source.commands.setField({ kind: "gallery", id: row.id }, { imageRef: picture }).kind, "written");
      const state = source.encodeState();
      source.close();
      const stallMs = 180;
      let transferred = 0;
      let aborted = false;
      t.mock.method(globalThis, "fetch", (_url: URL, init?: RequestInit) => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const timer = setInterval(() => {
              controller.enqueue(bytes.slice(transferred, transferred + 4));
              transferred += 4;
              if (!progressing || transferred === bytes.length) clearInterval(timer);
              if (transferred === bytes.length) controller.close();
            }, 55);
            init?.signal?.addEventListener("abort", () => {
              aborted = true;
              clearInterval(timer);
              if (transferred < bytes.length) controller.error(new DOMException("Cancelled", "AbortError"));
            }, { once: true });
          }
        });
        return Promise.resolve(new Response(stream));
      });
      const entry = identity(progressing ? "picture-stream" : "picture-stall");
      const start = performance.now();
      const outcome = await hook().enterRetained({
        ...entry, pictureOrigin: window.location.origin, pictureStallMs: stallMs,
        invitation: { state, token: randomBytes(32).toString("base64url") }
      });
      if (progressing) {
        assert.deepEqual(outcome, ok);
        assert.equal(transferred, bytes.length);
        assert.ok(performance.now() - start > stallMs);
        assert.deepEqual(await hook().leave(), ok);
      } else {
        assert.deepEqual(outcome, { ok: false, reason: "pictures-stalled" });
        assert.equal(transferred, 4);
        assert.equal(aborted, true);
        assert.deepEqual(await storedEntries(window.indexedDB, scope(entry.script)), []);
      }
    });
}

test("a new link replaces the credential and sends unsent work to another copy", { timeout: 10_000 }, async t => {
  const kit = serverHarness(t);
  const state = kit.seed();
  const run = kit.launch();
  const port = await run.port();
  const entry = { deployment: "rejoin", script: NAME };
  const offline = capture();
  const previous = kit.invitation();
  assert.deepEqual(await hook().enterRetained({ ...entry, invitation: { state, token: previous.token }, connect: offline.connect }), ok);
  typeAt(offline.replica().session, 0, "Unsent ", "R");
  assert.equal((await offline.replica().flush()).kind, "stored");
  await rewireRunningApp({});
  await finishStartup();
  await offline.replica().closed;
  run.send("revoke:" + previous.id);
  await kit.until(() => run.messages.includes("revoked") || undefined);
  const issued = await run.owner("scripts/" + NAME + "/invitations", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ role: "guest", label: "Replacement fixture" })
  });
  assert.equal(issued.status, 201);
  const replacement = await issued.json() as { token: string };
  const witness = kit.copy(port, undefined, NAME, replacement.token);
  await kit.until(() => witness.text() === "word" || undefined);

  assert.deepEqual(await hook().enterRetained({
    ...entry, invitation: { token: replacement.token }, relayUrl: "ws://127.0.0.1:" + port, signal: t.signal
  }), ok);
  await kit.until(() => witness.text() === "Unsent word" || undefined);
  assert.equal(await currentText(), "Unsent word");
  const database = await idbResult(window.indexedDB.open(DB_NAME));
  try {
    const saved: unknown = await idbResult(database.transaction("invitations").objectStore("invitations").get(entry.deployment + "/" + NAME));
    assert.deepEqual(saved, { token: replacement.token, role: "guest" });
  } finally { database.close(); }
  assert.deepEqual(await hook().leave(), ok);
});
