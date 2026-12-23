"use strict";

import type * as NodeFs from "node:fs";
import type * as NodePath from "node:path";
import type * as NodeCrypto from "node:crypto";
import type { SharedHistoryIndex, SharedHistoryTransaction, projectHistoryBucket as ProjectHistoryBucket } from "../shared/history-store.ts";
import type { createBlobStore as CreateBlobStore, isSha256 as IsSha256 } from "./blob-store.ts";
import type { createHistoryWaitingList as CreateHistoryWaitingList } from "./history-waiting-list.ts";

type HistoryFsFields = Record<string, unknown>;
type HistoryFsDocument = { formatVersion: number; buckets: SharedHistoryIndex; trash: string[]; migratedFrom?: number };
type HistoryFsOptions = {
  dir: string; fs: typeof NodeFs; fsp: typeof NodeFs.promises;
  path: typeof NodePath; crypto: typeof NodeCrypto;
  projectHistoryBucket: typeof ProjectHistoryBucket;
  now?: () => number; name?: string; maxBodyBytes?: number;
  testHooks?: Record<string, (...args: string[]) => unknown> | undefined;
};
type HistoryFsIndexRead = { doc: HistoryFsDocument; bad?: undefined; missing?: undefined } |
  { doc?: undefined; bad?: true; missing?: true };

const { createBlobStore, isSha256 }: {
  createBlobStore: typeof CreateBlobStore;
  isSha256: typeof IsSha256;
} = require("./blob-store.ts");
const { createHistoryWaitingList }: { createHistoryWaitingList: typeof CreateHistoryWaitingList } = require("./history-waiting-list.ts");

const FORMAT_VERSION = 2;
const INDEX_FILE = "index.json";
const PREV_FILE = "index.prev.json";
const BODIES_DIR = "bodies";

const MAX_BODY_BYTES = 256 * 1024 * 1024;

const RENAME_RETRY_CODES = new Set<string | undefined>(["EPERM", "EACCES", "EBUSY"]);
const RENAME_ATTEMPTS = 5;
const RENAME_RETRY_MS = 20;

function noop() {}

function isPlainObject(v: unknown): boolean {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function codedError(code: string, message: string) {
  const e: NodeJS.ErrnoException = new Error(message);
  e.code = code;
  return e;
}

function bodyErrorCode(code: unknown) {
  if (code === "ENOSPC" || code === "EDQUOT") return "enospc";
  if (code === "READ_ONLY") return "read-only";
  return "io";
}

function cleanIndexDoc(raw: unknown): HistoryFsDocument | null {
  if (!isPlainObject(raw) || !isPlainObject((raw as HistoryFsFields).buckets)) return null;
  const formatVersion = Number((raw as HistoryFsFields).formatVersion);
  if (!Number.isFinite(formatVersion)) return null;
  // why: Shared read validation keeps damage visible without rewriting stored history.
  const buckets = (raw as HistoryFsFields).buckets as SharedHistoryIndex;
  const trash = Array.isArray((raw as HistoryFsFields).trash) ? ((raw as HistoryFsFields).trash as unknown[]).filter(isSha256) : [];
  const doc: HistoryFsDocument = { formatVersion, buckets, trash };
  if (Number.isFinite(Number((raw as HistoryFsFields).migratedFrom)) && (raw as HistoryFsFields).migratedFrom != null) doc.migratedFrom = Number((raw as HistoryFsFields).migratedFrom);
  return doc;
}

function emptyDoc(): HistoryFsDocument {
  return { formatVersion: FORMAT_VERSION, buckets: {}, trash: [] };
}

function createHistoryFsBackend(opts?: HistoryFsOptions | null) {
  const o = opts || ({} as HistoryFsOptions);
  const { dir, fs, fsp, path, crypto, projectHistoryBucket } = o;
  if (typeof dir !== "string" || !dir) throw new TypeError("createHistoryFsBackend: dir is required");
  if (!fs || !fsp || !path || !crypto) throw new TypeError("createHistoryFsBackend: fs, fsp, path and crypto are required");
  if (typeof projectHistoryBucket !== "function") throw new TypeError("createHistoryFsBackend: projectHistoryBucket is required");
  const now = typeof o.now === "function" ? o.now : Date.now;
  const hooks = isPlainObject(o.testHooks) ? o.testHooks as NonNullable<HistoryFsOptions["testHooks"]> : null;

  function namedShas(buckets: SharedHistoryIndex) {
    const named = new Set<string>();
    for (const b of Object.keys(buckets)) {
      for (const sha of Object.keys(projectHistoryBucket(buckets[b]).references)) named.add(sha);
    }
    return named;
  }

  const indexPath = path.join(dir, INDEX_FILE);
  const prevPath = path.join(dir, PREV_FILE);
  const formatPath = path.join(dir, "FORMAT");
  const bodies = createBlobStore({
    dir: path.join(dir, BODIES_DIR), fs, fsp, path, crypto,
    maxBytes: Number.isInteger(o.maxBodyBytes) && (o.maxBodyBytes as number) > 0 ? o.maxBodyBytes as number : MAX_BODY_BYTES
  });

  let state = "idle";
  let readOnly = false;
  let openPromise: Promise<{ readOnly: boolean; loadedFrom: string | null }> | null = null;
  let openError: unknown = null;
  let loadedFrom: string | null = null;
  let doc = emptyDoc();
  let chain = Promise.resolve();
  let dead = false;
  const counts = { exclusive: 0, commit: 0, put: 0, unlinked: 0 };

  const list = createHistoryWaitingList({ bodies, beforeUnlink: (s) => hook("beforeUnlink", s), onUnlinked: () => { counts.unlinked++; } });

  async function hook(name: string, ...args: string[]) {
    if (!hooks || typeof hooks[name] !== "function") return;
    try {
      await (hooks[name] as (...args: string[]) => unknown)(...args);
    } catch (err) {
      dead = true;
      state = "dead";
      throw err;
    }
  }

  function sleep(ms: number) { return new Promise<void>((r) => setTimeout(r, ms)); }

  async function renameRetry(from: string, to: string) {
    for (let attempt = 1; ; attempt++) {
      try {
        await fsp.rename(from, to);
        return;
      } catch (err) {
        if (attempt >= RENAME_ATTEMPTS || !err || !RENAME_RETRY_CODES.has((err as NodeJS.ErrnoException).code)) throw err;
        await sleep(RENAME_RETRY_MS);
      }
    }
  }

  async function fsyncDirBestEffort(d: string) {
    let fh = null;
    try {
      fh = await fsp.open(d, "r");
      await fh.sync();
    } catch (_) {
    } finally {
      if (fh) { try { await fh.close(); } catch (_) { } }
    }
  }

  async function exists(p: string) {
    try { await fsp.lstat(p); return true; } catch (err) {
      if (err && (err as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw err;
    }
  }

  function tmpName(base: string) {
    return path.join(dir, `.tmp-${crypto.randomBytes(6).toString("hex")}-${base}`);
  }

  async function writeTmpDurable(tmp: string, text: string) {
    const buf = Buffer.from(text, "utf8");
    const fh = await fsp.open(tmp, "wx");
    let closed = false;
    try {
      let off = 0;
      while (off < buf.length) {
        const { bytesWritten } = await fh.write(buf, off, buf.length - off, null);
        off += bytesWritten;
      }
      await fh.sync();
      closed = true;
      await fh.close();
    } catch (err) {
      if (!closed) await fh.close().catch(noop);
      throw err;
    }
  }

  async function writeGeneration(next: HistoryFsDocument) {
    const text = JSON.stringify(next);
    const tmp = tmpName(INDEX_FILE);
    try {
      await writeTmpDurable(tmp, text);
      await hook("afterIndexTmp", tmp);
      if (await exists(indexPath)) await renameRetry(indexPath, prevPath);
      await hook("afterIndexRotate");
      await renameRetry(tmp, indexPath);
    } catch (err) {
      if (dead) throw err;
      await fsp.unlink(tmp).catch(noop);
      throw err;
    }
    await fsyncDirBestEffort(dir);
  }

  async function writeSmallDurable(file: string, text: string) {
    const tmp = tmpName(path.basename(file));
    try {
      await writeTmpDurable(tmp, text);
      await renameRetry(tmp, file);
    } catch (err) {
      await fsp.unlink(tmp).catch(noop);
      throw err;
    }
    await fsyncDirBestEffort(dir);
  }

  async function readIndexFile(file: string): Promise<HistoryFsIndexRead> {
    let text;
    try {
      text = await fsp.readFile(file, "utf8");
    } catch (err) {
      if (err && (err as NodeJS.ErrnoException).code === "ENOENT") return { missing: true };
      throw err;
    }
    let raw;
    try { raw = JSON.parse(text); } catch (_) { return { bad: true }; }
    const d = cleanIndexDoc(raw);
    return d ? { doc: d } : { bad: true };
  }

  async function moveAsideCorrupt(file: string) {
    if (readOnly) return;
    let dest = `${file}.corrupt-${now()}`;
    for (let n = 1; await exists(dest); n++) dest = `${file}.corrupt-${now()}-${n}`;
    await renameRetry(file, dest).catch(noop);
  }

  async function readFormat() {
    try {
      return (await fsp.readFile(formatPath, "utf8")).trim();
    } catch (err) {
      if (err && (err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
  }

  async function sweepTemps() {
    let names;
    try { names = await fsp.readdir(dir); } catch (_) { return; }
    for (const name of names) {
      if (name.startsWith(".tmp-")) await fsp.unlink(path.join(dir, name)).catch(noop);
    }
  }

  async function loadIndex() {
    const cur = await readIndexFile(indexPath);
    if (cur.doc) { loadedFrom = "current"; return cur.doc; }
    const prev = await readIndexFile(prevPath);
    if (cur.bad) await moveAsideCorrupt(indexPath);
    if (prev.doc) { loadedFrom = "prev"; return prev.doc; }
    if (prev.bad) await moveAsideCorrupt(prevPath);
    loadedFrom = "empty";
    return emptyDoc();
  }

  async function doOpen() {
    state = "opening";
    await fsp.mkdir(dir, { recursive: true });
    let fmt = await readFormat();
    let n = fmt == null ? null : parseInt(fmt, 10);
    readOnly = Number.isFinite(n) && (n as number) > FORMAT_VERSION;
    if (!readOnly) {
      await sweepTemps();
      if (bodies.init().readOnly) readOnly = true;
    }
    doc = await loadIndex();
    if (Number(doc.formatVersion) > FORMAT_VERSION) readOnly = true;
    if (!readOnly) {
      fmt = await readFormat();
      n = fmt == null ? null : parseInt(fmt, 10);
      if (!(Number.isFinite(n) && (n as number) >= FORMAT_VERSION)) await writeSmallDurable(formatPath, FORMAT_VERSION + "\n");
    }
    state = "ready";
  }

  function open() {
    if (!openPromise) {
      openPromise = doOpen().then(() => { openError = null; return { readOnly, loadedFrom }; }, (err) => {
        openError = err;
        if (!dead) { state = "failed"; openPromise = null; }
        throw err;
      });
      openPromise.catch(noop);
    }
    return openPromise;
  }

  function makeTx(write: boolean) {
    let active = true;
    let commitCalled = false;
    let committed = false;
    const putShas: string[] = [];

    function check(op: string, writes: boolean) {
      if (!active) throw codedError("io", `history: tx.${op} after its job finished (a non-tx await inside exclusive()?)`);
      if (dead) throw codedError("io", "history: the backend was killed (test hook)");
      if (writes) {
        if (!write) throw codedError("io", `history: tx.${op} in a read-only job`);
        if (readOnly) throw codedError("read-only", "history: the store is read-only");
      }
    }

    const tx: SharedHistoryTransaction = {
      list: async () => {
        check("list", false);
        return Object.assign({}, doc.buckets);
      },

      get: async (sha: unknown) => {
        check("get", false);
        if (!isSha256(sha)) return null;
        let buf;
        try { buf = await bodies.get(sha); }
        catch (error) { throw codedError("io", `history: body ${sha} unreadable (${(error as NodeJS.ErrnoException)?.code})`); }
        if (buf) return buf.toString("utf8");
        try {
          await fsp.stat(bodies.pathFor(sha) as string);
        } catch (err) {
          if (err && (err as NodeJS.ErrnoException).code === "ENOENT") return null;
          throw codedError("io", `history: body ${sha} unreadable (${err && (err as NodeJS.ErrnoException).code})`);
        }
        throw codedError("io", `history: body ${sha} unreadable`);
      },

      put: async (sha: string, text: string) => {
        check("put", true);
        if (!isSha256(sha) || typeof text !== "string") throw codedError("io", "history: bad body");
        counts.put++;
        const r = await bodies.put(sha, Buffer.from(text, "utf8"));
        if (!r.ok) throw codedError(bodyErrorCode(r.code), `history: body write failed (${r.code})`);
        putShas.push(sha);
        list.written(sha);
        await hook("afterBodyPut", sha);
      },

      commit: async (changes, dropped) => {
        check("commit", true);
        if (commitCalled) throw codedError("io", "history: commit called twice in one transaction");
        commitCalled = true;
        counts.commit++;
        const buckets = Object.assign({}, doc.buckets);
        for (const b of Object.keys(changes || {})) {
          if (changes[b]) buckets[b] = changes[b];
          else Reflect.deleteProperty(buckets, b);
        }
        const named = namedShas(buckets);
        const eligible = list.waiting(doc.trash, named);
        const trash = list.next(doc.trash, dropped, putShas, named);
        const next: HistoryFsDocument = { formatVersion: FORMAT_VERSION, buckets, trash };
        if (doc.migratedFrom != null) next.migratedFrom = doc.migratedFrom;

        await hook("beforeIndexWrite");
        await writeGeneration(next);
        committed = true;
        doc = next;
        list.settled();
        await list.unlink(eligible);
      },

      reclaim: async () => {
        check("reclaim", true);
        const named = namedShas(doc.buckets);
        const freed = await list.unlink(list.inNoIndex(doc.trash, named));
        const trash = list.waiting(doc.trash, named);
        if (!trash.length) return freed;
        const next: HistoryFsDocument = { ...doc, trash };
        // why: this makes the current index the previous one too, so no index a crash can fall back to names them
        try { await writeGeneration(next); } catch (err) { if (dead || !freed) throw err; return freed; }
        doc = next;
        list.listed();
        return freed + await list.unlink(trash);
      }
    };

    return {
      tx,
      finish() {
        active = false;
        if (committed || dead) return;
        list.left(putShas, namedShas(doc.buckets));
      }
    };
  }

  function exclusive<T>(fn: (tx: SharedHistoryTransaction) => T | PromiseLike<T>, xo?: { write?: boolean }): Promise<T> {
    const write = !(xo && xo.write === false);
    counts.exclusive++;
    const job = chain.then(async () => {
      await open();
      if (dead) throw codedError("io", "history: the backend was killed (test hook)");
      const t = makeTx(write);
      try {
        return await fn(t.tx);
      } finally {
        t.finish();
      }
    });
    chain = job.then(noop, noop);
    return job;
  }

  return {
    name: typeof o.name === "string" ? o.name : "desktop",
    persistent: true,
    get readOnly() { return readOnly; },
    get state() { return state; },
    get openError() { return openError; },
    exclusive,
    open,
    counts,
    inspect: () => ({
      state, readOnly, loadedFrom,
      index: JSON.parse(JSON.stringify(doc)),
      ...list.inspect()
    }),
    bodies,
    paths: { dir, index: indexPath, prev: prevPath, format: formatPath, bodies: path.join(dir, BODIES_DIR) }
  };
}

export type { createHistoryFsBackend, cleanIndexDoc, FORMAT_VERSION, INDEX_FILE, PREV_FILE, BODIES_DIR, MAX_BODY_BYTES };

module.exports = {
  createHistoryFsBackend,
  cleanIndexDoc,
  FORMAT_VERSION,
  INDEX_FILE,
  PREV_FILE,
  BODIES_DIR,
  MAX_BODY_BYTES
};
