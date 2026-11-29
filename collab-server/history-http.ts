import type { IncomingMessage, ServerResponse } from "node:http";
import { finished } from "node:stream/promises";
import { promisify } from "node:util";
import { zstdDecompress } from "node:zlib";
import type { InvitationRole, scriptAccess } from "./access.ts";
import type { historyStorage } from "./history-storage.ts";
import { RETRY_AFTER_SECONDS } from "./limits.ts";
import { body, RequestError } from "./request-body.ts";
import type { versionStorage } from "./version-storage.ts";

const ROUTE = /^\/api\/scripts\/([^/]+)\/history\/v1(?:\/([1-9]\d*)(\/name)?)?$/;
const decompress = promisify(zstdDecompress);
const canName = (role: InvitationRole) => role === "owner";

export function historyRequests(
  history: Pick<ReturnType<typeof historyStorage>, "list" | "read" | "name">,
  legacy: Pick<ReturnType<typeof versionStorage>, "list">,
  access: Pick<ReturnType<typeof scriptAccess>, "authenticate">,
  origins: ReadonlySet<string>,
  readLimit: number,
  stopping: () => boolean
) {
  let reads = 0;
  return async (request: IncomingMessage, response: ServerResponse): Promise<boolean> => {
    const match = ROUTE.exec((request.url ?? "").split("?")[0] ?? "");
    if (!match) return false;
    const [, encodedScript = "", rawSequence, naming] = match;
    const method = naming ? "PUT" : "GET";
    const origin = request.headers.origin;
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Vary", "Origin");
    if (origin && origins.has(origin)) response.setHeader("Access-Control-Allow-Origin", origin);
    async function handle(): Promise<void> {
      if (origin !== undefined && !origins.has(origin)) throw new RequestError(403);
      if (request.method === "OPTIONS") {
        if (!origin || request.headers["access-control-request-method"] !== method) throw new RequestError(403);
        response.writeHead(204, {
          "Access-Control-Allow-Methods": method, "Access-Control-Allow-Headers": "Authorization, Content-Type"
        }).end();
        return;
      }
      if (request.method !== method) {
        response.writeHead(405, { Allow: method }).end();
        return;
      }
      if (stopping()) throw new RequestError(503);
      const token = /^Bearer ([A-Za-z0-9_-]+)$/.exec(request.headers.authorization ?? "")?.[1] ?? "";
      function authorize() {
        try {
          const script = decodeURIComponent(encodedScript);
          return { script, canName: canName(access.authenticate(script, token).role) };
        } catch { throw new RequestError(403); }
      }
      const accessToScript = authorize();
      const { script } = accessToScript;
      if (!rawSequence) {
        const cuts = [
          ...history.list(script),
          ...legacy.list(script).map(({ id, createdAt, names }) => ({ id, createdAt, editors: names, kind: "legacy", name: null }))
        ].sort((a, b) => b.createdAt - a.createdAt);
        response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ canName: accessToScript.canName, cuts }));
        return;
      }
      const sequence = Number(rawSequence);
      if (!Number.isSafeInteger(sequence)) throw new RequestError(404);
      if (naming) {
        if (!accessToScript.canName) throw new RequestError(403);
        const raw = await body(request, 2048);
        let name: unknown;
        try { name = JSON.parse(raw.toString("utf8")); } catch { throw new RequestError(400); }
        if (name !== null && (typeof name !== "string" || !name.trim() || name.length > 100 || /[\r\n]/.test(name))) {
          throw new RequestError(400);
        }
        if (stopping()) throw new RequestError(503);
        if (!authorize().canName) throw new RequestError(403);
        if (!history.name(script, sequence, typeof name === "string" ? name.trim() : null)) throw new RequestError(404);
        response.writeHead(204).end();
        return;
      }
      if (reads >= readLimit) throw new RequestError(503);
      const packed = history.read(script, sequence);
      if (!packed) throw new RequestError(404);
      reads++;
      try {
        const bytes = await decompress(packed);
        response.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": bytes.length }).end(bytes);
        await finished(response, { cleanup: true });
      } finally { reads--; }
    }
    try { await handle(); }
    catch (error) {
      if (!response.destroyed) {
        const status = error instanceof RequestError ? error.status : 500;
        if (status === 503) response.setHeader("Retry-After", RETRY_AFTER_SECONDS);
        if (!response.headersSent) response.writeHead(status).end();
        else response.destroy();
      }
    }
    return true;
  };
}
