import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { applyUpdate, Doc } from "yjs";
import { scriptUsageKey } from "../../../../collab-server/diagnostics.ts";
import type { RelayStatusSnapshot } from "../../../../collab-server/status.ts";
import { readInvitationSnapshot } from "../../../../src/adapters/collab/native/invitation-snapshot.ts";
import { openNativeSession } from "../../../../src/adapters/collab/native/session.ts";
import { TRANSFER_TOO_LARGE_MESSAGE } from "../../../../src/application/collaboration/state.ts";
import { RELAY_MAX_PAYLOAD_BYTES } from "../../../../shared/collaboration-transfer.ts";
import { seedRelaySession } from "./relay-harness.ts";
import { appendText, serverHarness, storedState, storedText } from "./server-harness.ts";

const OPTIONS = { actor: "writer", sanitize: (text: unknown) => typeof text === "string" ? text : "" };
type RelayRun = ReturnType<ReturnType<typeof serverHarness>["launch"]>;

async function status(run: RelayRun): Promise<RelayStatusSnapshot> {
  const response = await run.owner("status");
  assert.equal(response.status, 200);
  return await response.json() as RelayStatusSnapshot;
}

function offlineCopy(base: Uint8Array, payload: number, label: string): Uint8Array {
  const copy = openNativeSession({ kind: "state", state: base }, OPTIONS);
  try {
    copy.ydoc.getMap("fixture").set(label, new Uint8Array(payload));
    appendText(copy, " " + label, 4);
    return copy.encodeState();
  } finally { copy.close(); }
}

test("a script larger than the old 15 MB share limit is created, downloaded fresh and joined", { timeout: 60_000 }, async t => {
  const kit = serverHarness(t, 55_000);
  const run = kit.launch();
  const port = await run.port();
  const source = seedRelaySession();
  source.ydoc.getMap("fixture").set("payload", new Uint8Array(20_000_000));
  const state = source.encodeState();
  source.close();
  assert.ok(state.byteLength > 16_000_000 && state.byteLength < RELAY_MAX_PAYLOAD_BYTES);
  const created = await run.createScriptWithCredentials(randomUUID(), state);
  assert.ok(created.guest);
  const snapshot = await readInvitationSnapshot(`ws://127.0.0.1:${port}`, created.scriptId, created.guest.token, t.signal);
  assert.ok(Buffer.from(snapshot).equals(Buffer.from(state)), "the fresh download carries the complete script");
  const joined = kit.copy(port, undefined, created.scriptId, created.guest.token);
  await kit.until(() => joined.relay.status().firstSyncDone && joined.text() === "word" || undefined);
  appendText(joined.session, " joined", 4);
  await kit.until(() => joined.pending() === 0 || undefined);
  const report = await status(run);
  assert.ok(report.capacity.transfer.largestOutgoingBytes >= state.byteLength);
  assert.ok((report.capacity.scripts.find(script => script.key === scriptUsageKey(created.scriptId))?.liveBytes ?? 0) >= state.byteLength);
  assert.equal(report.capacity.transfer.refusals, 0);
  assert.equal(report.capacity.warnings.includes("transfer"), false);
  assert.deepEqual(await run.stop("clean"), { code: 0, exitSignal: null });
  assert.equal(storedText(kit.directory, created.scriptId), "word joined");
});

test("an offline return above the old 16,000,000-byte frame limit merges and is measured", { timeout: 60_000 }, async t => {
  const kit = serverHarness(t, 55_000);
  const base = kit.seed();
  const run = kit.launch();
  const port = await run.port();
  const state = offlineCopy(base, 20_000_000, "offline");
  const returning = kit.copy(port, { kind: "state", state });
  const witness = kit.copy(port);
  await kit.until(() => returning.pending() === 0 && witness.text() === "word offline" || undefined);
  const report = await status(run);
  assert.ok(report.capacity.transfer.largestIncomingBytes > 16_000_000);
  assert.equal(report.capacity.transfer.refusals, 0);
  assert.deepEqual(await run.stop("clean"), { code: 0, exitSignal: null });
  const stored = new Doc();
  t.after(() => stored.destroy());
  applyUpdate(stored, storedState(kit.directory));
  assert.deepEqual([...stored.getMap("fixture").keys()], ["offline"]);
});

test("a frame above one relay transfer is refused clearly and the copy keeps its local work", { timeout: 60_000 }, async t => {
  const kit = serverHarness(t, 55_000);
  const base = kit.seed();
  const run = kit.launch();
  const port = await run.port();
  const state = offlineCopy(base, RELAY_MAX_PAYLOAD_BYTES + 1024, "oversized");
  const returning = kit.copy(port, { kind: "state", state });
  const refused = await kit.until(() => returning.events.find(event => event.kind === "merge-too-large"));
  assert.equal(refused.message, TRANSFER_TOO_LARGE_MESSAGE);
  assert.equal(returning.text(), "word oversized");
  assert.equal(returning.session.isClosingOrClosed(), false);
  assert.equal(returning.relay.status().connected, false);
  const witness = kit.copy(port);
  await kit.until(() => witness.relay.status().firstSyncDone && witness.text() === "word" || undefined);
  let report = await status(run);
  for (let tries = 0; report.capacity.transfer.refusals === 0 && tries < 50; tries++) {
    await delay(100);
    report = await status(run);
  }
  assert.equal(report.capacity.transfer.refusals, 1);
  assert.ok(report.capacity.transfer.lastRefusalAt);
  assert.deepEqual(await run.stop("clean"), { code: 0, exitSignal: null });
  assert.equal(storedText(kit.directory), "word");
});
