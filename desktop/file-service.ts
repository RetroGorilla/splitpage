"use strict";

import type { DesktopNativePath, DesktopNativeFsPromises } from "./native-inputs.d.ts";

import type * as NodeFs from "node:fs";
import type * as NodeCrypto from "node:crypto";
import type * as NodeUrl from "node:url";

const path: DesktopNativePath = require("node:path");
const fs: typeof NodeFs = require("node:fs");
const fsp: DesktopNativeFsPromises = require("node:fs/promises");
const crypto: typeof NodeCrypto = require("node:crypto");
const { fileURLToPath }: Pick<typeof NodeUrl, "fileURLToPath"> = require("node:url");

// why: a write to a stalled drive holds a file thread until it ends, and four of them would hold back every crash draft
process.env.UV_THREADPOOL_SIZE ||= "32";

const OPENABLE_EXTENSIONS = [".splitpage", ".md", ".html", ".htm", ".docx", ".txt", ".csv"];

const RENAME_RETRY_CODES = new Set<string | undefined>(["EPERM", "EACCES", "EBUSY"]);
const RENAME_ATTEMPTS = 5;
const RENAME_RETRY_MS = 20;
const REAL_PATH_LIMIT_MS = 1000;

type RefusedLaunchFile = { name: string; reason: "missing" | "unsupported" | "unreachable" };

// why: the Linux app entry takes %U, so a file manager may hand a file over as its file: address
function launchPathOf(argument: string): string {
  if (!/^file:\/\//i.test(argument)) return argument;
  try { return fileURLToPath(argument); } catch { return argument; }
}

function filesToOpenFrom(list: string[], baseDir: string) {
  const files: string[] = [];
  const refused: RefusedLaunchFile[] = [];
  for (const argument of list) {
    if (argument.startsWith("-")) continue;
    const item = launchPathOf(argument);
    const name = path.basename(item);
    const ext = path.extname(item).toLowerCase();
    if (!OPENABLE_EXTENSIONS.includes(ext)) { refused.push({ name, reason: "unsupported" }); continue; }
    const abs = path.resolve(baseDir, item);
    let isFile;
    try { isFile = fs.statSync(abs).isFile(); }
    catch { refused.push({ name, reason: "missing" }); continue; }
    if (isFile) files.push(abs);
    else refused.push({ name, reason: "unsupported" });
  }
  return { files, refused };
}

function pathKey(absPath: unknown, platform: string = process.platform) {
  const resolved = path.resolve(absPath);
  return platform === "win32" ? resolved.toLowerCase() : resolved;
}

type DiskPath = { real: string; isNew: boolean; found: boolean };

async function diskPathOf(given: string): Promise<DiskPath> {
  let isNew = false;
  try { return { real: await fsp.realpath(given), isNew, found: true }; }
  catch (error) { isNew = (error as NodeJS.ErrnoException | null)?.code === "ENOENT"; }
  try { return { real: path.join(await fsp.realpath(path.dirname(given)), path.basename(given)), isNew, found: false }; }
  catch { return { real: given, isNew, found: false }; }
}

type FileMark = { number: string; state: string | null };

// why: a server may report no number or zero, which proves nothing, so such files are told apart by name alone
async function fileMark(absPath: string): Promise<FileMark | null> {
  const { dev, ino, size, mtimeNs, birthtimeNs } = await fsp.stat(absPath, { bigint: true });
  return dev && ino ? { number: dev + ":" + ino, state: mtimeNs ? [size, mtimeNs, birthtimeNs].join(":") : null } : null;
}

async function inTime<T>(answer: Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      answer,
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), REAL_PATH_LIMIT_MS); })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function mountFoldersOf(platform: string): string[] {
  if (platform === "win32") return [];
  if (platform === "darwin") return ["/Volumes"];
  return ["/mnt", "/media", "/run/media", "/run/user/" + process.getuid?.() + "/gvfs"];
}

// why: an unmounted drive leaves no mount point, or an empty one, and both look like a deleted file on a working disk
async function onMountedDrive(folder: string, missing: string, mountFolders: readonly string[]): Promise<boolean> {
  const mounts = mountFolders.map(each => path.resolve(each)).find(each => missing.startsWith(each + path.sep));
  if (!mounts) return true;
  try { return (await fsp.stat(folder)).dev !== (await fsp.stat(mounts)).dev; }
  catch { return false; }
}

// why: an offline drive can also say that a file is not there, and only a folder that answers makes that true
async function isGone(given: string, mountFolders: readonly string[]): Promise<boolean> {
  for (let part = given, folder = path.dirname(part); folder !== part; part = folder, folder = path.dirname(part)) {
    let real: string;
    try { real = await fsp.realpath(folder); } catch { continue; }
    try { await fsp.lstat(part); return false; }
    catch (error) { if ((error as NodeJS.ErrnoException | null)?.code !== "ENOENT") return false; }
    return onMountedDrive(real, path.join(real, path.relative(folder, given)), mountFolders);
  }
  return false;
}

function createFileKeys(platform: string = process.platform, mountFolders: readonly string[] = mountFoldersOf(platform)) {
  const realKeys = new Map<string, string>();
  const openReads = new Map<string, Promise<DiskPath>>();
  const openMarks = new Map<string, Promise<FileMark | null>>();

  // why: a request to a silent drive holds a file thread until it ends, so asking again must not start another
  function joined<T>(open: Map<string, Promise<T>>, given: string, ask: (given: string) => Promise<T>): Promise<T> {
    const asked = open.get(given) ?? ask(given).finally(() => open.delete(given));
    open.set(given, asked);
    return asked;
  }

  function remember(given: string, realPath: string): void {
    const key = pathKey(given, platform);
    const real = pathKey(realPath, platform);
    if (real === key) realKeys.delete(key);
    else realKeys.set(key, real);
  }

  function known(absPath: unknown): string[] {
    const key = pathKey(absPath, platform);
    const real = realKeys.get(key);
    return real === undefined ? [key] : [key, real];
  }

  // why: this blocks, so it is only for a path a stat has just reached; an offline drive never gets here
  function reached(absPath: string): void {
    try { remember(absPath, fs.realpathSync.native(absPath)); } catch { }
  }

  function resolveFile(absPath: unknown): string | null {
    if (typeof absPath !== "string") return null;
    try {
      if (!fs.statSync(absPath).isFile()) return null;
      const resolved = path.resolve(absPath);
      reached(resolved);
      return resolved;
    } catch { return null; }
  }

  async function readAnswered(absPath: string): Promise<{ keys: string[]; answered: boolean; mark?: FileMark }> {
    const given = path.resolve(absPath);
    const disk = joined(openReads, given, diskPathOf);
    const reported: { mark?: FileMark } = {};
    const answer = disk.then(async ({ found, isNew }) => {
      if (!found) return isNew && isGone(given, mountFolders);
      try {
        const mark = await joined(openMarks, given, fileMark);
        if (mark) reported.mark = mark;
        return true;
      }
      catch (error) { return (error as NodeJS.ErrnoException | null)?.code === "ENOENT"; }
    });
    const [found, answered] = await Promise.all([inTime(disk), inTime(answer)]);
    return { keys: found ? keysOf(given, found) : known(given), answered: answered === true, ...reported };
  }

  async function read(absPath: string): Promise<string[]> {
    const given = path.resolve(absPath);
    const found = await inTime(diskPathOf(given));
    return found ? keysOf(given, found) : known(given);
  }

  async function readWithoutLimit(absPath: string): Promise<string[]> {
    const given = path.resolve(absPath);
    return keysOf(given, await diskPathOf(given));
  }

  // why: undefined means no answer in time, which leaves open what null rules out: that the file has a number
  async function markOf(absPath: string): Promise<FileMark | null | undefined> {
    const answer = await inTime(joined(openMarks, path.resolve(absPath), fileMark).then(mark => ({ mark }),
      (error: NodeJS.ErrnoException | null) => error?.code === "ENOENT" ? { mark: null } : null));
    return answer?.mark;
  }

  // why: a file that does not exist yet has no number, so its folder's number and its name stand for it
  async function placeOf(absPath: string): Promise<string | null> {
    const folder = (await markOf(path.dirname(absPath)))?.number;
    const name = path.basename(absPath);
    return folder ? folder + "/" + (platform === "win32" || platform === "darwin" ? name.toLowerCase() : name) : null;
  }

  function keysOf(given: string, found: DiskPath): string[] {
    remember(given, found.real);
    if (platform !== "darwin" || !found.isNew) return known(given);
    // why: a usual macOS disk has one file for both spellings, but a file that exists is known by its real name alone
    return [...known(given), "new:" + path.join(path.dirname(found.real), path.basename(found.real).toLowerCase())];
  }

  async function same(a: string, b: string): Promise<boolean> {
    if (pathKey(a, platform) === pathKey(b, platform)) return true;
    const [first, second] = await Promise.all([read(a), read(b)]);
    return first.some((key) => second.includes(key));
  }

  return { known, reached, resolveFile, read, readAnswered, readWithoutLimit, markOf, placeOf, same };
}

type FileKeys = ReturnType<typeof createFileKeys>;

function createFileRegistry() {
  const paths = new Map<string, unknown>();
  const fingerprints = new Map<string, string>();
  return {
    register(absPath: unknown) {
      const id = crypto.randomBytes(16).toString("hex");
      paths.set(id, absPath);
      return id;
    },
    pathOf(id: string) {
      return paths.get(id);
    },
    rememberBytes(id: string, bytes: Uint8Array) {
      fingerprints.set(id, fileFingerprint(bytes));
    },
    fingerprint(id: string) {
      return fingerprints.get(id);
    }
  };
}

function fileFingerprint(bytes: Uint8Array): string {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

async function readFileEntry(id: string, absPath: unknown) {
  const stat = await fsp.stat(absPath);
  const buf = await fsp.readFile(absPath);
  return {
    id,
    name: path.basename(absPath),
    lastModified: Math.floor(stat.mtimeMs),
    size: stat.size,
    bytes: new Uint8Array(buf)
  };
}

function toBuffer(data: unknown) {
  if (typeof data === "string") return Buffer.from(data, "utf8");
  if (data instanceof Uint8Array) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  throw new Error("writeFile: unsupported data type");
}

async function targetStamp(absPath: unknown) {
  try {
    const stat = await fsp.stat(absPath);
    return stat.size + ":" + stat.mtimeMs;
  } catch {
    return null;
  }
}

async function renameRetry(io: Pick<typeof fsp, "rename">, from: string, to: unknown, beforeTry?: () => void | Promise<void>) {
  const stamp = await targetStamp(to);
  let failed: unknown;
  for (let attempt = 1; ; attempt++) {
    if (beforeTry) await beforeTry();
    if (attempt > 1 && await targetStamp(to) !== stamp) throw failed;
    try {
      await io.rename(from, to);
      return;
    } catch (err) {
      if (attempt >= RENAME_ATTEMPTS || !err || !RENAME_RETRY_CODES.has((err as NodeJS.ErrnoException).code)) throw err;
      failed = err;
      await new Promise((r) => setTimeout(r, RENAME_RETRY_MS));
    }
  }
}

async function atomicWrite(absPath: unknown, buffer: Buffer, io: Pick<typeof fsp, "open" | "rename" | "unlink"> = fsp,
  beforeRename?: () => void | Promise<void>) {
  const dir = path.dirname(absPath);
  const tmp = path.join(dir, `.${path.basename(absPath)}.tmp-${crypto.randomBytes(6).toString("hex")}`);
  const fh = await io.open(tmp, "wx");
  try {
    try {
      await fh.writeFile(buffer);
      await fh.sync();
    } finally {
      await fh.close();
    }
    await renameRetry(io, tmp, absPath, beforeRename);
  } catch (err) {
    await io.unlink(tmp).catch(() => {});
    throw err;
  }
}

const landing = new Set<Promise<void>>();

function filesLanding(): Promise<unknown> | null {
  return landing.size ? Promise.allSettled(landing) : null;
}

async function writeFileEntry(absPath: unknown, buffer: Buffer, io: Pick<typeof fsp, "open" | "rename" | "unlink" | "stat"> = fsp,
  beforeRename?: () => void | Promise<void>) {
  const write = atomicWrite(absPath, buffer, io, beforeRename);
  landing.add(write);
  try {
    await write;
  } finally {
    landing.delete(write);
  }
  try {
    const stat = await io.stat(absPath);
    return { lastModified: Math.floor(stat.mtimeMs), size: stat.size };
  } catch {
    // why: the rename already landed, so a failed stat must not report the save as failed
    return { size: buffer.length };
  }
}

export type { RefusedLaunchFile, FileKeys, filesToOpenFrom, pathKey, createFileKeys, createFileRegistry, fileFingerprint, readFileEntry, toBuffer, atomicWrite, writeFileEntry, filesLanding };

export type DesktopFileService = {
  filesToOpenFrom: typeof filesToOpenFrom;
  pathKey: typeof pathKey;
  createFileKeys: typeof createFileKeys;
  createFileRegistry: typeof createFileRegistry;
  fileFingerprint: typeof fileFingerprint;
  readFileEntry: typeof readFileEntry;
  toBuffer: typeof toBuffer;
  atomicWrite: typeof atomicWrite;
  writeFileEntry: typeof writeFileEntry;
  filesLanding: typeof filesLanding;
};

module.exports = {
  filesToOpenFrom,
  pathKey,
  createFileKeys,
  createFileRegistry,
  fileFingerprint,
  readFileEntry,
  toBuffer,
  atomicWrite,
  writeFileEntry,
  filesLanding
};
