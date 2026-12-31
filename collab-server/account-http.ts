import type { IncomingMessage, ServerResponse } from "node:http";
import { isScriptToken } from "../shared/link-password.ts";
import type { relayAccounts } from "./accounts.ts";
import { managementAuthorizer } from "./management-auth.ts";
import { readJsonBody, RequestError } from "./request-body.ts";

const ACCOUNT_PATH = /^\/api\/accounts\/([A-Za-z0-9_-]{1,64})(?:\/(?:(enrolments|devices)(?:\/([A-Za-z0-9_-]{1,64})(\/rotate)?)?|(hosting)|(scripts)(?:\/([A-Za-z0-9_-]{1,128}))?))?$/;
const SCRIPT_PATH = /^\/api\/scripts\/([A-Za-z0-9_-]{1,128})\/account-(credential|membership|claim)$/;
const TRANSFER_PATH = /^\/api\/accounts\/([A-Za-z0-9_-]{1,64})\/transfer-offers(?:\/([A-Za-z0-9_-]{1,64})\/(accept|decline))?$/;
const CREATION_PATH = /^\/api\/creations\/[A-Za-z0-9_-]{1,128}$/;
const DEVICE_BEARER = /^Bearer (ad_[A-Za-z0-9_-]{43})$/;
const CODE = /^ae_[A-Za-z0-9_-]{43}$/;
const CREATION_HEADERS = "Authorization, Content-Type, Idempotency-Key, Splitpage-Content-SHA256";

export function accountDeviceBearer(request: IncomingMessage): string | undefined {
  return DEVICE_BEARER.exec(request.headers.authorization ?? "")?.[1];
}

function browserMethod(path: string, parts: readonly (string | undefined)[]): string | undefined {
  const [accountId, resource, deviceId, rotation, hosting, scriptList, listedScript] = parts;
  const transfer = TRANSFER_PATH.exec(path);
  if (transfer) return transfer[3] ? "POST" : "GET";
  if (SCRIPT_PATH.test(path) || path === "/api/accounts/enrol") return "POST";
  if (!accountId) return;
  if (listedScript) return "DELETE";
  if (hosting || scriptList) return "GET";
  if (resource === "enrolments" && !deviceId) return "POST";
  if (resource === "devices") return !deviceId ? "GET" : rotation ? "POST" : "DELETE";
}

async function payload(request: IncomingMessage): Promise<Record<string, unknown>> {
  const data = await readJsonBody(request);
  if (!request.complete || !data || typeof data !== "object" || Array.isArray(data)) throw new RequestError(400);
  return data as Record<string, unknown>;
}

function label(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 80 || [...value].some(character => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127;
  })) {
    throw new RequestError(400);
  }
  return value.trim();
}

export function respond(request: IncomingMessage, response: ServerResponse, status: number, data?: unknown): void {
  if (!request.complete) response.setHeader("Connection", "close");
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(data === undefined ? undefined : JSON.stringify(data));
}

export function accountRequests(secret: string | undefined, origins: ReadonlySet<string>,
  accounts: ReturnType<typeof relayAccounts>, closeRemovedAccess: () => void) {
  const managementAllowed = managementAuthorizer(secret);

  function hostedCreation(request: IncomingMessage, response: ServerResponse, creating: boolean): boolean {
    const origin = request.headers.origin;
    const method = request.method;
    const expected = creating ? "POST" : "DELETE";
    if (origin === undefined || (method !== "OPTIONS" && method !== expected)) return false;
    response.setHeader("Vary", "Origin");
    try {
      if (!origins.has(origin) || managementAllowed(request)) throw new RequestError(403);
      if (method === "OPTIONS") {
        if (request.headers["access-control-request-method"] !== expected) throw new RequestError(403);
        response.setHeader("Access-Control-Allow-Origin", origin);
        response.setHeader("Access-Control-Allow-Methods", expected);
        response.setHeader("Access-Control-Allow-Headers", creating ? CREATION_HEADERS : "Authorization");
        respond(request, response, 204);
        return true;
      }
      if (!accountDeviceBearer(request)) return false;
      response.setHeader("Access-Control-Allow-Origin", origin);
      response.setHeader("Access-Control-Expose-Headers", "Splitpage-Deployment");
      return false;
    } catch (error) {
      respond(request, response, error instanceof RequestError ? error.status : 500);
      return true;
    }
  }

  return async (request: IncomingMessage, response: ServerResponse): Promise<boolean> => {
    const path = request.url ?? "";
    const route = path.split("?")[0];
    if (route === "/api/scripts" || CREATION_PATH.test(route ?? "")) return hostedCreation(request, response, route === "/api/scripts");
    const [, script, scriptResource] = SCRIPT_PATH.exec(path) ?? [];
    const account = ACCOUNT_PATH.exec(path);
    const parts = account?.slice(1) ?? [];
    const [accountId, resource, deviceId, rotation, hosting, scriptList, listedScript] = parts;
    const [, recipient, offerId, decision] = TRANSFER_PATH.exec(path) ?? [];
    const method = request.method;
    if (!script && path !== "/api/accounts" && !account && !recipient) return false;
    const reply = (status: number, data?: unknown) => { respond(request, response, status, data); };
    const origin = request.headers.origin;
    const browserRead = method === "GET" && ((resource === "devices" && !deviceId) || !!hosting || (!!scriptList && !listedScript) || (!!recipient && !offerId));
    // why: same-origin browser GET requests omit Origin and send only the origin in Referer.
    const sameOriginRead = browserRead && request.headers["sec-fetch-site"] === "same-origin"
      ? URL.parse(request.headers.referer ?? "")?.origin : undefined;
    const operator = managementAllowed(request);
    try {
      response.setHeader("Vary", "Origin, Sec-Fetch-Site, Referer");
      const requestOrigin = origin ?? sameOriginRead;
      if (recipient && operator) throw new RequestError(403);
      if (requestOrigin === undefined ? !operator : !origins.has(requestOrigin)) throw new RequestError(403);
      const allowed = method === "OPTIONS" ? browserMethod(path, parts) : undefined;
      if (method === "OPTIONS" && (!origin || !allowed || request.headers["access-control-request-method"] !== allowed)) {
        throw new RequestError(403);
      }
      if (origin) response.setHeader("Access-Control-Allow-Origin", origin);
      if (method === "OPTIONS" && allowed) {
        response.setHeader("Access-Control-Allow-Methods", allowed);
        response.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
        reply(204);
        return true;
      }
      const token = accountDeviceBearer(request);
      if (recipient) {
        if (method !== (offerId ? "POST" : "GET")) throw new RequestError(405);
        if (!token) throw new RequestError(403);
        if (!offerId) {
          const offers = accounts.transferOffers(token, recipient);
          if (!offers) throw new RequestError(403);
          reply(200, offers);
          return true;
        }
        const outcome = decision === "accept"
          ? accounts.acceptTransfer(token, recipient, offerId) : accounts.declineTransfer(token, recipient, offerId);
        if (outcome === undefined) throw new RequestError(accounts.authenticate(token)?.accountId === recipient ? 404 : 403);
        if (typeof outcome === "object") {
          closeRemovedAccess();
          reply(201, outcome);
        } else if (outcome === "declined" && decision === "decline") reply(204);
        else reply(outcome === "not-hosting" || outcome === "hosting-limit" ? 403 : 409, { reason: outcome });
        return true;
      }
      if (script && method === "POST") {
        if (!token) throw new RequestError(403);
        if (scriptResource === "membership") {
          const level = accounts.membership(token, script);
          if (!level) throw new RequestError(403);
          if (level === "not-member") reply(403, { reason: level });
          else reply(200, { level });
          return true;
        }
        const { proof } = await payload(request);
        if (response.destroyed) return true;
        if (proof !== undefined && !isScriptToken(proof)) throw new RequestError(400);
        if (scriptResource === "claim") {
          if (proof === undefined) throw new RequestError(400);
          const claimed = accounts.claim(token, script, proof);
          if (!claimed) throw new RequestError(403);
          if (typeof claimed === "string") reply(claimed === "claimed" ? 409 : 403, { reason: claimed });
          else {
            closeRemovedAccess();
            reply(201, claimed);
          }
          return true;
        }
        const issued = accounts.exchange(token, script, proof);
        if (!issued) throw new RequestError(403);
        if (issued === "not-member") reply(403, { reason: "not-member" });
        else {
          closeRemovedAccess();
          reply(201, issued);
        }
      } else if (path === "/api/accounts/enrol" && method === "POST") {
        const data = await payload(request);
        if (response.destroyed) return true;
        if (typeof data.code !== "string" || !CODE.test(data.code)) throw new RequestError(400);
        const device = accounts.enrol(data.code, data.label === undefined ? "Device" : label(data.label));
        if (!device) throw new RequestError(403);
        reply(201, device);
      } else if (path === "/api/accounts" && operator && method === "POST") {
        const data = await payload(request);
        if (response.destroyed) return true;
        reply(201, accounts.create(label(data.displayName)));
      } else if (path === "/api/accounts" && operator && method === "GET") {
        reply(200, accounts.list());
      } else if (accountId && listedScript) {
        if (method !== "DELETE") throw new RequestError(405);
        const outcome = token ? accounts.leaveScript(token, accountId, listedScript) : undefined;
        if (!outcome) throw new RequestError(403);
        if (outcome === "owner") reply(409, { reason: outcome });
        else {
          closeRemovedAccess();
          reply(204);
        }
      } else if (accountId && scriptList) {
        const scripts = token ? accounts.scripts(token, accountId) : undefined;
        if (!scripts) throw new RequestError(403);
        if (method !== "GET") throw new RequestError(405);
        reply(200, scripts);
      } else if (accountId && hosting && method === "GET") {
        const device = token ? accounts.hostingDevice(token) : undefined;
        if (!device || device.accountId !== accountId) throw new RequestError(403);
        reply(200, { canHost: device.canHost && device.maxScripts !== null, maxScripts: device.maxScripts });
      } else if (accountId && hosting) {
        if (!operator) throw new RequestError(403);
        if (method !== "PATCH") throw new RequestError(405);
        const data = await payload(request);
        if (response.destroyed) return true;
        const { canHost, maxScripts } = data;
        if (Object.keys(data).length !== 2 || typeof canHost !== "boolean" ||
            (maxScripts !== null && typeof maxScripts !== "number")) throw new RequestError(400);
        const result = accounts.setHosting(accountId, canHost, maxScripts);
        reply(result === "updated" ? 204 : result === "not-found" ? 404 : 400);
      } else if (accountId && !resource && operator && method === "PATCH") {
        const data = await payload(request);
        if (response.destroyed) return true;
        if (typeof data.enabled !== "boolean") throw new RequestError(400);
        if (!accounts.setEnabled(accountId, data.enabled)) throw new RequestError(404);
        if (!data.enabled) closeRemovedAccess();
        reply(204);
      } else if (accountId && resource) {
        const device = token ? accounts.authenticate(token) : undefined;
        if (!operator && device?.accountId !== accountId) throw new RequestError(403);
        if (resource === "enrolments" && !deviceId && method === "POST") {
          const issued = accounts.mintEnrolment(accountId, device?.deviceId ?? null);
          if (!issued) throw new RequestError(404);
          if (issued === "limit") throw new RequestError(429);
          reply(201, issued);
        } else if (resource === "devices" && !deviceId && method === "GET") {
          const devices = accounts.devices(accountId);
          if (!devices) throw new RequestError(404);
          reply(200, devices);
        } else if (resource === "devices" && deviceId && rotation && method === "POST") {
          if (device?.deviceId !== deviceId) throw new RequestError(403);
          const rotated = accounts.rotate(accountId, deviceId);
          if (!rotated) throw new RequestError(404);
          closeRemovedAccess();
          reply(200, rotated);
        } else if (resource === "devices" && deviceId && !rotation && method === "DELETE") {
          if (!accounts.revoke(accountId, deviceId)) throw new RequestError(404);
          closeRemovedAccess();
          reply(204);
        } else {
          reply(405);
        }
      } else {
        reply(operator ? 405 : 403);
      }
    } catch (error) {
      if (!response.destroyed) reply(error instanceof RequestError ? error.status : 500);
    }
    return true;
  };
}
