import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { applyUpdate, Doc, encodeStateAsUpdate } from "yjs";
import { readPermissionsChange } from "../shared/collaboration-ownership.ts";
import { isSharingChange } from "../shared/collaboration-sharing.ts";
import { isSha256Hex } from "../shared/blob-policy.ts";
import { LINK_PASSWORD_MAX, PASSWORD_SHARE_TYPE, validLinkPassword } from "../shared/link-password.ts";
import { HostedScriptLimit, hostingCreator } from "./access.ts";
import type { InvitationRole, IssuedInvitation, scriptAccess } from "./access.ts";
import type { relayAccounts } from "./accounts.ts";
import { accountDeviceBearer } from "./account-http.ts";
import { RelayError } from "./config.ts";
import { mayAccessScript } from "./policy.ts";
import { managementAuthorizer } from "./management-auth.ts";
import type { purgeDeletedScripts, PurgeSelection } from "./purge.ts";
import { body, RequestError } from "./request-body.ts";
import type { ownershipTransfers } from "./transfer.ts";

type Commands = Pick<
  ReturnType<typeof scriptAccess>,
  "findCreation" | "create" | "listScripts" | "issue" | "list" | "authorizeOwner" | "activeLink" | "linkToken" | "registerLink" | "hasPassword" | "readPassword" | "exchange" |
  "joinPolicy" | "joinStatus" | "submitJoin" | "sharingPeople"
> & {
  changeSharing: ReturnType<typeof scriptAccess>["changeSharing"];
  abandonCreation: ReturnType<typeof scriptAccess>["abandon"];
  hostingDevice: ReturnType<typeof relayAccounts>["hostingDevice"];
  authenticate: (name: string, token: string, markUsed?: boolean, action?: string) => unknown;
  resetGuests: (name: string) => IssuedInvitation | undefined;
  changePassword: (name: string, token: string | null, password: string | null) => Promise<boolean>;
  permissions: ReturnType<typeof scriptAccess>["permissions"];
  setPermissions: ReturnType<typeof scriptAccess>["setPermissions"];
  transferOffer: ReturnType<typeof ownershipTransfers>["outgoing"];
  offerTransfer: ReturnType<typeof ownershipTransfers>["create"];
  cancelTransfer: ReturnType<typeof ownershipTransfers>["cancel"];
  revokeInvitation: (id: string) => boolean;
  deleteScript: (name: string) => boolean;
  purge: ReturnType<typeof purgeDeletedScripts>;
};

async function readPurgeBody(request: IncomingMessage): Promise<{ selection: PurgeSelection; dryRun: boolean }> {
  const raw = await body(request, 2048);
  let payload: unknown;
  try { payload = JSON.parse(raw.toString("utf8")); }
  catch { throw new RequestError(400); }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new RequestError(400);
  const { script, olderThanDays, dryRun } = payload as Record<string, unknown>;
  if (Object.keys(payload).length !== 2 || typeof dryRun !== "boolean") throw new RequestError(400);
  if (typeof script === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(script)) return { selection: { script }, dryRun };
  if (typeof olderThanDays === "number" && Number.isSafeInteger(olderThanDays) && olderThanDays >= 0) {
    return { selection: { olderThanDays }, dryRun };
  }
  throw new RequestError(400);
}

function checkState(bytes: Buffer): void {
  const doc = new Doc();
  try {
    applyUpdate(doc, bytes);
    encodeStateAsUpdate(doc);
  } catch {
    throw new RequestError(400);
  } finally {
    doc.destroy();
  }
}

function parseIssuePayload(raw: Buffer): { role: InvitationRole; label: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString("utf8"));
  } catch {
    throw new RequestError(400);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new RequestError(400);
  const record = parsed as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== 2 || !Object.prototype.hasOwnProperty.call(record, "role") || !Object.prototype.hasOwnProperty.call(record, "label")) {
    throw new RequestError(400);
  }
  const { role, label } = record;
  if ((role !== "owner" && role !== "guest" && role !== "viewer") || typeof label !== "string") throw new RequestError(400);
  const trimmed = label.trim();
  if (!trimmed || Buffer.byteLength(trimmed, "utf8") > 1024) throw new RequestError(400);
  return { role, label: trimmed };
}

const BROWSER_OWNER_METHODS: Readonly<Record<string, readonly string[]>> = {
  "": ["DELETE"], link: ["HEAD", "GET", "PUT"], password: ["GET", "PUT"], permissions: ["GET", "PUT"], reset: ["POST"],
  "transfer-offer": ["GET", "PUT", "DELETE"]
};

function bearerToken(request: IncomingMessage): string | null {
  return /^Bearer ([A-Za-z0-9_-]{1,512})$/.exec(request.headers.authorization ?? "")?.[1] ?? null;
}

async function readPasswordBody(request: IncomingMessage) {
  const raw = await body(request, 2048);
  let payload: { password?: unknown; requestToken?: unknown; displayName?: unknown } | null;
  try { payload = JSON.parse(raw.toString("utf8")) as typeof payload; }
  catch { throw new RequestError(400); }
  const value = payload?.password;
  if (value !== null && !validLinkPassword(value)) throw new RequestError(400);
  const { requestToken, displayName } = payload ?? {};
  if (requestToken === undefined && displayName === undefined) return { value };
  if (typeof requestToken !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(requestToken) ||
      typeof displayName !== "string" || !displayName.trim() || displayName.length > 80 || [...displayName].some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) {
    throw new RequestError(400);
  }
  return { value, applicant: { token: requestToken, displayName: displayName.trim() } };
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const raw = await body(request, 2048);
  try { return JSON.parse(raw.toString("utf8")); }
  catch { throw new RequestError(400); }
}

function linkTokenOf(payload: unknown): string {
  const token = payload && typeof payload === "object" && !Array.isArray(payload) && Object.keys(payload).length === 1
    ? (payload as Record<string, unknown>).token : undefined;
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw new RequestError(400);
  return token;
}

function transferRecipient(payload: unknown): string {
  const accountId = payload && typeof payload === "object" && !Array.isArray(payload) && Object.keys(payload).length === 1
    ? (payload as Record<string, unknown>).accountId : undefined;
  if (typeof accountId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(accountId)) throw new RequestError(400);
  return accountId;
}

async function creationBody(request: IncomingMessage, limit: number): Promise<{ bytes: Buffer; password?: string }> {
  const protectedShare = request.headers["content-type"] === PASSWORD_SHARE_TYPE;
  const maxPasswordBytes = LINK_PASSWORD_MAX * 3;
  const bodyLimit = protectedShare ? limit + maxPasswordBytes + 2 : limit;
  if (Number(request.headers["content-length"]) > bodyLimit) throw new RequestError(413);
  const raw = await body(request, bodyLimit);
  if (!protectedShare) return { bytes: raw };
  if (raw.length < 2) throw new RequestError(400);
  const length = raw.readUInt16BE();
  if (length > maxPasswordBytes || length + 2 >= raw.length) throw new RequestError(400);
  const password = raw.toString("utf8", 2, length + 2);
  if (!validLinkPassword(password)) throw new RequestError(400);
  const bytes = raw.subarray(length + 2);
  if (bytes.length > limit) throw new RequestError(413);
  return { bytes, password };
}

export function ownerRequests(secret: string | undefined, limit: number, commands: Commands, deployment?: string,
  origins: ReadonlySet<string> = new Set()) {
  const authorize = managementAuthorizer(secret);
  const attempts = new Map<string, { failures: number; until: number }>();
  let exchangesInFlight = 0;
  let nextSweep = 0;
  const attemptPeriod = 60_000;
  function attemptWindow(name: string) {
    const now = Date.now();
    if (now >= nextSweep) {
      for (const [script, record] of attempts) if (record.until <= now) attempts.delete(script);
      nextSweep = now + attemptPeriod;
    }
    let record = attempts.get(name);
    if (!record || record.until <= now) {
      record = { failures: 0, until: now + attemptPeriod };
      attempts.set(name, record);
    }
    return record;
  }
  return async (request: IncomingMessage, response: ServerResponse): Promise<boolean> => {
    const path = request.url?.split("?")[0] ?? "";
    const script = /^\/api\/scripts\/([a-zA-Z0-9_-]{1,128})(?:\/(invitations|reset|link|password|password-exchange|permissions|sharing-people|join-status|transfer-offer))?$/.exec(path);
    const invitation = /^\/api\/invitations\/([a-zA-Z0-9_-]{1,128})$/.exec(path);
    const creation = /^\/api\/creations\/([a-zA-Z0-9_-]{1,128})$/.exec(path);
    if (path !== "/api/scripts" && path !== "/api/purge" && !script && !invitation && !creation) return false;
    function reply(status: number, data?: unknown): void {
      if (!request.complete) response.setHeader("Connection", "close");
      response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      response.end(data === undefined ? undefined : JSON.stringify(data));
    }
    try {
      const method = request.method;
      const name = script?.[1];
      const browserMethods = name ? BROWSER_OWNER_METHODS[script[2] ?? ""] : undefined;
      const origin = request.headers.origin;
      if (browserMethods && origin !== undefined) {
        response.setHeader("Vary", "Origin");
        const browser = origins.has(origin) && !authorize(request);
        if (method === "OPTIONS") {
          if (!browser || !browserMethods.includes(String(request.headers["access-control-request-method"]))) throw new RequestError(403);
          response.setHeader("Access-Control-Allow-Origin", origin);
          response.setHeader("Access-Control-Allow-Methods", browserMethods.join(", "));
          response.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
          reply(204);
          return true;
        }
        if (browser && browserMethods.includes(method ?? "")) {
          response.setHeader("Access-Control-Allow-Origin", origin);
          if (script?.[2] === "link") response.setHeader("Access-Control-Expose-Headers", "Splitpage-Deployment");
        }
      }
      if (name && (script[2] === "password-exchange" || script[2] === "join-status" || script[2] === "sharing-people")) {
        const resource = script[2];
        response.setHeader("Vary", "Origin");
        if (origin !== undefined && !origins.has(origin)) throw new RequestError(403);
        if (origin) response.setHeader("Access-Control-Allow-Origin", origin);
        if (method === "OPTIONS") {
          const allowed = resource === "sharing-people" ? ["GET", "PATCH"] : [resource === "join-status" ? "GET" : "POST"];
          if (!origin || !allowed.includes(String(request.headers["access-control-request-method"]))) throw new RequestError(403);
          response.setHeader("Access-Control-Allow-Methods", allowed.join(", "));
          response.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
          reply(204);
          return true;
        }
      }
      if (name && script[2] === "join-status") {
        if (method !== "GET") throw new RequestError(405);
        const token = bearerToken(request);
        if (!token) throw new RequestError(403);
        const status = commands.joinStatus(name, token);
        reply(status === "awaiting-approval" ? 202 : 200, { status });
        return true;
      }
      if (name && script[2] === "password-exchange") {
        if (method !== "POST") throw new RequestError(405);
        const token = bearerToken(request);
        if (!token || !commands.activeLink(name, token)) throw new RequestError(403);
        const { value, applicant } = await readPasswordBody(request);
        if (!request.complete || response.destroyed) return true;
        if (!commands.activeLink(name, token)) throw new RequestError(403);
        const policy = commands.joinPolicy(name);
        if (policy === "members" || (applicant && policy !== "approval")) throw new RequestError(403);
        const stored = commands.readPassword(name);
        const attempt = stored && value !== null ? attemptWindow(name) : undefined;
        if (policy === "approval" && !applicant) reply(409, { reason: "awaiting-approval" });
        else if (!stored && applicant) {
          const result = commands.submitJoin(name, token, applicant);
          if (result.kind === "requested") reply(202, { status: result.status });
          else reply(result.kind === "request-limit" ? 429 : 403, { reason: result.kind });
        }
        else if (!stored) reply(200, { token });
        else if (value === null) reply(428);
        else if (exchangesInFlight >= 8 || (attempt && attempt.failures >= 5)) {
          response.setHeader("Retry-After", "60");
          reply(429);
        } else {
          exchangesInFlight += 1;
          try {
            const result = await commands.exchange(name, token, value, stored, applicant);
            if (result.kind === "exchanged") reply(200, { token: result.token });
            else if (result.kind === "requested") reply(202, { status: result.status });
            else if (result.kind === "approval-required") reply(409, { reason: "awaiting-approval" });
            else if (result.kind === "request-limit") reply(429, { reason: result.kind });
            else if (result.kind === "wrong-password") {
                  if (attempt) attempt.failures += 1;
              reply(401);
            } else if (result.kind === "device-limit") {
              response.setHeader("Retry-After", "5");
              reply(429, { reason: result.kind });
            } else reply(result.kind === "invalid-link" ? 403 : 409);
          } finally { exchangesInFlight -= 1; }
        }
        return true;
      }
      if (script?.[1] && script[2] === "link" && method === "HEAD") {
        if (deployment !== undefined) response.setHeader("Splitpage-Deployment", deployment);
        const token = bearerToken(request) ?? "";
        if (commands.activeLink(script[1], token)) {
          if (commands.hasPassword(script[1])) throw new RequestError(428);
          if (commands.joinPolicy(script[1]) !== "link") {
            reply(202);
            return true;
          }
        }
        try { commands.authenticate(script[1], token); }
        catch { throw new RequestError(403); }
        reply(204);
        return true;
      }
      if (name && script[2] === "link" && method === "GET") {
        try { commands.authenticate(name, bearerToken(request) ?? "", true, "link:read"); }
        catch { throw new RequestError(403); }
        const token = commands.linkToken(name);
        if (token === null) throw new RequestError(404);
        reply(200, { token });
        return true;
      }
      const isManager = authorize(request) && mayAccessScript("operator", "operator:manage");
      function ownerToken(scriptName: string): string | null {
        if (isManager) return null;
        const token = bearerToken(request);
        if (!token) throw new RequestError(401);
        const check = commands.authorizeOwner(scriptName, token, false);
        if (check !== "allowed") throw new RequestError(check === "unknown" ? 401 : check === "inactive" ? 409 : 403);
        return token;
      }
      if (name && script[2] === "sharing-people") {
        if (method !== "GET" && method !== "PATCH") throw new RequestError(405);
        const token = ownerToken(name);
        if (method === "GET") reply(200, commands.sharingPeople(name));
        else {
          const raw = await body(request, 2048);
          if (!request.complete || response.destroyed) return true;
          let change: unknown;
          try { change = JSON.parse(raw.toString("utf8")); } catch { throw new RequestError(400); }
          if (!isSharingChange(change)) throw new RequestError(400);
          if (!commands.changeSharing(name, token, change)) throw new RequestError(409);
          reply(200, commands.sharingPeople(name));
        }
        return true;
      }
      if (name && script[2] === "link" && method === "PUT") {
        const token = ownerToken(name);
        const link = linkTokenOf(await readJsonBody(request));
        if (!request.complete || response.destroyed) return true;
        reply(commands.registerLink(name, token, link) ? 204 : 409);
        return true;
      }
      if (name && script[2] === "permissions" && (method === "GET" || method === "PUT")) {
        const token = ownerToken(name);
        if (method === "GET") reply(200, commands.permissions(name));
        else {
          const change = readPermissionsChange(await readJsonBody(request));
          if (!request.complete || response.destroyed) return true;
          if (!change) throw new RequestError(400);
          reply(commands.setPermissions(name, token, change) ? 204 : 409);
        }
        return true;
      }
      if (name && script[2] === "transfer-offer") {
        if (method !== "GET" && method !== "PUT" && method !== "DELETE") throw new RequestError(405);
        const token = ownerToken(name);
        if (method === "GET") reply(200, { offer: commands.transferOffer(name) });
        else if (method === "DELETE") {
          const cancelled = commands.cancelTransfer(name, token);
          reply(cancelled === "cancelled" ? 204 : cancelled === "none" ? 404 : cancelled === "forbidden" ? 403 : 409);
        } else {
          const recipient = transferRecipient(await readJsonBody(request));
          if (!request.complete || response.destroyed) return true;
          const offer = commands.offerTransfer(name, token, recipient);
          if (typeof offer === "object") reply(201, { offer });
          else if (offer === "forbidden") throw new RequestError(403);
          else reply(409, offer === "inactive" ? undefined : { reason: offer });
        }
        return true;
      }
      if (name && script[2] === "password" && (method === "GET" || method === "PUT")) {
        const token = ownerToken(name);
        if (method === "GET") reply(200, { required: commands.hasPassword(name) });
        else {
          const { value } = await readPasswordBody(request);
          if (!request.complete || response.destroyed) return true;
          const changed = await commands.changePassword(name, token, value);
          if (changed) attempts.delete(name);
          reply(changed ? 204 : 409);
        }
        return true;
      }
      if (script?.[1] && script[2] === "reset" && method === "POST") {
        if (!isManager) {
          const token = bearerToken(request);
          if (!token) throw new RequestError(401);
          const check = commands.authorizeOwner(script[1], token, false);
          if (check === "unknown") throw new RequestError(401);
          if (check === "forbidden") throw new RequestError(403);
          if (check === "inactive") throw new RequestError(409);
        }
        const issued = commands.resetGuests(script[1]);
        if (!issued) throw new RequestError(404);
        reply(200, issued);
        return true;
      }
      if (script?.[1] && !script[2] && method === "DELETE") {
        if (!isManager) {
          const token = bearerToken(request);
          if (!token) throw new RequestError(401);
          const check = commands.authorizeOwner(script[1], token, true);
          if (check === "unknown") throw new RequestError(401);
          if (check === "forbidden") throw new RequestError(403);
          if (check === "inactive") throw new RequestError(409);
          if (check === "already-deleted") {
            reply(204);
            return true;
          }
        }
        reply(commands.deleteScript(script[1]) ? 204 : 404);
        return true;
      }
      const deviceToken = isManager ? undefined : accountDeviceBearer(request);
      function requireDevice(token: string) {
        const device = commands.hostingDevice(token);
        if (!device) throw new RequestError(403);
        return device;
      }
      if (method === "POST" && path === "/api/scripts") {
        if (!isManager && !deviceToken) throw new RequestError(401);
        const resolveCreator = deviceToken ? () => {
          const creator = hostingCreator(requireDevice(deviceToken), deviceToken, "script:create");
          if (!creator) throw new RequestError(403);
          return creator;
        } : undefined;
        const id = request.headers["idempotency-key"];
        const hashHeader = request.headers["splitpage-content-sha256"];
        if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(id) ||
            typeof hashHeader !== "string" || !isSha256Hex(hashHeader)) {
          throw new RequestError(400);
        }
        const expectedHash = Buffer.from(hashHeader, "hex");
        const existing = commands.findCreation(id, resolveCreator?.().accountId);
        if (existing !== undefined && (existing.contentHash === null || Buffer.compare(existing.contentHash, expectedHash) !== 0)) {
          throw new RequestError(409);
        }
        const { bytes, password } = await creationBody(request, limit);
        if (!request.complete || response.destroyed) return true;
        const actualHash = createHash("sha256").update(bytes).digest();
        if (Buffer.compare(actualHash, expectedHash) !== 0) throw new RequestError(422);
        if (existing === undefined) checkState(bytes);
        let created: Awaited<ReturnType<Commands["create"]>>;
        try { created = await commands.create(id, bytes, actualHash, password, resolveCreator); }
        catch (error) {
          if (!(error instanceof HostedScriptLimit)) throw error;
          reply(409, { reason: "script-limit" });
          return true;
        }
        if (deployment !== undefined) response.setHeader("Splitpage-Deployment", deployment);
        reply(200, created);
        return true;
      }
      if (creation?.[1] && method === "DELETE") {
        if (!isManager && !deviceToken) throw new RequestError(401);
        const outcome = commands.abandonCreation(creation[1], deviceToken ? () => requireDevice(deviceToken).accountId : undefined);
        reply(outcome === "deleted" ? 204 : outcome === "not-found" ? 404 : 409);
        return true;
      }
      if (!isManager) throw new RequestError(401);
      if (path === "/api/purge" && method === "POST") {
        const { selection, dryRun } = await readPurgeBody(request);
        if (!request.complete || response.destroyed) return true;
        try {
          reply(200, commands.purge(selection, dryRun));
        } catch (error) {
          if (!(error instanceof RelayError)) throw error;
          reply(409, { error: error.message });
        }
        return true;
      }
      if (method === "GET" && path === "/api/scripts") {
        reply(200, commands.listScripts());
      } else if (script?.[1] && script[2] === "invitations" && method === "POST") {
        const raw = await body(request, 2048);
        if (!request.complete || response.destroyed) return true;
        const { role, label } = parseIssuePayload(raw);
        reply(201, commands.issue(script[1], label, role));
      } else if (script?.[1] && script[2] === "invitations" && method === "GET") {
        const list = commands.list(script[1]);
        if (!list) throw new RequestError(404);
        reply(200, list);
      } else if (invitation?.[1] && method === "DELETE") {
        reply(commands.revokeInvitation(invitation[1]) ? 204 : 404);
      } else {
        reply(404);
      }
    } catch (error) {
      reply(error instanceof RequestError ? error.status : error instanceof RelayError ? 409 : 500);
    }
    return true;
  };
}
