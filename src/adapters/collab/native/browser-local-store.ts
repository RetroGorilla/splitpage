import { readNativeMembership } from "../../../../shared/native-membership.ts";
import { createRelayAccountClient, readStoredRelayAccount } from "../../../../shared/relay-account.ts";
import type { StoredRelayAccount } from "../../../../shared/relay-account.ts";
import type { NativeMembershipRecord } from "../../../../shared/native-replica.d.ts";
import type { NativeReplicaEntry } from "../../../../shared/native-replica.d.ts";
import { readSharedScriptCatalogueEntry, sharedScriptKey } from "../../../../shared/shared-script.ts";
import type { SharedScriptCatalogueStorage } from "../../../application/collaboration/shared-script-catalogue.ts";
import { attachNativeLocalStore, nativeLocalStoreFailure } from "./local-store.ts";
import type { NativeLocalStore, NativeLocalStoreFailure, NativeLocalStoreOpen, NativeReplicaConnection } from "./local-store.ts";

const DATABASE = "splitpage-native-replica-log";
const DATABASE_VERSION = 4;
const REPLICAS = "replicas";
const MEMBERSHIPS = "memberships";
const INVITATIONS = "invitations";
const JOURNALS = "journals";
const CATALOGUE = "shared-script-catalogue";
const OPEN_TIMEOUT_MS = 2000;
declare const SPLITPAGE_TEST_HOOKS: boolean | undefined;
export type BrowserOwnerSharing = (operation: string, name: string, address: string, membership: NativeMembershipRecord,
  password?: string) => Promise<NativeMembershipRecord>;

interface BrowserLocalStorePorts {
  readonly indexedDB?: IDBFactory;
  readonly locks?: Pick<LockManager, "request">;
  readonly storage?: Pick<StorageManager, "persist">;
  readonly manage?: BrowserOwnerSharing;
}

interface ReplicaEntry extends NativeReplicaEntry {
  readonly name: string;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function acquire(locks: Pick<LockManager, "request">, name: string): Promise<(() => Promise<void>) | null> {
  return new Promise((resolve, reject) => {
    const hold = deferred<undefined>();
    const released = locks.request(`${DATABASE}:${name}`, { ifAvailable: true }, lock => {
      resolve(lock ? async () => { hold.resolve(undefined); await released; } : null);
      return lock ? hold.promise : undefined;
    });
    void released.catch(reject);
  });
}

export async function heldBrowserReplicas(
  locks: Pick<LockManager, "query"> | undefined = globalThis.navigator?.locks
): Promise<Set<string>> {
  const prefix = `${DATABASE}:`;
  const held = (await locks?.query())?.held ?? [];
  return new Set(held.flatMap(lock => lock.name?.startsWith(prefix) ? [lock.name.slice(prefix.length)] : []));
}

function openDatabase(factory: IDBFactory, name = DATABASE, version = DATABASE_VERSION): Promise<IDBDatabase | NativeLocalStoreFailure> {
  return new Promise((resolve, reject) => {
    const request = factory.open(name, version);
    let refused = false;
    // why: an open queued behind another connection's blocked upgrade or delete gets no blocked event of its own
    const timer = setTimeout(refuse, OPEN_TIMEOUT_MS);
    function refuse(): void {
      refused = true;
      clearTimeout(timer);
      resolve({ kind: "failed", reason: "blocked" });
    }
    request.onblocked = refuse;
    request.onupgradeneeded = event => {
      if (refused) { request.transaction?.abort(); return; }
      if (name === ACCOUNT_DATABASE || name === SHARE_DATABASE) {
        request.result.createObjectStore(name === ACCOUNT_DATABASE ? ACCOUNT_RECORDS : SHARE_RECORDS);
        return;
      }
      if (event.oldVersion < 1) request.result.createObjectStore(REPLICAS, { keyPath: ["name", "generation"] });
      if (event.oldVersion < 2) {
        request.result.createObjectStore(MEMBERSHIPS);
        request.result.createObjectStore(INVITATIONS);
      }
      if (event.oldVersion < 3) request.result.createObjectStore(JOURNALS);
      if (event.oldVersion < 4) request.result.createObjectStore(CATALOGUE);
    };
    request.onerror = () => { clearTimeout(timer); reject(request.error); };
    request.onsuccess = () => {
      clearTimeout(timer);
      if (refused) request.result.close();
      else resolve(request.result);
    };
  });
}

const ACCOUNT_DATABASE = "splitpage-relay-accounts";
const ACCOUNT_RECORDS = "credentials";
const SHARE_DATABASE = "splitpage-share-creations";
const SHARE_RECORDS = "creations";

async function databaseExists(factory: IDBFactory, name: string): Promise<boolean> {
  return typeof factory.databases !== "function" || (await factory.databases()).some(db => db.name === name);
}

async function useStore<T>(factory: IDBFactory | undefined, name: string, store: string, mode: "readonly" | "readwrite",
  action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  if (!factory) throw new Error("Browser storage is unavailable.");
  const opened = await openDatabase(factory, name, 1);
  if ("kind" in opened) throw new Error("Browser storage could not open.");
  try { return await transaction(opened, [store], mode, tx => action(tx.objectStore(store))); }
  finally { opened.close(); }
}

export async function readBrowserRelayAccount(key: string, factory: IDBFactory | undefined = globalThis.indexedDB): Promise<StoredRelayAccount | null> {
  if (!factory || !await databaseExists(factory, ACCOUNT_DATABASE)) return null;
  const value: unknown = await useStore(factory, ACCOUNT_DATABASE, ACCOUNT_RECORDS, "readonly", store => store.get(key));
  return value === undefined ? null : readStoredRelayAccount(value);
}

export function createBrowserShareJournal(factory: IDBFactory | undefined = globalThis.indexedDB) {
  const access = <T>(mode: "readonly" | "readwrite", action: (store: IDBObjectStore) => IDBRequest<T>) =>
    useStore(factory, SHARE_DATABASE, SHARE_RECORDS, mode, action);
  return {
    async list(): Promise<unknown[]> {
      if (!factory || !await databaseExists(factory, SHARE_DATABASE)) return [];
      return await access<unknown[]>("readonly", store => store.getAll());
    },
    async put(id: string, entry: object): Promise<void> { await access("readwrite", store => store.put(entry, id)); },
    async delete(id: string): Promise<void> { await access("readwrite", store => store.delete(id)); }
  };
}

export function createBrowserRelayAccount(ports: {
  indexedDB?: IDBFactory;
  locks?: Pick<LockManager, "request">;
  request?: typeof fetch;
} = {}) {
  const factory = ports.indexedDB ?? globalThis.indexedDB;
  const access = <T>(mode: "readonly" | "readwrite", action: (store: IDBObjectStore) => IDBRequest<T>) =>
    useStore(factory, ACCOUNT_DATABASE, ACCOUNT_RECORDS, mode, action);
  return createRelayAccountClient({
    read: key => readBrowserRelayAccount(key, factory),
    async save(key, record) {
      await access("readwrite", store => store.put(record, key));
    },
    async erase(key) {
      await access("readwrite", store => store.delete(key));
    }
  }, {
    parse: URL.parse, timeout: () => AbortSignal.timeout(15_000), request: ports.request ?? ((...args) => fetch(...args)),
    locks: ports.locks ?? globalThis.navigator?.locks,
    ...(typeof SPLITPAGE_TEST_HOOKS !== "undefined" && SPLITPAGE_TEST_HOOKS && {
      allowHttp: (url: { readonly hostname: string }) => url.hostname === "127.0.0.1"
    })
  });
}

function transaction<T>(database: IDBDatabase, stores: string[], mode: "readonly" | "readwrite", run: (tx: IDBTransaction) => IDBRequest<T>, signal?: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const tx = database.transaction(stores, mode, { durability: "strict" });
    const cancel = () => {
      try { tx.abort(); } catch (error) {
        if (!(error instanceof DOMException && error.name === "InvalidStateError")) throw error;
      }
    };
    const settled = () => { signal?.removeEventListener("abort", cancel); };
    try {
      const request = run(tx);
      tx.oncomplete = () => { settled(); resolve(request.result); };
      tx.onabort = () => { settled(); reject(tx.error ?? request.error); };
      signal?.addEventListener("abort", cancel, { once: true });
      if (signal?.aborted) cancel();
    } catch (error) {
      // why: a synchronous put failure must roll back a checkpoint's earlier delete request
      tx.abort();
      reject(error);
    }
  });
}

function transact<T>(database: IDBDatabase, mode: "readonly" | "readwrite", run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return transaction(database, [REPLICAS], mode, tx => run(tx.objectStore(REPLICAS)));
}

function replicaRange(name: string, through = Number.MAX_SAFE_INTEGER): IDBKeyRange {
  return IDBKeyRange.bound([name, 0], [name, through]);
}

function write(database: IDBDatabase, entry: ReplicaEntry): Promise<IDBValidKey> {
  const { journal, ...storedEntry } = entry;
  if (journal) {
    return transaction(database, [REPLICAS, JOURNALS], "readwrite", tx => {
      const store = tx.objectStore(REPLICAS);
      if (storedEntry.checkpoint) store.delete(replicaRange(storedEntry.name, storedEntry.generation));
      tx.objectStore(JOURNALS).put(journal, storedEntry.name);
      return storedEntry.checkpoint ? store.put(storedEntry) : store.add(storedEntry);
    });
  }
  return transact(database, "readwrite", store => {
    if (storedEntry.checkpoint) store.delete(replicaRange(storedEntry.name, storedEntry.generation));
    return storedEntry.checkpoint ? store.put(storedEntry) : store.add(storedEntry);
  });
}

async function read(database: IDBDatabase, name: string, through?: number): Promise<ReplicaEntry[]> {
  return await transact(database, "readonly", store => store.getAll(replicaRange(name, through))) as ReplicaEntry[];
}

async function readJournal(database: IDBDatabase, name: string): Promise<Uint8Array | null> {
  const value: unknown = await transaction(database, [JOURNALS], "readonly", tx => tx.objectStore(JOURNALS).get(name));
  if (value === undefined) return null;
  if (value instanceof Uint8Array) return value;
  throw new TypeError("Invalid pending edits journal");
}

function writeJournal(database: IDBDatabase, name: string, bytes: Uint8Array): Promise<IDBValidKey> {
  return transaction(database, [JOURNALS], "readwrite", tx => tx.objectStore(JOURNALS).put(bytes, name));
}

async function requestPersistence(storage: BrowserLocalStorePorts["storage"]): Promise<boolean> {
  try { return await storage?.persist() ?? false; } catch { return false; }
}

function erase(database: IDBDatabase, name: string): Promise<undefined> {
  return transaction(database, [REPLICAS, MEMBERSHIPS, INVITATIONS, JOURNALS, CATALOGUE], "readwrite", tx => {
    tx.objectStore(MEMBERSHIPS).delete(name);
    tx.objectStore(INVITATIONS).delete(name);
    tx.objectStore(JOURNALS).delete(name);
    tx.objectStore(CATALOGUE).delete(name);
    return tx.objectStore(REPLICAS).delete(replicaRange(name));
  });
}

export function createBrowserSharedCatalogue(indexedDB = globalThis.indexedDB): SharedScriptCatalogueStorage {
  async function catalogue<T>(mode: "readonly" | "readwrite", run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    if (!indexedDB) throw new Error("Local storage is unavailable.");
    const database = await openDatabase(indexedDB);
    if ("kind" in database) throw new Error("Local storage is unavailable.");
    try { return await transaction(database, [CATALOGUE], mode, tx => run(tx.objectStore(CATALOGUE))); }
    finally { database.close(); }
  }
  return {
    async list() {
      const entries: unknown[] = await catalogue("readonly", store => store.getAll());
      return entries.flatMap(raw => {
        const entry = readSharedScriptCatalogueEntry(raw);
        return entry ? [entry] : [];
      });
    },
    async note(raw) {
      const entry = readSharedScriptCatalogueEntry(raw);
      if (!entry) throw new TypeError("Invalid shared script details.");
      await catalogue("readwrite", store => store.put(entry, sharedScriptKey(entry)));
    }
  };
}

function connectionFor(
  database: IDBDatabase, name: string, release: () => Promise<void>, storage: BrowserLocalStorePorts["storage"],
  manage?: BrowserOwnerSharing
): NativeReplicaConnection {
  let staged: Promise<undefined> | undefined;
  async function writeMembership(value: string | NativeMembershipRecord | null, signal?: AbortSignal): Promise<void> {
    if (value === null) {
      await transaction(database, [MEMBERSHIPS, INVITATIONS], "readwrite", tx => {
        tx.objectStore(MEMBERSHIPS).delete(name);
        return tx.objectStore(INVITATIONS).delete(name);
      });
      return;
    }
    const record = readNativeMembership(value);
    if (!record) throw new TypeError("Invalid shared membership");
    await transaction(database, [MEMBERSHIPS, INVITATIONS], "readwrite", tx => {
      tx.objectStore(MEMBERSHIPS).put(true, name);
      return tx.objectStore(INVITATIONS).put(record, name);
    }, signal);
  }
  async function readMembership() {
    let member: IDBRequest | undefined;
    const value: unknown = await transaction(database, [MEMBERSHIPS, INVITATIONS], "readonly", tx => {
      member = tx.objectStore(MEMBERSHIPS).get(name);
      return tx.objectStore(INVITATIONS).get(name);
    });
    return member?.result === true ? readNativeMembership(value) : null;
  }
  return {
    async forget() { await staged; await erase(database, name); },
    membership: {
      record: readMembership,
      ...(manage && { async manage(operation: string, address: string, password?: string) {
        const current = await readMembership();
        if (!current) throw new Error("No shared membership on this device.");
        const next = await manage(operation, name, address, current, password);
        await writeMembership(next);
        return next;
      } }),
      async token() { return (await readMembership())?.token ?? null; },
      join: writeMembership,
      async stageInvitation(token, previous, signal) {
        const disposition = deferred<undefined>();
        staged = disposition.promise;
        const commit = () => { disposition.resolve(undefined); };
        try { await writeMembership(token, signal); }
        catch (error) { commit(); throw error; }
        return {
          commit,
          async rollback() {
            try { await writeMembership(previous); }
            finally { commit(); }
          }
        };
      }
    },
    read: through => read(database, name, through),
    write: async entry => { await write(database, { ...entry, name }); },
    readJournal: () => readJournal(database, name),
    writeJournal: async bytes => { await writeJournal(database, name, bytes); },
    // why: a refused entry may close the session before its membership has been restored under the writer lease
    async release() { await staged; database.close(); await release(); },
    persistent: () => requestPersistence(storage),
    onStop(stop) {
      database.onversionchange = () => { database.close(); stop("version"); };
      database.onclose = () => { database.close(); stop("closed"); };
    }
  };
}

export function createBrowserNativeLocalStore(ports: BrowserLocalStorePorts = {
  indexedDB: globalThis.indexedDB, locks: globalThis.navigator?.locks, storage: globalThis.navigator?.storage
}): NativeLocalStore {
  const { indexedDB, locks, storage, manage } = ports;
  async function useDatabase<T extends NativeLocalStoreOpen | { readonly kind: "stored" }>(
    name: string, use: (database: IDBDatabase, release: () => Promise<void>) => Promise<T>
  ): Promise<T | NativeLocalStoreFailure> {
    if (!indexedDB || !locks) return { kind: "failed", reason: "unavailable" };
    try {
      const release = await acquire(locks, name);
      if (!release) return { kind: "failed", reason: "locked" };
      let database: IDBDatabase | undefined, handedOff = false;
      try {
        const result = await openDatabase(indexedDB);
        if ("kind" in result) return result;
        database = result;
        const outcome = await use(database, release);
        handedOff = outcome.kind === "opened";
        return outcome;
      } finally {
        if (!handedOff) { database?.close(); await release(); }
      }
    } catch (error) { return nativeLocalStoreFailure(error); }
  }

  return {
    open: (name, options) => useDatabase(name, (database, release) =>
      attachNativeLocalStore(connectionFor(database, name, release, storage, manage), options)),
    delete: name => useDatabase(name, async database => {
      await erase(database, name);
      return { kind: "stored" } as const;
    })
  };
}
