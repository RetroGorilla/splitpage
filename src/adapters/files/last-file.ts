import type { LocalFileReference } from "../../application/files/local-file-access.ts";
import { randomHexBytes } from "../identity/ids.ts";
import { runningOnDesktop } from "../desktop/desktop-port.ts";

const LAST_FILE_DB = "splitpage-files", LAST_FILE_STORE = "handles", LAST_FILE_KEY = "last";

function openHandleDb(): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>(function (resolve, reject) {
    if (!("indexedDB" in window)) { reject(new Error("no-indexeddb")); return; }
    const req = indexedDB.open(LAST_FILE_DB, 1);
    req.onupgradeneeded = function () { req.result.createObjectStore(LAST_FILE_STORE); };
    req.onsuccess = function () { resolve(req.result); };
    req.onerror = function () { reject(req.error); };
  });
}

const TAB_FILE = "splitpage-tab-file";
const LAST_REVISION = "last-revision";
const MAX_RECENT = 64;

function tabKey(): string | null {
  try {
    const key = window.sessionStorage.getItem(TAB_FILE);
    return key?.startsWith("tab:") ? key : null;
  } catch { return null; }
}

function read<T>(db: IDBDatabase, key: string): Promise<T | null> {
  return new Promise((resolve, reject) => {
    const req: IDBRequest<T | undefined> = db.transaction(LAST_FILE_STORE).objectStore(LAST_FILE_STORE).get(key);
    req.onsuccess = () => { resolve(req.result ?? null); };
    req.onerror = () => { reject(req.error); };
  });
}

function update(db: IDBDatabase, write: (store: IDBObjectStore) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(LAST_FILE_STORE, "readwrite");
    tx.oncomplete = () => { resolve(); };
    tx.onabort = () => { reject(tx.error); };
    write(tx.objectStore(LAST_FILE_STORE));
  });
}

export async function rememberLastFileHandle(handle: LocalFileReference | null | undefined) {
  if (!handle || runningOnDesktop()) return;
  try {
    // why: duplicating a tab copies sessionStorage, so each new choice needs its own immutable key
    const key = "tab:" + Date.now() + ":" + randomHexBytes(16);
    const db = await openHandleDb();
    try {
      await update(db, store => {
        store.put(handle, LAST_FILE_KEY);
        store.put(key, LAST_REVISION);
        store.put(handle, key);
        const keys = store.getAllKeys();
        keys.onsuccess = () => {
          const older = keys.result.filter(k => typeof k === "string" && k.startsWith("tab:") && k !== key);
          for (const expired of older.slice(0, Math.max(0, older.length + 1 - MAX_RECENT))) store.delete(expired);
        };
      });
      window.sessionStorage.setItem(TAB_FILE, key);
    } finally { db.close(); }
  } catch {}
}

export async function forgetLastFileHandle(handle: LocalFileReference) {
  try {
    const db = await openHandleDb();
    try {
      const tab = tabKey();
      const revision = await read<string>(db, LAST_REVISION);
      const saved = tab && await read<LocalFileReference>(db, tab);
      const stored = (saved || await read<LocalFileReference>(db, LAST_FILE_KEY)) as FileSystemFileHandle | null;
      if (!stored?.isSameEntry || !(await stored.isSameEntry(handle as FileSystemFileHandle))) return;
      await update(db, store => {
        if (tab && saved) store.delete(tab);
        if (saved && tab !== revision) return;
        // why: another tab can choose a different project while isSameEntry is pending
        const latest = store.get(LAST_REVISION);
        latest.onsuccess = () => {
          if ((latest.result ?? null) !== revision) return;
          store.delete(LAST_FILE_KEY);
          store.delete(LAST_REVISION);
        };
      });
    } finally { db.close(); }
  } catch {}
}

export async function loadLastFileHandle() {
  try {
    const db = await openHandleDb();
    try {
      const key = tabKey();
      return (key && await read<LocalFileReference>(db, key)) || await read<LocalFileReference>(db, LAST_FILE_KEY);
    } finally { db.close(); }
  } catch { return null; }
}
