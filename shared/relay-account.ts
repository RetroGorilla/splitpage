import type { RelayAccountIdentity, RelayAccountOperation, RelayAccountReply } from "./relay-account-contract.d.ts";

const ID = /^[A-Za-z0-9_-]{1,64}(?![\s\S])/;
const SCRIPT_TOKEN = /^[A-Za-z0-9_-]{43}(?![\s\S])/;
const DEVICE_TOKEN = /^ad_[A-Za-z0-9_-]{43}(?![\s\S])/;
const ENROLMENT = /^ae_[A-Za-z0-9_-]{43}(?![\s\S])/;

export interface StoredRelayAccount extends RelayAccountIdentity {
  readonly token: string;
}

export interface RelayAccountStorage {
  readonly read: (key: string) => StoredRelayAccount | null | Promise<StoredRelayAccount | null>;
  readonly save: (key: string, account: StoredRelayAccount) => void | Promise<void>;
  readonly erase: (key: string) => void | Promise<void>;
}

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

export function readStoredRelayAccount(value: unknown): StoredRelayAccount {
  const { accountId, displayName, deviceId, token } = fields(value);
  if (typeof accountId !== "string" || !ID.test(accountId) || typeof deviceId !== "string" || !ID.test(deviceId) ||
      typeof displayName !== "string" || !displayName.trim() || displayName.length > 80 ||
      typeof token !== "string" || !DEVICE_TOKEN.test(token)) throw new Error("Invalid account credential.");
  return { accountId, displayName, deviceId, token };
}

function validOperation(value: unknown): value is RelayAccountOperation {
  if (!Array.isArray(value)) return false;
  const [op, first, second] = value;
  if (op === "status" || op === "sign-out" || op === "add-device") return value.length === 1;
  if (value.length !== 3 || typeof first !== "string" || typeof second !== "string") return false;
  if (op === "enrol") return ENROLMENT.test(first) && !!second.trim() && second.length <= 80;
  return op === "exchange" && ID.test(first) && SCRIPT_TOKEN.test(second);
}

type ParseOrigin = (address: string) => { origin: string; protocol: string; hostname: string } | null;

function originFor(address: unknown, allowLoopback: boolean, parse: ParseOrigin): string | undefined {
  if (typeof address !== "string" || address.length > 2048 || !/^https?:\/\/[^\s/?#\\@]+\/?$/i.test(address)) return;
  const url = parse(address);
  if (url?.protocol === "https:" || (allowLoopback && url?.hostname === "127.0.0.1")) return url.origin;
}

function signedIn({ accountId, displayName, deviceId }: RelayAccountIdentity): RelayAccountReply {
  return { kind: "signed-in", accountId, displayName, deviceId };
}

export function createRelayAccountClient(storage: RelayAccountStorage, options: {
  readonly request: (address: string, init: RequestInit) => Promise<Response>;
  readonly parse: ParseOrigin;
  readonly timeout: () => AbortSignal;
  readonly origin?: string;
  readonly allowLoopback?: boolean;
  readonly locks?: Pick<LockManager, "request">;
}) {
  const { request } = options;
  const pending = new Map<string, Promise<RelayAccountReply>>();

  async function perform(origin: string, deployment: string, key: string, operation: RelayAccountOperation): Promise<RelayAccountReply> {
    const [op, first, second] = operation;
    let account: StoredRelayAccount | null;
    try {
      if (op === "sign-out") {
        await storage.erase(key);
        return { kind: "signed-out" };
      }
      account = await storage.read(key);
    } catch {
      return { kind: "failed", reason: "storage" };
    }
    if (op === "status") return account ? signedIn(account) : { kind: "signed-out" };
    if (op !== "enrol" && !account) return { kind: "signed-out" };

    const headers: Record<string, string> = options.origin ? { Origin: options.origin } : {};
    const init = { headers, redirect: "error", credentials: "omit", cache: "no-store",
      referrerPolicy: "no-referrer", signal: options.timeout() } as const;
    let data: unknown;
    try {
      const identity = await request(origin + "/api/deployment", { ...init, method: "HEAD" });
      if (!identity.ok || identity.headers.get("Splitpage-Deployment") !== deployment) return { kind: "failed", reason: "refused" };
      const path = op === "enrol" ? "/api/accounts/enrol" : op === "exchange" ? `/api/scripts/${first}/account-credential` :
        `/api/accounts/${account?.accountId}/enrolments`;
      const body = op === "enrol" ? JSON.stringify({ code: first, label: second }) :
        op === "exchange" ? JSON.stringify({ proof: second }) : null;
      const response = await request(origin + path, { ...init, method: "POST", body, headers: {
        ...headers,
        ...(op !== "enrol" && account && { Authorization: `Bearer ${account.token}` }),
        ...(body && { "Content-Type": "application/json" })
      } });
      if (!response.ok) return { kind: "failed", reason: "refused" };
      data = await response.json().catch(() => null);
    } catch {
      return { kind: "failed", reason: "unreachable" };
    }
    if (op === "enrol") {
      let enrolled: StoredRelayAccount;
      try { enrolled = readStoredRelayAccount(data); }
      catch { return { kind: "failed", reason: "refused" }; }
      try { await storage.save(key, enrolled); }
      catch { return { kind: "failed", reason: "storage" }; }
      return signedIn(enrolled);
    }
    const { code, expiresAt, id, token, level } = fields(data);
    if (op === "add-device" && typeof code === "string" && ENROLMENT.test(code) && typeof expiresAt === "number") {
      return { kind: "enrolment", code, expiresAt };
    }
    if (op === "exchange" && typeof token === "string" && SCRIPT_TOKEN.test(token) && typeof id === "string" && ID.test(id) &&
        (level === "owner" || level === "editor" || level === "viewer")) return { kind: "credential", id, token, level };
    return { kind: "failed", reason: "refused" };
  }

  return async (address: unknown, deployment: unknown, operation: unknown): Promise<RelayAccountReply> => {
    const origin = originFor(address, options.allowLoopback ?? false, options.parse);
    if (!origin || typeof deployment !== "string" || !ID.test(deployment) || !validOperation(operation)) {
      return { kind: "failed", reason: "invalid" };
    }
    const key = `${origin}/${deployment}`;
    const run = () => perform(origin, deployment, key, operation);
    if (options.locks) {
      try { return await options.locks.request(`splitpage-account:${key}`, run); }
      catch { return { kind: "failed", reason: "storage" }; }
    }
    const next = Promise.resolve(pending.get(key)).then(run);
    pending.set(key, next);
    try { return await next; }
    finally { if (pending.get(key) === next) pending.delete(key); }
  };
}
