import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createConnection, createServer } from "node:net";
import type { Socket } from "node:net";
import { Transform } from "node:stream";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { TestContext } from "node:test";
import * as Y from "yjs";
import type { RelayStatusSnapshot } from "../../../../collab-server/status.ts";
import { readInvitationSnapshot } from "../../../../src/adapters/collab/native/invitation-snapshot.ts";
import { openNativeSession } from "../../../../src/adapters/collab/native/session.ts";
import { sharedHistoryHttp } from "../../../../src/adapters/collab/native/version-http.ts";
import { RELAY_MAX_PAYLOAD_BYTES, RELAY_TRANSFER_WINDOW_MS } from "../../../../shared/collaboration-transfer.ts";
import { appendText, NAME, serverHarness } from "./server-harness.ts";

const flag = (name: string, fallback: number): number =>
  Number(process.argv.find(value => value.startsWith(`--${name}=`))?.split("=")[1] ?? fallback);
const bursts = flag("bursts", 400), burstBytes = flag("burst-bytes", 20_000);
const links = (process.argv.find(value => value.startsWith("--links="))?.slice(8) ?? "4:12000000,4:20000000,10:33000000")
  .split(",").filter(Boolean).map(pair => pair.split(":").map(Number));
const OPTIONS = { actor: "writer", sanitize: (text: unknown) => typeof text === "string" ? text : "" };
const HEADROOM = 256 * 1024;
type RelayRun = ReturnType<ReturnType<typeof serverHarness>["launch"]>;
type Kit = ReturnType<typeof serverHarness>;

function throttle(bytesPerSecond: number) {
  let due = performance.now();
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      const now = performance.now();
      due = Math.max(due, now) + chunk.length * 1000 / bytesPerSecond;
      setTimeout(() => done(null, chunk), due - now);
    }
  });
}

async function throttledPort(t: TestContext, target: number, bytesPerSecond: number): Promise<number> {
  const sockets = new Set<Socket>();
  const server = createServer(client => {
    const upstream = createConnection(target, "127.0.0.1");
    sockets.add(client).add(upstream);
    client.pipe(throttle(bytesPerSecond)).pipe(upstream);
    upstream.pipe(throttle(bytesPerSecond)).pipe(client);
    const end = () => { client.destroy(); upstream.destroy(); };
    client.on("error", end).on("close", end);
    upstream.on("error", end).on("close", end);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return address.port;
}

function sampler(run: RelayRun) {
  let peak = 0, stopped = false;
  const loop = (async () => {
    while (!stopped) {
      try {
        const response = await run.owner("status");
        const report = await response.json() as RelayStatusSnapshot;
        peak = Math.max(peak, report.capacity.process.rssBytes);
      } catch {
        if (stopped) break;
      }
      await new Promise(resolve => setTimeout(resolve, 150));
    }
  })();
  return async () => { stopped = true; await loop; return peak; };
}

async function measure<T>(run: RelayRun, label: string, bytes: number, work: () => Promise<T>) {
  const stop = sampler(run);
  const started = performance.now();
  const result = await work();
  const ms = performance.now() - started;
  const peakRss = await stop();
  const row = { label, bytes, ms: Math.round(ms), mbitPerSecond: Number((bytes * 8 / 1e6 / (ms / 1000)).toFixed(1)), peakRssMiB: Math.round(peakRss / 1048576) };
  console.log("transfer " + JSON.stringify(row));
  return result;
}

function sizedState(base: Uint8Array, payload: number, label: string): Uint8Array {
  const copy = openNativeSession({ kind: "state", state: base }, OPTIONS);
  try {
    copy.ydoc.getMap("fixture").set(label, new Uint8Array(payload));
    appendText(copy, " " + label, 4);
    return copy.encodeState();
  } finally { copy.close(); }
}

async function returning(kit: Kit, port: number, witnessPort: number, state: Uint8Array, label: string, signal: AbortSignal,
  script = NAME, token = kit.invitation().token) {
  const copy = kit.copy(port, { kind: "state", state }, script, token);
  let witness: ReturnType<Kit["copy"]> | undefined;
  try {
    while (!(copy.relay.status().firstSyncDone && copy.pending() === 0)) await delay(100, undefined, { signal });
    witness = kit.copy(witnessPort, undefined, script, token);
    while (!witness.text()?.includes(label)) await delay(100, undefined, { signal });
  } finally {
    copy.close();
    witness?.close();
  }
}

async function bounded(label: string, bytes: number, deadlineMs: number, work: (signal: AbortSignal) => Promise<unknown>) {
  const signal = AbortSignal.timeout(deadlineMs);
  const started = performance.now();
  let outcome = "passed";
  try { await work(signal); } catch (error) { outcome = signal.aborted ? `no result within ${deadlineMs} ms` : String(error); }
  console.log("link " + JSON.stringify({ label, bytes, ms: Math.round(performance.now() - started), outcome }));
}

test(`relay transfers at the ${RELAY_MAX_PAYLOAD_BYTES} byte envelope`, { timeout: 3_600_000 }, async t => {
  const kit = serverHarness(t, 3_500_000);
  const base = kit.seed();
  const run = kit.launch({ SPLITPAGE_STORE_DEBOUNCE_MS: "500", SPLITPAGE_STORE_MAX_DEBOUNCE_MS: "2000" });
  const port = await run.port();
  const url = `ws://127.0.0.1:${port}`;
  const payload = RELAY_MAX_PAYLOAD_BYTES - HEADROOM;
  console.log("envelope " + JSON.stringify({ maxPayloadBytes: RELAY_MAX_PAYLOAD_BYTES, windowMs: RELAY_TRANSFER_WINDOW_MS, links }));

  const created = sizedState(base, payload, "created");
  const script = await measure(run, "create over HTTP", created.byteLength, () =>
    run.createScriptWithCredentials(randomUUID(), created));
  assert.ok(script.guest && script.owner);
  const guest = script.guest.token;
  const downloaded = await measure(run, "fresh download", created.byteLength, () =>
    readInvitationSnapshot(url, script.scriptId, guest, t.signal));
  assert.equal(downloaded.byteLength, created.byteLength);

  const offline = sizedState(base, payload, "offline");
  const offlineUpdate = Y.diffUpdate(offline, Y.encodeStateVectorFromUpdate(base));
  await measure(run, "large offline return", offlineUpdate.byteLength, () => returning(kit, port, port, offline, "offline", t.signal));

  const live = await readInvitationSnapshot(url, NAME, kit.invitation().token, t.signal);
  const before = new Y.Doc({ gc: false }), after = new Y.Doc({ gc: false });
  Y.applyUpdate(before, live);
  Y.applyUpdate(after, live);
  const expectedSnapshot = Y.encodeSnapshotV2(Y.snapshot(before));
  after.getMap("fixture").set("dense", new Uint8Array(payload - expectedSnapshot.byteLength - 65_536));
  const update = Y.encodeStateAsUpdate(after, Y.encodeStateVector(before));
  before.destroy();
  after.destroy();
  const history = sharedHistoryHttp(`http://127.0.0.1:${port}`, NAME, kit.invitation().token);
  const listed = await history.list(t.signal);
  const target = listed.cuts.find(cut => cut.kind !== "legacy");
  assert.ok(target && "sequence" in target);
  const restored = await measure(run, "dense restore", update.byteLength + expectedSnapshot.byteLength, () =>
    history.restore(target.sequence, { expectedSnapshot, update }, "Owner", t.signal));
  assert.equal(restored, "restored");

  const burstScript = await run.createScriptWithCredentials(randomUUID(), base);
  assert.ok(burstScript.owner);
  const writer = kit.copy(port, undefined, burstScript.scriptId, burstScript.owner.token);
  await kit.until(() => writer.relay.status().firstSyncDone || undefined);
  await measure(run, `write burst ${bursts} x ${burstBytes}`, bursts * burstBytes, async () => {
    const fixture = writer.session.ydoc.getMap("burst");
    for (let index = 0; index < bursts; index++) fixture.set(String(index), new Uint8Array(burstBytes));
    await kit.until(() => writer.pending() === 0 || undefined);
  });
  writer.close();

  for (const [index, [mbit = 4, size = 0]] of links.entries()) {
    const rate = mbit * 125_000;
    const throttled = await throttledPort(t, port, rate);
    const deadline = 30_000 + Math.ceil(size * 2000 / rate);
    const shared = sizedState(base, size, `down${index}`);
    const slowScript = await run.createScriptWithCredentials(randomUUID(), shared);
    assert.ok(slowScript.guest);
    const slowGuest = slowScript.guest.token;
    await bounded(`fresh download at ${mbit} Mbit/s`, shared.byteLength, deadline, signal =>
      readInvitationSnapshot(`ws://127.0.0.1:${throttled}`, slowScript.scriptId, slowGuest, signal));
    const fresh = await run.createScriptWithCredentials(randomUUID(), base);
    assert.ok(fresh.owner);
    const freshOwner = fresh.owner.token;
    const upload = sizedState(base, size, `up${index}`);
    await bounded(`offline return at ${mbit} Mbit/s`, Y.diffUpdate(upload, Y.encodeStateVectorFromUpdate(base)).byteLength, deadline,
      signal => returning(kit, throttled, port, upload, `up${index}`, signal, fresh.scriptId, freshOwner));
  }
  const report = await (await run.owner("status")).json() as RelayStatusSnapshot;
  console.log("status " + JSON.stringify({ transfer: report.capacity.transfer, latency: report.capacity.latency, warnings: report.capacity.warnings }));
  assert.deepEqual(await run.stop("clean"), { code: 0, exitSignal: null });
});
