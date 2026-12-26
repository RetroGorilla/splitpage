"use strict";

import type * as NodeFs from "node:fs";
import type * as NodeFsPromises from "node:fs/promises";
import type * as NodePath from "node:path";
import type * as NodeCrypto from "node:crypto";
import type { sniffImageMime as SniffImageMime } from "../shared/blob-policy.ts";

interface DesktopBlobStoreOptions {
  dir: string;
  fs: typeof NodeFs;
  fsp: typeof NodeFsPromises;
  path: typeof NodePath;
  crypto: typeof NodeCrypto;
  maxBytes?: number;
  testHooks?: { beforeRename?: (file: string) => unknown };
}
type DesktopBlobPutResult = { ok: true; stored: boolean } | { ok: false; code: string };
type DesktopValidatedBlobSha = string & { readonly __desktopValidatedBlobSha: unique symbol };

const SHA256_RE = /^[0-9a-f]{64}$/;
const FORMAT_VERSION = "1";

const MAX_BLOB_BYTES = 256 * 1024 * 1024;

const MAX_IMAGE_BLOB_BYTES = 16 * 1024 * 1024;

const MAX_MISSING_QUERY = 2000;
const COMPARE_CHUNK = 1024 * 1024;

const RENAME_RETRY_CODES = new Set<unknown>(["EPERM", "EACCES", "EBUSY"]);
const RENAME_ATTEMPTS = 5;
const RENAME_RETRY_MS = 20;

const WRITE_ERROR_CODES = new Set<unknown>(["ENOSPC", "EACCES", "EPERM", "EBUSY", "EIO", "EROFS", "EDQUOT"]);

function isSha256(v: unknown): v is DesktopValidatedBlobSha {
  return typeof v === "string" && SHA256_RE.test(v);
}

function imageBlobRefusal(bytes: ArrayLike<number> | null | undefined, sniffImageMime: typeof SniffImageMime) {
  if (!bytes || typeof bytes.length !== "number" || bytes.length === 0) return "EMPTY";
  if (bytes.length > MAX_IMAGE_BLOB_BYTES) return "TOO_LARGE";
  if (!sniffImageMime(bytes)) return "NOT_AN_IMAGE";
  return null;
}

async function renameRetry(fsp: typeof NodeFsPromises, from: string, to: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      await fsp.rename(from, to);
      return;
    } catch (err) {
      if (attempt >= RENAME_ATTEMPTS || !err || !RENAME_RETRY_CODES.has((err as NodeJS.ErrnoException).code)) throw err;
      await new Promise((r) => setTimeout(r, RENAME_RETRY_MS));
    }
  }
}

async function fsyncDirBestEffort(fsp: typeof NodeFsPromises, d: string) {
  let fh = null;
  try {
    fh = await fsp.open(d, "r");
    await fh.sync();
  } catch (_) {
  } finally {
    if (fh) { try { await fh.close(); } catch (_) { } }
  }
}

function createBlobStore(opts: DesktopBlobStoreOptions) {
  const o = opts || {};
  const { dir, fs, fsp, path, crypto } = o;
  if (typeof dir !== "string" || !dir) throw new TypeError("createBlobStore: dir is required");
  if (!fs || !fsp || !path || !crypto) throw new TypeError("createBlobStore: fs, fsp, path and crypto are required");
  const maxBytes = Number.isInteger(o.maxBytes) && (o.maxBytes as number) > 0 ? o.maxBytes as number : MAX_BLOB_BYTES;
  const hooks = o.testHooks && typeof o.testHooks === "object" ? o.testHooks : null;

  const shaRoot = path.join(dir, "sha256");
  let readOnly = false;
  let initialised = false;

  const locks = new Map<string, Promise<void>>();
  function withLock<T>(sha: string, fn: () => Promise<T>): Promise<T> {
    const prev = locks.get(sha) || Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.then(() => {}, () => {});
    locks.set(sha, tail);
    tail.then(() => { if (locks.get(sha) === tail) locks.delete(sha); });
    return run;
  }

  function hashHex(buf: Uint8Array) {
    return crypto.createHash("sha256").update(buf).digest("hex");
  }

  function shardDir(sha: string) {
    return path.join(shaRoot, sha.slice(0, 2));
  }

  function blobPath(sha: string) {
    return path.join(shardDir(sha), sha);
  }

  function toBuf(bytes: unknown) {
    if (Buffer.isBuffer(bytes)) return bytes;
    if (bytes instanceof Uint8Array) return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes instanceof ArrayBuffer) return Buffer.from(bytes);
    if (ArrayBuffer.isView(bytes)) return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return null;
  }

  function writeSmallDurableSync(file: string, text: string) {
    const tmp = path.join(path.dirname(file), `.tmp-${crypto.randomBytes(6).toString("hex")}-${path.basename(file)}`);
    let fd = null;
    try {
      fd = fs.openSync(tmp, "wx");
      fs.writeSync(fd, Buffer.from(text, "utf8"));
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = null;
      fs.renameSync(tmp, file);
    } catch (err) {
      if (fd !== null) { try { fs.closeSync(fd); } catch (_) { } }
      try { fs.unlinkSync(tmp); } catch (_) { }
      throw err;
    }
  }

  function sweepTemps() {
    let removed = 0;
    const sweepIn = (d: string) => {
      let names;
      try { names = fs.readdirSync(d); } catch (_) { return; }
      for (const name of names) {
        if (!name.startsWith(".tmp-")) continue;
        try { fs.unlinkSync(path.join(d, name)); removed++; } catch (_) { }
      }
    };
    sweepIn(dir);
    let shards: string[];
    try { shards = fs.readdirSync(shaRoot); } catch (_) { shards = []; }
    for (const s of shards) {
      if (/^[0-9a-f]{2}$/.test(s)) sweepIn(path.join(shaRoot, s));
    }
    return removed;
  }

  function init() {
    fs.mkdirSync(shaRoot, { recursive: true });
    const formatFile = path.join(dir, "FORMAT");
    let text;
    try { text = fs.readFileSync(formatFile, "utf8").trim(); } catch (_) { text = null; }
    if (text === null) {
      writeSmallDurableSync(formatFile, FORMAT_VERSION + "\n");
      readOnly = false;
    } else {
      readOnly = text !== FORMAT_VERSION;
    }
    const tempsRemoved = sweepTemps();
    initialised = true;
    return { readOnly, tempsRemoved };
  }

  function ensureInit() {
    if (!initialised) init();
  }

  async function statSize(file: string) {
    try {
      const st = await fsp.stat(file);
      return st.isFile() ? st.size : -1;
    } catch (_) {
      return -1;
    }
  }

  async function has(sha: unknown) {
    if (!isSha256(sha)) return false;
    return (await statSize(blobPath(sha))) >= 0;
  }

  async function matchesFile(file: string, expected: Buffer) {
    if (await statSize(file) !== expected.length) return false;
    let fh = null;
    try {
      fh = await fsp.open(file, "r");
      const chunk = Buffer.alloc(Math.min(COMPARE_CHUNK, expected.length + 1));
      let offset = 0;
      for (;;) {
        const { bytesRead } = await fh.read(chunk, 0, chunk.length, null);
        if (!bytesRead) return offset === expected.length;
        if (!chunk.subarray(0, bytesRead).equals(expected.subarray(offset, offset + bytesRead))) return false;
        offset += bytesRead;
      }
    } catch {
      return false;
    } finally {
      if (fh) { try { await fh.close(); } catch { } }
    }
  }

  function put(sha: unknown, bytes: unknown): Promise<DesktopBlobPutResult> {
    if (!isSha256(sha)) return Promise.resolve({ ok: false, code: "BAD_SHA" });
    const buf = toBuf(bytes);
    if (!buf) return Promise.resolve({ ok: false, code: "BAD_BYTES" });
    if (buf.length > maxBytes) return Promise.resolve({ ok: false, code: "TOO_LARGE" });
    if (hashHex(buf) !== sha) return Promise.resolve({ ok: false, code: "HASH_MISMATCH" });
    return withLock<DesktopBlobPutResult>(sha, async () => {
      ensureInit();
      const target = blobPath(sha);
      if (await matchesFile(target, buf)) return { ok: true, stored: false };
      if (readOnly) return { ok: false, code: "READ_ONLY" };
      const shard = shardDir(sha);
      const tmp = path.join(shard, `.tmp-${crypto.randomBytes(6).toString("hex")}`);
      let fh = null;
      try {
        await fsp.mkdir(shard, { recursive: true });
        fh = await fsp.open(tmp, "wx");
        let off = 0;
        while (off < buf.length) {
          const { bytesWritten } = await fh.write(buf, off, buf.length - off);
          off += bytesWritten;
        }
        await fh.sync();
        await fh.close();
        fh = null;
        if (hooks && typeof hooks.beforeRename === "function") await hooks.beforeRename(tmp);
        await renameRetry(fsp, tmp, target);
      } catch (err) {
        if (fh) { try { await fh.close(); } catch (_) { } }
        try { await fsp.unlink(tmp); } catch (_) { }
        if (await matchesFile(target, buf)) return { ok: true, stored: false };
        const code = err && WRITE_ERROR_CODES.has((err as NodeJS.ErrnoException).code) ? (err as NodeJS.ErrnoException).code as string : "WRITE_FAILED";
        return { ok: false, code };
      }
      await fsyncDirBestEffort(fsp, shard);
      return { ok: true, stored: true };
    });
  }

  function get(sha: unknown) {
    if (!isSha256(sha)) return Promise.resolve(null);
    return withLock(sha, async () => {
      const file = blobPath(sha);
      let buf;
      try {
        buf = await fsp.readFile(file);
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return null;
        throw error;
      }
      if (hashHex(buf) !== sha) {
        try { await fsp.unlink(file); } catch (_) { }
        return null;
      }
      return buf;
    });
  }

  async function missing<T>(shas: readonly T[] | null | undefined): Promise<T[]> {
    const out = [];
    const seen = new Set();
    for (const sha of Array.isArray(shas) ? shas as readonly T[] : []) {
      if (seen.has(sha)) continue;
      seen.add(sha);
      if (!(await has(sha))) out.push(sha);
    }
    return out;
  }

  async function list() {
    const out: string[] = [];
    let shards;
    try { shards = await fsp.readdir(shaRoot); } catch (_) { return out; }
    for (const s of shards) {
      if (!/^[0-9a-f]{2}$/.test(s)) continue;
      let names;
      try { names = await fsp.readdir(path.join(shaRoot, s)); } catch (_) { continue; }
      for (const n of names) if (isSha256(n) && n.slice(0, 2) === s) out.push(n);
    }
    return out;
  }

  function del(sha: unknown) {
    if (!isSha256(sha)) return Promise.resolve(false);
    return withLock(sha, async () => {
      try {
        await fsp.unlink(blobPath(sha));
        return true;
      } catch (_) {
        return false;
      }
    });
  }

  return {
    init,
    sweepTemps,
    has,
    put,
    get,
    missing,
    list,
    delete: del,
    get readOnly() { return readOnly; },
    pathFor: (sha: unknown) => (isSha256(sha) ? blobPath(sha) : null)
  };
}

export type {
  createBlobStore, imageBlobRefusal, isSha256, renameRetry, fsyncDirBestEffort, SHA256_RE,
  MAX_BLOB_BYTES, MAX_IMAGE_BLOB_BYTES, MAX_MISSING_QUERY, FORMAT_VERSION
};

module.exports = {
  createBlobStore,
  renameRetry,
  fsyncDirBestEffort,
  imageBlobRefusal,
  isSha256,
  SHA256_RE,
  MAX_BLOB_BYTES,
  MAX_IMAGE_BLOB_BYTES,
  MAX_MISSING_QUERY,
  FORMAT_VERSION
};
