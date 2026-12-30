"use strict";

import type * as NodeFsPromises from "node:fs/promises";
import type * as NodePath from "node:path";
import type { createDesktopStateStore } from "./desktop-state.ts";
import type { DesktopFileService, FileKeys } from "./file-service.ts";
import type { SharedFileInfo, SharedFileRecord, SharedFileResult } from "../shared/shared-file-copy.d.ts";

const fsp: typeof NodeFsPromises = require("node:fs/promises");
const path: typeof NodePath = require("node:path");
const { pathKey, createFileKeys, fileFingerprint, writeFileEntry }: DesktopFileService = require("./file-service.ts");

type Store = Pick<ReturnType<typeof createDesktopStateStore>, "read" | "write">;
type Registry = ReturnType<DesktopFileService["createFileRegistry"]>;

// why: Windows shortens .splitpage to .SPL in a file's short name, and that name reaches the same file
const KEPT_COPY_NAME = /\.(splitpage|spl|md)$/i;

function fileInfo(record: SharedFileRecord): SharedFileInfo {
  return { name: path.basename(record.absPath), docId: record.docId, missing: record.missing };
}

function scriptKey(record: SharedFileRecord): string {
  return record.deployment + "/" + record.script;
}

function createSharedFileCopies(store: Store, files: Registry, occupied: (absPath: string) => Promise<boolean>,
  fileKeys: Pick<FileKeys, "known" | "read" | "readAnswered" | "readWithoutLimit" | "markOf" | "placeOf"> = createFileKeys()) {
  const busyKeys = new Map<string, readonly string[]>();
  const landedSincePick = new Map<string, string[]>();
  const busyScripts = new Map<string, Promise<void>>();
  const conflicts = new Map<string, string | null>();
  const pendingFingerprints = new Map<string, string>();
  const handles = new Map<string, { absPath: string; id: string }>();
  const orphans = new Set<string>();
  const changed = { kind: "file-copy-problem", problem: "changed" } as const;
  const unavailable = { kind: "file-copy-problem", problem: "unavailable" } as const;
  const maybeOriginal = { kind: "file-copy-problem", problem: "maybe-original" } as const;
  const none = { kind: "file-copy", file: null } as const;
  const lookup = (name: string) => orphans.has(name) ? undefined
    : store.read().sharedFileCopies?.find(record => scriptKey(record) === name);
  const records = () => store.read().sharedFileCopies?.filter(record => !orphans.has(scriptKey(record))) ?? [];
  const recordOn = (keys: readonly string[]) => records().find(record => fileKeys.known(record.absPath).some(key => keys.includes(key)));
  const recorded = (absPath: string) => records().find(record => pathKey(record.absPath) === pathKey(absPath));
  const forPath = (absPath: string) => recorded(absPath) ?? recordOn(fileKeys.known(absPath));
  const keysReserved = (keys: readonly string[]) => !!recordOn(keys) ||
    [...busyKeys.values()].some(busy => busy.some(key => keys.includes(key)));
  const reserved = (absPath: string) => keysReserved(fileKeys.known(absPath));

  async function stillLinked(record: SharedFileRecord, alias: string): Promise<boolean> {
    await fileKeys.read(record.absPath);
    return forPath(alias)?.docId === record.docId;
  }

  function readRecords() {
    return Promise.all(records().map(async record => ({ record, ...await fileKeys.readAnswered(record.absPath) })));
  }

  async function readIdentities(): Promise<SharedFileRecord[]> {
    return (await readRecords()).filter(({ answered }) => !answered).map(({ record }) => record);
  }

  // why: one file on a share has another real name under each server name, and only its volume and file number agree
  async function compareWithRecords(absPath: string): Promise<{ kept: boolean; unanswered: SharedFileRecord[] }> {
    const before = await fileKeys.markOf(absPath);
    const read = await readRecords();
    // why: a save between two reads changes the file's number or times, so either reading may match
    const after = before && await fileKeys.markOf(absPath);
    // why: some servers report one number for many files, so the size and times must agree as well
    const kept = read.some(({ mark }) => mark && [before, after].some(own => own?.state && own.number === mark.number && own.state === mark.state));
    const unknown = before === undefined || after === undefined;
    return { kept, unanswered: read.filter(({ answered }) => unknown || !answered).map(({ record }) => record) };
  }

  // why: with an original's drive silent, only the chosen file's own name and text can show that it may be that original
  function mayBeOneOf(unanswered: readonly SharedFileRecord[], keys: readonly string[], held: Buffer | null): boolean {
    return !!held && unanswered.some(({ absPath, docId }) => held.includes(docId) ||
      keys.some(key => path.basename(key).toLowerCase() === path.basename(absPath).toLowerCase()));
  }

  async function mayBeOriginal(absPath: string): Promise<"kept" | "maybe" | null> {
    if (!KEPT_COPY_NAME.test(absPath) || !records().length || recorded(absPath)) return null;
    const keys = await fileKeys.readWithoutLimit(absPath);
    try {
      const { kept, unanswered } = await compareWithRecords(absPath);
      if (kept) return "kept";
      return unanswered.length && mayBeOneOf(unanswered, keys, await contentOf(absPath)) ? "maybe" : null;
    } catch { return "maybe"; }
  }

  async function contentOf(absPath: string): Promise<Buffer | null> {
    try { return await fsp.readFile(absPath); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async function fingerprint(absPath: string): Promise<string | null> {
    const held = await contentOf(absPath);
    return held && fileFingerprint(held);
  }

  async function matches(record: SharedFileRecord): Promise<boolean> {
    try {
      await busyScripts.get(scriptKey(record));
      const latest = forPath(record.absPath);
      return !!latest && await fingerprint(record.absPath) === (pendingFingerprints.get(scriptKey(latest)) ?? latest.fingerprint);
    }
    catch { return false; }
  }

  async function sameIdentity(absPath: string, keys: readonly string[]): Promise<boolean> {
    const latest = await fileKeys.readWithoutLimit(absPath);
    return latest.length === keys.length && latest.every(key => keys.includes(key));
  }

  async function status(name: string): Promise<SharedFileResult> {
    const record = lookup(name);
    return record ? { kind: "file-copy", file: fileInfo(record) } : none;
  }

  async function read(name: string): Promise<SharedFileResult> {
    const record = lookup(name);
    if (!record) return none;
    try {
      // why: a script opened again can ask while its last session's write still runs, and would be refused as busy
      await busyScripts.get(name);
      const bytes = await contentOf(record.absPath);
      return { kind: "file-copy-read", bytes, fingerprint: bytes && fileFingerprint(bytes) };
    } catch { return unavailable; }
  }

  async function forget(name: string, canRemove?: () => boolean, orphan = false): Promise<boolean> {
    if (busyScripts.has(name) || canRemove?.() === false) return false;
    if (!store.read().sharedFileCopies?.some(record => scriptKey(record) === name)) return true;
    const result = await store.write(state => {
      if (canRemove?.() === false) return false;
      state.sharedFileCopies = state.sharedFileCopies?.filter(record => scriptKey(record) !== name) ?? [];
    });
    if (result) {
      conflicts.delete(name);
      pendingFingerprints.delete(name);
      handles.delete(name);
      orphans.delete(name);
    } else if (orphan && canRemove?.() !== false) orphans.add(name);
    return result;
  }

  async function releaseOrphan(name: string, canRemove?: () => boolean): Promise<boolean> {
    let write = busyScripts.get(name);
    while (write && canRemove?.() !== false) {
      await write;
      write = busyScripts.get(name);
    }
    return forget(name, canRemove, true);
  }

  async function write(name: string, data: Uint8Array, missing: number, mode: "check" | "overwrite" | "new" | "export", docId: string,
    pick: () => Promise<string | null>, readFrom?: string | null): Promise<SharedFileResult> {
    const record = lookup(name);
    if (!record) return none;
    const newFile = mode === "new" || mode === "export";
    if (busyScripts.has(name) || (newFile ? docId === record.docId : docId !== record.docId)) return unavailable;
    let finish = () => {};
    busyScripts.set(name, new Promise<void>(resolve => { finish = resolve; }));
    try {
      const absPath = newFile ? await pick() : record.absPath;
      if (!absPath || !path.isAbsolute(absPath)) return unavailable;
      // why: the remembered real name may be out of date, so before the wait only the name as written can refuse
      if (newFile && recorded(absPath)) return unavailable;
      const landed: string[] = [];
      if (newFile) landedSincePick.set(name, landed);
      // why: the person agreed to replace what the file held when they picked it, not what lands there during the waits below
      const atPick = newFile ? await contentOf(absPath) : null;
      // why: another name can lead to the original, which a new copy or an export must never replace
      const keys = await (newFile ? fileKeys.readWithoutLimit(absPath) : fileKeys.read(absPath));
      const place = newFile ? await fileKeys.placeOf(absPath) : null;
      const reserving = place ? [...keys, place] : keys;
      if (newFile && (keysReserved(reserving) || reserving.some(key => landed.includes(key)))) return unavailable;
      busyKeys.set(name, reserving);
      // why: read after reserving, so a copy finished meanwhile is on record; a drive just woken gives its real name too
      const { kept, unanswered } = newFile ? await compareWithRecords(absPath) : { kept: false, unanswered: [] };
      if (newFile && (kept || recordOn(keys))) return unavailable;
      const taken = await occupied(absPath);
      if (newFile && taken) return unavailable;
      const held = newFile ? atPick : await contentOf(absPath);
      if (mayBeOneOf(unanswered, keys, held)) return maybeOriginal;
      const observed = held && fileFingerprint(held);
      const allowed = newFile || observed === (pendingFingerprints.get(name) ?? record.fingerprint) ||
        (mode === "overwrite" && conflicts.has(name) && observed === conflicts.get(name));
      if (!allowed) {
        conflicts.set(name, observed);
        return changed;
      }
      // why: the text to write holds what was read from the file, so it may only replace the bytes that were read
      if (!newFile && readFrom !== undefined && readFrom !== observed) return { kind: "file-copy-stale" };
      const buffer = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
      const digest = fileFingerprint(buffer);
      let lastModified: number | undefined;
      if (observed !== digest) {
        const result = await writeFileEntry(absPath, buffer, undefined, async () => {
          // why: a folder link can be pointed at the original after the check above, and only its real name shows that
          if (newFile && !await sameIdentity(absPath, keys)) throw unavailable;
          // why: the real name can take long on a slow drive, so an outside edit made meanwhile must still be seen
          const before = await fingerprint(absPath);
          if (before !== observed) {
            if (!newFile) conflicts.set(name, before);
            throw newFile ? unavailable : changed;
          }
        });
        if (!newFile) pendingFingerprints.set(name, digest);
        // why: the write replaces a link at this path with a file of its own, so its old target is another file now
        await fileKeys.read(absPath);
        lastModified = result.lastModified;
      } else if (newFile && !await sameIdentity(absPath, keys)) return unavailable;
      for (const seen of landedSincePick.values()) seen.push(...reserving);
      const readback = await fingerprint(absPath);
      if (readback !== digest) {
        if (!newFile) conflicts.set(name, readback);
        return newFile ? unavailable : changed;
      }
      lastModified ??= Math.floor((await fsp.stat(absPath)).mtimeMs);
      const updated = { ...record, absPath, docId, fingerprint: digest, missing };
      if (mode !== "export" && (record.fingerprint !== digest || record.missing !== missing || record.absPath !== absPath)) {
        const persisted = await store.write(state => {
          state.sharedFileCopies = state.sharedFileCopies?.map(copy => scriptKey(copy) === name ? updated : copy) ?? [];
        });
        if (!persisted) return unavailable;
      }
      if (mode !== "export") {
        conflicts.delete(name);
        pendingFingerprints.delete(name);
      }
      const existing = handles.get(name);
      const id = existing?.absPath === absPath ? existing.id : files.register(absPath);
      if (mode !== "export") handles.set(name, { absPath, id });
      files.rememberBytes(id, buffer);
      return { kind: "file-copy-written", file: fileInfo(updated), id, lastModified };
    } catch (error) { return error === changed ? changed : unavailable; }
    finally {
      busyKeys.delete(name);
      landedSincePick.delete(name);
      busyScripts.delete(name);
      finish();
    }
  }

  return { lookup, recorded, forPath, reserved, mayBeOriginal, stillLinked, readIdentities, matches, status, read, forget, releaseOrphan, write };
}

export type { createSharedFileCopies };
module.exports = { createSharedFileCopies };
