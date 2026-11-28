import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer, get } from "node:http";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { applyUpdate, Doc, encodeStateAsUpdate } from "yjs";
import { backupRelay, restoreRelay, verifyCopy } from "../../../../collab-server/backup.ts";
import { relayConfig } from "../../../../collab-server/config.ts";
import { scriptAccess } from "../../../../collab-server/access.ts";
import { historyStorage } from "../../../../collab-server/history-storage.ts";
import type { ActivityEntry, VersionListEntry } from "../../../../collab-server/history-storage.ts";
import { inflateLegacy } from "../../../../collab-server/history-worker.ts";
import { RETRY_AFTER_SECONDS } from "../../../../collab-server/limits.ts";
import type { RelayStatusSnapshot } from "../../../../collab-server/status.ts";
import { DB_NAME, HISTORY_CHUNK_BYTES, openWriter } from "../../../../collab-server/storage.ts";
import { READ_BUDGET_BYTES, readInWorker, versionRequests } from "../../../../collab-server/version-http.ts";
import { versionStorage } from "../../../../collab-server/version-storage.ts";
import { sharedVersionHttp } from "../../../../src/adapters/collab/native/version-http.ts";
import { appendText, NAME, ORIGIN, serverHarness, stateText, storedState, storedText } from "./server-harness.ts";
import { hashedPersonColor } from "../../../../src/core/document/person-colors.ts";

type RelayRun = ReturnType<ReturnType<typeof serverHarness>["launch"]>;
const HISTORY = `scripts/${NAME}/versions`;
const fixture = JSON.parse(readFileSync(new URL("./fixtures/relay-v8.json", import.meta.url), "utf8")) as {
  database: string; script: string; deletedScript: string; ownerToken: string;
};

async function until<T>(read: () => Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + 10_000;
  do {
    const result = await read();
    if (result !== undefined) return result;
    await delay(15);
  } while (Date.now() < deadline);
  assert.fail("Timed out waiting for relay history");
}

async function history(run: RelayRun, token: string, path = HISTORY): Promise<VersionListEntry[]> {
  const response = await run.owner(path, {}, token);
  assert.equal(response.status, 200);
  return await response.json() as VersionListEntry[];
}

async function activity(run: RelayRun, token: string, script = NAME): Promise<ActivityEntry[]> {
  const response = await run.owner(`scripts/${script}/history`, {}, token);
  assert.equal(response.status, 200);
  return await response.json() as ActivityEntry[];
}

async function status(run: RelayRun, secret?: string): Promise<RelayStatusSnapshot> {
  const response = await run.owner("status", {}, secret);
  assert.equal(response.status, 200);
  return await response.json() as RelayStatusSnapshot;
}

async function snapshot(run: RelayRun, path: string, token: string): Promise<Uint8Array> {
  const response = await run.owner(path, {}, token);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Content-Type"), "application/octet-stream");
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  return new Uint8Array(await response.arrayBuffer());
}

function expandedState(state: Uint8Array, bytes: number, key = "payload"): Uint8Array {
  const doc = new Doc();
  try {
    applyUpdate(doc, state);
    doc.getMap("fixture").set(key, new Uint8Array(randomBytes(bytes)));
    return encodeStateAsUpdate(doc);
  } finally {
    doc.destroy();
  }
}

function historySeq(directory: string, name = NAME): number {
  using db = new DatabaseSync(join(directory, DB_NAME), { readOnly: true });
  return Number(db.prepare("SELECT history_seq FROM documents WHERE name = ?").get(name)?.history_seq);
}

function stores(run: RelayRun, name = NAME): number {
  return run.messages.filter(message => message === `stored:${name}`).length;
}

for (const disposition of ["abandon", "delete"] as const) {
  test(`${disposition} retires the script's history and reclaims it`, async t => {
    const kit = serverHarness(t);
    const state = kit.seed();
    const run = kit.launch();
    const creationId = randomUUID();
    const { scriptId, guest } = await run.createScriptWithCredentials(creationId, state);
    assert.ok(guest);
    using db = new DatabaseSync(join(kit.directory, DB_NAME), { readOnly: true });
    const rows = () => ["history_blocks", "history_block_chunks", "history_activity", "history_checkpoints", "history_markers"]
      .reduce((sum, table) => sum + Number(db.prepare(`SELECT count(*) AS count FROM ${table} WHERE script = ?`).get(scriptId)?.count), 0);
    if (disposition === "delete") {
      const copy = kit.copy(await run.port(), { kind: "empty" }, scriptId, guest.token);
      await kit.until(() => copy.text() === "word" || undefined);
      appendText(copy.session, " gone", 4);
      await until(async () => (await status(run)).history.archiveBytes > 0 || undefined);
    }
    assert.ok(rows() > 0);
    const route = disposition === "abandon" ? `creations/${creationId}` : `scripts/${scriptId}`;
    assert.equal((await run.owner(route, { method: "DELETE" })).status, 204);
    assert.equal((await run.owner(`scripts/${scriptId}/versions`, {}, guest.token)).status, 403);
    await until(async () => rows() === 0 || undefined);
    assert.equal((await status(run)).history.archiveBytes, 0);
  });
}

test("snapshot reads cap output and hold a slot until delivery or disconnect, and shutdown reports temporary refusal", async t => {
  const documentBytes = 15_000_000;
  const version = (state: Buffer) => ({
    compressed: zstdCompressSync(state), hash: createHash("sha256").update(state).digest()
  });
  const small = version(Buffer.of(1, 2));
  const full = version(Buffer.alloc(documentBytes));
  const oversized = version(Buffer.alloc(documentBytes + 1));
  let stopping = false;
  let authentications = 0;
  const stored = (id: string) => id === "full" ? full : id === "oversized" ? oversized : small;
  const handle = versionRequests({
    list: () => [],
    plan: (_script, id, limit) => ({ source: { kind: "legacy", version: id, limit }, cost: 1 })
  }, { overview: () => [], findCut: () => undefined, activity: () => [], planRead: () => assert.fail("no cut read expected") }, {
    authenticate: () => {
      authentications += 1;
      return { id: "fixture", role: "guest" };
    }
  }, new Set([ORIGIN]), {
    documentBytes, readLimit: 1, stopping: () => stopping,
    async read(_script, source) {
      assert.equal(source.kind, "legacy");
      const { compressed, hash } = stored(source.version);
      try {
        return { kind: "bytes", bytes: await inflateLegacy([{ payload: compressed }], compressed.length, hash, source.limit) };
      } catch {
        return { kind: "damaged" };
      }
    }
  });
  const server = createServer((req, res) => {
    if (req.url?.endsWith("/full")) {
      t.mock.method(res, "end", () => {
        res.flushHeaders();
        return res;
      });
    }
    void handle(req, res);
  });
  server.listen(0, "127.0.0.1");
  t.after(() => {
    server.closeAllConnections();
    return new Promise<void>(resolve => server.close(() => resolve()));
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/api/${HISTORY}`;
  assert.equal((await fetch(url + "/oversized")).status, 500);
  const fullResponse = await new Promise<IncomingMessage>((resolve, reject) =>
    get(url + "/full", resolve).once("error", reject));
  assert.equal(fullResponse.statusCode, 200);
  assert.equal(fullResponse.headers["content-length"], String(documentBytes));
  const saturated = await fetch(url + "/small");
  assert.equal(saturated.status, 503);
  assert.equal(saturated.headers.get("Retry-After"), RETRY_AFTER_SECONDS);
  assert.equal((await fetch(url)).status, 200);
  fullResponse.destroy();
  const recovered = await until(async () => {
    const response = await fetch(url + "/small");
    if (response.status === 200) return response;
  });
  assert.deepEqual(new Uint8Array(await recovered.arrayBuffer()), Uint8Array.of(1, 2));
  const before = authentications;
  stopping = true;
  for (const path of [url, url + "/small"]) {
    const refused = await fetch(path, { headers: { Origin: ORIGIN } });
    assert.equal(refused.status, 503);
    assert.equal(refused.headers.get("Retry-After"), RETRY_AFTER_SECONDS);
    assert.equal(refused.headers.get("Access-Control-Allow-Origin"), ORIGIN);
  }
  assert.equal(authentications, before);
});

test("concurrent large reads share the relay read budget, and a read larger than the budget still opens alone", async t => {
  const opened: { db?: ReturnType<typeof openWriter> } = {};
  t.after(() => opened.db?.close());
  const kit = serverHarness(t);
  const db = opened.db = openWriter(kit.directory);
  scriptAccess(db).register(NAME, "active");
  const writer = new Doc();
  writer.clientID = 5;
  writer.getText("narration").insert(0, "word");
  db.prepare("INSERT INTO documents (name, state) VALUES (?, ?)").run(NAME, encodeStateAsUpdate(writer));
  const updates: Uint8Array[] = [];
  writer.on("update", (update: Uint8Array) => { updates.push(update); });
  for (let index = 0; index < 3; index++) writer.getMap("fixture").set("payload", new Uint8Array(randomBytes(8_000_000)));
  const expected = encodeStateAsUpdate(writer);
  writer.destroy();
  const history = historyStorage(db, { checkpointStores: 1000 });
  history.append(NAME, expected, updates.map((update, index) => ({ update, at: index + 1, actor: "w", label: "W", kind: "edit" })), 9);
  updates.length = 0;
  const plan = history.planRead(NAME, { seq: 3 });
  assert.ok(typeof plan === "object");
  assert.ok(2 * plan.cost <= READ_BUDGET_BYTES && 3 * plan.cost > READ_BUDGET_BYTES);
  const path = join(kit.directory, DB_NAME);
  let active = 0, peak = 0;
  const serve = (readBudget: number) => versionRequests(versionStorage(db), history, { authenticate: () => ({ id: "fixture", role: "guest" }) },
    new Set([ORIGIN]), {
      documentBytes: 15_000_000, readLimit: 4, readBudget, stopping: () => false,
      async read(script, source, allowance, signal) {
        peak = Math.max(peak, ++active);
        try {
          return await readInWorker({ path, script, source, allowance }, signal);
        } finally {
          active -= 1;
        }
      }
    });
  let handle = serve(READ_BUDGET_BYTES);
  const server = createServer((req, res) => { void handle(req, res); });
  server.listen(0, "127.0.0.1");
  t.after(() => {
    server.closeAllConnections();
    return new Promise<void>(resolve => server.close(() => resolve()));
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/api/scripts/${NAME}/history/3`;
  const fetchCut = async () => {
    const response = await fetch(url);
    return { status: response.status, bytes: new Uint8Array(await response.arrayBuffer()) };
  };
  const baseline = process.memoryUsage().rss;
  let highest = baseline;
  const sampler = setInterval(() => { highest = Math.max(highest, process.memoryUsage().rss); }, 5);
  const burst = await Promise.all([fetchCut(), fetchCut(), fetchCut(), fetchCut()]);
  clearInterval(sampler);
  const rise = highest - baseline;
  process.stdout.write(JSON.stringify({ readCost: plan.cost, readBudget: READ_BUDGET_BYTES, peakReads: peak, rssRise: rise }) + "\n");
  assert.ok(peak <= 2, `${peak} reads ran at once`);
  assert.ok(burst.some(entry => entry.status === 503));
  for (const entry of burst.filter(item => item.status === 200)) assert.deepEqual(entry.bytes, expected);
  assert.ok(rise <= READ_BUDGET_BYTES, `RSS rose by ${rise} bytes`);
  for (let index = 0; index < 4; index++) assert.deepEqual(await fetchCut(), { status: 200, bytes: expected });
  handle = serve(1);
  peak = 0;
  assert.deepEqual(await fetchCut(), { status: 200, bytes: expected });
  const pair = await Promise.all([fetchCut(), fetchCut()]);
  assert.deepEqual(pair.map(entry => entry.status).sort(), [200, 503]);
  assert.equal(peak, 1);
});

test("every store archives its received changes, and a 0.5 client lists and opens the store ends", async t => {
  const kit = serverHarness(t);
  const seed = kit.seed();
  assert.equal(relayConfig({ SPLITPAGE_DATA_DIR: kit.directory, SPLITPAGE_ALLOWED_ORIGINS: ORIGIN }).history.checkpointStores, 256);
  const run = kit.launch();
  const token = kit.invitation().token;
  const port = await run.port();
  const client = sharedVersionHttp(`http://127.0.0.1:${port}`, NAME, token);
  const copy = kit.copy(port);
  await kit.until(() => copy.text() === "word" || undefined);
  assert.deepEqual(await client.list(t.signal), []);
  appendText(copy.session, " one", 4);
  await kit.until(() => stores(run) >= 1 || undefined);
  const first = await client.list(t.signal);
  assert.equal(first.length, 2);
  const [burst, origin] = first;
  assert.ok(burst && origin && burst.at >= origin.at);
  assert.deepEqual(await client.read(burst.id, t.signal), storedState(kit.directory));
  assert.deepEqual(await client.read(origin.id, t.signal), seed);

  appendText(copy.session, " two", 8);
  await kit.until(() => storedText(kit.directory) === "word one two" || undefined);
  const second = await client.list(t.signal);
  assert.equal(second.length, 2);
  assert.notEqual(second[0]?.id, burst.id);
  assert.equal(second[1]?.id, origin.id);
  assert.deepEqual(await client.read(second[0]?.id ?? "", t.signal), storedState(kit.directory));
  assert.deepEqual(await client.read(burst.id, t.signal), (await snapshot(run, `${HISTORY}/${burst.id}`, token)));

  const seq = historySeq(kit.directory);
  assert.ok(seq >= 2);
  assert.deepEqual(await snapshot(run, `scripts/${NAME}/history/${seq}`, token), storedState(kit.directory));
  assert.deepEqual(await snapshot(run, `scripts/${NAME}/history/0`, token), seed);
  assert.equal((await run.owner(`scripts/${NAME}/history/${seq + 1}`, {}, token)).status, 404);
  assert.equal((await run.owner(`scripts/${NAME}/history/-1`, {}, token)).status, 404);
  assert.equal((await run.owner(`${HISTORY}/${randomUUID()}`, {}, token)).status, 404);
  const runs = await activity(run, token);
  assert.equal(runs[0]?.lastSeq, seq);
  assert.ok(runs.every(entry => entry.kind === "edit" && entry.label === ""));
  const reported = await status(run);
  assert.equal(reported.history.packets, seq);
  assert.ok(reported.history.archiveBytes > 0 && reported.history.addedLastDay >= reported.history.archiveBytes);
  assert.equal(reported.versionBytes, 0);
});

test("labels come from the sending connection's presence and survive a quick disconnect", async t => {
  const kit = serverHarness(t);
  kit.seed();
  const run = kit.launch();
  const port = await run.port();
  const token = kit.invitation().token;
  const unnamed = kit.copy(port), zed = kit.copy(port), ada = kit.copy(port), lurker = kit.copy(port);
  await kit.until(() => [unnamed, zed, ada, lurker].every(copy => copy.text() === "word") || undefined);
  appendText(unnamed.session, " start", 4);
  for (const [copy, name] of [[zed, "Zed"], [ada, "Ada"], [lurker, "Lurker"]] as const) {
    copy.relay.publishPresence({ name, color: hashedPersonColor(name), view: "split", beat: null, side: null, caret: null });
  }
  await kit.until(() => unnamed.peers().length === 3 || undefined);
  appendText(zed.session, " one", 10);
  await kit.until(() => ada.text() === "word start one" || undefined);
  zed.close();
  await kit.until(() => unnamed.peers().every(peer => peer.name !== "Zed") || undefined);
  appendText(ada.session, " two", 14);
  appendText(ada.session, " three", 18);
  await kit.until(() => storedText(kit.directory) === "word start one two three" || undefined);
  const labels = (await activity(run, token)).reverse().map(entry => entry.label);
  assert.deepEqual(labels.filter((label, index) => label !== labels[index - 1]), ["", "Zed", "Ada"]);
  assert.deepEqual((await history(run, token))[0]?.names, ["Ada", "Zed"]);
});

test("a failed archive commit keeps the live state and queued changes, and the next store archives both edits", async t => {
  const kit = serverHarness(t);
  kit.seed();
  const run = kit.launch();
  const port = await run.port();
  const { token } = kit.invitation();
  const ada = kit.copy(port);
  await kit.until(() => ada.text() === "word" || undefined);
  using db = new DatabaseSync(join(kit.directory, DB_NAME), { timeout: 5000 });
  db.exec(`CREATE TRIGGER reject_activity BEFORE INSERT ON history_activity
    BEGIN SELECT RAISE(ABORT, 'test archive write failure'); END`);
  appendText(ada.session, " saved", 4);
  const failure = await until(async () => (await status(run)).lastStorageFailure ?? undefined);
  assert.equal(failure.reason, "document-store-failed");
  assert.equal(storedText(kit.directory), "word");
  assert.equal(historySeq(kit.directory), 0);
  assert.deepEqual(await history(run, token), []);
  db.exec("DROP TRIGGER reject_activity");
  appendText(ada.session, " again", 10);
  await kit.until(() => storedText(kit.directory) === "word saved again" || undefined);
  const seq = historySeq(kit.directory);
  assert.equal(Number(db.prepare("SELECT min(first_seq) AS first FROM history_blocks").get()?.first), 1);
  assert.equal(Number(db.prepare("SELECT count(*) AS count FROM history_blocks").get()?.count), 1);
  const cuts = await Promise.all(Array.from({ length: seq }, (_, index) => snapshot(run, `scripts/${NAME}/history/${index + 1}`, token)));
  assert.equal(stateText(cuts[0] ?? new Uint8Array()), "word saved");
  assert.deepEqual(cuts.at(-1), storedState(kit.directory));
});

function rejectArchive(db: DatabaseSync): void {
  db.exec(`CREATE TRIGGER reject_activity BEFORE INSERT ON history_activity
    BEGIN SELECT RAISE(ABORT, 'test archive write failure'); END`);
}

async function failedEdit(t: TestContext, settings: NodeJS.ProcessEnv = {}) {
  let opened: DatabaseSync | undefined;
  t.after(() => opened?.close());
  const kit = serverHarness(t);
  kit.seed();
  const run = kit.launch(settings);
  const port = await run.port();
  const writer = kit.copy(port);
  await kit.until(() => writer.text() === "word" || undefined);
  const db = opened = new DatabaseSync(join(kit.directory, DB_NAME), { timeout: 5000 });
  rejectArchive(db);
  appendText(writer.session, " kept", 4);
  await kit.until(() => writer.pending() === 0 || undefined);
  await until(async () => (await status(run)).lastStorageFailure ?? undefined);
  assert.equal(storedText(kit.directory), "word");
  return { kit, run, port, writer, db };
}

test("an unsaved room retries its failed store without waiting for another edit", async t => {
  const { kit, run, db } = await failedEdit(t);
  db.exec("DROP TRIGGER reject_activity");
  await until(async () => storedText(kit.directory) === "word kept" || undefined);
  assert.equal(Number(db.prepare("SELECT count(*) AS count FROM history_blocks").get()?.count), 1);
  assert.equal((await status(run)).connections.documents, 1);
});

test("an unsaved room stays loaded after its last writer leaves, then stores and unloads once the fault clears", async t => {
  const { kit, run, port, writer, db } = await failedEdit(t);
  writer.close();
  await until(async () => (await status(run)).connections.total === 0 || undefined);
  await delay(2500);
  assert.equal((await status(run)).connections.documents, 1);
  assert.equal(storedText(kit.directory), "word");
  db.exec("DROP TRIGGER reject_activity");
  await until(async () => (await status(run)).connections.documents === 0 || undefined);
  assert.equal(storedText(kit.directory), "word kept");
  const fresh = kit.copy(port);
  await kit.until(() => fresh.text() === "word kept" || undefined);
  fresh.close();
  assert.deepEqual(await run.stop("clean"), { code: 0, exitSignal: null });
  assert.equal(Number(db.prepare("SELECT max(last_seq) AS seq FROM history_blocks").get()?.seq), historySeq(kit.directory));
});

test("shutdown stores an unsaved room before exiting, and exits with an error when it still cannot", async t => {
  const flushed = await failedEdit(t, { SPLITPAGE_STORE_MAX_DEBOUNCE_MS: "60000" });
  flushed.db.exec("DROP TRIGGER reject_activity");
  assert.deepEqual(await flushed.run.stop("clean"), { code: 0, exitSignal: null });
  assert.equal(storedText(flushed.kit.directory), "word kept");
  assert.equal(historySeq(flushed.kit.directory) > 0, true);

  const failing = await failedEdit(t);
  const exit = await failing.run.stop("clean");
  assert.equal(exit.code, 1);
  assert.match(failing.run.errors(), /The last edits were not stored/);
  assert.equal(storedText(failing.kit.directory), "word");
});

test("version reads use invitation roles, clear untouched, and scope CORS to version routes", async t => {
  const kit = serverHarness(t);
  const state = kit.seed();
  const run = kit.launch();
  const create = async () => {
    const made = await run.createScriptWithCredentials(randomUUID(), state);
    assert.ok(made.owner && made.guest);
    const path = `scripts/${made.scriptId}/versions`;
    return { path, scriptId: made.scriptId, owner: made.owner, guest: made.guest };
  };
  const script = await create();
  using db = new DatabaseSync(join(kit.directory, DB_NAME), { readOnly: true });
  const untouched = db.prepare("SELECT untouched FROM scripts WHERE name = ?");
  const origin = db.prepare("SELECT id FROM history_markers WHERE script = ? AND kind = 'origin'");
  const id = origin.get(script.scriptId)?.id as string;
  assert.equal(untouched.get(script.scriptId)?.untouched, 1);
  const second = await create();
  const secondId = origin.get(second.scriptId)?.id as string;
  assert.equal(untouched.get(second.scriptId)?.untouched, 1);

  const readPath = `${script.path}/${id}`;
  assert.equal((await history(run, second.guest.token, second.path))[0]?.id, secondId);
  assert.equal(untouched.get(second.scriptId)?.untouched, 0);
  const readAllowed = await run.owner(readPath, { headers: { Origin: ORIGIN } }, script.owner.token);
  assert.equal(readAllowed.status, 200);
  assert.equal(readAllowed.headers.get("Access-Control-Allow-Origin"), ORIGIN);
  assert.deepEqual(new Uint8Array(await readAllowed.arrayBuffer()), state);
  assert.equal(untouched.get(script.scriptId)?.untouched, 0);
  const ownerList = await history(run, script.owner.token, script.path);
  assert.deepEqual(ownerList, await history(run, script.guest.token, script.path));
  assert.deepEqual(ownerList.map(({ id, bytes, names }) => ({ id, bytes, names })), [{ id, bytes: state.length, names: [] }]);
  assert.deepEqual(await snapshot(run, readPath, script.guest.token), state);

  for (const path of [script.path, readPath, `scripts/${script.scriptId}/history`, `scripts/${script.scriptId}/history/0`]) {
    const allowed = await run.owner(path, { headers: { Origin: ORIGIN } }, script.guest.token);
    assert.equal(allowed.status, 200);
    assert.equal(allowed.headers.get("Vary"), "Origin");
    assert.equal(allowed.headers.get("Access-Control-Allow-Origin"), ORIGIN);
    await allowed.arrayBuffer();
    const blocked = await run.owner(path, { headers: { Origin: "https://outside.invalid" } }, script.guest.token);
    assert.equal(blocked.status, 403);
    assert.equal(blocked.headers.get("Access-Control-Allow-Origin"), null);
    const preflight = (origin: string, method = "GET") => run.owner(path, {
      method: "OPTIONS", headers: { Origin: origin, "Access-Control-Request-Method": method, "Access-Control-Request-Headers": "authorization" }
    }, null);
    const options = await preflight(ORIGIN);
    assert.equal(options.status, 204);
    assert.equal(options.headers.get("Access-Control-Allow-Origin"), ORIGIN);
    assert.equal(options.headers.get("Access-Control-Allow-Methods"), "GET");
    assert.equal(options.headers.get("Access-Control-Allow-Headers"), "Authorization, Content-Type");
    assert.equal((await preflight("https://outside.invalid")).status, 403);
    assert.equal((await preflight(ORIGIN, "PUT")).status, 403);
    assert.equal((await run.owner(path, {}, null)).status, 403);
    assert.equal((await run.owner(path, {}, second.owner.token)).status, 403);
  }
  assert.equal((await run.owner(`${script.path}/${secondId}`, {}, script.owner.token)).status, 404);
  assert.equal((await run.owner(`scripts/${script.scriptId}/history?before=0`, {}, script.owner.token)).status, 400);
  assert.equal((await run.owner(`scripts/${script.scriptId}/invitations`, { headers: { Origin: ORIGIN } }))
    .headers.get("Access-Control-Allow-Origin"), null);
  run.send(`revoke:${script.guest.id}`);
  await kit.until(() => run.messages.includes("revoked") || undefined);
  for (const path of [script.path, readPath]) assert.equal((await run.owner(path, {}, script.guest.token)).status, 403);
  assert.equal((await run.owner(`scripts/${script.scriptId}`, { method: "DELETE" })).status, 204);
  for (const path of [script.path, readPath]) assert.equal((await run.owner(path, {}, script.owner.token)).status, 403);
});

test("held stores keep both writers' packets through unload, and a cold load continues the sequence", async t => {
  const kit = serverHarness(t);
  const seed = kit.seed();
  const run = kit.launch({ SPLITPAGE_HISTORY_CHECKPOINT_STORES: "2" });
  const { token } = kit.invitation();
  const port = await run.port();
  const ann = kit.copy(port), bo = kit.copy(port);
  await kit.until(() => ann.text() === "word" && bo.text() === "word" || undefined);
  run.send("hold");
  await kit.until(() => run.messages.includes("armed") || undefined);
  appendText(ann.session, " P", 4);
  await kit.until(() => run.messages.includes("store-started") || undefined);
  await kit.until(() => bo.text() === "word P" || undefined);
  appendText(bo.session, " Q", 6);
  await kit.until(() => ann.text() === "word P Q" || undefined);
  ann.close();
  bo.close();
  run.send("release");
  await kit.until(() => storedText(kit.directory) === "word P Q" || undefined);
  using db = new DatabaseSync(join(kit.directory, DB_NAME), { readOnly: true });
  const blocks = () => db.prepare("SELECT first_seq, last_seq FROM history_blocks ORDER BY first_seq").all().map(row => [row.first_seq, row.last_seq]);
  assert.deepEqual(blocks(), [[1, 2]]);
  const before = storedState(kit.directory);
  await run.stop("clean");

  const restarted = kit.launch({ SPLITPAGE_HISTORY_CHECKPOINT_STORES: "2" });
  const fresh = kit.copy(await restarted.port());
  await kit.until(() => fresh.relay.status().firstSyncDone && fresh.text() === "word P Q" || undefined);
  appendText(fresh.session, " R", 8);
  await kit.until(() => storedText(kit.directory) === "word P Q R" || undefined);
  assert.deepEqual(blocks()[0], [1, 2]);
  assert.equal(blocks()[1]?.[0], 3);
  assert.deepEqual(await snapshot(restarted, `scripts/${NAME}/history/0`, token), seed);
  assert.deepEqual(await snapshot(restarted, `scripts/${NAME}/history/2`, token), before);
  const latest = historySeq(kit.directory);
  await until(async () => db.prepare("SELECT 1 FROM history_checkpoints WHERE purpose = 'periodic'").get() ? true : undefined);
  assert.equal(db.prepare("SELECT through_seq FROM history_checkpoints WHERE purpose = 'periodic'").get()?.through_seq, latest);
  assert.deepEqual(await snapshot(restarted, `scripts/${NAME}/history/${latest}`, token), storedState(kit.directory));
  assert.equal(db.prepare("SELECT count(*) AS count FROM history_checkpoints WHERE purpose = 'origin'").get()?.count, 1);
});

test("a large return archives a chunked block with live state in one commit, and a crash before it leaves neither", async t => {
  const kit = serverHarness(t);
  const seed = kit.seed();
  const privateContent = "private-script-sentinel";
  const settings = { SPLITPAGE_MANAGEMENT_SECRET: randomBytes(32).toString("base64url") };
  const secret = settings.SPLITPAGE_MANAGEMENT_SECRET;
  const run = kit.launch(settings);
  const { token } = kit.invitation();
  const port = await run.port();
  const copy = kit.copy(port);
  await kit.until(() => copy.text() === "word" || undefined);
  appendText(copy.session, privateContent, 4);
  await kit.until(() => storedText(kit.directory) === "word" + privateContent || undefined);
  const first = await history(run, token);
  using db = new DatabaseSync(join(kit.directory, DB_NAME), { timeout: 5000 });
  db.exec(`CREATE TRIGGER failing_chunk BEFORE INSERT ON history_block_chunks WHEN NEW.part = 1
    BEGIN SELECT RAISE(ABORT, '${privateContent}'); END`);
  const large = expandedState(seed, HISTORY_CHUNK_BYTES + 80_000);
  const returning = kit.copy(port, { kind: "state", state: large });
  await kit.until(() => returning.text() === "word" + privateContent || undefined);
  const failure = await until(async () => (await status(run, secret)).lastStorageFailure ?? undefined);
  assert.equal(failure.reason, "document-store-failed");
  assert.deepEqual(await history(run, token), first);
  const saved = storedState(kit.directory);
  const before = await (await run.owner("status", {}, secret)).text();
  for (const detail of [privateContent, token, secret, kit.directory, NAME]) {
    assert.equal(before.includes(detail), false);
    assert.equal((run.output() + run.errors()).includes(detail), false);
  }
  await run.stop("kill");
  copy.close();
  returning.close();
  db.exec("DROP TRIGGER failing_chunk");
  const restarted = kit.launch(settings);
  await restarted.port();
  assert.deepEqual(storedState(kit.directory), saved);
  assert.deepEqual(await history(restarted, token), first);
  const again = kit.copy(await restarted.port(), { kind: "state", state: large });
  await kit.until(() => again.text() === "word" + privateContent && storedState(kit.directory).length > HISTORY_CHUNK_BYTES || undefined);
  const latest = await until(async () => (await history(restarted, token)).find(entry => !first.some(old => old.id === entry.id)));
  assert.deepEqual(await snapshot(restarted, `${HISTORY}/${latest.id}`, token), storedState(kit.directory));
  const reconnect = (await activity(restarted, token)).find(entry => entry.kind === "reconnect");
  assert.ok(reconnect);
  assert.equal(db.prepare("SELECT count(*) AS count FROM history_block_chunks WHERE first_seq = ?").get(reconnect.firstSeq)?.count, 2);
  assert.equal(Number(db.prepare("SELECT max(length(payload)) AS bytes FROM history_block_chunks").get()?.bytes), HISTORY_CHUNK_BYTES);
});

test("shutdown commits the final live edit together with its labelled archive", async t => {
  const kit = serverHarness(t);
  kit.seed();
  const run = kit.launch();
  const { token } = kit.invitation();
  const port = await run.port();
  const copy = kit.copy(port), observer = kit.copy(port);
  await kit.until(() => copy.text() === "word" && observer.text() === "word" || undefined);
  copy.relay.publishPresence({ name: "Final Editor", color: hashedPersonColor("Final Editor"), view: "split", beat: null, side: null, caret: null });
  await kit.until(() => observer.peers().some(peer => peer.name === "Final Editor") || undefined);
  run.send("hold");
  await kit.until(() => run.messages.includes("armed") || undefined);
  appendText(copy.session, " final", 4);
  await kit.until(() => run.messages.includes("store-started") || undefined);
  run.requestStop();
  await kit.until(() => run.messages.includes("stopping") || undefined);
  run.send("release");
  assert.deepEqual(await run.exit, { code: 0, exitSignal: null });
  copy.close();
  assert.equal(storedText(kit.directory), "word final");
  const seq = historySeq(kit.directory);
  assert.ok(seq > 0);
  const restarted = kit.launch();
  const [latest] = await history(restarted, token);
  assert.deepEqual(latest?.names, ["Final Editor"]);
  assert.deepEqual(await snapshot(restarted, `${HISTORY}/${latest?.id}`, token), storedState(kit.directory));
});

test("published versions from before the upgrade are never thinned or evicted", async t => {
  const kit = serverHarness(t);
  const state = kit.seed();
  kit.provision(NAME);
  const compressed = zstdCompressSync(state);
  const hash = createHash("sha256").update(state).digest();
  const ages = [0, 1, 2, 40, 100, 400];
  const ids = ages.map(() => randomUUID());
  {
    using db = new DatabaseSync(join(kit.directory, DB_NAME));
    const stage = db.prepare(`INSERT INTO versions (id, script, generation, created_at, bytes, content_hash, names, status)
      VALUES (?, ?, 1, ?, ?, ?, '[]', 'published')`);
    const chunk = db.prepare("INSERT INTO version_chunks (version_id, part, payload) VALUES (?, 0, ?)");
    for (const [index, age] of ages.entries()) {
      const id = ids[index] ?? "";
      stage.run(id, NAME, Date.now() - age * 86_400_000 - 1000, compressed.length, hash);
      chunk.run(id, compressed);
    }
  }
  const run = kit.launch();
  const { token } = kit.invitation();
  const copy = kit.copy(await run.port());
  await kit.until(() => copy.text() === "word" || undefined);
  appendText(copy.session, " kept", 4);
  await kit.until(() => storedText(kit.directory) === "word kept" || undefined);
  await delay(300);
  const listed = (await history(run, token)).map(entry => entry.id);
  assert.deepEqual(listed.slice(-ids.length), ids);
  assert.equal((await status(run)).versionBytes, ids.length * compressed.length);
  assert.deepEqual(await snapshot(run, `${HISTORY}/${ids.at(-1)}`, token), state);
});

test("backup during live edits verifies every history table, and restore keeps history with invitations revoked", async t => {
  const kit = serverHarness(t);
  kit.seed();
  const run = kit.launch();
  const { token } = kit.invitation();
  const port = await run.port();
  const copy = kit.copy(port), observer = kit.copy(port);
  await kit.until(() => copy.text() === "word" && observer.text() === "word" || undefined);
  copy.relay.publishPresence({ name: "Editor", color: hashedPersonColor("Editor"), view: "split", beat: null, side: null, caret: null });
  await kit.until(() => observer.peers().some(peer => peer.name === "Editor") || undefined);
  appendText(copy.session, " one", 4);
  await kit.until(() => storedText(kit.directory) === "word one" || undefined);
  const original = await history(run, token);
  assert.deepEqual(original[0]?.names, ["Editor"]);
  const saved = storedState(kit.directory);
  const savedSeq = historySeq(kit.directory);
  const env = { SPLITPAGE_DATA_DIR: kit.directory };
  const archive = await backupRelay(env, async (source, pending) => {
    appendText(copy.session, " two", 8);
    await kit.until(() => storedText(kit.directory) === "word one two" || undefined);
    return backup(source, pending);
  });
  const backupPath = join(kit.directory, "backups", archive);
  using source = new DatabaseSync(join(backupPath, DB_NAME), { readOnly: true });
  assert.equal(source.prepare("SELECT history_seq FROM documents WHERE name = ?").get(NAME)?.history_seq, savedSeq);
  const copyPath = join(kit.directory, "copy.sqlite");
  await backup(source, copyPath);
  using changed = new DatabaseSync(copyPath);
  verifyCopy(source, changed);
  changed.exec("UPDATE history_markers SET editors = '[\"other\"]'");
  assert.throws(() => verifyCopy(source, changed), /history markers differ/);

  const target = join(kit.directory, "restored");
  await restoreRelay(backupPath, target);
  using restoredDb = new DatabaseSync(join(target, DB_NAME), { readOnly: true });
  assert.equal(restoredDb.prepare("SELECT count(*) AS count FROM invitations WHERE revoked = 0").get()?.count, 0);
  const restored = kit.launch({ SPLITPAGE_DATA_DIR: target });
  assert.equal((await restored.owner(HISTORY, {}, token)).status, 403);
  const issued = await restored.owner(`scripts/${NAME}/invitations`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ label: "Restored", role: "guest" })
  });
  assert.equal(issued.status, 201);
  const fresh = (await issued.json() as { token: string }).token;
  assert.deepEqual(await history(restored, fresh), original);
  assert.deepEqual(await snapshot(restored, `${HISTORY}/${original[0]?.id}`, fresh), saved);
});

test("a relay starting on v8 storage upgrades it and still serves the old versions to a 0.5 client", async t => {
  const kit = serverHarness(t);
  writeFileSync(join(kit.directory, DB_NAME), zstdDecompressSync(Buffer.from(fixture.database, "base64")));
  kit.redact(fixture.ownerToken);
  const run = kit.launch();
  const port = await run.port();
  const client = sharedVersionHttp(`http://127.0.0.1:${port}`, fixture.script, fixture.ownerToken);
  const listed = await client.list(t.signal);
  assert.deepEqual(listed.map(entry => entry.names), [["Bea", "Cy"], ["Ada"], []]);
  const legacy = await client.read(listed[1]?.id ?? "", t.signal);
  const head = storedState(kit.directory, fixture.script);
  assert.deepEqual(await client.read(listed[0]?.id ?? "", t.signal), head);
  assert.notDeepEqual(legacy, head);
  const copy = kit.copy(port, { kind: "empty" }, fixture.script, fixture.ownerToken);
  await kit.until(() => copy.text() === "word legacy pending" || undefined);
  appendText(copy.session, " after", 19);
  await kit.until(() => storedText(kit.directory, fixture.script) === "word legacy pending after" || undefined);
  const after = await client.list(t.signal);
  assert.equal(after.length, 4);
  assert.deepEqual(after.slice(1).map(entry => entry.id), listed.map(entry => entry.id));
  assert.deepEqual(await client.read(after[0]?.id ?? "", t.signal), storedState(kit.directory, fixture.script));
  assert.deepEqual(await client.read(listed[0]?.id ?? "", t.signal), head);
  using db = new DatabaseSync(join(kit.directory, DB_NAME), { readOnly: true });
  await until(async () => db.prepare("SELECT 1 FROM versions WHERE script = ?").get(fixture.deletedScript) ? undefined : true);
});
