import { joinHttp, readJoinDeployment } from "./join-http.ts";
import { isScriptToken } from "./link-password.ts";
import type { RelayAccountDevice, RelayAccountIdentity, RelayAccountOperation, RelayAccountReply, RelayAccountScript } from "./relay-account-contract.d.ts";
import type { TransferOffer, TransferOfferStatus, TransferParty, TransferRefusal } from "./collaboration-ownership.ts";

const ID = /^[A-Za-z0-9_-]{1,64}(?![\s\S])/;
const SCRIPT_ID = /^[A-Za-z0-9_-]{1,128}(?![\s\S])/;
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

function scriptIdValid(value: unknown): value is string {
  return typeof value === "string" && SCRIPT_ID.test(value);
}

function transferStatus(value: unknown): value is TransferOfferStatus {
  return value === "pending" || value === "accepted" || value === "declined" || value === "cancelled" ||
    value === "replaced" || value === "expired" || value === "revoked";
}

export function readOwnershipRefusal(value: unknown): TransferRefusal | "claimed" | "unavailable" {
  const { reason } = fields(value);
  if ((transferStatus(reason) && reason !== "pending") || reason === "not-claimed" || reason === "self-transfer" ||
    reason === "unknown-account" || reason === "not-hosting" || reason === "hosting-limit" || reason === "claimed") return reason;
  return "unavailable";
}

function transferParty(value: unknown): TransferParty | null {
  const { accountId, displayName } = fields(value);
  return typeof accountId === "string" && ID.test(accountId) && typeof displayName === "string" && displayName.trim()
    ? { accountId, displayName } : null;
}

export function readTransferOffer(value: unknown): TransferOffer | null {
  const { id, scriptId, createdAt, expiresAt, status, from, to } = fields(value);
  const sender = transferParty(from), recipient = transferParty(to);
  if (typeof id !== "string" || !ID.test(id) || !scriptIdValid(scriptId) || !sender || !recipient ||
    typeof createdAt !== "number" || !Number.isFinite(createdAt) || typeof expiresAt !== "number" ||
    !Number.isFinite(expiresAt) || !transferStatus(status)) return null;
  return { id, scriptId, from: sender, to: recipient, createdAt, expiresAt, status };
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
  if (op === "discover" || op === "status" || op === "sign-out" || op === "add-device" || op === "list-devices" ||
    op === "list-scripts" || op === "hosting" || op === "transfer-offers") return value.length === 1;
  if (op === "leave") return value.length === 2 && scriptIdValid(first);
  if (op === "remove-device") return value.length === 2 && typeof first === "string" && ID.test(first);
  if ((op === "membership" || op === "exchange" || op === "claim") && scriptIdValid(first)) {
    return (op !== "claim" && value.length === 2) ||
      (op !== "membership" && value.length === 3 && isScriptToken(second));
  }
  if (op === "accept-transfer" || op === "decline-transfer") return value.length === 3 &&
    typeof first === "string" && ID.test(first) && typeof second === "string" && ID.test(second);
  return op === "enrol" && value.length === 3 && typeof first === "string" && ENROLMENT.test(first) &&
    typeof second === "string" && !!second.trim() && second.length <= 80;
}

type AccountOrigin = { readonly origin: string; readonly protocol: string; readonly hostname: string };
type ParseOrigin = (address: string) => AccountOrigin | null;

function originFor(address: unknown, parse: ParseOrigin, allowHttp?: (url: AccountOrigin) => boolean): string | undefined {
  if (typeof address !== "string" || address.length > 2048 || !/^https?:\/\/[^\s/?#\\@]+\/?$/i.test(address)) return;
  const url = parse(address);
  if (url?.protocol === "https:" || (url?.protocol === "http:" && allowHttp?.(url))) return url.origin;
}

function signedIn({ accountId, displayName, deviceId }: RelayAccountIdentity): RelayAccountReply {
  return { kind: "signed-in", accountId, displayName, deviceId };
}

function readDevices(data: unknown): RelayAccountDevice[] | null {
  if (!Array.isArray(data)) return null;
  const devices: RelayAccountDevice[] = [];
  for (const entry of data) {
    const { deviceId, label, revokedAt } = fields(entry);
    if (typeof deviceId !== "string" || !ID.test(deviceId) || typeof label !== "string" || label.length > 80 ||
        (revokedAt !== null && typeof revokedAt !== "number")) return null;
    devices.push({ deviceId, label, revokedAt });
  }
  return devices;
}

export function readRelayAccountScripts(data: unknown): RelayAccountScript[] | null {
  if (!Array.isArray(data)) return null;
  const scripts: RelayAccountScript[] = [];
  for (const entry of data) {
    const { scriptId, title, level, editedAt } = fields(entry);
    if (!scriptIdValid(scriptId) || typeof title !== "string" || (level !== "owner" && level !== "editor" && level !== "viewer") ||
        (editedAt !== null && (typeof editedAt !== "number" || !Number.isFinite(editedAt)))) return null;
    scripts.push({ scriptId, title: title.slice(0, 300), level, editedAt });
  }
  return scripts;
}

export function createRelayAccountClient(storage: RelayAccountStorage, options: {
  readonly request: (address: string, init: RequestInit) => Promise<Response>;
  readonly parse: ParseOrigin;
  readonly timeout: () => AbortSignal;
  readonly origin?: string;
  readonly allowHttp?: (url: AccountOrigin) => boolean;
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
      account = op === "discover" ? null : await storage.read(key);
    } catch {
      return { kind: "failed", reason: "storage" };
    }
    if (op === "status") return account ? signedIn(account) : { kind: "signed-out" };
    if (op !== "enrol" && op !== "discover" && !account) return { kind: "signed-out" };
    const deciding = op === "accept-transfer" || op === "decline-transfer";
    if (deciding && second !== account?.accountId) return { kind: "failed", reason: "refused" };

    const headers: Record<string, string> = options.origin ? { Origin: options.origin } : {};
    const init = { headers, redirect: "error", credentials: "omit", cache: "no-store",
      referrerPolicy: "no-referrer", signal: options.timeout() } as const;
    let data: unknown;
    try {
      const identity = await readJoinDeployment(() => request(origin + "/api/deployment", { ...init, method: "HEAD" }));
      if (identity.kind !== "deployment") return { kind: "failed", reason: identity.kind === "temporary" ? "unreachable" : "refused" };
      const { deployment: found } = identity;
      if (op === "discover") return { kind: "relay", deployment: found };
      if (found !== deployment) return { kind: "failed", reason: "refused" };
      const accountPath = `/api/accounts/${account?.accountId}`;
      const path = op === "enrol" ? "/api/accounts/enrol" :
        op === "membership" || op === "exchange" || op === "claim"
          ? `/api/scripts/${first}/account-${op === "exchange" ? "credential" : op}` :
        deciding ? `${accountPath}/transfer-offers/${first}/${op === "accept-transfer" ? "accept" : "decline"}` :
        op === "leave" ? `${accountPath}/scripts/${first}` :
        op === "remove-device" ? `${accountPath}/devices/${first}` :
        `${accountPath}/${op === "list-devices" ? "devices" : op === "list-scripts" ? "scripts" : op === "add-device" ? "enrolments" : op}`;
      const body = op === "enrol" ? JSON.stringify({ code: first, label: second }) :
        op === "exchange" || op === "claim" ? JSON.stringify({ proof: second }) : null;
      const reading = op === "list-devices" || op === "list-scripts" || op === "hosting" || op === "transfer-offers";
      const outcome = await joinHttp(() => request(origin + path, { ...init,
        ...(reading ? { method: "GET", referrerPolicy: "strict-origin" } : { method: op === "leave" || op === "remove-device" ? "DELETE" : "POST" }),
        body, headers: {
        ...headers,
        ...(op !== "enrol" && account && { Authorization: `Bearer ${account.token}` }),
        ...(body && { "Content-Type": "application/json" })
      } }));
      if (outcome.kind === "temporary") return { kind: "failed", reason: "unreachable" };
      const { response } = outcome;
      if ((op === "claim" || deciding) && outcome.kind === "refused") {
        return { kind: "ownership-refused", reason: readOwnershipRefusal(await response.json().catch(() => null)) };
      }
      if (op === "decline-transfer" && response.status === 204) return { kind: "transfer-declined" };
      if ((op === "membership" || (op === "exchange" && second === undefined)) && outcome.kind === "refused") {
        // why: v14 requires proof and returns 400 before checking the device. It has no script membership.
        if (op === "exchange" && response.status === 400) return { kind: "not-member" };
        if (response.status === 403 && fields(await response.json().catch(() => null)).reason === "not-member") {
          return { kind: "not-member" };
        }
        if (response.status === 401 || response.status === 403) return { kind: "failed", reason: "revoked" };
      }
      if (op === "leave" && response.status === 204) return { kind: "left" };
      if (op === "remove-device" && response.status === 204) return { kind: "device-removed" };
      if (op === "list-devices" || op === "list-scripts" || op === "add-device" || op === "leave" || op === "remove-device") {
        if (response.status === 401 || response.status === 403) return { kind: "failed", reason: "revoked" };
      }
      if (outcome.kind === "refused") return { kind: "failed", reason: op === "add-device" && response.status === 429 ? "enrolment-limit" : "refused" };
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
    if (op === "list-devices") {
      const devices = readDevices(data);
      return devices ? { kind: "devices", devices } : { kind: "failed", reason: "refused" };
    }
    if (op === "list-scripts" && account) {
      const scripts = readRelayAccountScripts(data);
      return scripts ? { kind: "scripts", accountId: account.accountId, scripts } : { kind: "failed", reason: "refused" };
    }
    if (op === "transfer-offers" && account && Array.isArray(data)) {
      const offers = data.map(readTransferOffer);
      if (offers.every((offer): offer is TransferOffer => offer !== null && offer.to.accountId === account.accountId)) {
        return { kind: "transfer-offers", accountId: account.accountId, offers };
      }
    }
    const { code, expiresAt, id, token, level, scriptId, canHost } = fields(data);
    if (op === "hosting" && typeof canHost === "boolean") return { kind: "hosting", canHost };
    if (op === "add-device" && typeof code === "string" && ENROLMENT.test(code) && typeof expiresAt === "number") {
      return { kind: "enrolment", code, expiresAt };
    }
    if (op === "membership" && (level === "owner" || level === "editor" || level === "viewer")) return { kind: "member", level };
    if (isScriptToken(token) && typeof id === "string" && ID.test(id)) {
      if ((op === "exchange" && (level === "owner" || level === "editor" || level === "viewer")) ||
        (op === "claim" && level === "owner")) return { kind: "credential", id, token, level };
      if (op === "accept-transfer" && level === "owner" && scriptIdValid(scriptId)) return { kind: "transfer-accepted", scriptId, token };
    }
    return { kind: "failed", reason: "refused" };
  }

  return async (address: unknown, deployment: unknown, operation: unknown): Promise<RelayAccountReply> => {
    const origin = originFor(address, options.parse, options.allowHttp);
    if (!origin || !validOperation(operation) || typeof deployment !== "string" ||
        (operation[0] === "discover" ? deployment !== "" : !ID.test(deployment))) {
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
