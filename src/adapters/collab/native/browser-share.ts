import type { ShareHost, ShareHostScope } from "../../../application/collaboration/share-host.ts";
import type { ShareRelay, ShareRelayCreation } from "../../../application/collaboration/share.ts";
import { RELAY_MAX_PAYLOAD_BYTES, transferWindowMs } from "../../../../shared/collaboration-transfer.ts";
import { readJoinDeployment } from "../../../../shared/join-http.ts";
import { PASSWORD_SHARE_TYPE, validLinkPassword } from "../../../../shared/link-password.ts";
import type { StoredRelayAccount } from "../../../../shared/relay-account.ts";

const ID = /^[A-Za-z0-9_-]{1,64}(?![\s\S])/;
const HASH = /^[a-f0-9]{64}(?![\s\S])/;
const TOKEN = /^[A-Za-z0-9_-]{43}(?![\s\S])/;
const ABANDON_DONE = [204, 404, 409];

interface ShareEntry {
  readonly creationId: string;
  readonly contentHash: string;
  readonly origin: string;
  readonly deployment: string;
  readonly accountId: string;
  readonly deviceId: string;
  replica?: string;
  abandoning?: true;
}

interface Binding {
  readonly host: ShareHost;
  readonly token: string;
  readonly entry: ShareEntry;
  readonly release: () => void;
}

export interface BrowserSharePorts {
  readonly account: (key: string) => Promise<StoredRelayAccount | null>;
  readonly journal: {
    readonly list: () => Promise<readonly unknown[]>;
    readonly put: (id: string, entry: ShareEntry) => Promise<void>;
    readonly delete: (id: string) => Promise<void>;
  };
  readonly eraseReplica: (name: string) => Promise<boolean>;
  readonly locks?: Pick<LockManager, "request">;
  readonly request?: typeof fetch;
}

function readEntry(value: unknown): ShareEntry | null {
  if (!value || typeof value !== "object") return null;
  const { creationId, contentHash, origin, deployment, accountId, deviceId, replica, abandoning } = value as Record<string, unknown>;
  if (typeof creationId !== "string" || !ID.test(creationId) || typeof contentHash !== "string" || !HASH.test(contentHash) ||
      typeof origin !== "string" || URL.parse(origin)?.origin !== origin || typeof deployment !== "string" || !ID.test(deployment) ||
      typeof accountId !== "string" || !ID.test(accountId) || typeof deviceId !== "string" || !ID.test(deviceId) ||
      (replica !== undefined && (typeof replica !== "string" || !/^[A-Za-z0-9_-]{1,64}\/[A-Za-z0-9_-]{1,64}$/.test(replica))) ||
      (abandoning !== undefined && abandoning !== true)) return null;
  return { creationId, contentHash, origin, deployment, accountId, deviceId,
    ...(replica !== undefined && { replica }), ...(abandoning && { abandoning }) };
}

function decodeCreation(data: unknown, address: string, deployment: string): ShareRelayCreation {
  if (!data || typeof data !== "object") return { kind: "failed" };
  const { scriptId, owner, guest, passwordRequired } = data as {
    scriptId?: unknown; owner?: { token?: unknown }; guest?: { token?: unknown }; passwordRequired?: unknown
  };
  if (typeof scriptId !== "string" || !ID.test(scriptId)) return { kind: "failed" };
  if (owner === undefined && guest === undefined) return { kind: "already-used" };
  if (typeof owner?.token !== "string" || !TOKEN.test(owner.token) ||
      typeof guest?.token !== "string" || !TOKEN.test(guest.token)) return { kind: "failed" };
  return { kind: "created", address, deployment, scriptId, owner: owner.token, guest: guest.token,
    ...(passwordRequired === true && { passwordRequired }) };
}

export function createBrowserShares(ports: BrowserSharePorts) {
  const request = ports.request ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const bound = new Map<string, Binding>();
  let tail = Promise.resolve<unknown>(undefined);
  function ordered<T>(run: () => Promise<T>): Promise<T> {
    const result = tail.then(run);
    tail = result.catch(() => {});
    return result;
  }
  const options = (timeout: number) => ({
    credentials: "omit", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(timeout)
  }) as const;

  async function signedIn(host: Pick<ShareHost, "origin" | "deployment" | "accountId" | "deviceId">) {
    const account = await ports.account(host.origin + "/" + host.deployment);
    return account?.accountId === host.accountId && account.deviceId === host.deviceId ? account : null;
  }

  function hold(id: string): Promise<() => void> {
    const { locks } = ports;
    if (!locks) return Promise.resolve(() => {});
    return new Promise(resolve => {
      let release!: () => void;
      const held = new Promise<void>(done => { release = done; });
      locks.request(`splitpage-share:${id}`, () => { resolve(release); return held; }).catch(() => { resolve(() => {}); });
    });
  }

  async function orphaned(id: string): Promise<boolean> {
    if (bound.has(id)) return false;
    if (!ports.locks) return true;
    return await ports.locks.request(`splitpage-share:${id}`, { ifAvailable: true }, lock => lock !== null);
  }

  async function sendAbandon(entry: ShareEntry, token?: string): Promise<boolean> {
    const bearer = token ?? (await signedIn(entry))?.token;
    if (!bearer) return false;
    try {
      const response = await request(`${entry.origin}/api/creations/${entry.creationId}`, {
        ...options(15_000), method: "DELETE", referrerPolicy: "no-referrer", headers: { Authorization: "Bearer " + bearer }
      });
      await response.body?.cancel().catch(() => {});
      if (!ABANDON_DONE.includes(response.status)) return false;
    } catch { return false; }
    await ports.journal.delete(entry.creationId);
    return true;
  }

  async function abandonBound(id: string): Promise<boolean> {
    const binding = bound.get(id);
    if (!binding) return true;
    const { entry } = binding;
    if (entry.replica && !await ports.eraseReplica(entry.replica)) return false;
    entry.abandoning = true;
    await ports.journal.put(id, entry);
    bound.delete(id);
    binding.release();
    await sendAbandon(entry, binding.token);
    return true;
  }

  async function check(scope: ShareHostScope): Promise<ShareHost | null> {
    const origin = URL.parse(scope.address)?.origin;
    if (!origin || origin === "null" || !ID.test(scope.deployment)) return null;
    const account = await ports.account(origin + "/" + scope.deployment);
    if (!account) return null;
    const identity = await readJoinDeployment(() => request(origin + "/api/deployment", { ...options(15_000), method: "HEAD" }));
    if (identity.kind !== "deployment" || identity.deployment !== scope.deployment) return null;
    try {
      const response = await request(`${origin}/api/accounts/${account.accountId}/hosting`, {
        ...options(15_000), method: "GET", referrerPolicy: "strict-origin", headers: { Authorization: "Bearer " + account.token }
      });
      if (!response.ok) return null;
      const grant = await response.json() as { canHost?: unknown } | null;
      return grant?.canHost === true ? { origin, deployment: scope.deployment, accountId: account.accountId, deviceId: account.deviceId } : null;
    } catch { return null; }
  }

  async function upload(binding: Binding, id: string, hash: string, bytes: Uint8Array, password?: string): Promise<ShareRelayCreation> {
    const { host, token, entry } = binding;
    const encoded = password === undefined ? null : new TextEncoder().encode(password);
    const prefix = encoded ? 2 + encoded.length : 0;
    const body = new Uint8Array(prefix + bytes.length);
    if (encoded) {
      new DataView(body.buffer).setUint16(0, encoded.length);
      body.set(encoded, 2);
    }
    body.set(bytes, prefix);
    let response: Response;
    try {
      response = await request(host.origin + "/api/scripts", {
        ...options(transferWindowMs(body.length)), method: "POST", referrerPolicy: "no-referrer", body,
        headers: { Authorization: "Bearer " + token, "Content-Type": password === undefined ? "application/octet-stream" : PASSWORD_SHARE_TYPE,
          "Idempotency-Key": id, "Splitpage-Content-SHA256": hash }
      });
    } catch { return { kind: "unreachable" }; }
    let created: ShareRelayCreation;
    try {
      if (!response.ok) {
        const reason = response.status === 409 ? (await response.json().catch(() => null) as { reason?: unknown } | null)?.reason : undefined;
        await response.body?.cancel().catch(() => {});
        if (response.status === 403) return { kind: "not-allowed" };
        if (reason === "script-limit") return { kind: "script-limit" };
        return { kind: response.status === 413 ? "too-large" : "failed" };
      }
      created = response.headers.get("Splitpage-Deployment") === host.deployment
        ? decodeCreation(await response.json(), host.origin, host.deployment) : { kind: "failed" };
    } catch { return { kind: "unreachable" }; }
    if ((await signedIn(host))?.token !== token) {
      await abandonBound(id);
      return { kind: "account-changed" };
    }
    if (created.kind !== "created") return created;
    if (!!created.passwordRequired !== (password !== undefined)) {
      await abandonBound(id);
      return { kind: "password-mismatch" };
    }
    entry.replica = created.deployment + "/" + created.scriptId;
    await ports.journal.put(id, entry);
    return created;
  }

  function relay(target: () => ShareHost | null): ShareRelay {
    return {
      create: (id, hash, bytes, address, password) => ordered(async (): Promise<ShareRelayCreation> => {
        if (!ID.test(id) || !HASH.test(hash) || !(bytes instanceof Uint8Array) || !bytes.byteLength) return { kind: "failed" };
        if (bytes.byteLength > RELAY_MAX_PAYLOAD_BYTES) return { kind: "too-large" };
        if (password !== undefined && !validLinkPassword(password)) return { kind: "failed" };
        let binding = bound.get(id);
        if (binding) {
          if (binding.entry.contentHash !== hash || binding.host.origin !== address) return { kind: "failed" };
          if ((await signedIn(binding.host))?.token !== binding.token) return { kind: "account-changed" };
        } else {
          const host = target();
          if (!host || host.origin !== address) return { kind: "not-configured" };
          const account = await signedIn(host);
          if (!account) return { kind: "account-changed" };
          const release = await hold(id);
          const { origin, deployment, accountId, deviceId } = host;
          binding = { host, token: account.token, release, entry: { creationId: id, contentHash: hash, origin, deployment, accountId, deviceId } };
          bound.set(id, binding);
          try { await ports.journal.put(id, binding.entry); }
          catch (error) {
            bound.delete(id);
            release();
            throw error;
          }
        }
        return upload(binding, id, hash, bytes, password);
      }).catch(() => ({ kind: "failed" as const })),
      abandon: id => ordered(() => abandonBound(id)).catch(() => false),
      complete: id => ordered(async () => {
        const binding = bound.get(id);
        if (!binding?.entry.replica || (await signedIn(binding.host))?.token !== binding.token) return false;
        await ports.journal.delete(id);
        bound.delete(id);
        binding.release();
        return true;
      }).catch(() => false)
    };
  }

  function recover(): Promise<void> {
    return ordered(async () => {
      for (const raw of await ports.journal.list()) {
        const entry = readEntry(raw);
        if (!entry || entry.abandoning || !await orphaned(entry.creationId)) continue;
        if (entry.replica && !await ports.eraseReplica(entry.replica).catch(() => false)) continue;
        await ports.journal.put(entry.creationId, { ...entry, abandoning: true });
      }
      for (const raw of await ports.journal.list()) {
        const entry = readEntry(raw);
        if (entry?.abandoning && !bound.has(entry.creationId)) await sendAbandon(entry);
      }
    }).catch(() => {});
  }

  return { check, relay, recover };
}
