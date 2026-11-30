import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import type { TestContext } from "node:test";
import { Worker as Thread } from "node:worker_threads";
import * as Y from "yjs";
import { historyWorkerJs } from "../../../../build.mjs";
import type { HistoryWorkerReply, HistoryWorkerRequest } from "../../../../src/adapters/collab/native/history-worker-entry.ts";
import { prepareNativeHistoryRestore } from "../../../../src/adapters/collab/native/restore.ts";
import { sharedHistoryHttp, SharedRestoreHttpError } from "../../../../src/adapters/collab/native/version-http.ts";
import { createSharedHistory } from "../../../../src/bootstrap/wiring/shared-history.ts";
import { HISTORY_RESTORE_PROTOCOL } from "../../../../shared/collaboration-restore.ts";
import { eventResult } from "./indexeddb-fixture.ts";
import { anchor, seed, written } from "./restore-harness.ts";
import { serverHarness, storedState } from "./server-harness.ts";
import { RELAY_MAX_PAYLOAD_BYTES } from "../../../../shared/collaboration-transfer.ts";

const statusField = { kind: "beat", id: "A", field: "status" } as const;
let workerBundle: string | undefined;

function realHistoryWorker(t: TestContext) {
  const bundle = workerBundle ??= historyWorkerJs();
  t.mock.method(URL, "createObjectURL", () => "blob:history-test");
  t.mock.method(URL, "revokeObjectURL", () => {});
  const threads = new Set<Thread>();
  class BrowserWorker {
    onmessage?: (event: { data: HistoryWorkerReply }) => void;
    onerror?: () => void;
    onmessageerror?: () => void;
    readonly thread = new Thread(`
      const { parentPort } = require("node:worker_threads");
      globalThis.postMessage = (data, transfer) => parentPort.postMessage(data, transfer);
      ${bundle}
      parentPort.on("message", data => globalThis.onmessage({ data }));
    `, { eval: true });
    constructor() {
      threads.add(this.thread);
      this.thread.on("exit", () => threads.delete(this.thread));
      this.thread.on("message", (data: HistoryWorkerReply) => this.onmessage?.({ data }));
      this.thread.on("error", () => this.onerror?.());
      this.thread.on("messageerror", () => this.onmessageerror?.());
    }
    postMessage(data: HistoryWorkerRequest, transfer: ArrayBuffer[]) { this.thread.postMessage(data, transfer); }
    terminate() { void this.thread.terminate(); }
  }
  Reflect.set(globalThis, "SPLITPAGE_HISTORY_WORKER", bundle);
  Reflect.set(globalThis, "Worker", BrowserWorker);
  t.after(async () => {
    Reflect.deleteProperty(globalThis, "Worker");
    Reflect.deleteProperty(globalThis, "SPLITPAGE_HISTORY_WORKER");
    await Promise.all([...threads].map(thread => thread.terminate()));
  });
}

function observePosts(t: TestContext, afterPost?: () => never) {
  const send = globalThis.fetch;
  const posts: { path: string; status: number }[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL, init?: RequestInit) => {
    const response = await send(url, init);
    if (init?.method === "POST" && url.pathname.endsWith("/restore-with-reset")) {
      posts.push({ path: url.pathname, status: response.status });
      if (afterPost) {
        await response.body?.cancel();
        afterPost();
      }
    }
    return response;
  });
  return posts;
}

async function setup(t: TestContext) {
  const kit = serverHarness(t);
  const run = kit.launch();
  const port = await run.port();
  const { scriptId, owner, guest } = await run.createScriptWithCredentials(randomUUID(), seed());
  assert.ok(owner && guest);
  const origin = `http://127.0.0.1:${port}`;
  const ownerHttp = sharedHistoryHttp(origin, scriptId, owner.token);
  const guestHttp = sharedHistoryHttp(origin, scriptId, guest.token);
  const writer = kit.copy(port, { kind: "empty" }, scriptId, owner.token);
  const peer = kit.copy(port, { kind: "empty" }, scriptId, guest.token);
  await kit.until(() => writer.text() === "alpha" && peer.text() === "alpha" || undefined);
  const original = writer.session.document();
  const waitForStores = (count: number) => kit.until(() =>
    run.messages.filter(message => message === `stored:${scriptId}`).length >= count || undefined);
  written(writer.session.commands.setField(statusField, "shot"));
  await waitForStores(1);
  await kit.until(() => peer.session.document().rows[0]?.status === "shot" || undefined);
  const prepare = async (sequence: number) => {
    const marker = await ownerHttp.read(sequence, t.signal);
    return prepareNativeHistoryRestore(await writer.relay.readHistoryBase(t.signal), marker);
  };
  return { kit, ownerHttp, guestHttp, writer, peer, original, waitForStores, prepare,
    source: (lifetime: AbortSignal, readBase = writer.relay.readHistoryBase) =>
      createSharedHistory(origin, scriptId, lifetime, () => owner.token, () => true, () => false, readBase),
    stored: () => storedState(kit.directory, scriptId),
    list: () => guestHttp.list(t.signal),
    readHistory: () => run.owner(`scripts/${scriptId}/history/v1`, {}, guest.token)
  };
}

test("the restore client uses owner credentials and attributes the committed restore to the editor", async t => {
  const f = await setup(t);
  assert.equal((await f.ownerHttp.list(t.signal)).restoreSupported, true);
  assert.equal((await f.guestHttp.list(t.signal)).restoreSupported, true);
  const proposal = await f.prepare(1);
  assert.ok(proposal.update);
  const before = f.stored();
  const history = await f.list();
  const name = "Zoë 李 🎬";
  await assert.rejects(f.guestHttp.restore(1, proposal, name, t.signal),
    error => error instanceof SharedRestoreHttpError && error.status === 403);
  assert.deepEqual(f.stored(), before);
  assert.deepEqual(await f.list(), history);

  assert.equal(await f.ownerHttp.restore(1, proposal, name, t.signal), "restored");
  await f.kit.until(() => [f.writer, f.peer].every(copy => copy.session.document().rows[0]?.status === "todo") || undefined);
  assert.deepEqual(f.writer.session.document(), f.original);
  assert.deepEqual(f.peer.session.document(), f.original);
  const { cuts } = await (await f.readHistory()).json() as {
    cuts: { sequence: number; beforeRestore?: { targetSequence: number; restoredBy: string } }[];
  };
  assert.deepEqual(cuts.map(cut => cut.sequence), [3, 2, 1]);
  assert.deepEqual(cuts.find(cut => cut.sequence === 2)?.beforeRestore,
    { targetSequence: 1, targetName: null, restoredBy: name, prominent: true });
});

test("a relay that only accepts the earlier restore route cannot commit through the restore client", async t => {
  const requests: (string | undefined)[] = [];
  const history = "/api/scripts/script/history/v1";
  const server = createServer((request, response) => {
    requests.push(request.url);
    if (request.method === "GET" && request.url === history) {
      response.end(JSON.stringify({ canName: true, cuts: [] }));
    } else if (request.method === "POST" && request.url === `${history}/1/restore`) {
      response.end(JSON.stringify({ kind: "restored" }));
    } else {
      response.writeHead(200, { "Content-Type": "text/plain" }).end("Welcome to Hocuspocus!");
    }
  });
  t.after(() => server.close());
  server.listen(0, "127.0.0.1");
  await once(server, "listening", { signal: t.signal });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  const source = createSharedHistory(origin, "script", t.signal, () => "owner", () => true, () => false,
    async () => assert.fail("An older relay must be refused before loading a restore base."));
  await assert.rejects(source.restore(1, "Owner", t.signal), { message: "This relay does not support shared version restore." });
  assert.deepEqual(requests, [history]);
  const client = sharedHistoryHttp(origin, "script", "owner");
  assert.deepEqual(await client.list(t.signal), { canName: true, canRestore: true, restoreSupported: false, cuts: [] });
  assert.equal(await client.restore(1, { expectedSnapshot: Uint8Array.of(1), update: null }, "Owner", t.signal), "unknown");
  assert.equal(requests.length, 3);
  assert.equal(requests.includes(`${history}/1/restore`), false);
});

test("a guest who may name is still refused restore before the client sends one", async t => {
  const requests: (string | undefined)[] = [];
  const history = "/api/scripts/script/history/v1";
  const server = createServer((request, response) => {
    requests.push(request.url);
    response.end(JSON.stringify({ canName: true, canRestore: false, restoreProtocol: HISTORY_RESTORE_PROTOCOL, cuts: [] }));
  });
  t.after(() => server.close());
  server.listen(0, "127.0.0.1");
  await once(server, "listening", { signal: t.signal });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  assert.deepEqual(await sharedHistoryHttp(origin, "script", "guest").list(t.signal),
    { canName: true, canRestore: false, restoreSupported: true, cuts: [] });
  const source = createSharedHistory(origin, "script", t.signal, () => "guest", () => true, () => false,
    async () => assert.fail("A guest must be refused before loading a restore base."));
  assert.equal(await source.restore(1, "Guest", t.signal), "forbidden");
  assert.deepEqual(requests, [history, history]);
});

test("the history client preserves relay account identity independently of the displayed restore name", async t => {
  const cuts = [true, false, undefined].map((restoredByYou, index) => ({
    kind: "store", sequence: index + 2, createdAt: 1000, name: null, editors: [],
    beforeRestore: { restoredBy: "Same Name", prominent: true, targetName: null, targetSequence: 1, restoredByYou }
  }));
  t.mock.method(globalThis, "fetch", async () => Response.json({ cuts, canName: false, canRestore: true, restoreProtocol: HISTORY_RESTORE_PROTOCOL }));
  const listed = await sharedHistoryHttp("https://relay.example", "script", "editor").list(t.signal);
  assert.equal(listed.canName, false);
  assert.equal(listed.canRestore, true);
  const markers = listed.cuts.flatMap(cut => cut.kind !== "legacy" && cut.beforeRestore ? [cut.beforeRestore] : []);
  assert.deepEqual(markers.map(marker => marker.restoredBy), ["Same Name", "Same Name", "Same Name"]);
  assert.deepEqual(markers.map(marker => marker.restoredByYou), [true, false, undefined]);
  assert.equal(Object.hasOwn(markers[2] ?? {}, "restoredByYou"), false);
});

for (const ongoing of [false, true]) {
  test(`confirmed restore ${ongoing ? "reports ongoing contention" : "retries a stale proposal and restores"}`, { timeout: 8_000 }, async t => {
    const f = await setup(t);
    realHistoryWorker(t);
    const posts = observePosts(t);
    let reads = 0;
    const source = f.source(t.signal, async signal => {
      const state = await f.writer.relay.readHistoryBase(signal);
      reads++;
      if (ongoing && reads === 3) await once(new EventTarget(), "unreachable", { signal });
      if (reads === 1 || ongoing) {
        const status = reads % 2 === 1 ? "ready" : "shot";
        written(f.peer.session.commands.setField(statusField, status));
        await f.kit.until(() => f.writer.session.document().rows[0]?.status === status || undefined);
      }
      return state;
    });
    assert.equal(await source.restore(1, "Owner", t.signal), ongoing ? "contended" : "restored");
    assert.ok(reads > 1);
    assert.ok(posts.every(post => post.path.endsWith("/history/v1/1/restore-with-reset")));
    const { cuts } = await (await f.readHistory()).json() as { cuts: { beforeRestore?: unknown }[] };
    if (ongoing) {
      assert.equal(reads, 3);
      assert.deepEqual(posts.map(post => post.status), [409, 409]);
      assert.ok(posts.length > 1 && posts.every(post => post.status === 409));
      assert.equal(cuts.some(cut => cut.beforeRestore), false);
      assert.notEqual(f.peer.session.document().rows[0]?.status, "todo");
    } else {
      assert.equal(reads, 2);
      assert.deepEqual(posts.map(post => post.status), [409, 200]);
      assert.equal(cuts.filter(cut => cut.beforeRestore).length, 1);
      await f.kit.until(() => f.peer.session.document().rows[0]?.status === "todo" || undefined);
      assert.deepEqual(f.peer.session.document(), f.original);
    }
  });
}

test("expiry while a retry POST is awaiting its reply leaves the outcome unconfirmed", async t => {
  const f = await setup(t);
  realHistoryWorker(t);
  const deadline = new AbortController();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, "timeout", (ms: number) => ms === 3_000 ? deadline.signal : timeout(ms));
  const send = globalThis.fetch;
  const statuses: number[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL, init?: RequestInit) => {
    const response = await send(url, init);
    if (init?.method === "POST" && url.pathname.endsWith("/restore-with-reset")) {
      statuses.push(response.status);
      if (statuses.length === 2) {
        deadline.abort(new DOMException("Restore deadline elapsed", "TimeoutError"));
        init.signal?.throwIfAborted();
      }
    }
    return response;
  });
  let reads = 0;
  const source = f.source(t.signal, async signal => {
    const state = await f.writer.relay.readHistoryBase(signal);
    if (++reads === 1) {
      written(f.peer.session.commands.setField(statusField, "ready"));
      await f.kit.until(() => f.writer.session.document().rows[0]?.status === "ready" || undefined);
    }
    return state;
  });
  assert.deepEqual(await source.restore(1, "Owner", t.signal), {
    kind: "unknown", targetSequence: 1, latestBeforeSequence: 0
  });
  assert.deepEqual(statuses, [409, 200]);
  const { cuts } = await (await f.readHistory()).json() as { cuts: { beforeRestore?: unknown }[] };
  assert.equal(cuts.filter(cut => cut.beforeRestore).length, 1);
  await f.kit.until(() => f.peer.session.document().rows[0]?.status === "todo" || undefined);
});

test("confirmed restore stops on a verified no-op", async t => {
  const f = await setup(t);
  realHistoryWorker(t);
  const posts = observePosts(t);
  const before = await f.list();
  assert.equal(await f.source(t.signal).restore(2, "Owner", t.signal), "noop");
  assert.deepEqual(posts.map(post => post.status), [200]);
  assert.deepEqual(await f.list(), before);
});

test("confirmed restore does not retry a lost HTTP reply after the relay commits", async t => {
  const f = await setup(t);
  realHistoryWorker(t);
  const author = "Owner";
  assert.equal(await f.ownerHttp.restore(1, await f.prepare(1), author, t.signal), "restored");
  await f.kit.until(() => f.peer.session.document().rows[0]?.status === "todo" || undefined);
  const knownBackup = (await f.list()).cuts.find(cut => cut.kind !== "legacy" && cut.beforeRestore);
  assert.ok(knownBackup && knownBackup.kind !== "legacy");
  written(f.writer.session.commands.setField(statusField, "shot"));
  await f.kit.until(() => f.peer.session.document().rows[0]?.status === "shot" || undefined);
  const lostReply = new TypeError("Lost reply after commit");
  const posts = observePosts(t, () => { throw lostReply; });
  assert.deepEqual(await f.source(t.signal).restore(1, author, t.signal), {
    kind: "unknown", targetSequence: 1, latestBeforeSequence: knownBackup.sequence
  });
  await f.kit.until(() => f.peer.session.document().rows[0]?.status === "todo" || undefined);
  assert.deepEqual(posts.map(post => post.status), [200]);
  const { cuts } = await (await f.readHistory()).json() as { cuts: { beforeRestore?: unknown }[] };
  assert.equal(cuts.filter(cut => cut.beforeRestore).length, 2);
});

for (const cancellation of ["cancel the request", "close the preview", "leave the script"] as const) {
  test(`confirmed restore stops a stale retry when asked to ${cancellation}`, async t => {
    const f = await setup(t);
    realHistoryWorker(t);
    const posts = observePosts(t);
    const entered = eventResult<undefined>();
    const lifetime = new AbortController();
    const caller = new AbortController();
    let reads = 0;
    const source = f.source(lifetime.signal, async signal => {
      if (++reads === 2) {
        entered.resolve(undefined);
        await once(new EventTarget(), "unreachable", { signal });
      }
      const state = await f.writer.relay.readHistoryBase(signal);
      written(f.peer.session.commands.setField(statusField, "ready"));
      await f.kit.until(() => f.writer.session.document().rows[0]?.status === "ready" || undefined);
      return state;
    });
    const restore = source.restore(1, "Owner", caller.signal);
    const stopped = assert.rejects(restore, { name: "AbortError" });
    await Promise.race([entered.promise, restore]);
    if (cancellation === "cancel the request") {
      await assert.rejects(source.restore(1, "Owner", t.signal), { message: "A shared version restore is already in progress." });
      caller.abort();
    } else if (cancellation === "close the preview") source.closePreview();
    else lifetime.abort();
    await stopped;
    assert.deepEqual(posts.map(post => post.status), [409]);
  });
}

test("a stale no-op is fenced after a delete-only edit and can be prepared again against a fresh head", async t => {
  const f = await setup(t);
  const proposal = await f.prepare(2);
  assert.equal(proposal.update, null);
  const vector = Y.encodeStateVector(f.writer.session.ydoc);
  written(f.writer.session.commands.deleteText(anchor(f.writer.session, 0, 1)));
  assert.deepEqual(Y.encodeStateVector(f.writer.session.ydoc), vector);
  await f.waitForStores(2);
  await f.kit.until(() => f.peer.text() === "lpha" || undefined);
  const before = f.stored();
  const history = await f.list();

  assert.equal(await f.ownerHttp.restore(2, proposal, "Owner", t.signal), "stale");
  assert.deepEqual(f.stored(), before);
  assert.deepEqual(await f.list(), history);
  assert.equal(f.peer.text(), "lpha");

  const retry = await f.prepare(2);
  assert.ok(retry.update);
  assert.equal(await f.ownerHttp.restore(2, retry, "Owner", t.signal), "restored");
  await f.kit.until(() => f.writer.text() === "alpha" && f.peer.text() === "alpha" || undefined);
  assert.equal(f.peer.session.document().rows[0]?.status, "shot");
});

test("a matching version at a different Yjs snapshot leaves the head and history untouched", async t => {
  const f = await setup(t);
  written(f.writer.session.commands.setField(statusField, "todo"));
  await f.waitForStores(2);
  const target = Y.decodeSnapshotV2(await f.ownerHttp.read(1, t.signal));
  const proposal = await f.prepare(1);
  assert.equal(Y.equalSnapshots(target, Y.decodeSnapshotV2(proposal.expectedSnapshot)), false);
  const before = f.stored();
  const history = await f.list();
  assert.equal(proposal.update, null);
  assert.equal(await f.ownerHttp.restore(1, proposal, "Owner", t.signal), "noop");
  assert.deepEqual(f.stored(), before);
  assert.deepEqual(await f.list(), history);
});

test("an already cancelled restore leaves the relay and connected peer untouched", async t => {
  const f = await setup(t);
  const proposal = await f.prepare(1);
  const before = f.stored();
  const history = await f.list();
  const cancelled = new Error("Version preview closed.");
  await assert.rejects(f.ownerHttp.restore(1, proposal, "Owner", AbortSignal.abort(cancelled)), error => error === cancelled);
  assert.deepEqual(f.stored(), before);
  assert.deepEqual(await f.list(), history);
  assert.equal(f.peer.session.document().rows[0]?.status, "shot");
});

test("restore admits an exact-limit framed body, refuses one extra byte locally, and reports HTTP 413", async t => {
  const sizes: number[] = [];
  t.mock.method(globalThis, "fetch", async (_url: URL, init?: RequestInit) => {
    assert.ok(init?.body instanceof Uint8Array);
    sizes.push(init.body.byteLength);
    assert.equal(new DataView(init.body.buffer).getUint32(0), 1);
    if (sizes.length === 1) {
      return Response.json({ kind: "restored" });
    }
    return new Response(null, { status: 413 });
  });
  const http = sharedHistoryHttp("https://relay.example", "script", "owner");
  const send = (updateBytes: number) =>
    http.restore(1, { expectedSnapshot: Uint8Array.of(1), update: new Uint8Array(updateBytes) }, "Ada", t.signal);
  assert.equal(await send(RELAY_MAX_PAYLOAD_BYTES - 5), "restored");
  assert.equal(await send(RELAY_MAX_PAYLOAD_BYTES - 4), "too-large");
  assert.deepEqual(sizes, [RELAY_MAX_PAYLOAD_BYTES]);
  assert.equal(await send(1), "too-large");
  assert.deepEqual(sizes, [RELAY_MAX_PAYLOAD_BYTES, 6]);
});
