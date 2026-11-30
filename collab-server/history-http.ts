import type { IncomingMessage, ServerResponse } from "node:http";
import { finished } from "node:stream/promises";
import { promisify } from "node:util";
import { zstdDecompress } from "node:zlib";
import { decodeSnapshotV2, encodeSnapshotV2 } from "yjs";
import type { Snapshot } from "yjs";
import type { scriptAccess } from "./access.ts";
import type { historyStorage, RestoreActor } from "./history-storage.ts";
import { RETRY_AFTER_SECONDS } from "./limits.ts";
import { body, RequestError } from "./request-body.ts";
import type { versionStorage } from "./version-storage.ts";
import { presenceName } from "../shared/collaboration-presence.ts";
import { HISTORY_RESTORE_PATH, HISTORY_RESTORE_PROTOCOL } from "../shared/collaboration-restore.ts";

const ROUTE = new RegExp(`^/api/scripts/([^/]+)/history/v1(?:/([1-9]\\d*)(?:/(name|restore|${HISTORY_RESTORE_PATH}))?)?$`);
const decompress = promisify(zstdDecompress);

export function historyRequests(
  history: Pick<ReturnType<typeof historyStorage>, "list" | "read" | "name">,
  legacy: Pick<ReturnType<typeof versionStorage>, "list">,
  access: Pick<ReturnType<typeof scriptAccess>, "authenticate" | "can" | "watchTransfer">,
  origins: ReadonlySet<string>,
  readLimit: number,
  stopping: () => boolean,
  restore: {
    readonly maxPayload: number;
    readonly commit: (
      script: string, target: number, expected: Snapshot, update: Uint8Array, authorize: () => RestoreActor
    ) => Promise<"stale" | "noop" | "restored">;
  }
) {
  let reads = 0;
  return async (request: IncomingMessage, response: ServerResponse): Promise<boolean> => {
    const match = ROUTE.exec((request.url ?? "").split("?")[0] ?? "");
    if (!match) return false;
    const [, encodedScript = "", rawSequence, action] = match;
    const restoring = action === "restore" || action === HISTORY_RESTORE_PATH;
    const method = restoring ? "POST" : action === "name" ? "PUT" : "GET";
    const origin = request.headers.origin;
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Vary", "Origin");
    if (origin && origins.has(origin)) response.setHeader("Access-Control-Allow-Origin", origin);
    async function handle(): Promise<void> {
      if (origin !== undefined && !origins.has(origin)) throw new RequestError(403);
      if (request.method === "OPTIONS") {
        if (!origin || request.headers["access-control-request-method"] !== method) throw new RequestError(403);
        response.writeHead(204, {
          "Access-Control-Allow-Methods": method,
          "Access-Control-Allow-Headers": "Authorization, Content-Type" + (restoring ? ", Splitpage-Restored-By" : "")
        }).end();
        return;
      }
      if (request.method !== method) {
        response.writeHead(405, { Allow: method }).end();
        return;
      }
      if (stopping()) throw new RequestError(503);
      const token = /^Bearer ([A-Za-z0-9_-]+)$/.exec(request.headers.authorization ?? "")?.[1] ?? "";
      const permission = restoring ? "history:restore" : action === "name" ? "history:name" : "history:read";
      function authorize(markUsed = false) {
        try { return access.authenticate(decodeURIComponent(encodedScript), token, markUsed, permission); }
        catch { throw new RequestError(403); }
      }
      const credential = authorize(!restoring);
      const script = decodeURIComponent(encodedScript);
      if (!rawSequence) {
        const cuts = [
          ...history.list(script, credential.accountId),
          ...legacy.list(script).map(({ id, createdAt, names }) => ({ id, createdAt, editors: names, kind: "legacy", name: null }))
        ].sort((a, b) => b.createdAt - a.createdAt);
        response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
          canName: access.can(script, credential, "history:name"), canRestore: access.can(script, credential, "history:restore"),
          restoreProtocol: HISTORY_RESTORE_PROTOCOL, cuts,
          ...(credential.displayName && { accountDisplayName: credential.displayName })
        }));
        return;
      }
      const sequence = Number(rawSequence);
      if (!Number.isSafeInteger(sequence)) throw new RequestError(404);
      if (restoring) {
        const raw = await body(request, restore.maxPayload);
        authorize();
        let length: number;
        let expected: Snapshot;
        let claimed: string | undefined;
        try {
          length = raw.readUInt32BE();
          if (!length || length > raw.length - 4) throw new RequestError(400);
          const snapshot = raw.subarray(4, 4 + length);
          expected = decodeSnapshotV2(snapshot);
          if (Buffer.compare(snapshot, encodeSnapshotV2(expected)) !== 0) throw new RequestError(400);
          if (credential.accountId === undefined) {
            claimed = presenceName(decodeURIComponent(String(request.headers["splitpage-restored-by"] ?? ""))) || "Owner";
          }
        } catch { throw new RequestError(400); }
        const kind = await restore.commit(script, sequence, expected, raw.subarray(4 + length), () => {
          if (stopping()) throw new RequestError(503);
          const { accountId, displayName } = authorize();
          return accountId === undefined ? { name: claimed ?? "Owner" } : { name: displayName ?? "Owner", accountId };
        });
        response.writeHead(kind === "stale" ? 409 : 200, { "Content-Type": "application/json" }).end(JSON.stringify({ kind }));
        return;
      }
      if (action === "name") {
        const raw = await body(request, 2048);
        let name: unknown;
        try { name = JSON.parse(raw.toString("utf8")); } catch { throw new RequestError(400); }
        if (name !== null && (typeof name !== "string" || !name.trim() || name.length > 100 || /[\r\n]/.test(name))) {
          throw new RequestError(400);
        }
        if (stopping()) throw new RequestError(503);
        authorize();
        if (!history.name(script, sequence, typeof name === "string" ? name.trim() : null, credential.displayName)) throw new RequestError(404);
        response.writeHead(204).end();
        return;
      }
      if (reads >= readLimit) throw new RequestError(503);
      const packed = history.read(script, sequence);
      if (!packed) throw new RequestError(404);
      reads++;
      const unwatch = access.watchTransfer(credential.id, "history:read", () => response.destroy());
      try {
        const bytes = await decompress(packed);
        authorize();
        response.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": bytes.length }).end(bytes);
        await finished(response, { cleanup: true });
      } finally { unwatch(); reads--; }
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
