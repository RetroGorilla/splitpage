import { sha256Bytes } from "../../core/document/ids.ts";
import { lockFile } from "./file-lock.ts";

export interface FileWritable {
  readonly write: (body: unknown) => Promise<unknown>;
  readonly close: () => Promise<unknown>;
  readonly abort?: () => Promise<unknown>;
}

export interface FileHandle {
  readonly name: string;
  readonly createWritable: () => Promise<FileWritable>;
  readonly getFile: () => Promise<{ readonly lastModified: number; readonly size?: number; readonly text?: () => Promise<string>; readonly arrayBuffer?: () => Promise<ArrayBuffer> }>;
}

export type FileTarget<H extends FileHandle> =
  | { readonly kind: "handle"; readonly handle: H; readonly picked: boolean }
  | { readonly kind: "download" };

export type PickedTarget<H extends FileHandle> = FileTarget<H> | { readonly kind: "cancelled" };

export interface SaveDialogs<H extends FileHandle> {
  readonly desktop: (() => Promise<H | null>) | null;
  readonly browser: (() => Promise<H>) | null;
}

export interface Written {
  readonly lastModified: number | null;
}

const CANCELLED = Object.freeze({ kind: "cancelled" as const });
const DOWNLOAD = Object.freeze({ kind: "download" as const });

export function isAbort(error: unknown): boolean {
  return !!error && typeof error === "object" && (error as { name?: unknown }).name === "AbortError";
}

function refusedWithoutClick(error: unknown): boolean {
  const { name, message } = (error ?? {}) as { readonly name?: unknown; readonly message?: unknown };
  return name === "SecurityError" && /user gesture/i.test(String(message));
}

// why: only the picker's abort is the writer's own choice, so an aborted write is a failed save
async function unaborted<T>(step: Promise<T>): Promise<T> {
  try {
    return await step;
  } catch (error) {
    if (isAbort(error)) throw new Error("the browser blocked the file", { cause: error });
    throw error;
  }
}

export function existingTarget<H extends FileHandle>(handle: H): FileTarget<H> {
  return Object.freeze({ kind: "handle", handle: handle, picked: false });
}

export async function pickTarget<H extends FileHandle>(dialogs: SaveDialogs<H>): Promise<PickedTarget<H>> {
  try {
    if (dialogs.desktop) {
      const chosen = await dialogs.desktop();
      return chosen ? Object.freeze({ kind: "handle", handle: chosen, picked: true }) : CANCELLED;
    }
    if (dialogs.browser) return Object.freeze({ kind: "handle", handle: await dialogs.browser(), picked: true });
  } catch (error) {
    if (isAbort(error)) return CANCELLED;
    // why: a copy that waited for an earlier save asks for the picker long after the click, which a browser refuses
    if (refusedWithoutClick(error)) throw new Error("the browser only opens the file picker right after a click, so try again", { cause: error });
    throw error;
  }
  return DOWNLOAD;
}

function stampOf(closed: unknown): number | null {
  if (!closed || typeof closed !== "object") return null;
  const stamp = (closed as { lastModified?: unknown }).lastModified;
  return typeof stamp === "number" && Number.isFinite(stamp) ? stamp : null;
}

async function abandonWrite(writable: FileWritable): Promise<null> {
  try { await writable.abort?.(); } catch {}
  return null;
}

async function settled(writable: FileWritable, settle: (() => Promise<void>) | undefined): Promise<void> {
  try {
    await settle?.();
  } catch (error) {
    await abandonWrite(writable);
    throw error;
  }
}

export async function writeToHandle(handle: FileHandle, body: unknown, stillSaving?: () => boolean, settle?: () => Promise<void>, closing?: () => void,
  unchanged?: () => Promise<boolean>, keepWaiting?: () => boolean): Promise<Written | "busy" | null> {
  // why: this can show the browser's permission prompt, so no lock may be held yet
  const writable = await unaborted(handle.createWritable());
  await settled(writable, settle);
  if (stillSaving?.() === false) return abandonWrite(writable);
  await unaborted(writable.write(body));
  const release = await lockFile(handle, undefined, undefined, keepWaiting);
  try {
    await settled(writable, settle);
    if (stillSaving?.() === false) return await abandonWrite(writable);
    if (release === "busy") {
      await abandonWrite(writable);
      return "busy";
    }
    if (unchanged && (!(await unchanged()) || stillSaving?.() === false)) return await abandonWrite(writable);
    closing?.();
    const stamped = stampOf(await unaborted(writable.close()));
    if (stamped !== null) return Object.freeze({ lastModified: stamped });
    try {
      // why: read under the lock, or another tab's write could give its stamp to this one
      return Object.freeze({ lastModified: (await handle.getFile()).lastModified });
    } catch {
      return Object.freeze({ lastModified: null });
    }
  } finally {
    if (typeof release === "function") release();
  }
}

export async function sameFile(a: object, b: object): Promise<boolean> {
  if (a === b) return true;
  const check = (a as { readonly isSameEntry?: unknown }).isSameEntry;
  if (typeof check !== "function") return false;
  try {
    return (await check.call(a, b)) === true;
  } catch {
    return true;
  }
}

function versionOf(file: object): string {
  const { lastModified, size } = file as { readonly lastModified: number; readonly size?: number };
  return lastModified + ":" + (size ?? 0);
}

function unreadVersion(error: unknown): string {
  return error && (error as { readonly name?: unknown }).name === "NotFoundError" ? "none" : "unknown";
}

export async function fileVersion(handle: object): Promise<string> {
  const stat = (handle as { readonly stat?: unknown }).stat;
  try {
    if (typeof stat === "function") {
      const found = await stat.call(handle) as { readonly lastModified: number; readonly size: number } | null;
      return found ? found.lastModified + ":" + found.size : "none";
    }
    return versionOf(await (handle as Pick<FileHandle, "getFile">).getFile());
  } catch (error) {
    return unreadVersion(error);
  }
}

async function contentHash(buffer: ArrayBuffer): Promise<string> {
  const bytes = new Uint8Array(buffer);
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return sha256Bytes(bytes);
  const digest = new Uint8Array(await subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function needsNoBytes(version: string, matching?: string): boolean {
  if (version === "none" || version === "unknown" || version.endsWith(":0")) return true;
  return !!matching && matching.split(":")[1] !== version.split(":")[1];
}

async function hashed(version: string, file: { readonly arrayBuffer?: () => Promise<ArrayBuffer> }): Promise<string> {
  return file.arrayBuffer ? version + ":" + await contentHash(await file.arrayBuffer()) : "unknown";
}

export async function fileFingerprint(handle: object, matching?: string): Promise<string> {
  const read = () => (handle as Pick<FileHandle, "getFile">).getFile();
  try {
    if (typeof (handle as { readonly stat?: unknown }).stat !== "function") {
      const file = await read();
      const version = versionOf(file);
      return needsNoBytes(version, matching) ? version : await hashed(version, file);
    }
    // why: stat and bytes are two reads, so only an unchanged version around the bytes describes one state
    let version = await fileVersion(handle);
    for (let attempt = 0; attempt < 2; attempt++) {
      if (needsNoBytes(version, matching)) return version;
      const found = await hashed(version, await read());
      const after = await fileVersion(handle);
      if (after === version) return found;
      version = after;
    }
    return "unknown";
  } catch (error) {
    return unreadVersion(error);
  }
}

function tell(handle: object, name: "holdSave" | "releasePick"): void {
  const method = (handle as { readonly [K in typeof name]?: unknown })[name];
  try {
    if (typeof method === "function") method.call(handle);
  } catch { }
}

export function holdSave(handle: object): void {
  tell(handle, "holdSave");
}

export function releasePick(handle: object): void {
  tell(handle, "releasePick");
}

function hasFileTimestamp(lastModified: number | null | undefined): boolean {
  return Boolean(lastModified);
}

export async function holdsWrite(handle: Pick<FileHandle, "getFile">, body: string, lastModified: number | null): Promise<boolean> {
  if (!hasFileTimestamp(lastModified)) return false;
  try {
    const file = await handle.getFile();
    if (file.lastModified !== lastModified || typeof file.text !== "function") return false;
    return (await file.text()) === body;
  } catch {
    return false;
  }
}

export type FileCheck =
  | { readonly ok: true; readonly size?: number }
  | { readonly ok: false; readonly current: { readonly lastModified: number } | null }
  | { readonly ok: false; readonly current: null; readonly denied: true };

function permissionRefused(error: unknown): boolean {
  const name = !!error && typeof error === "object" ? (error as { name?: unknown }).name : null;
  return name === "NotAllowedError" || name === "SecurityError";
}

export async function checkFileConflict(handle: Partial<Pick<FileHandle, "getFile">> | null | undefined, lastModified: number | null | undefined,
  size?: number): Promise<FileCheck> {
  if (!hasFileTimestamp(lastModified)) return { ok: true };
  let current: Awaited<ReturnType<FileHandle["getFile"]>>;
  try {
    current = await (handle as Pick<FileHandle, "getFile">).getFile();
  } catch (error) {
    if (permissionRefused(error)) return { ok: false, current: null, denied: true };
    return { ok: false, current: null };
  }
  if ((hasFileTimestamp(current.lastModified) && current.lastModified !== lastModified) || (size !== undefined && current.size !== size)) {
    return { ok: false, current: current };
  }
  return current.size === undefined ? { ok: true } : { ok: true, size: current.size };
}
