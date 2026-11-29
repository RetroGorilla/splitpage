import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import type { TestContext } from "node:test";
import * as Y from "yjs";
import { prepareNativeHistoryRestore } from "../../../../src/adapters/collab/native/restore.ts";
import { sharedHistoryHttp, SharedRestoreHttpError } from "../../../../src/adapters/collab/native/version-http.ts";
import { anchor, seed, written } from "./restore-harness.ts";
import { serverHarness, storedState } from "./server-harness.ts";

const statusField = { kind: "beat", id: "A", field: "status" } as const;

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
  const client = sharedHistoryHttp(`http://127.0.0.1:${address.port}`, "script", "owner");
  assert.deepEqual(await client.list(t.signal), { canName: true, restoreSupported: false, cuts: [] });
  await assert.rejects(client.restore(1, { expectedSnapshot: Uint8Array.of(1), update: null }, "Owner", t.signal),
    { message: "Invalid shared restore response." });
  assert.equal(requests.length, 2);
  assert.equal(requests.includes(`${history}/1/restore`), false);
});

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
