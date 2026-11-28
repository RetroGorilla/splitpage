import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { applyUpdate, Doc, encodeStateAsUpdate } from "yjs";
import { DB_NAME } from "../../../../collab-server/storage.ts";
import { appendText, serverHarness, storedText } from "./server-harness.ts";

const CHECKPOINT_STORES = 8;
type MeasureKit = ReturnType<typeof serverHarness>;
type MeasuredRun = ReturnType<MeasureKit["launch"]>;
type MeasuredWriter = ReturnType<MeasureKit["copy"]>;
const STORE_MEASUREMENT = {
  SPLITPAGE_TEST_MEASURE_STORE: "1",
  SPLITPAGE_STORE_DEBOUNCE_MS: "0",
  SPLITPAGE_STORE_MAX_DEBOUNCE_MS: "0",
  SPLITPAGE_HISTORY_CHECKPOINT_STORES: String(CHECKPOINT_STORES)
};

function snapshot(seed: Uint8Array, opaque: Uint8Array): Uint8Array {
  const doc = new Doc();
  try {
    applyUpdate(doc, seed);
    doc.clientID = 1;
    doc.getMap("fixture").set("payload", opaque);
    return encodeStateAsUpdate(doc);
  } finally {
    doc.destroy();
  }
}

function summarize(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const sample = (fraction: number) => Number(sorted[Math.ceil(sorted.length * fraction) - 1]?.toFixed(3));
  return { count: sorted.length, p50: sample(0.5), p95: sample(0.95), max: sample(1) };
}

async function measureEdit(kit: MeasureKit, run: MeasuredRun, writer: MeasuredWriter, offset: number) {
  const startIndex = run.messages.length;
  const sentAt = performance.now();
  appendText(writer.session, "a", offset);
  const measurement = await kit.until(() => run.messages.slice(startIndex).find((message): message is string =>
    typeof message === "string" && message.startsWith("measured-store:")));
  const [, store, reads] = measurement.split(":");
  return { store: Number(store), edit: performance.now() - sentAt, reads: Number(reads) };
}

test("measure live commits with per-store archiving, checkpoints and parallel exact-cut reads", { timeout: 60_000 }, async t => {
  const kit = serverHarness(t);
  const seed = kit.seed();
  const live = snapshot(seed, new Uint8Array(randomBytes(14_400_000)));
  const run = kit.launch(STORE_MEASUREMENT);
  const port = await run.port();
  const { scriptId, guest } = await run.createScriptWithCredentials(randomUUID(), live);
  assert.ok(guest);
  const { token } = guest;
  const writer = kit.copy(port, { kind: "empty" }, scriptId, token);
  await kit.until(() => writer.relay.status().firstSyncDone && writer.text() === "word" || undefined);
  using db = new DatabaseSync(join(kit.directory, DB_NAME), { readOnly: true, timeout: 5000 });
  const head = db.prepare("SELECT history_seq AS seq FROM documents WHERE name = ?");
  const checkpoints = db.prepare("SELECT count(*) AS count FROM history_checkpoints WHERE script = ? AND purpose = 'periodic'");
  const baseline: Awaited<ReturnType<typeof measureEdit>>[] = [];
  for (let i = 0; i < 12; i++) baseline.push(await measureEdit(kit, run, writer, i + 4));

  let responses = 0;
  let reading = true;
  async function readCuts() {
    while (reading) {
      const seq = Math.max(1, Number(head.get(scriptId)?.seq) - 1);
      const response = await fetch(`http://127.0.0.1:${port}/api/scripts/${scriptId}/history/${seq}`, {
        signal: AbortSignal.timeout(10_000),
        headers: { Authorization: `Bearer ${token}` }
      });
      assert.equal(response.status, 200);
      const bytes = await response.arrayBuffer();
      assert.ok(bytes.byteLength >= live.byteLength && bytes.byteLength <= 15_000_000);
      responses += 1;
    }
  }
  const readers = Promise.all([readCuts(), readCuts(), readCuts()]);
  const overlap: Awaited<ReturnType<typeof measureEdit>>[] = [];
  let attempted = baseline.length;
  try {
    await Promise.race([readers, (async () => {
      for (; reading && attempted < 150 && overlap.length < 24; attempted++) {
        const timing = await measureEdit(kit, run, writer, attempted + 4);
        if (timing.reads >= 2) overlap.push(timing);
        await delay(12);
      }
    })()]);
  } finally {
    reading = false;
    await readers;
  }
  assert.ok(overlap.length > 0, `No store overlapped two or more cut reads among ${attempted} stores.`);
  const checkpointBy = Date.now() + 10_000;
  while (Number(checkpoints.get(scriptId)?.count) === 0 && Date.now() < checkpointBy) await delay(20);
  const periodic = Number(checkpoints.get(scriptId)?.count);
  assert.ok(periodic > 0);
  assert.equal(storedText(kit.directory, scriptId), "word" + "a".repeat(attempted));
  process.stdout.write(JSON.stringify({
    platform: process.platform, node: process.version, liveBytes: live.byteLength, checkpointStores: CHECKPOINT_STORES,
    stores: attempted, periodicCheckpoints: periodic, readers: 3, responses,
    baselineStoreMs: summarize(baseline.map(({ store }) => store)),
    overlapStoreMs: summarize(overlap.map(({ store }) => store)),
    baselineEditToCommitMs: summarize(baseline.map(({ edit }) => edit)),
    overlapEditToCommitMs: summarize(overlap.map(({ edit }) => edit))
  }) + "\n");
  writer.close();
  await run.stop("clean");
});
