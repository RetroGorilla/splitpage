import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import fsp, { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { Agent, request, ServerResponse } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { backupRelay, restoreRelay } from "../collab-server/backup.ts";
import { fileURLToPath } from "node:url";
import { startRelay } from "../collab-server/relay.ts";
import { DB_NAME, openWriter } from "../collab-server/storage.ts";
import { scriptAccess } from "../collab-server/access.ts";

const limit = 16 * 1024 * 1024;
const png = Buffer.alloc(24);
Buffer.from("89504e470d0a1a0a0000000d494844520000000100000001", "hex").copy(png);
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

async function fixture(extraEnv: Record<string, string> = {}) {
  const directory = await mkdtemp(join(tmpdir(), "relay-pictures-"));
  try {
    const relay = await startRelay({
      SPLITPAGE_DATA_DIR: directory,
      SPLITPAGE_ALLOWED_ORIGINS: "http://localhost",
      SPLITPAGE_PORT: "0",
      ...extraEnv
    }, "127.0.0.1");
    relay.registerScript("first", "active");
    relay.registerScript("second", "active");
    const first = relay.issueInvitation("first", "first", "guest");
    const second = relay.issueInvitation("second", "second", "guest");
    const base = "http://" + relay.URL;
    const pictures = join(directory, "pictures");
    const url = (script = "first", sha = hash(png)) => base + "/api/scripts/" + script + "/pictures/" + sha;
    const put = (bytes: Buffer, sha = hash(bytes), token = first.token, type = "image/png", script = "first") =>
      fetch(url(script, sha), { method: "PUT", headers: { authorization: "Bearer " + token, "content-type": type }, body: new Uint8Array(bytes) });
    const get = (script: string, token: string) => fetch(url(script), { headers: { authorization: "Bearer " + token } });
    return {
      first, second, put, get, url, pictures, relay, directory,
      async [Symbol.asyncDispose]() {
        await relay.destroy();
        await rm(directory, { recursive: true });
      }
    };
  } catch (error) {
    await rm(directory, { recursive: true });
    throw error;
  }
}

test("picture upload validates size, hash, type and dimensions before recording", async () => {
  await using f = await fixture();
  const oversized = request(f.url(), {
    method: "PUT",
    headers: { authorization: "Bearer " + f.first.token, "content-length": limit + 1 }
  });
  const rejected = once(oversized, "response");
  oversized.flushHeaders();
  const [refusal] = await rejected;
  assert.equal(refusal.statusCode, 413);
  refusal.resume();
  oversized.destroy();
  const stream = request(f.url(), {
    method: "PUT",
    headers: { authorization: "Bearer " + f.first.token, "content-type": "image/png" }
  });
  const received = once(stream, "response");
  stream.write(Buffer.alloc(limit));
  await waitForStagedBytes(f.pictures, 0, limit);
  stream.end(Buffer.alloc(1));
  const [response] = await received;
  assert.equal(response.statusCode, 413);
  response.resume();
  assert.equal((await f.put(png, "a".repeat(64))).status, 422);
  assert.equal((await f.put(png, hash(png), f.first.token, "image/gif")).status, 415);
  assert.equal((await f.put(Buffer.from("not a picture"))).status, 415);
  const invalid = Buffer.from(png);
  invalid.writeUInt32BE(0, 16);
  assert.equal((await f.put(invalid)).status, 415);
  assert.deepEqual(await readdir(f.pictures), []);
});

test("completed pictures are scoped to a script and an active invitation", async () => {
  await using f = await fixture();
  const allowed = "http://localhost";
  const preflight = (origin: string, method: string) => fetch(f.url(), {
    method: "OPTIONS", headers: { origin, "access-control-request-method": method }
  });
  const ready = await preflight(allowed, "PUT");
  assert.equal(ready.status, 204);
  assert.equal(ready.headers.get("access-control-allow-origin"), allowed);
  assert.equal(ready.headers.get("access-control-allow-headers"), "Authorization, Content-Type");
  assert.equal((await preflight(allowed, "DELETE")).status, 403);
  assert.equal((await preflight(new URL(f.url()).origin, "GET")).status, 403);
  const refused = await fetch(f.url(), { headers: { origin: allowed } });
  assert.equal(refused.status, 403);
  assert.equal(refused.headers.get("access-control-allow-origin"), allowed);

  assert.equal((await f.put(png)).status, 201);
  assert.equal((await f.put(png)).status, 204);
  const downloaded = await f.get("first", f.first.token);
  assert.equal(downloaded.status, 200);
  assert.equal(downloaded.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), png);
  assert.equal((await f.get("first", f.second.token)).status, 403);
  assert.equal((await f.get("second", f.second.token)).status, 404);
  f.relay.revokeInvitation(f.first.id);
  assert.equal((await f.get("first", f.first.token)).status, 403);
  assert.equal((await f.put(png)).status, 403);
});

test("picture verification requires active upload access and freshly checks this script's file", async () => {
  await using f = await fixture();
  const origin = "http://localhost";
  const proof = "X-Splitpage-Verified-Sha256";
  const head = (token = f.first.token, script = "first", from = origin) => fetch(f.url(script), {
    method: "HEAD", headers: { origin: from, authorization: "Bearer " + token }
  });
  const options = await fetch(f.url(), { method: "OPTIONS", headers: { origin, "access-control-request-method": "HEAD" } });
  assert.equal(options.status, 204);
  assert.ok(options.headers.get("access-control-allow-methods")?.includes("HEAD"));
  assert.equal((await f.put(png)).status, 201);
  const verified = await head();
  assert.equal(verified.status, 200);
  assert.equal(verified.headers.get("access-control-allow-origin"), origin);
  assert.equal(verified.headers.get("access-control-expose-headers"), proof);
  assert.equal(verified.headers.get(proof), hash(png));
  assert.equal(verified.headers.get("cache-control"), "no-store");
  assert.equal(verified.body, null);
  assert.equal((await head(f.second.token, "second")).status, 404);
  assert.equal((await head(f.second.token)).status, 403);
  assert.equal((await head(f.first.token, "first", "http://other.test")).status, 403);
  const viewer = f.relay.issueInvitation("first", "viewer", "viewer");
  assert.equal((await head(viewer.token)).status, 403);
  const file = join(f.pictures, hash(png));
  for (const bad of [png.subarray(1), Buffer.concat([png, Buffer.alloc(1)]), Buffer.alloc(png.length)]) {
    await writeFile(file, bad);
    const reply = await head();
    assert.equal(reply.status, 409);
    assert.equal(reply.headers.has(proof), false);
  }
  await rm(file);
  assert.equal((await head()).status, 404);
  assert.equal((await f.put(png)).status, 204);
  assert.equal((await head()).headers.get(proof), hash(png));
  f.relay.revokeInvitation(f.first.id);
  assert.equal((await head()).status, 403);
});

test("revoking a reader after its picture's last byte leaves the reused keep-alive connection working", async t => {
  await using f = await fixture();
  assert.equal((await f.put(png)).status, 201);
  assert.equal((await f.put(png, hash(png), f.second.token, "image/png", "second")).status, 201);
  const end = ServerResponse.prototype.end;
  let release!: () => void;
  const released = new Promise<void>(resolve => { release = resolve; });
  let secondArrived!: () => void;
  const arrived = new Promise<void>(resolve => { secondArrived = resolve; });
  let held = false;
  t.mock.method(ServerResponse.prototype, "end", function (this: ServerResponse, ...args: unknown[]) {
    if (this.req.url === new URL(f.url("second")).pathname) secondArrived();
    if (held || this.statusCode !== 200 || this.req.url !== new URL(f.url()).pathname) {
      return Reflect.apply(end, this, args) as ServerResponse;
    }
    held = true;
    void released.then(() => Reflect.apply(end, this, args) as ServerResponse);
    return this;
  });
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  type Read = { status: number | undefined; body: Buffer; reused: boolean };
  try {
    const read = (script: string, token: string) => new Promise<Read>((resolve, reject) => {
      const pending = request(f.url(script), { agent, headers: { authorization: "Bearer " + token } }, async response => {
        const chunks: Buffer[] = [];
        try {
          for await (const chunk of response) chunks.push(chunk as Buffer);
          resolve({ status: response.statusCode, body: Buffer.concat(chunks), reused: pending.reusedSocket });
        } catch (error) {
          reject(error);
        }
      });
      pending.once("error", reject).end();
    });
    const first = await read("first", f.first.token);
    assert.equal(first.status, 200);
    assert.deepEqual(first.body, png);
    const next = read("second", f.second.token);
    await arrived;
    assert.equal(f.relay.revokeInvitation(f.first.id), true);
    release();
    const second = await next;
    assert.equal(second.reused, true);
    assert.equal(second.status, 200);
    assert.deepEqual(second.body, png);
  } finally {
    release();
    agent.destroy();
  }
});

test("revoking a reader during a picture download still cuts the download short", async t => {
  await using f = await fixture();
  const large = Buffer.concat([png, Buffer.alloc(1024 * 1024)]);
  assert.equal((await f.put(large)).status, 201);
  const path = new URL(f.url("first", hash(large))).pathname;
  const write = ServerResponse.prototype.write;
  let writes = 0;
  t.mock.method(ServerResponse.prototype, "write", function (this: ServerResponse, ...args: unknown[]) {
    const accepted = Reflect.apply(write, this, args) as boolean;
    if (this.req.url === path && writes++ === 0) assert.equal(f.relay.revokeInvitation(f.first.id), true);
    return accepted;
  });
  await assert.rejects(async () => {
    const response = await fetch(f.url("first", hash(large)), { headers: { authorization: "Bearer " + f.first.token } });
    assert.equal(response.status, 200);
    await response.arrayBuffer();
  });
  assert.equal(writes, 1);
});

async function waitForStagedBytes(directory: string, slot: number, bytes: number) {
  const path = join(directory, "upload-" + slot);
  for (let i = 0; i < 100 && !await stat(path).then(s => s.size === bytes, () => false); i++) await delay(10);
  assert.equal((await stat(path)).size, bytes);
}

test("interrupted uploads release temporary storage and can be retried", async () => {
  await using f = await fixture();
  const partial = partialUpload(f.url(), f.first.token);
  partial.on("error", () => {});
  try {
    await waitForStagedBytes(f.pictures, 0, 12);
  } finally {
    partial.destroy();
  }
  for (let i = 0; i < 100 && (await readdir(f.pictures)).length; i++) await delay(10);
  assert.deepEqual(await readdir(f.pictures), []);
  assert.equal((await f.get("first", f.first.token)).status, 404);
  assert.equal((await f.put(png)).status, 201);
});

test("picture storage enforces the per-script quota", async () => {
  await using f = await fixture();
  const picture = Buffer.alloc(limit);
  png.copy(picture);
  for (let i = 0; i < 12; i++) {
    picture[24] = i;
    assert.equal((await f.put(picture)).status, 201);
  }
  const left = Buffer.from(picture.subarray(0, limit / 2));
  left[24] = 12;
  const right = Buffer.from(left);
  right[24] = 13;
  const statuses = (await Promise.all([f.put(left), f.put(right)])).map(response => response.status);
  assert.deepEqual(statuses.toSorted(), [201, 413]);
  assert.equal((await f.put(statuses[0] === 201 ? right : left)).status, 413);
  assert.equal((await f.put(left, hash(left), f.second.token, "image/png", "second")).status, 201);
});

test("a verified retry repairs the script's stored length and image type", async () => {
  await using f = await fixture();
  assert.equal((await f.put(png)).status, 201);
  const head = () => fetch(f.url(), { method: "HEAD", headers: { authorization: "Bearer " + f.first.token } });
  for (const [size, type] of [[png.length + 1, "image/png"], [png.length, "image/gif"], [png.length - 1, "image/jpeg"]] as const) {
    {
      using db = openWriter(f.directory);
      db.prepare("UPDATE script_pictures SET bytes = ?, mime = ? WHERE script = ? AND sha = ?").run(size, type, "first", hash(png));
    }
    assert.equal((await head()).status, 409);
    assert.equal((await f.put(png, hash(png), f.first.token, "image/gif")).status, 415);
    assert.equal((await head()).status, 409);
    assert.equal((await f.put(png)).status, 204);
    assert.equal((await head()).status, 200);
    const read = await f.get("first", f.first.token);
    assert.equal(read.headers.get("content-type"), "image/png");
    assert.equal(read.headers.get("content-length"), String(png.length));
    assert.deepEqual(Buffer.from(await read.arrayBuffer()), png);
  }
});

test("a retry or a second script's upload restores a missing picture body", async () => {
  await using f = await fixture();
  const body = join(f.pictures, hash(png));
  assert.equal((await f.put(png)).status, 201);
  await rm(body);
  assert.equal((await f.put(png)).status, 204);
  let downloaded = await f.get("first", f.first.token);
  assert.equal(downloaded.status, 200);
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), png);
  await rm(body);
  assert.equal((await f.put(png, hash(png), f.second.token, "image/png", "second")).status, 201);
  for (const [script, token] of [["first", f.first.token], ["second", f.second.token]] as const) {
    downloaded = await f.get(script, token);
    assert.equal(downloaded.status, 200);
    assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), png);
  }
});

test("a retry or a second script's upload repairs a damaged picture body", async () => {
  await using f = await fixture();
  const sha = hash(png);
  const body = join(f.pictures, sha);
  assert.equal((await f.put(png)).status, 201);

  const damaged = Buffer.from(png);
  damaged.writeUInt8(damaged.readUInt8(damaged.length - 1) ^ 1, damaged.length - 1);
  await writeFile(body, damaged);
  assert.equal((await f.put(png)).status, 204);
  assert.deepEqual(await readFile(body), png);
  let downloaded = await f.get("first", f.first.token);
  assert.equal(downloaded.status, 200);
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), png);

  await writeFile(body, png.subarray(0, 10));
  assert.equal((await f.put(png, sha, f.second.token, "image/png", "second")).status, 201);
  assert.deepEqual(await readFile(body), png);
  for (const [script, token] of [["first", f.first.token], ["second", f.second.token]] as const) {
    downloaded = await f.get(script, token);
    assert.equal(downloaded.status, 200);
    assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), png);
  }
  assert.deepEqual(await readdir(f.pictures), [sha]);

  await writeFile(body, damaged);
  f.relay.revokeInvitation(f.first.id);
  assert.equal((await f.put(png)).status, 403);
  assert.deepEqual(await readFile(body), damaged);
  assert.equal((await f.put(damaged, sha, f.second.token, "image/png", "second")).status, 422);
  assert.deepEqual(await readFile(body), damaged);
  assert.equal((await f.put(png, sha, f.second.token, "image/png", "second")).status, 204);
  assert.deepEqual(await readFile(body), png);
  downloaded = await f.get("second", f.second.token);
  assert.equal(downloaded.status, 200);
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), png);
});

test("a damaged staged upload is refused before replacing a stored picture", async t => {
  await using f = await fixture();
  const picture = Buffer.concat([png, Buffer.from([1])]);
  const damaged = Buffer.concat([png, Buffer.from([2])]);
  const sha = hash(picture);
  const body = join(f.pictures, sha);
  const staged = join(f.pictures, "upload-0");
  assert.equal((await f.put(picture)).status, 201);

  const original = fsp.readFile;
  let corrupted = false;
  const read = t.mock.method(fsp, "readFile", async (...args: Parameters<typeof original>) => {
    if (!corrupted && args[0] === staged) {
      corrupted = true;
      await writeFile(staged, damaged);
    }
    return original(...args);
  });
  syncBuiltinESMExports();
  try {
    assert.equal((await f.put(picture)).status, 500);
    assert.equal(corrupted, true);
    assert.deepEqual(await readFile(body), picture);
    assert.deepEqual(await readdir(f.pictures), [sha]);
    const downloaded = await fetch(f.url("first", sha), { headers: { authorization: "Bearer " + f.first.token } });
    assert.equal(downloaded.status, 200);
    assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), picture);
  } finally {
    read.mock.restore();
    syncBuiltinESMExports();
  }
});

for (const addingScript of [false, true]) {
  test(addingScript ? "repair sync precedes a second script association" : "repair sync precedes acknowledgment of a retry", async t => {
    await using f = await fixture();
    const sha = hash(png);
    const body = join(f.pictures, sha);
    assert.equal((await f.put(png)).status, 201);
    await rm(body);

    const platform = Object.getOwnPropertyDescriptor(process, "platform");
    assert.ok(platform);
    const openSync = fs.openSync;
    const fsyncSync = fs.fsyncSync;
    let directoryFd: number | undefined;
    let syncs = 0;
    const failures = addingScript ? 2 : 3;
    const open = t.mock.method(fs, "openSync", (path: fs.PathLike, flags: fs.OpenMode = "r", mode?: fs.Mode) => {
      if (path !== f.pictures) return openSync(path, flags, mode);
      // why: Windows cannot open a directory descriptor, so use the repaired body to exercise ordering there.
      directoryFd = platform.value === "win32" ? openSync(body, "r+") : openSync(path, flags, mode);
      return directoryFd;
    });
    const sync = t.mock.method(fs, "fsyncSync", (fd: number) => {
      assert.equal(fd, directoryFd);
      syncs += 1;
      if (syncs <= failures) throw Object.assign(new Error(), { code: "EIO" });
      fsyncSync(fd);
    });
    if (platform.value === "win32") Object.defineProperty(process, "platform", { ...platform, value: "linux" });
    syncBuiltinESMExports();
    try {
      const [script, token] = addingScript ? ["second", f.second.token] : ["first", f.first.token];
      const put = () => f.put(png, sha, token, "image/png", script);
      assert.equal((await put()).status, 500);
      assert.deepEqual(await readFile(body), png);
      assert.equal(syncs, 1);

      assert.equal((await put()).status, 500);
      assert.equal(syncs, 2);
      if (addingScript) assert.equal((await f.get(script, token)).status, 404);
      else {
        const check = await fetch(f.url(script), { method: "HEAD", headers: { authorization: "Bearer " + token } });
        assert.equal(check.status, 500);
        assert.equal(check.headers.has("X-Splitpage-Verified-Sha256"), false);
        assert.equal(syncs, 3);
      }

      assert.equal((await put()).status, addingScript ? 201 : 204);
      assert.equal(syncs, failures + 1);
      const downloaded = await f.get(script, token);
      assert.equal(downloaded.status, 200);
      assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), png);
    } finally {
      open.mock.restore();
      sync.mock.restore();
      Object.defineProperty(process, "platform", platform);
      syncBuiltinESMExports();
    }
  });
}

test("backup and isolated restore verify picture bytes and preserve a prior backup on failure", async () => {
  await using f = await fixture();
  const env = { SPLITPAGE_DATA_DIR: f.directory, SPLITPAGE_BACKUP_KEEP: "2" };
  const previous = await backupRelay(env);
  const backups = join(f.directory, "backups");
  const previousBytes = await readFile(join(backups, previous, DB_NAME));
  assert.equal((await f.put(png)).status, 201);
  const sha = hash(png);
  const livePicture = join(f.pictures, sha);
  await rm(livePicture);
  await assert.rejects(backupRelay(env), /missing a picture/);
  await writeFile(livePicture, Buffer.alloc(png.length));
  await assert.rejects(backupRelay(env), /picture failed verification/);
  assert.deepEqual(await readdir(backups), [previous]);
  assert.deepEqual(await readFile(join(backups, previous, DB_NAME)), previousBytes);
  await writeFile(livePicture, png);
  assert.equal((await f.put(png, sha, f.second.token, "image/png", "second")).status, 201);
  const archive = join(backups, await backupRelay(env));
  assert.deepEqual(await readdir(join(archive, "pictures")), [sha]);
  const restored = join(f.directory, "restored");
  await restoreRelay(archive, restored);
  assert.deepEqual(await readFile(join(restored, "pictures", sha)), png);
  await rm(join(archive, "pictures", sha));
  await assert.rejects(restoreRelay(archive, join(f.directory, "failed-restore")), /missing a picture/);
  assert.ok(!(await readdir(f.directory)).includes("failed-restore"));
});

test("backup syncs verified contents and publication before pruning at retention one", async t => {
  const directory = await mkdtemp(join(tmpdir(), "relay-backup-sync-"));
  t.after(() => rm(directory, { recursive: true }));
  const pictures = join(directory, "pictures");
  await mkdir(pictures);
  await writeFile(join(pictures, hash(png)), png);
  {
    using db = openWriter(directory);
    scriptAccess(db).register("first", "active");
    db.prepare("INSERT INTO script_pictures VALUES (?, ?, ?, ?)").run("first", hash(png), png.length, "image/png");
  }
  const env = { SPLITPAGE_DATA_DIR: directory, SPLITPAGE_BACKUP_KEEP: "1" };
  const backups = join(directory, "backups");
  const previous = await backupRelay(env);
  const prior = join(backups, previous, DB_NAME);
  const priorBytes = await readFile(prior);
  const events: string[] = [];
  const descriptors = new Map<number, string>();
  const open = fs.openSync;
  const sync = fs.fsyncSync;
  let failing: string | undefined;
  const checkpoint = (event: string) => {
    assert.ok(fs.existsSync(prior));
    events.push(event);
    if (event === failing) throw new Error("injected sync failure");
  };
  const openMock = t.mock.method(fs, "openSync", (path: string, flags: string) => {
    const fd = open(path, flags);
    if (flags === "r+") descriptors.set(fd, basename(path));
    return fd;
  });
  const syncMock = t.mock.method(fs, "fsyncSync", (fd: number) => {
    const file = descriptors.get(fd);
    if (file) {
      descriptors.delete(fd);
      checkpoint(file);
    }
    sync(fd);
  });
  syncBuiltinESMExports();
  const syncDirectory = (path: string) => {
    const published = fs.readdirSync(backups).filter(name => name.endsWith(".backup"));
    const publication = path === backups || path === directory;
    assert.equal(published.length, publication ? 2 : 1);
    checkpoint(path === directory ? "data" : basename(path).replace(/^\.backup-.+$/, "staging"));
  };
  try {
    const expected = [hash(png), "pictures", DB_NAME, "staging", "backups", "data"];
    for (const failure of expected) {
      events.length = 0;
      failing = failure;
      await assert.rejects(backupRelay(env, undefined, syncDirectory), /injected sync failure/);
      assert.deepEqual(events, expected.slice(0, expected.indexOf(failure) + 1));
      assert.deepEqual(await readdir(backups), [previous]);
      assert.deepEqual(await readFile(prior), priorBytes);
    }
    events.length = 0;
    failing = undefined;
    const replacement = await backupRelay(env, undefined, syncDirectory);
    assert.deepEqual(events, [...expected, "data"]);
    assert.deepEqual(await readdir(backups), [replacement]);
  } finally {
    openMock.mock.restore();
    syncMock.mock.restore();
    syncBuiltinESMExports();
  }
});

function partialUpload(url: string, token: string) {
  const partial = request(url, {
    method: "PUT",
    headers: { authorization: "Bearer " + token, "content-type": "image/png", "content-length": png.length }
  });
  partial.write(png.subarray(0, 12));
  return partial;
}

test("revoking access during an incomplete picture upload releases its staging slot", { timeout: 10_000 }, async t => {
  await using f = await fixture({ SPLITPAGE_MAX_UPLOADS_IN_FLIGHT: "1" });
  const active = partialUpload(f.url(), f.first.token);
  const response = once(active, "response", { signal: t.signal });
  try {
    await waitForStagedBytes(f.pictures, 0, 12);
    assert.equal((await f.put(png, hash(png), f.second.token, "image/png", "second")).status, 503);
    assert.equal(f.relay.revokeInvitation(f.first.id), true);
    active.write(png.subarray(12, 13));
    const [rejected] = await response;
    assert.equal(rejected.statusCode, 403);
    rejected.resume();
    assert.equal(active.writableEnded, false);
    await assert.rejects(stat(join(f.pictures, "upload-0")), { code: "ENOENT" });
    assert.equal((await f.put(png, hash(png), f.second.token, "image/png", "second")).status, 201);
  } finally {
    active.destroy();
  }
});

function blockSlotCleanup(t: TestContext, dirty: string) {
  const original = fs.rmSync;
  let cleanupFailed!: () => void;
  const failed = new Promise<void>(resolve => { cleanupFailed = resolve; });
  let blocked = true;
  const cleanup = t.mock.method(fs, "rmSync", (path: fs.PathLike, options?: fs.RmOptions) => {
    if (path === dirty && blocked) {
      cleanupFailed();
      throw Object.assign(new Error(), { code: "EBUSY" });
    }
    original(path, options);
  });
  syncBuiltinESMExports();
  return {
    failed,
    unblock: () => { blocked = false; },
    restore: () => { cleanup.mock.restore(); syncBuiltinESMExports(); }
  };
}

test("an inactive staging slot is reclaimed after a transient cleanup failure", async (t) => {
  await using f = await fixture();
  const active = partialUpload(f.url(), f.first.token);
  const response = once(active, "response");
  const dirty = join(f.pictures, "upload-1");
  const slot = blockSlotCleanup(t, dirty);
  try {
    await waitForStagedBytes(f.pictures, 0, 12);
    assert.equal((await f.put(png, "a".repeat(64))).status, 422);
    await slot.failed;
    assert.deepEqual(await readFile(dirty), png);
    assert.equal((await f.put(png, "b".repeat(64))).status, 422);
    assert.deepEqual(await readFile(dirty), png);
    slot.unblock();
    assert.equal((await f.put(png)).status, 201);
    assert.equal((await stat(join(f.pictures, "upload-0"))).size, 12);
    await assert.rejects(stat(dirty), { code: "ENOENT" });
    active.end(png.subarray(12));
    const [result] = await response;
    assert.equal(result.statusCode, 204);
    result.resume();
  } finally {
    slot.restore();
    active.destroy();
  }
});

test("a slot awaiting cleanup stays counted in upload limits and status until cleanup succeeds", async (t) => {
  const secret = randomBytes(32).toString("base64url");
  await using f = await fixture({
    SPLITPAGE_MANAGEMENT_SECRET: secret,
    SPLITPAGE_MAX_UPLOADS_IN_FLIGHT: "2"
  });
  const statusUrl = "http://" + f.relay.URL + "/api/status";
  async function readStatus() {
    const response = await fetch(statusUrl, { headers: { authorization: "Bearer " + secret } });
    assert.equal(response.status, 200);
    return await response.json() as { uploadsInFlight: number; pictureBytes: number };
  }
  const active = partialUpload(f.url(), f.first.token);
  const response = once(active, "response");
  const dirty = join(f.pictures, "upload-1");
  const slot = blockSlotCleanup(t, dirty);
  try {
    await waitForStagedBytes(f.pictures, 0, 12);
    assert.equal((await f.put(png, "a".repeat(64))).status, 422);
    await slot.failed;
    assert.equal((await readStatus()).uploadsInFlight, 2);

    const refused = await f.put(png, "b".repeat(64));
    assert.equal(refused.status, 503);
    assert.equal(refused.headers.get("retry-after"), "5");
    assert.equal(refused.headers.get("cache-control"), "no-store");

    slot.unblock();
    assert.equal((await f.put(png)).status, 201);
    const afterCommit = await readStatus();
    assert.equal(afterCommit.uploadsInFlight, 1);
    assert.equal(afterCommit.pictureBytes, png.length);

    active.end(png.subarray(12));
    const [result] = await response;
    assert.equal(result.statusCode, 204);
    result.resume();
    assert.equal((await readStatus()).uploadsInFlight, 0);
  } finally {
    slot.restore();
    active.destroy();
  }
});

function seedInvitation(directory: string, script: string) {
  using db = openWriter(directory);
  const access = scriptAccess(db);
  access.register(script, "active");
  return access.issue(script, "test invitation", "guest");
}

test("the relay refuses an upload revoked in flight and keeps private HTTP values out of logs", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "relay-picture-logs-"));
  const script = "private-picture-script";
  const { id, token } = seedInvitation(directory, script);
  const entry = new URL("./adapters/collab/native/server-process.ts", import.meta.url);
  const child = fork(fileURLToPath(entry), {
    env: { SPLITPAGE_DATA_DIR: directory, SPLITPAGE_ALLOWED_ORIGINS: "http://localhost", SPLITPAGE_PORT: "0" },
    execArgv: [], stdio: ["ignore", "pipe", "pipe", "ipc"]
  });
  const signal = AbortSignal.timeout(10_000);
  const stopped = once(child, "close");
  t.after(async () => {
    child.kill();
    await stopped;
    await rm(directory, { recursive: true });
  });
  let logs = "";
  child.stdout?.setEncoding("utf8").on("data", (chunk: string) => { logs += chunk; });
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => { logs += chunk; });
  const [port] = await once(child, "message", { signal });
  assert.equal(typeof port, "number");
  const bytes = Buffer.concat([png, Buffer.from("private-picture-body")]);
  const sha = hash(bytes);
  const url = "http://127.0.0.1:" + port + "/api/scripts/" + script + "/pictures/" + sha;
  const upload = request(url, {
    method: "PUT",
    headers: { authorization: "Bearer " + token, "content-type": "image/png", "content-length": bytes.length }
  });
  const response = once(upload, "response");
  try {
    upload.write(bytes.subarray(0, 12));
    await waitForStagedBytes(join(directory, "pictures"), 0, 12);
    const revoked = once(child, "message", { signal });
    child.send("revoke:" + id);
    const [revocation] = await revoked;
    assert.equal(revocation, "revoked");
    upload.end(bytes.subarray(12));
    const [rejected] = await response;
    assert.equal(rejected.statusCode, 403);
    rejected.resume();
    const refused = await fetch(url, { headers: { authorization: "Bearer " + token } });
    assert.equal(refused.status, 403);
    child.send("stop");
    assert.deepEqual(await stopped, [0, null]);
    assert.deepEqual(await readdir(join(directory, "pictures")), []);
    for (const value of [script, token, sha, "private-picture-body"]) {
      assert.equal(logs.includes(value), false);
    }
  } finally {
    upload.destroy();
  }
});
