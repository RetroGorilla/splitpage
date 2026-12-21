import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readdirSync } from "node:fs";
import { Agent, createServer, get, request as httpRequest } from "node:http";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Readable } from "node:stream";
import { createZstdDecompress, zstdCompressSync } from "node:zlib";
import { scriptAccess } from "../../../../collab-server/access.ts";
import { relayAccounts } from "../../../../collab-server/accounts.ts";
import { backupRelay, restoreRelay, verifyCopy } from "../../../../collab-server/backup.ts";
import { RETRY_AFTER_SECONDS } from "../../../../collab-server/limits.ts";
import type { RelayStatusSnapshot } from "../../../../collab-server/status.ts";
import { DB_NAME, openWriter, verifyDatabase } from "../../../../collab-server/storage.ts";
import { versionRequests } from "../../../../collab-server/version-http.ts";
import type { versionStorage } from "../../../../collab-server/version-storage.ts";
import { appendText, NAME, ORIGIN, removeAccountSchema, serverHarness, storedState, storedText } from "./server-harness.ts";
import { hashedPersonColor } from "../../../../src/core/document/person-colors.ts";

type RelayRun = ReturnType<ReturnType<typeof serverHarness>["launch"]>;
type HistoryEntry = ReturnType<ReturnType<typeof versionStorage>["list"]>[number];
const HISTORY = `scripts/${NAME}/versions`;

async function until<T>(read: () => Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + 10_000;
  do {
    const result = await read();
    if (result !== undefined) return result;
    await delay(15);
  } while (Date.now() < deadline);
  assert.fail("Timed out waiting for relay history");
}

async function history(run: RelayRun, token: string, path = HISTORY): Promise<HistoryEntry[]> {
  const response = await run.owner(path, {}, token);
  assert.equal(response.status, 200);
  return await response.json() as HistoryEntry[];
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

for (const disposition of ["abandon", "delete"] as const) {
  test(`${disposition} retires the published creation snapshot and reclaims its chunks`, async t => {
    const kit = serverHarness(t);
    const state = kit.seed();
    const run = kit.launch();
    const creationId = randomUUID();
    const { scriptId } = await run.createScriptWithCredentials(creationId, state);
    const published = kit.seedLegacyVersion(scriptId, state);
    assert.equal((await status(run)).versionBytes, published.bytes);
    using db = new DatabaseSync(join(kit.directory, DB_NAME), { readOnly: true });
    const chunks = db.prepare("SELECT count(*) AS count FROM version_chunks");
    assert.ok(Number(chunks.get()?.count) > 0);
    const route = disposition === "abandon" ? `creations/${creationId}` : `scripts/${scriptId}`;
    assert.equal((await run.owner(route, { method: "DELETE" })).status, 204);
    assert.equal((await status(run)).versionBytes, 0);
    const metadata = db.prepare("SELECT count(*) AS count FROM versions WHERE script = ?");
    await until(async () => metadata.get(scriptId)?.count === 0 || undefined);
    assert.equal(chunks.get()?.count, 0);
  });
}

test("snapshot reads verify output beyond the old 15 MB cap and hold a slot until delivery or disconnect, and shutdown reports temporary refusal", async t => {
  const documentBytes = 20_000_000;
  const version = (state: Buffer) => ({
    compressed: zstdCompressSync(state), hash: createHash("sha256").update(state).digest()
  });
  const small = version(Buffer.of(1, 2));
  const full = version(Buffer.alloc(documentBytes));
  const damaged = { ...version(Buffer.alloc(documentBytes)), hash: createHash("sha256").update("other").digest() };
  let stopping = false;
  let authentications = 0;
  const handle = versionRequests({
    list: () => [],
    read: (_script, id) => id === "full" ? full : id === "damaged" ? damaged : small
  }, {
    authenticate: () => {
      authentications += 1;
      return { id: "fixture", role: "guest", level: "editor", kind: "link" };
    },
    refusal: () => null,
    watchTransfer: () => () => {}
  }, new Set([ORIGIN]), { readLimit: 1, stopping: () => stopping });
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
  assert.equal((await fetch(url + "/damaged")).status, 500);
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

test("disabling the account after the first version chunk aborts the download and frees its slot", { timeout: 20_000 }, async t => {
  const kit = serverHarness(t);
  using db = openWriter(kit.directory);
  const access = scriptAccess(db);
  const accounts = relayAccounts(db, access);
  access.register(NAME, "active");
  const proof = access.issue(NAME, "Editor", "guest").token;
  const { accountId } = accounts.create("Reader");
  const code = accounts.mintEnrolment(accountId, null);
  assert.ok(code && code !== "limit");
  const device = accounts.enrol(code.code, "Desk");
  assert.ok(device);
  const issued = accounts.exchange(device.token, NAME, proof);
  assert.ok(issued && issued !== "not-member");
  const bytes = Buffer.alloc(4 * 1024 * 1024);
  const version = { compressed: zstdCompressSync(bytes), hash: createHash("sha256").update(bytes).digest() };
  const handle = versionRequests({ list: () => [], read: () => version }, access, new Set([ORIGIN]), {
    readLimit: 1, stopping: () => false
  });
  let written = 0;
  const server = createServer((request, response) => {
    if (request.headers.authorization === `Bearer ${issued.token}`) {
      const write = response.write.bind(response);
      t.mock.method(response, "write", (chunk: Buffer) => {
        const first = written === 0;
        written += chunk.byteLength;
        const accepted = write(chunk);
        if (first) accounts.setEnabled(accountId, false);
        return accepted;
      });
    }
    void handle(request, response);
  });
  server.listen(0, "127.0.0.1");
  t.after(() => {
    server.closeAllConnections();
    return new Promise<void>(resolve => server.close(() => resolve()));
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/api/${HISTORY}/version`;
  await assert.rejects(async () => {
    const response = await fetch(url, { headers: { Authorization: `Bearer ${issued.token}` }, signal: t.signal });
    await response.arrayBuffer();
  });
  assert.ok(written > 0 && written < bytes.byteLength);
  const other = await fetch(url, { headers: { Authorization: `Bearer ${proof}` }, signal: t.signal });
  assert.equal(other.status, 200);
  assert.equal((await other.arrayBuffer()).byteLength, bytes.byteLength);
});

test("revoking a reader after a version's last byte leaves the reused keep-alive connection working", async t => {
  const bytes = Buffer.alloc(64 * 1024, 7);
  const version = { compressed: zstdCompressSync(bytes), hash: createHash("sha256").update(bytes).digest() };
  const watched = new Set<() => void>();
  const handle = versionRequests({ list: () => [], read: () => version }, {
    authenticate: () => ({ id: "fixture", role: "guest", level: "editor", kind: "invitation" }),
    refusal: () => null,
    watchTransfer: (_id, _action, abort) => {
      watched.add(abort);
      return () => { watched.delete(abort); };
    }
  }, new Set([ORIGIN]), { readLimit: 1, stopping: () => false });
  let release!: () => void;
  const released = new Promise<void>(resolve => { release = resolve; });
  let secondArrived!: () => void;
  const arrived = new Promise<void>(resolve => { secondArrived = resolve; });
  const server = createServer((request, response) => {
    if (request.url?.endsWith("/version")) {
      const end = response.end.bind(response);
      t.mock.method(response, "end", (...args: Parameters<typeof response.end>) => {
        void released.then(() => end(...args));
        return response;
      });
    } else secondArrived();
    void handle(request, response);
  });
  server.listen(0, "127.0.0.1");
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  t.after(() => {
    release();
    agent.destroy();
    server.closeAllConnections();
    return new Promise<void>(resolve => server.close(() => resolve()));
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/api/${HISTORY}`;
  const read = (path: string) => new Promise<{ status: number | undefined; body: Buffer; reused: boolean }>((resolve, reject) => {
    const pending = get(path, { agent }, async response => {
      const chunks: Buffer[] = [];
      try {
        for await (const chunk of response) chunks.push(chunk as Buffer);
        resolve({ status: response.statusCode, body: Buffer.concat(chunks), reused: pending.reusedSocket });
      } catch (error) {
        reject(error);
      }
    }).once("error", reject);
  });
  const first = await read(url + "/version");
  assert.equal(first.status, 200);
  assert.deepEqual(first.body, bytes);
  const next = read(url);
  await arrived;
  for (const abort of [...watched]) abort();
  release();
  const second = await next;
  assert.equal(second.reused, true);
  assert.equal(second.status, 200);
  assert.deepEqual(JSON.parse(second.body.toString()), []);
});

test("a reader that disconnects during legacy verification stops the expansion and frees its read slot", { timeout: 60_000 }, async t => {
  const frame = zstdCompressSync(Buffer.alloc(64 * 1024 * 1024));
  const huge = { compressed: Buffer.concat(Array<Buffer>(32).fill(frame)), hash: createHash("sha256").update("unverified").digest() };
  const small = { compressed: zstdCompressSync(Buffer.of(1, 2)), hash: createHash("sha256").update(Buffer.of(1, 2)).digest() };
  const uncancelled = performance.now();
  let expanded = 0;
  for await (const chunk of Readable.from([huge.compressed], { objectMode: false }).pipe(createZstdDecompress())) {
    expanded += (chunk as Buffer).length;
  }
  const fullExpansionMs = performance.now() - uncancelled;
  assert.equal(expanded, 32 * 64 * 1024 * 1024);
  const handle = versionRequests({ list: () => [], read: (_script, id) => id === "huge" ? huge : small },
    { authenticate: () => ({ id: "fixture", role: "guest", level: "editor", kind: "invitation" }), refusal: () => null, watchTransfer: () => () => {} },
    new Set([ORIGIN]), { readLimit: 1, stopping: () => false });
  let hugeSettled: number | undefined;
  const server = createServer((req, res) => {
    const reading = handle(req, res);
    if (req.url?.endsWith("/huge")) void reading.then(() => { hugeSettled = performance.now(); });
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
  const reader = get(url + "/huge");
  reader.once("error", () => {});
  await delay(150);
  assert.equal((await fetch(url + "/small")).status, 503);
  const abandoned = performance.now();
  reader.destroy();
  const recovered = await until(async () => {
    const response = await fetch(url + "/small");
    if (response.status === 200) return response;
  });
  assert.deepEqual(new Uint8Array(await recovered.arrayBuffer()), Uint8Array.of(1, 2));
  const freedMs = performance.now() - abandoned;
  assert.ok(hugeSettled !== undefined && hugeSettled - abandoned < fullExpansionMs / 2,
    `the abandoned read settled ${Math.round((hugeSettled ?? Infinity) - abandoned)} ms after the disconnect`);
  assert.ok(freedMs < fullExpansionMs / 2, `the slot freed ${Math.round(freedMs)} ms after the disconnect, full expansion ${Math.round(fullExpansionMs)} ms`);
});

test("store editors are sorted and unique, count only editors, and survive a quick disconnect", async t => {
  const kit = serverHarness(t);
  kit.seed();
  const run = kit.launch({ SPLITPAGE_STORE_DEBOUNCE_MS: "500", SPLITPAGE_STORE_MAX_DEBOUNCE_MS: "1000" });
  const port = await run.port();
  const unnamed = kit.copy(port), zed = kit.copy(port), ada = kit.copy(port), lurker = kit.copy(port);
  await kit.until(() => [unnamed, zed, ada, lurker].every(copy => copy.text() === "word") || undefined);
  using db = new DatabaseSync(join(kit.directory, DB_NAME), { readOnly: true });
  const editors = () => db.prepare("SELECT editors FROM history_snapshots ORDER BY sequence").all().map(row => JSON.parse(String(row.editors)));
  appendText(unnamed.session, " start", 4);
  await kit.until(() => run.messages.filter(message => message === `stored:${NAME}`).length === 1 || undefined);
  assert.deepEqual(editors(), [[], []]);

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
  await kit.until(() => run.messages.filter(message => message === `stored:${NAME}`).length === 2 || undefined);
  assert.deepEqual(editors(), [[], [], ["Ada", "Zed"]]);
  await kit.until(() => unnamed.text() === "word start one two three" || undefined);
  appendText(unnamed.session, " again", 24);
  await kit.until(() => run.messages.filter(message => message === `stored:${NAME}`).length === 3 || undefined);
  assert.deepEqual(editors(), [[], [], ["Ada", "Zed"], []]);
});

test("version reads use invitation roles, clear untouched, and scope CORS to version routes", async t => {
  const kit = serverHarness(t);
  const state = kit.seed();
  const run = kit.launch();
  const create = async () => {
    const made = await run.createScriptWithCredentials(randomUUID(), state);
    assert.ok(made.owner && made.guest);
    const path = `scripts/${made.scriptId}/versions`;
    const { id } = kit.seedLegacyVersion(made.scriptId, state);
    return { id, path, scriptId: made.scriptId, owner: made.owner, guest: made.guest };
  };
  const script = await create();
  using db = new DatabaseSync(join(kit.directory, DB_NAME), { readOnly: true });
  const untouched = db.prepare("SELECT untouched FROM scripts WHERE name = ?");
  const { id } = script;
  assert.equal(untouched.get(script.scriptId)?.untouched, 1);
  const second = await create();
  const { id: secondId } = second;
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
  const storedBytes = db.prepare("SELECT sum(length(payload)) AS bytes FROM version_chunks WHERE version_id = ?").get(id)?.bytes;
  assert.deepEqual(ownerList.map(({ id, bytes, names }) => ({ id, bytes, names })), [
    { id, bytes: storedBytes, names: [] }
  ]);
  assert.deepEqual(await snapshot(run, readPath, script.guest.token), state);

  for (const path of [script.path, readPath]) {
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
  assert.equal((await run.owner(`scripts/${script.scriptId}/invitations`, { headers: { Origin: ORIGIN } }))
    .headers.get("Access-Control-Allow-Origin"), null);
  run.send(`revoke:${script.guest.id}`);
  await kit.until(() => run.messages.includes("revoked") || undefined);
  for (const path of [script.path, readPath]) assert.equal((await run.owner(path, {}, script.guest.token)).status, 403);
  assert.equal((await run.owner(`scripts/${script.scriptId}`, { method: "DELETE" })).status, 204);
  for (const path of [script.path, readPath]) assert.equal((await run.owner(path, {}, script.owner.token)).status, 403);
});

test("shutdown commits the final live edit with its history and editors", async t => {
  const kit = serverHarness(t);
  kit.seed();
  const run = kit.launch();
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
  using db = new DatabaseSync(join(kit.directory, DB_NAME), { readOnly: true });
  const cuts = db.prepare("SELECT editors FROM history_snapshots ORDER BY sequence");
  const expected = ['[]', '["Final Editor"]'];
  assert.deepEqual(cuts.all().map(row => row.editors), expected);
  assert.equal(storedText(kit.directory), "word final");
  const restarted = kit.launch();
  const reopened = kit.copy(await restarted.port());
  await kit.until(() => reopened.text() === "word final" || undefined);
  assert.deepEqual(cuts.all().map(row => row.editors), expected);
});

test("legacy rows of all ages stay published and new stores ignore the former history budget", async t => {
  const kit = serverHarness(t);
  const state = kit.seed();
  const { token } = kit.provision(NAME);
  const points = [1, 2, 3, Date.now() - 7 * 86_400_000, Date.now() - 6 * 3_600_000, Date.now()];
  const legacy = points.map(time => kit.seedLegacyVersion(NAME, state, time)).reverse();
  const run = kit.launch({ SPLITPAGE_VERSION_THIN_INTERVAL_MS: "1", SPLITPAGE_VERSION_BUDGET_BYTES: "1" });
  const copy = kit.copy(await run.port());
  const observer = kit.copy(await run.port());
  await kit.until(() => copy.text() === "word" || undefined);
  for (let index = 0; index < 3; index++) {
    appendText(copy.session, "!", 4 + index);
    await kit.until(() => run.messages.filter(message => message === `stored:${NAME}`).length === index + 1 || undefined);
  }
  await kit.until(() => observer.text() === "word!!!" || undefined);
  assert.deepEqual(await history(run, token), legacy);
  for (const { id } of legacy) assert.deepEqual(await snapshot(run, `${HISTORY}/${id}`, token), state);
  using db = new DatabaseSync(join(kit.directory, DB_NAME), { readOnly: true });
  assert.deepEqual(db.prepare("SELECT sequence FROM history_snapshots ORDER BY sequence").all().map(row => row.sequence), [1, 2, 3, 4]);
});

test("online backup verifies both frozen version tables and restore keeps their rows with invitations revoked", async t => {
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
  await kit.until(() => run.messages.includes(`stored:${NAME}`) || undefined);
  const saved = storedState(kit.directory);
  const original = kit.seedLegacyVersion(NAME, saved, Date.now(), ["Editor"]);
  const env = { SPLITPAGE_DATA_DIR: kit.directory };
  const archive = await backupRelay(env, async (source, pending) => {
    appendText(copy.session, " two", 8);
    await kit.until(() => run.messages.filter(message => message === `stored:${NAME}`).length >= 2 || undefined);
    assert.deepEqual(await history(run, token), [original]);
    assert.equal(storedText(kit.directory), "word one two");
    return backup(source, pending);
  });
  assert.deepEqual(await history(run, token), [original]);
  const backupPath = join(kit.directory, "backups", archive);
  using source = new DatabaseSync(join(backupPath, DB_NAME), { readOnly: true });
  const copyPath = join(kit.directory, "copy.sqlite");
  await backup(source, copyPath);
  using changed = new DatabaseSync(copyPath);
  verifyCopy(source, changed);
  changed.exec("UPDATE versions SET names = '[\"other\"]'");
  assert.throws(() => verifyCopy(source, changed), /versions differ/);
  changed.prepare("UPDATE versions SET names = ?").run(JSON.stringify(original.names));
  changed.exec("DELETE FROM version_chunks");
  assert.throws(() => verifyCopy(source, changed), /missing version chunks/);
  assert.throws(() => verifyCopy(changed, changed), /incomplete published version/);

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
  assert.deepEqual(await history(restored, fresh), [original]);
  assert.deepEqual(await snapshot(restored, `${HISTORY}/${original.id}`, fresh), saved);
  assert.equal((await status(restored)).versionBytes, original.bytes);
});

function namingRequests(run: RelayRun, scriptId: string) {
  const cuts = `scripts/${scriptId}/history/v1`;
  const permissions = `scripts/${scriptId}/permissions`;
  const json = (method: string, body: string) => ({ method, headers: { "Content-Type": "application/json" }, body });
  return {
    name: (token: string, value: string | null) => run.owner(cuts + "/2/name", json("PUT", JSON.stringify(value)), token),
    restore: (token: string) => run.owner(cuts + "/2/restore", { method: "POST", body: new Uint8Array(8) }, token),
    async list(token: string) {
      const response = await run.owner(cuts, {}, token);
      assert.equal(response.status, 200);
      const { canName, canRestore, cuts: listed } = await response.json() as {
        canName: boolean; canRestore: boolean; cuts: { sequence?: number; name: string | null }[];
      };
      return { canName, canRestore, name: listed.find(cut => cut.sequence === 2)?.name };
    },
    read: (token?: string | null) => run.owner(permissions, {}, token),
    allow: (value: { editorsCanName: boolean } | string, token?: string) =>
      run.owner(permissions, json("PUT", typeof value === "string" ? value : JSON.stringify(value)), token)
  };
}

async function sharedCut(kit: ReturnType<typeof serverHarness>, run: RelayRun, scriptId: string, token: string) {
  const copy = kit.copy(await run.port(), { kind: "empty" }, scriptId, token);
  await kit.until(() => copy.text() === "word" || undefined);
  appendText(copy.session, " edited", 4);
  await kit.until(() => run.messages.includes(`stored:${scriptId}`) || undefined);
}

test("editors name versions only while the owner allows it, and restore stays with the owner", async t => {
  const kit = serverHarness(t);
  const run = kit.launch();
  const { scriptId, owner, guest } = await run.createScriptWithCredentials(randomUUID(), kit.seed());
  assert.ok(owner && guest);
  await sharedCut(kit, run, scriptId, owner.token);
  const naming = namingRequests(run, scriptId);

  assert.deepEqual(await (await naming.read(owner.token)).json(), { editorsCanName: false, editorsCanRestore: false });
  assert.deepEqual(await naming.list(owner.token), { canName: true, canRestore: true, name: null });
  assert.deepEqual(await naming.list(guest.token), { canName: false, canRestore: false, name: null });
  assert.equal((await naming.name(guest.token, "Guest draft")).status, 403);
  assert.equal((await naming.name(owner.token, "Owner draft")).status, 204);

  assert.equal((await naming.read(guest.token)).status, 403);
  assert.equal((await naming.allow({ editorsCanName: true }, guest.token)).status, 403);
  assert.equal((await naming.read(null)).status, 401);
  for (const invalid of ["true", "null", "[]", "{}", '{"editorsCanName":"yes"}', '{"editorsCanName":true,"other":1}', "{"]) {
    assert.equal((await naming.allow(invalid, owner.token)).status, 400, invalid);
  }
  assert.deepEqual(await (await naming.read(owner.token)).json(), { editorsCanName: false, editorsCanRestore: false });

  assert.equal((await naming.allow({ editorsCanName: true }, owner.token)).status, 204);
  assert.deepEqual(await (await naming.read(owner.token)).json(), { editorsCanName: true, editorsCanRestore: false });
  assert.deepEqual(await naming.list(guest.token), { canName: true, canRestore: false, name: "Owner draft" });
  assert.equal((await naming.name(guest.token, "Guest draft")).status, 204);
  assert.equal((await naming.list(owner.token)).name, "Guest draft");
  assert.equal((await naming.name(guest.token, "Guest final")).status, 204);
  assert.equal((await naming.name(guest.token, null)).status, 204);
  assert.equal((await naming.list(owner.token)).name, null);
  assert.equal((await naming.restore(guest.token)).status, 403);

  assert.equal((await naming.allow({ editorsCanName: false }, owner.token)).status, 204);
  assert.deepEqual(await naming.list(guest.token), { canName: false, canRestore: false, name: null });
  assert.equal((await naming.name(guest.token, "Guest again")).status, 403);
  assert.equal((await naming.list(owner.token)).name, null);
  assert.equal((await naming.name(owner.token, "Owner final")).status, 204);

  assert.equal((await naming.allow({ editorsCanName: true })).status, 204);
  assert.equal((await naming.list(guest.token)).canName, true);
  assert.equal((await run.owner(`scripts/${scriptId}`, { method: "DELETE" }, owner.token)).status, 204);
  assert.equal((await naming.allow({ editorsCanName: false }, owner.token)).status, 409);
  assert.equal((await naming.allow({ editorsCanName: false })).status, 409);
});

async function slowName(run: RelayRun, scriptId: string, token: string, value: string, meanwhile: () => Promise<void>) {
  const body = Buffer.from(JSON.stringify(value));
  const pending = httpRequest({
    host: "127.0.0.1", port: await run.port(), method: "PUT", path: `/api/scripts/${scriptId}/history/v1/2/name`,
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", "Content-Length": String(body.length) }
  });
  let answered = false;
  const response = new Promise<IncomingMessage>((resolve, reject) => {
    pending.once("response", reply => { answered = true; resolve(reply); }).once("error", reject);
  });
  pending.write(body.subarray(0, 2));
  await delay(150);
  const answeredEarly = answered;
  await meanwhile();
  pending.end(body.subarray(2));
  const reply = await response;
  reply.resume();
  return { answeredEarly, status: reply.statusCode };
}

test("the naming switch refuses other scripts' and revoked owners, rechecks a pending name and grants CORS only to allowlisted browser owners", async t => {
  const kit = serverHarness(t);
  const run = kit.launch();
  const seed = kit.seed();
  const { scriptId, owner, guest } = await run.createScriptWithCredentials(randomUUID(), seed);
  const other = await run.createScriptWithCredentials(randomUUID(), seed);
  assert.ok(owner && guest && other.owner);
  await sharedCut(kit, run, scriptId, owner.token);
  const naming = namingRequests(run, scriptId);

  assert.equal((await naming.read(other.owner.token)).status, 401);
  assert.equal((await naming.allow({ editorsCanName: true }, other.owner.token)).status, 401);
  const issued = await run.owner(`scripts/${scriptId}/invitations`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ role: "owner", label: "Second owner" })
  });
  assert.equal(issued.status, 201);
  const second = await issued.json() as { id: string; token: string };
  kit.redact(second.token);
  assert.equal((await naming.allow({ editorsCanName: true }, second.token)).status, 204);
  assert.equal((await run.owner(`invitations/${second.id}`, { method: "DELETE" })).status, 204);
  assert.equal((await naming.read(second.token)).status, 403);
  assert.equal((await naming.allow({ editorsCanName: false }, second.token)).status, 403);
  assert.deepEqual(await (await naming.read(owner.token)).json(), { editorsCanName: true, editorsCanRestore: false });

  const allowedThroughout = await slowName(run, scriptId, guest.token, "Kept", async () => {});
  assert.deepEqual(allowedThroughout, { answeredEarly: false, status: 204 });
  assert.equal((await naming.list(owner.token)).name, "Kept");
  const switchedOff = await slowName(run, scriptId, guest.token, "Refused", async () => {
    assert.equal((await naming.allow({ editorsCanName: false }, owner.token)).status, 204);
  });
  assert.deepEqual(switchedOff, { answeredEarly: false, status: 403 });
  assert.equal((await naming.list(owner.token)).name, "Kept");

  const preflight = (origin: string, method: string) => run.owner(`scripts/${scriptId}/permissions`, {
    method: "OPTIONS",
    headers: { Origin: origin, "Access-Control-Request-Method": method, "Access-Control-Request-Headers": "authorization, content-type" }
  }, null);
  const allowed = await preflight(ORIGIN, "PUT");
  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get("Access-Control-Allow-Origin"), ORIGIN);
  assert.equal(allowed.headers.get("Access-Control-Allow-Methods"), "GET, PUT");
  for (const refused of [await preflight("https://elsewhere.example", "PUT"), await preflight(ORIGIN, "PATCH")]) {
    assert.notEqual(refused.status, 204);
    assert.ok(!refused.ok);
    assert.equal(refused.headers.get("Access-Control-Allow-Origin"), null);
    assert.equal(refused.headers.get("Access-Control-Allow-Methods"), null);
  }
  const fromPage = await run.owner(`scripts/${scriptId}/permissions`, { headers: { Origin: ORIGIN } }, owner.token);
  assert.equal(fromPage.status, 200);
  assert.equal(fromPage.headers.get("Access-Control-Allow-Origin"), ORIGIN);
  const fromElsewhere = await run.owner(`scripts/${scriptId}/permissions`, { headers: { Origin: "https://elsewhere.example" } }, owner.token);
  assert.equal(fromElsewhere.headers.get("Access-Control-Allow-Origin"), null);
  const fromOperator = await run.owner(`scripts/${scriptId}/permissions`, { headers: { Origin: ORIGIN } });
  assert.equal(fromOperator.status, 200);
  assert.equal(fromOperator.headers.get("Access-Control-Allow-Origin"), null);
});

test("a v9 relay upgrades to v18 with naming off, and backup and isolated restore keep the switch", async t => {
  const kit = serverHarness(t);
  const first = kit.launch();
  const { scriptId, owner } = await first.createScriptWithCredentials(randomUUID(), kit.seed());
  assert.ok(owner);
  await sharedCut(kit, first, scriptId, owner.token);
  await first.stop("clean");
  const path = join(kit.directory, DB_NAME);
  {
    using v9 = new DatabaseSync(path);
    removeAccountSchema(v9);
    v9.exec("ALTER TABLE scripts DROP COLUMN deleted_at; DROP TABLE update_journal; DROP TABLE update_quarantine; ALTER TABLE invitations DROP COLUMN access_level; ALTER TABLE scripts DROP COLUMN editors_can_name; PRAGMA user_version = 9");
    assert.equal(verifyDatabase(v9), 9);
  }
  const upgraded = kit.launch({}, new URL("./server-process.ts", import.meta.url));
  await upgraded.port();
  const [automatic] = readdirSync(join(kit.directory, "backups"));
  assert.ok(automatic);
  {
    using archived = new DatabaseSync(join(kit.directory, "backups", automatic, DB_NAME), { readOnly: true });
    assert.equal(verifyDatabase(archived), 9);
  }
  using live = new DatabaseSync(path, { readOnly: true });
  assert.equal(verifyDatabase(live), 18);
  const policy = "SELECT name, editors_can_name FROM scripts ORDER BY name";
  assert.ok(live.prepare(policy).all().every(row => row.editors_can_name === 0));
  const naming = namingRequests(upgraded, scriptId);
  assert.equal((await naming.allow({ editorsCanName: true }, owner.token)).status, 204);
  assert.equal(live.prepare("SELECT editors_can_name FROM scripts WHERE name = ?").get(scriptId)?.editors_can_name, 1);

  const archive = join(kit.directory, "backups", await backupRelay({ SPLITPAGE_DATA_DIR: kit.directory }));
  const target = join(kit.directory, "restored");
  await restoreRelay(archive, target);
  {
    using restoredDb = new DatabaseSync(join(target, DB_NAME));
    assert.equal(verifyDatabase(restoredDb), 18);
    assert.deepEqual(restoredDb.prepare(policy).all(), live.prepare(policy).all());
    using source = new DatabaseSync(join(archive, DB_NAME), { readOnly: true });
    restoredDb.prepare("UPDATE scripts SET editors_can_name = 0 WHERE name = ?").run(scriptId);
    assert.throws(() => verifyCopy(source, restoredDb), /scripts differ/);
    restoredDb.prepare("UPDATE scripts SET editors_can_name = 1 WHERE name = ?").run(scriptId);
  }
  const restored = kit.launch({ SPLITPAGE_DATA_DIR: target });
  assert.equal((await namingRequests(restored, scriptId).read(owner.token)).status, 403);
  const reset = await restored.owner(`scripts/${scriptId}/reset`, { method: "POST" });
  assert.equal(reset.status, 200);
  const { token } = await reset.json() as { token: string };
  kit.redact(token);
  assert.deepEqual(await namingRequests(restored, scriptId).list(token), { canName: true, canRestore: false, name: null });

  using relabelled = new DatabaseSync(join(archive, DB_NAME));
  relabelled.exec("PRAGMA user_version = 9");
  assert.throws(() => verifyDatabase(relabelled), /unrecognized identity or schema/);
});
