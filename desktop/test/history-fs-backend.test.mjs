import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { walk } from "./support.mjs";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const { createHistoryFsBackend, FORMAT_VERSION } = require(path.join(here, "..", "history-fs-backend.ts"));
const { createHistoryStore, projectHistoryBucket } = require(path.join(here, "..", "..", "shared", "history-store.ts"));
const { HISTORY_OLDER_KEY, HISTORY_OLDER_TTL_MS, historyUtf8Length } = require(path.join(here, "..", "..", "shared", "history-policy.ts"));

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-history-fs-test-"));
let caseCounter = 0;
function freshDir() {
  return path.join(ROOT, `case-${++caseCounter}`, "history");
}

const DOC_A = "d" + "a".repeat(32);
const DOC_B = "d" + "b".repeat(32);
const DOC_C = "d" + "c".repeat(32);
const sha = (text) => crypto.createHash("sha256").update(text, "utf8").digest("hex");
const meta = (id, atMs, over = {}) => ({ id, atMs, label: "L " + id, title: "T", ...over });
const body = (tag, pad = 0) => JSON.stringify({ rows: [], tag, pad: "x".repeat(pad) });

function killer(label) {
  return () => { throw Object.assign(new Error("killed at " + label), { killed: true }); };
}

function faultyFsp() {
  const faults = [];
  const wrapped = new Proxy(fsp, {
    get(target, prop) {
      const orig = target[prop];
      if (typeof orig !== "function") return orig;
      return (...args) => {
        const i = faults.findIndex((f) => f.method === prop && f.when(String(args[0])));
        if (i !== -1) {
          const f = faults[i];
          if (--f.times <= 0) faults.splice(i, 1);
          return Promise.reject(Object.assign(new Error(`injected ${f.code} in ${prop}`), { code: f.code }));
        }
        return orig.apply(target, args);
      };
    }
  });
  return {
    fsp: wrapped,
    fault(method, when, code, times = 1) { faults.push({ method, when, code, times }); },
    clear() { faults.length = 0; }
  };
}

function makeBackend(dir, clock, extra = {}) {
  return createHistoryFsBackend({ dir, fs, fsp, path, crypto, projectHistoryBucket, now: () => clock.t, ...extra });
}

function makeStore(backend, clock, extra = {}) {
  return createHistoryStore({
    backend,
    now: () => clock.t,
    hashText: sha,
    maxBodyBytes: 256 * 1024 * 1024,
    ...extra
  });
}

function launch(dir, opts = {}) {
  const clock = opts.clock || { t: 1_000_000 };
  const backend = makeBackend(dir, clock, opts.backend);
  const store = makeStore(backend, clock, opts.store);
  return { clock, backend, store };
}

async function ids(store, docId) {
  return (await store.list(docId)).entries.map((m) => m.id);
}

const readJson = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const bodyFile = (backend, text) => backend.bodies.pathFor(sha(text));
const hasBody = (backend, text) => fs.existsSync(bodyFile(backend, text));

const entry = (id, atMs, text) => ({ id, atMs, sizeBytes: historyUtf8Length(text), sha: sha(text) });
const rec = (...entries) => ({ title: "", lastOpenedAt: 1, snapshots: entries });
async function commit(backend, puts, changes, dropped = []) {
  return backend.exclusive(async (tx) => {
    for (const text of puts) await tx.put(sha(text), text);
    await tx.commit(changes, dropped);
  });
}

after(() => { try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { } });

test("store: put / get / list over the fs backend — the layout on disk and 03a's shapes", async () => {
  const dir = freshDir();
  const { store, backend } = launch(dir);
  const r = await store.put(DOC_A, meta("s01", 500), body("one"));
  assert.deepEqual(r, { stored: true, evicted: 0, overCap: false });
  assert.equal(fs.readFileSync(path.join(dir, "FORMAT"), "utf8").trim(), String(FORMAT_VERSION));
  assert.equal(FORMAT_VERSION, 2);
  const idx = readJson(path.join(dir, "index.json"));
  assert.equal(idx.formatVersion, 2);
  assert.deepEqual(idx.trash, []);
  assert.deepEqual(Object.keys(idx.buckets), [DOC_A]);
  assert.equal(idx.buckets[DOC_A].snapshots[0].sha, sha(body("one")));
  assert.equal(fs.readFileSync(bodyFile(backend, body("one")), "utf8"), body("one"),
    "the body is the raw state JSON under bodies/sha256/<aa>/<sha>");
  assert.ok(bodyFile(backend, body("one")).startsWith(path.join(dir, "bodies", "sha256") + path.sep));
  assert.equal(fs.readFileSync(path.join(dir, "bodies", "FORMAT"), "utf8").trim(), "1", "bodies/ is a blob store of its own");
  assert.ok(!fs.existsSync(path.join(dir, "..", "blobs")), "never the image folder");

  const listed = await store.list(DOC_A);
  assert.deepEqual(listed.entries.map((m) => [m.id, m.docId, m.sizeBytes, m.sha]),
    [["s01", DOC_A, historyUtf8Length(body("one")), undefined]]);
  assert.deepEqual(await store.get(DOC_A, "s01").then((g) => g.stateJson), body("one"));
  assert.equal(await store.get(DOC_A, "nope"), null);
  assert.equal(backend.persistent, true);
  assert.equal(backend.readOnly, false);
  assert.equal(store.name, "desktop");
});

test("store: a relaunch reads what the last one wrote", async () => {
  const dir = freshDir();
  const a = launch(dir);
  await a.store.put(DOC_A, meta("s01", 1), body("one"));
  await a.store.put(DOC_A, meta("s02", 2), body("two"));
  await a.store.put(DOC_B, meta("s03", 3), body("three"));
  const b = launch(dir);
  assert.deepEqual(await ids(b.store, DOC_A), ["s02", "s01"]);
  assert.equal((await b.store.get(DOC_B, "s03")).stateJson, body("three"));
  assert.deepEqual((await b.store.listDocs()).map((d) => d.docId), [DOC_A, DOC_B]);
  assert.equal(b.backend.inspect().loadedFrom, "current");
});

test("store: put-if-absent by id, and identical captures share one body file", async () => {
  const { store, backend } = launch(freshDir());
  await store.put(DOC_A, meta("s01", 1), body("same"));
  const commits = backend.counts.commit;
  assert.deepEqual(await store.put(DOC_A, meta("s01", 9), body("other")), { stored: true, evicted: 0, overCap: false, duplicate: true });
  assert.equal(backend.counts.commit, commits, "a duplicate writes nothing");
  await store.put(DOC_A, meta("s02", 2), body("same"));
  await store.put(DOC_B, meta("s03", 3), body("same"));
  assert.deepEqual(await ids(store, DOC_A), ["s02", "s01"]);
  assert.equal((await backend.bodies.list()).length, 1);
  assert.equal((await store.usage()).totalBytes, historyUtf8Length(body("same")));
});

test("store: a restore backup repairs same-size damage for both snapshots after relaunch", async () => {
  const dir = freshDir();
  const { store, backend } = launch(dir);
  const current = body("current");
  await store.put(DOC_A, meta("old1", 1), body("earlier"));
  await store.put(DOC_A, meta("cur1", 2), current);
  fs.writeFileSync(bodyFile(backend, current), body("Current"));

  const backup = meta("cur2", 3, { label: "Before restoring an earlier version" });
  assert.equal((await store.put(DOC_A, backup, current)).stored, true);
  const reopened = launch(dir).store;
  assert.equal((await reopened.get(DOC_A, "cur2"))?.stateJson, current);
  assert.equal((await reopened.get(DOC_A, "cur1"))?.stateJson, current);
  assert.deepEqual(await ids(reopened, DOC_A), ["cur2", "cur1", "old1"]);
});

test("store: a failed replacement of a damaged same-size body leaves the backup uncommitted", async () => {
  const f = faultyFsp();
  const { store, backend } = launch(freshDir(), { backend: { fsp: f.fsp } });
  const current = body("current");
  await store.put(DOC_A, meta("cur1", 1), current);
  const file = bodyFile(backend, current);
  fs.writeFileSync(file, body("Current"));
  const index = fs.readFileSync(backend.paths.index);
  f.fault("rename", (p) => path.dirname(p) === path.dirname(file), "EIO");

  assert.deepEqual(await store.put(DOC_A, meta("cur2", 2), current), { stored: false, code: "io" });
  assert.deepEqual(fs.readFileSync(backend.paths.index), index);
  assert.equal(fs.readFileSync(file, "utf8"), body("Current"));
  assert.deepEqual(fs.readdirSync(path.dirname(file)), [sha(current)]);
});

test("store: trim to 50 — a trimmed body is on disk until the NEXT generation is durable", async () => {
  const { store, backend } = launch(freshDir());
  for (let i = 1; i <= 51; i++) await store.put(DOC_A, meta("s" + String(i).padStart(3, "0"), i), body("n" + i));
  const list = await ids(store, DOC_A);
  assert.equal(list.length, 50);
  assert.equal(list[49], "s002");
  assert.equal(await store.get(DOC_A, "s001"), null);
  assert.ok(hasBody(backend, body("n1")), "dropped in generation N: index.prev.json still names it");
  assert.deepEqual(backend.inspect().index.trash, [sha(body("n1"))]);
  await store.touch(DOC_A, "x");
  assert.ok(!hasBody(backend, body("n1")), "gone once N+1 is durable");
  assert.equal((await backend.bodies.list()).length, 50);
});

test("store: cap eviction, least recently opened first; the evicted bodies go after the next write", async () => {
  const size = historyUtf8Length(body("x0", 100));
  const clock = { t: 1000 };
  const { store, backend } = launch(freshDir(), { clock, store: { capBytes: () => 4 * size } });
  for (let i = 0; i < 3; i++) { clock.t = 1000 + i; await store.put(DOC_A, meta("a0" + i, 100 + i), body("a" + i, 100)); }
  for (let i = 0; i < 2; i++) { clock.t = 5000 + i; await store.put(DOC_B, meta("b0" + i, 100 + i), body("b" + i, 100)); }
  assert.deepEqual(await ids(store, DOC_A), ["a02", "a01"]);
  assert.deepEqual(await ids(store, DOC_B), ["b01", "b00"]);
  assert.ok(hasBody(backend, body("a0", 100)), "still there: index.prev.json names it");
  const ev = await store.evict(3 * size);
  assert.equal(ev.evicted, 1);
  assert.ok(!hasBody(backend, body("a0", 100)), "unlinked once a later generation landed");
  assert.ok(hasBody(backend, body("a1", 100)), "just dropped: waits for the next generation");
  assert.deepEqual(await ids(store, DOC_A), ["a02"]);
});

test("store: copy is index-only; a shared body stays until its last entry goes", async () => {
  const { store, backend, clock } = launch(freshDir());
  await store.put(DOC_A, meta("s01", 10), body("one"));
  await store.put(DOC_A, meta("s02", 20), body("two"));
  const files = walk(path.join(backend.paths.bodies));
  clock.t = 2_000_000;
  assert.deepEqual(await store.copy(DOC_A, DOC_B), { ok: true, copied: 2 });
  assert.deepEqual(walk(backend.paths.bodies), files, "no body written");
  assert.deepEqual(await ids(store, DOC_B), ["s02", "s01"]);
  assert.equal((await store.get(DOC_B, "s01")).stateJson, body("one"));
  assert.equal((await store.evict((await store.usage()).totalBytes)).evicted, 0, "the copies use no room");
  for (let i = 1; i <= 49; i++) await store.put(DOC_A, meta("n" + String(i).padStart(2, "0"), 100 + i), body("n" + i));
  assert.equal((await ids(store, DOC_A)).at(-1), "s02", "A's own trim to 50 drops s01");
  await store.touch(DOC_A, "t");
  assert.ok(hasBody(backend, body("one")), "B still names it");
  assert.equal((await store.get(DOC_B, "s01")).stateJson, body("one"));
  await store.evict(0);
  await store.touch(DOC_A, "t");
  assert.ok(!hasBody(backend, body("one")), "last entry gone, then one more generation: unlinked");
});

test("store: importOlder and put {older:true}; Older round-trips a relaunch", async () => {
  const dir = freshDir();
  const { store } = launch(dir, { clock: { t: 50_000 } });
  assert.deepEqual(await store.importOlder([
    { meta: meta("l01", 300, { kind: "legacy" }), stateJson: body("l1") },
    { meta: meta("l02", 100, { kind: "legacy" }), stateJson: body("l2") }
  ]), { ok: true, count: 2, added: 2 });
  assert.deepEqual(await store.put(null, meta("o01", 5), body("o"), { older: true }), { stored: true, evicted: 0, overCap: false });
  const b = launch(dir, { clock: { t: 60_000 } });
  const listed = await b.store.list(null);
  assert.deepEqual(listed.older.map((m) => m.id), ["l01", "l02", "o01"]);
  assert.equal(listed.olderExpiresAt, 50_000 + HISTORY_OLDER_TTL_MS);
  assert.equal((await b.store.get(HISTORY_OLDER_KEY, "l02")).stateJson, body("l2"));
});

test("store: a body deleted behind the store's back → get null, the entry drops out (no fsck)", async () => {
  const dir = freshDir();
  const { store, backend } = launch(dir);
  await store.put(DOC_A, meta("s01", 1), body("one"));
  await store.put(DOC_A, meta("s02", 2), body("two"));
  fs.unlinkSync(bodyFile(backend, body("one")));
  assert.equal(await store.get(DOC_A, "s01"), null);
  assert.deepEqual(await ids(store, DOC_A), ["s02"]);
  assert.deepEqual(readJson(path.join(dir, "index.json")).buckets[DOC_A].snapshots.map((s) => s.id), ["s02"]);
});

test("store: a body that is there but unreadable is an error, never 'missing' — a lock must not delete history", async () => {
  const dir = freshDir();
  const f = faultyFsp();
  const { store, backend } = launch(dir, { backend: { fsp: f.fsp } });
  await store.put(DOC_A, meta("s01", 1), body("one"));
  const file = bodyFile(backend, body("one"));
  f.fault("readFile", (p) => p === file, "EBUSY");
  await assert.rejects(store.get(DOC_A, "s01"), (e) => e.code === "io");
  assert.deepEqual(await ids(store, DOC_A), ["s01"], "still listed");
  assert.equal((await store.get(DOC_A, "s01")).stateJson, body("one"));
});

test("store: a full disk on the body answers 'enospc', the index is untouched", async () => {
  const dir = freshDir();
  const f = faultyFsp();
  const { store, backend } = launch(dir, { backend: { fsp: f.fsp } });
  await store.put(DOC_A, meta("s01", 1), body("one"));
  const before = fs.readFileSync(path.join(dir, "index.json"), "utf8");
  f.fault("open", (p) => p.includes(path.join("bodies", "sha256")), "ENOSPC", Infinity);
  const r = await store.put(DOC_A, meta("s02", 2), body("two"));
  assert.equal(r.stored, false);
  assert.equal(r.code, "enospc");
  assert.equal(fs.readFileSync(path.join(dir, "index.json"), "utf8"), before);
  assert.ok(!hasBody(backend, body("two")));
  f.clear();
});

function bodiesOnDisk(dir) {
  return walk(path.join(dir, "bodies")).filter((p) => /[0-9a-f]{64}$/.test(p)).length;
}

function fullAt(f, dir, files) {
  f.fault("open", (p) => p.includes(path.join("bodies", "sha256")) && p.includes(".tmp-") && bodiesOnDisk(dir) >= files, "ENOSPC", Infinity);
}

async function twoScripts(store, clock) {
  for (let i = 1; i <= 5; i++) { clock.t += 10; await store.put(DOC_A, meta("a0" + i, i), body("a" + i, 500)); }
  for (let i = 1; i <= 5; i++) { clock.t += 10; await store.put(DOC_B, meta("b0" + i, i), body("b" + i, 500)); }
}

test("full disk: the files already waiting to go make the room, and no version is deleted", async () => {
  const dir = freshDir(), f = faultyFsp();
  const { store, backend, clock } = launch(dir, { backend: { fsp: f.fsp } });
  await twoScripts(store, clock);
  await store.put(DOC_C, meta("c01", 1), body("c1", 500));
  await commit(backend, [], { [DOC_C]: null }, [sha(body("c1", 500))]);
  fullAt(f, dir, 11);
  assert.deepEqual(await store.put(DOC_B, meta("b06", 6), body("b6", 500)), { stored: true, evicted: 0, overCap: false });
  assert.equal((await ids(store, DOC_A)).length, 5);
  assert.equal((await ids(store, DOC_B)).length, 6);
});

test("full disk: a deleted version's file is gone before the retry, on every start", async () => {
  const dir = freshDir(), f = faultyFsp();
  const first = launch(dir, { backend: { fsp: f.fsp } });
  await twoScripts(first.store, first.clock);
  fullAt(f, dir, 10);
  for (let start = 1; start <= 3; start++) {
    const { store, clock } = launch(dir, { backend: { fsp: f.fsp }, clock: { t: first.clock.t + start * 1000 } });
    const r = await store.put(DOC_B, meta("n0" + start, 10 + start), body("n" + start, 500));
    assert.deepEqual([r.stored, r.evicted], [true, 1], "start " + start);
    assert.equal(bodiesOnDisk(dir), 10);
    assert.equal((await ids(store, DOC_A)).length, 5 - start);
    assert.equal((await ids(store, DOC_B)).length, 5 + start, "one version deleted for one stored: " + clock.t);
  }
});

test("full disk: once deleting has not helped, no more versions are deleted", async () => {
  const dir = freshDir(), f = faultyFsp();
  const { store, clock } = launch(dir, { backend: { fsp: f.fsp } });
  await twoScripts(store, clock);
  fullAt(f, dir, 0);
  const evicted = [];
  for (let i = 1; i <= 4; i++) evicted.push((await store.put(DOC_B, meta("n0" + i, 10 + i), body("n" + i, 500))).evicted);
  assert.deepEqual(evicted, [1, 0, 0, 0]);
  assert.equal((await ids(store, DOC_A)).length, 4);
  assert.equal((await ids(store, DOC_B)).length, 5);
});

test("full disk: a text whose index would not fit gives its own room back", async () => {
  const dir = freshDir(), f = faultyFsp();
  const { store, clock } = launch(dir, { backend: { fsp: f.fsp } });
  await twoScripts(store, clock);
  f.fault("open", (p) => p.endsWith("-index.json") && bodiesOnDisk(dir) >= 11, "ENOSPC", Infinity);
  const r = await store.put(DOC_B, meta("b06", 6), body("b6", 500));
  assert.deepEqual([r.stored, r.evicted], [true, 1]);
  assert.equal(bodiesOnDisk(dir), 10);
});

test("reclaim: a crash before a waiting file goes leaves two indexes that do not name it, and a crash earlier keeps the file", async () => {
  for (const at of ["beforeUnlink", "afterIndexTmp", "afterIndexRotate"]) {
    const dir = freshDir();
    const a = launch(dir);
    await commit(a.backend, ["X", "Y"], { [DOC_A]: rec(entry("s01", 1, "X"), entry("s02", 2, "Y")) });
    await commit(a.backend, [], { [DOC_A]: rec(entry("s02", 2, "Y")) }, [sha("X")]);
    const k = launch(dir, { backend: { testHooks: { [at]: killer(at) } } });
    await assert.rejects(k.backend.exclusive((tx) => tx.reclaim()), /killed/, at);
    assert.ok(hasBody(k.backend, "X"), at);
    if (at === "beforeUnlink") {
      for (const file of ["index.json", "index.prev.json"]) {
        assert.ok(!JSON.stringify(readJson(path.join(dir, file)).buckets).includes(sha("X")), file);
      }
    }
    const b = launch(dir);
    assert.deepEqual(await ids(b.store, DOC_A), ["s02"], at);
    assert.equal((await b.store.usage()).totalBytes, 1, "a file waiting to go is not counted: " + at);
    assert.equal(await b.backend.exclusive((tx) => tx.reclaim()), 1, at);
    assert.ok(!hasBody(b.backend, "X") && hasBody(b.backend, "Y"), at);
    fs.writeFileSync(path.join(dir, "index.json"), "{");
    const c = launch(dir);
    assert.equal((await c.store.get(DOC_A, "s02")).stateJson, "Y", "the fallback index has every file it names: " + at);
  }
});

test("reclaim: when the index cannot be written, a file the previous index names stays", async () => {
  const dir = freshDir(), f = faultyFsp();
  const { backend } = launch(dir, { backend: { fsp: f.fsp } });
  await commit(backend, ["X", "Y"], { [DOC_A]: rec(entry("s01", 1, "X"), entry("s02", 2, "Y")) });
  await commit(backend, [], { [DOC_A]: rec(entry("s02", 2, "Y")) }, [sha("X")]);
  f.fault("open", (p) => p.endsWith("-index.json"), "ENOSPC", Infinity);
  await assert.rejects(backend.exclusive((tx) => tx.reclaim()), (e) => e.code === "ENOSPC");
  assert.ok(hasBody(backend, "X"));
});

test("a store the old count had over its limit opens under it, with every version and the index unchanged", async () => {
  const dir = freshDir();
  const cap = 6 * historyUtf8Length(body("a1", 500));
  const a = launch(dir);
  for (let i = 1; i <= 5; i++) { a.clock.t += 10; await a.store.put(DOC_A, meta("a0" + i, i), body("a" + i, 500)); }
  await a.store.copy(DOC_A, DOC_B);
  await a.store.copy(DOC_B, DOC_C);
  const before = fs.readFileSync(path.join(dir, "index.json"), "utf8");
  const b = launch(dir, { store: { capBytes: cap } });
  const usage = await b.store.usage();
  assert.deepEqual([usage.totalBytes, usage.overCap], [5 * historyUtf8Length(body("a1", 500)), false]);
  assert.equal((await b.store.evict()).evicted, 0);
  assert.equal(fs.readFileSync(path.join(dir, "index.json"), "utf8"), before);
  for (const doc of [DOC_A, DOC_B, DOC_C]) assert.equal((await ids(b.store, doc)).length, 5);
});

async function fillBucket(store) {
  for (let i = 1; i <= 50; i++) await store.put(DOC_A, meta("s" + String(i).padStart(3, "0"), 1000 + i * 10), body("n" + String(i).padStart(3, "0"), 50));
  return ids(store, DOC_A);
}

test("store: one full-disk error never evicts a newer snapshot to admit an older import", async () => {
  const dir = freshDir();
  const f = faultyFsp();
  const { store, backend } = launch(dir, { backend: { fsp: f.fsp } });
  const before = await fillBucket(store);
  f.fault("open", (p) => p.includes(path.join("bodies", "sha256")), "ENOSPC", 1);
  const r = await store.put(DOC_A, meta("old", 5), body("old", 50), { imported: true });
  f.clear();
  assert.equal(r.stored, false);
  assert.deepEqual(await ids(store, DOC_A), before);
  assert.ok(hasBody(backend, body("n001", 50)), "the oldest real snapshot's body stays");
  assert.ok(!hasBody(backend, body("old", 50)));
});

test("store: one full-disk error for an import inside the kept set takes only the oldest", async () => {
  const dir = freshDir();
  const f = faultyFsp();
  const { store, backend } = launch(dir, { backend: { fsp: f.fsp } });
  const before = await fillBucket(store);
  f.fault("open", (p) => p.includes(path.join("bodies", "sha256")), "ENOSPC", 1);
  const r = await store.put(DOC_A, meta("m025", 1255), body("m025", 50), { imported: true });
  f.clear();
  assert.deepEqual([r.stored, r.evicted], [true, 1]);
  const after = await ids(store, DOC_A);
  assert.deepEqual(after.filter((id) => id !== "m025"), before.filter((id) => id !== "s001"));
  assert.equal(after.length, 50);
  assert.ok(!hasBody(backend, body("n001", 50)));
});

test("store: FORMAT 3 → read-only: reads work, every write answers 'read-only', nothing is written", async () => {
  const dir = freshDir();
  const a = launch(dir);
  await a.store.put(DOC_A, meta("s01", 1), body("one"));
  fs.writeFileSync(path.join(dir, "FORMAT"), "3\n");
  const before = walk(dir);
  const indexText = fs.readFileSync(path.join(dir, "index.json"), "utf8");
  const b = launch(dir);
  assert.equal((await b.store.get(DOC_A, "s01")).stateJson, body("one"));
  assert.equal(b.store.readOnly, true);
  assert.deepEqual(await b.store.put(DOC_A, meta("s02", 2), body("two")), { stored: false, code: "read-only" });
  assert.deepEqual(await b.store.copy(DOC_A, DOC_B), { ok: false, copied: 0, code: "read-only" });
  await b.store.touch(DOC_A, "renamed");
  assert.equal((await b.store.usage()).readOnly, true);
  assert.deepEqual(walk(dir), before);
  assert.equal(fs.readFileSync(path.join(dir, "index.json"), "utf8"), indexText);
  assert.equal(fs.readFileSync(path.join(dir, "FORMAT"), "utf8"), "3\n");
});

test("store: an index.json whose formatVersion is newer is read-only too", async () => {
  const dir = freshDir();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "FORMAT"), "2\n");
  fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify({ formatVersion: 3, buckets: {}, trash: [] }));
  const { store } = launch(dir);
  assert.deepEqual(await store.put(DOC_A, meta("s01", 1), body("one")), { stored: false, code: "read-only" });
});

test("FORMAT: written \"2\" on a fresh folder; an unreadable one is treated as ours", async () => {
  const dir = freshDir();
  const b = launch(dir).backend;
  await b.open();
  assert.equal(fs.readFileSync(path.join(dir, "FORMAT"), "utf8"), "2\n");
  assert.deepEqual(walk(dir), ["FORMAT", "bodies", path.join("bodies", "FORMAT"), path.join("bodies", "sha256")],
    "no index.json until the first commit, no temp files");
  const dir2 = freshDir();
  fs.mkdirSync(dir2, { recursive: true });
  fs.writeFileSync(path.join(dir2, "FORMAT"), "garbage");
  const r = await launch(dir2).backend.open();
  assert.equal(r.readOnly, false);
  assert.equal(fs.readFileSync(path.join(dir2, "FORMAT"), "utf8"), "2\n");
});

test("two generations: each commit rotates index.json into index.prev.json", async () => {
  const dir = freshDir();
  const { backend } = launch(dir);
  await commit(backend, ["g1"], { [DOC_A]: rec(entry("s01", 1, "g1")) });
  assert.ok(!fs.existsSync(path.join(dir, "index.prev.json")), "first generation: nothing to rotate");
  const g1 = fs.readFileSync(path.join(dir, "index.json"), "utf8");
  await commit(backend, ["g2"], { [DOC_A]: rec(entry("s01", 1, "g1"), entry("s02", 2, "g2")) });
  assert.equal(fs.readFileSync(path.join(dir, "index.prev.json"), "utf8"), g1);
  const g2 = fs.readFileSync(path.join(dir, "index.json"), "utf8");
  await commit(backend, [], { [DOC_B]: rec(entry("s03", 3, "g1")) });
  assert.equal(fs.readFileSync(path.join(dir, "index.prev.json"), "utf8"), g2);
  assert.deepEqual(Object.keys(readJson(path.join(dir, "index.json")).buckets).sort(), [DOC_A, DOC_B]);
  assert.deepEqual(walk(dir).filter((n) => n.startsWith(".tmp-")), [], "no temp file survives a commit");
});

test("torn index.json → the previous generation is loaded, the torn one moved aside (never deleted)", async () => {
  const dir = freshDir();
  const clock = { t: 77_000 };
  const a = launch(dir, { clock });
  await a.store.put(DOC_A, meta("s01", 1), body("one"));
  await a.store.put(DOC_A, meta("s02", 2), body("two"));
  const current = fs.readFileSync(path.join(dir, "index.json"), "utf8");
  fs.writeFileSync(path.join(dir, "index.json"), current.slice(0, Math.floor(current.length / 2)));

  const b = launch(dir, { clock });
  assert.deepEqual(await ids(b.store, DOC_A), ["s01"], "the generation before the torn one");
  assert.equal(b.backend.inspect().loadedFrom, "prev");
  assert.equal((await b.store.get(DOC_A, "s01")).stateJson, body("one"));
  assert.equal(fs.readFileSync(path.join(dir, "index.json.corrupt-77000"), "utf8"), current.slice(0, Math.floor(current.length / 2)));
  assert.ok(!fs.existsSync(path.join(dir, "index.json")));
  const prev = fs.readFileSync(path.join(dir, "index.prev.json"), "utf8");
  await b.store.put(DOC_A, meta("s03", 3), body("three"));
  assert.equal(fs.readFileSync(path.join(dir, "index.prev.json"), "utf8"), prev);
  assert.deepEqual(await ids(launch(dir, { clock }).store, DOC_A), ["s03", "s01"]);
});

test("both generations torn → both moved to *.corrupt-<ts>, history starts empty and works", async () => {
  const dir = freshDir();
  const clock = { t: 88_000 };
  const a = launch(dir, { clock });
  await a.store.put(DOC_A, meta("s01", 1), body("one"));
  await a.store.put(DOC_A, meta("s02", 2), body("two"));
  fs.writeFileSync(path.join(dir, "index.json"), "{\"formatVersion\":2,\"buck");
  fs.writeFileSync(path.join(dir, "index.prev.json"), "null");
  const b = launch(dir, { clock });
  assert.deepEqual(await b.store.list(DOC_A), { entries: [], older: [], olderExpiresAt: null });
  assert.equal(b.backend.inspect().loadedFrom, "empty");
  assert.ok(fs.existsSync(path.join(dir, "index.json.corrupt-88000")));
  assert.ok(fs.existsSync(path.join(dir, "index.prev.json.corrupt-88000")));
  assert.equal(await b.store.put(DOC_B, meta("s09", 9), body("nine")).then((r) => r.stored), true);
  assert.deepEqual(await ids(launch(dir, { clock }).store, DOC_B), ["s09"]);
});

test("open: a failed open is forgotten; requests that arrive together share one attempt, and the next one works", async () => {
  const dir = freshDir();
  await launch(dir).store.put(DOC_A, meta("s01", 1), body("one"));
  const f = faultyFsp();
  let reads = 0;
  f.fault("readFile", (p) => {
    if (p !== path.join(dir, "index.json")) return false;
    reads++;
    return true;
  }, "EBUSY", 2);
  const { store, backend } = launch(dir, { backend: { fsp: f.fsp } });
  const together = await Promise.allSettled([backend.open(), backend.open()]);
  assert.deepEqual(together.map((r) => r.status), ["rejected", "rejected"]);
  assert.equal(reads, 1, "one attempt for both");
  assert.equal(backend.state, "failed");
  assert.equal(backend.openError.code, "EBUSY");
  await assert.rejects(store.list(DOC_A));
  assert.equal(reads, 2, "a request makes one attempt, not a loop of them");
  assert.deepEqual(await ids(store, DOC_A), ["s01"]);
  assert.equal(backend.state, "ready");
  assert.equal(backend.openError, null);
  assert.equal((await store.put(DOC_A, meta("s02", 2), body("two"))).stored, true);
  assert.deepEqual(await ids(launch(dir).store, DOC_A), ["s02", "s01"]);
});

test("a kill between a body and its index: the prior generation is readable, no error, and the next put works", async () => {
  const dir = freshDir();
  const a = launch(dir);
  await a.store.put(DOC_A, meta("s01", 1), body("one"));
  const indexText = fs.readFileSync(path.join(dir, "index.json"), "utf8");
  const k = launch(dir, { backend: { testHooks: { afterBodyPut: killer("afterBodyPut") } } });
  const r = await k.store.put(DOC_A, meta("s02", 2), body("two"));
  assert.equal(r.stored, false, "the killed write did not report success");
  assert.equal(k.backend.state, "dead");
  assert.ok(hasBody(k.backend, body("two")), "the body is on disk");
  assert.equal(fs.readFileSync(path.join(dir, "index.json"), "utf8"), indexText, "the index is not");

  const b = launch(dir);
  assert.deepEqual(await ids(b.store, DOC_A), ["s01"]);
  assert.equal((await b.store.get(DOC_A, "s01")).stateJson, body("one"));
  assert.equal(b.backend.openError, null);
  assert.equal((await b.store.put(DOC_A, meta("s02", 2), body("two"))).stored, true);
  assert.equal((await b.store.get(DOC_A, "s02")).stateJson, body("two"));
});

test("a kill after the index temp file is fsynced: the old index.json stands, the temp is swept", async () => {
  const dir = freshDir();
  const a = launch(dir);
  await a.store.put(DOC_A, meta("s01", 1), body("one"));
  const k = launch(dir, { backend: { testHooks: { afterIndexTmp: killer("afterIndexTmp") } } });
  await k.store.put(DOC_A, meta("s02", 2), body("two"));
  assert.equal(walk(dir).filter((n) => n.startsWith(".tmp-")).length, 1, "a kill leaves its temp file");
  const b = launch(dir);
  assert.deepEqual(await ids(b.store, DOC_A), ["s01"]);
  assert.equal(b.backend.inspect().loadedFrom, "current");
  assert.deepEqual(walk(dir).filter((n) => n.startsWith(".tmp-")), [], "swept by open()");
});

test("a kill between the two renames: no index.json, index.prev.json is loaded", async () => {
  const dir = freshDir();
  const a = launch(dir);
  await a.store.put(DOC_A, meta("s01", 1), body("one"));
  const k = launch(dir, { backend: { testHooks: { afterIndexRotate: killer("afterIndexRotate") } } });
  await k.store.put(DOC_A, meta("s02", 2), body("two"));
  assert.ok(!fs.existsSync(path.join(dir, "index.json")));
  const b = launch(dir);
  assert.deepEqual(await ids(b.store, DOC_A), ["s01"]);
  assert.equal(b.backend.inspect().loadedFrom, "prev");
  await b.store.put(DOC_A, meta("s03", 3), body("three"));
  assert.deepEqual(await ids(launch(dir).store, DOC_A), ["s03", "s01"]);
});

test("trash: a body dropped in generation N survives until N+1 is durable (prev still names it)", async () => {
  const dir = freshDir();
  const { backend } = launch(dir);
  const eX = entry("s01", 1, "X"), eY = entry("s02", 2, "Y");
  await commit(backend, ["X", "Y"], { [DOC_A]: rec(eX, eY) });
  await commit(backend, [], { [DOC_A]: rec(eY) }, [sha("X")]);
  assert.deepEqual(readJson(path.join(dir, "index.json")).trash, [sha("X")]);
  assert.ok(hasBody(backend, "X"), "N is durable but N-1 (prev) names X");

  const copy = path.join(path.dirname(dir), "copy");
  fs.cpSync(dir, copy, { recursive: true });
  fs.writeFileSync(path.join(copy, "index.json"), "{");
  const c = launch(copy);
  assert.deepEqual(await ids(c.store, DOC_A), ["s02", "s01"]);
  assert.equal((await c.store.get(DOC_A, "s01")).stateJson, "X");

  await commit(backend, [], { [DOC_B]: rec(eY) });
  assert.ok(!hasBody(backend, "X"), "N+1 is durable and does not name X: unlinked");
  assert.deepEqual(readJson(path.join(dir, "index.json")).trash, [sha("X")],
    "listed once more until the unlink is known to have happened");
  await commit(backend, [], { [DOC_B]: null });
  assert.deepEqual(readJson(path.join(dir, "index.json")).trash, []);
  assert.ok(hasBody(backend, "Y"));
  assert.equal(backend.counts.unlinked, 1);
});

test("trash: a body named again in N+1 is not unlinked", async () => {
  const { backend } = launch(freshDir());
  await commit(backend, ["X"], { [DOC_A]: rec(entry("s01", 1, "X")) });
  await commit(backend, [], { [DOC_A]: null }, [sha("X")]);
  await commit(backend, ["X"], { [DOC_B]: rec(entry("s05", 5, "X")) });
  await commit(backend, [], { [DOC_B]: rec(entry("s05", 5, "X"), entry("s06", 6, "X")) });
  assert.ok(hasBody(backend, "X"));
  assert.deepEqual(backend.inspect().index.trash, []);
});

test("trash: a kill after the index and before the unlink leaves X listed; the next commit finishes it", async () => {
  const dir = freshDir();
  const a = launch(dir);
  await commit(a.backend, ["X", "Y"], { [DOC_A]: rec(entry("s01", 1, "X"), entry("s02", 2, "Y")) });
  await commit(a.backend, [], { [DOC_A]: rec(entry("s02", 2, "Y")) }, [sha("X")]);
  const k = launch(dir, { backend: { testHooks: { beforeUnlink: killer("beforeUnlink") } } });
  await assert.rejects(commit(k.backend, [], { [DOC_B]: rec(entry("s02", 2, "Y")) }), /killed/);
  assert.ok(hasBody(k.backend, "X"));
  assert.deepEqual(readJson(path.join(dir, "index.json")).trash, [sha("X")]);
  const b = launch(dir);
  await commit(b.backend, [], { [DOC_B]: null });
  assert.ok(!hasBody(b.backend, "X"));
});

test("trash: a body a failed job wrote (never named) joins the next commit's trash and goes after the one after", async () => {
  const dir = freshDir();
  const f = faultyFsp();
  const { backend } = launch(dir, { backend: { fsp: f.fsp } });
  await commit(backend, ["Y"], { [DOC_A]: rec(entry("s02", 2, "Y")) });
  f.fault("open", (p) => path.basename(p).startsWith(".tmp-") && p.endsWith("index.json"), "EIO");
  await assert.rejects(commit(backend, ["Z"], { [DOC_A]: rec(entry("s02", 2, "Y"), entry("s03", 3, "Z")) }), (e) => e.code === "EIO");
  assert.ok(hasBody(backend, "Z"), "the body stays until it is safe to go");
  assert.deepEqual(backend.inspect().orphans, [sha("Z")]);
  await commit(backend, [], { [DOC_B]: rec(entry("s02", 2, "Y")) });
  assert.deepEqual(backend.inspect().index.trash, [sha("Z")]);
  assert.ok(hasBody(backend, "Z"));
  await commit(backend, [], { [DOC_B]: null });
  assert.ok(!hasBody(backend, "Z"));
});

test("exclusive: jobs never interleave; a read job cannot write; a tx dies with its job", async () => {
  const { backend } = launch(freshDir());
  const order = [];
  const slow = backend.exclusive(async (tx) => { order.push("a1"); await tx.list(); await tx.list(); order.push("a2"); });
  const fast = backend.exclusive(async (tx) => { order.push("b1"); await tx.list(); order.push("b2"); });
  await Promise.all([slow, fast]);
  assert.deepEqual(order, ["a1", "a2", "b1", "b2"]);
  await assert.rejects(backend.exclusive((tx) => tx.put(sha("X"), "X"), { write: false }), /read-only job/);
  await assert.rejects(backend.exclusive((tx) => tx.commit({}, []), { write: false }), /read-only job/);
  let leaked;
  await backend.exclusive(async (tx) => { leaked = tx; });
  await assert.rejects(leaked.list(), /after its job finished/);
  await assert.rejects(backend.exclusive(async (tx) => { await tx.commit({}, []); await tx.commit({}, []); }), /twice/);
});

test("a raw v1 tree: opened as an empty history; docs/ and older/ never touched", async () => {
  const dir = freshDir();
  const v1 = {
    [`docs/d-${DOC_A.slice(1)}/index.json`]: JSON.stringify({ formatVersion: 1, title: "Alpha", snapshots: [] }),
    [`docs/d-${DOC_A.slice(1)}/s-a01.snap`]: "splitpage-snapshot 1\n{\"id\":\"a01\",\"atMs\":1}\n{\"rows\":[]}",
    [`docs/d-${DOC_A.slice(1)}/.tmp-left-by-v1`]: "not ours",
    "older/index.json": JSON.stringify({ formatVersion: 1, expiresAt: 0, snapshots: [] }),
    "older/s-o01.snap": "splitpage-snapshot 1\n{\"id\":\"o01\",\"atMs\":2}\n{}"
  };
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "FORMAT"), "1\n");
  for (const [rel, text] of Object.entries(v1)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  const v1Tree = () => {
    const out = {};
    for (const top of ["docs", "older"]) {
      for (const rel of walk(path.join(dir, top))) {
        const p = path.join(dir, top, rel);
        out[top + "/" + rel.split(path.sep).join("/")] = fs.statSync(p).isDirectory() ? "<dir>" : fs.readFileSync(p, "utf8");
      }
    }
    return out;
  };
  const before = v1Tree();
  assert.equal(Object.values(before).filter((v) => v !== "<dir>").length, 5);

  const cap = { bytes: 1e9 };
  const a = launch(dir, { store: { capBytes: () => cap.bytes } });
  assert.deepEqual(await a.store.list(DOC_A), { entries: [], older: [], olderExpiresAt: null });
  assert.equal(a.backend.inspect().loadedFrom, "empty");
  assert.equal(a.backend.readOnly, false);
  assert.equal(fs.readFileSync(path.join(dir, "FORMAT"), "utf8").trim(), String(FORMAT_VERSION));
  for (let i = 1; i <= 4; i++) {
    a.clock.t += 1000;
    assert.equal((await a.store.put(DOC_A, meta("s0" + i, a.clock.t), body("v" + i, 400))).stored, true);
  }
  cap.bytes = 1000;
  a.clock.t += 1000;
  const r = await a.store.put(DOC_B, meta("b01", a.clock.t), body("b", 400));
  assert.ok(r.evicted > 0, JSON.stringify(r));
  await a.store.put(DOC_B, meta("b02", a.clock.t + 1), body("b2", 10));
  assert.ok(a.backend.counts.unlinked > 0);
  assert.deepEqual(v1Tree(), before);

  fs.writeFileSync(path.join(dir, "index.json"), "{\"formatVersion\":2,\"buck");
  const b = launch(dir, { store: { capBytes: () => cap.bytes } });
  assert.ok((await ids(b.store, DOC_B)).length > 0);
  assert.equal(b.backend.inspect().loadedFrom, "prev");
  assert.deepEqual(v1Tree(), before);
  assert.ok(fs.readdirSync(dir).includes("docs") && fs.readdirSync(dir).includes("older"));
});
