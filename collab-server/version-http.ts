import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { addAbortSignal, Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createZstdDecompress } from "node:zlib";
import type { scriptAccess } from "./access.ts";
import { RETRY_AFTER_SECONDS } from "./limits.ts";
import type { versionStorage } from "./version-storage.ts";

const ROUTE = /^\/api\/scripts\/([^/]+)\/versions(?:\/([^/]+))?$/;

function expand(compressed: Buffer, signal: AbortSignal) {
  return addAbortSignal(signal, Readable.from([compressed], { objectMode: false }).pipe(createZstdDecompress()));
}

async function verifiedLength(compressed: Buffer, hash: Uint8Array, signal: AbortSignal): Promise<number | undefined> {
  const digest = createHash("sha256");
  let length = 0;
  for await (const chunk of expand(compressed, signal) as AsyncIterable<Buffer>) {
    digest.update(chunk);
    length += chunk.length;
  }
  return digest.digest().equals(hash) ? length : undefined;
}

export function versionRequests(
  versions: Pick<ReturnType<typeof versionStorage>, "list" | "read">,
  access: Pick<ReturnType<typeof scriptAccess>, "authenticate" | "refusal" | "watchTransfer">,
  origins: ReadonlySet<string>,
  { readLimit, stopping }: { readLimit: number; stopping: () => boolean }
) {
  let reads = 0;
  function unavailable(response: ServerResponse): void {
    response.writeHead(503, { "Retry-After": RETRY_AFTER_SECONDS }).end();
  }

  return async (request: IncomingMessage, response: ServerResponse): Promise<boolean> => {
    const match = ROUTE.exec((request.url ?? "").split("?")[0] ?? "");
    if (!match) return false;
    const [, encodedScript = "", id] = match;
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Vary", "Origin");
    const origin = request.headers.origin;
    if (origin !== undefined && !origins.has(origin)) {
      response.writeHead(403).end();
      return true;
    }
    if (origin) response.setHeader("Access-Control-Allow-Origin", origin);
    if (request.method === "OPTIONS") {
      if (origin && request.headers["access-control-request-method"] === "GET") {
        response.writeHead(204, {
          "Access-Control-Allow-Methods": "GET",
          "Access-Control-Allow-Headers": "Authorization, Content-Type"
        }).end();
      } else response.writeHead(403).end();
      return true;
    }
    if (stopping()) {
      unavailable(response);
      return true;
    }
    const token = /^Bearer ([A-Za-z0-9_-]+)$/.exec(request.headers.authorization ?? "")?.[1] ?? "";
    let script: string;
    let invitation: string;
    try {
      script = decodeURIComponent(encodedScript);
      invitation = access.authenticate(script, token, true, "history:read").id;
    } catch {
      response.writeHead(403).end();
      return true;
    }
    if (request.method !== "GET") {
      response.writeHead(405, { Allow: "GET" }).end();
      return true;
    }
    if (id !== undefined && reads >= readLimit) {
      unavailable(response);
      return true;
    }
    if (id !== undefined) reads += 1;
    const reading = new AbortController();
    const abandon = () => { if (!response.writableFinished) reading.abort(); };
    response.once("close", abandon);
    const unwatch = id === undefined ? undefined : access.watchTransfer(invitation, "history:read", () => {
      reading.abort();
      response.destroy();
    });
    try {
      if (id === undefined) {
        const body = JSON.stringify(versions.list(script));
        response.writeHead(200, { "Content-Type": "application/json" }).end(body);
      } else {
        const version = versions.read(script, id);
        if (!version) {
          response.writeHead(404).end();
          return true;
        }
        const length = await verifiedLength(version.compressed, version.hash, reading.signal);
        if (access.refusal(invitation, "history:read", script)) {
          response.writeHead(403).end();
          return true;
        }
        if (length === undefined) {
          response.writeHead(500).end();
          return true;
        }
        response.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": length });
        let sent = 0;
        await pipeline(expand(version.compressed, reading.signal), async function* (source: AsyncIterable<Buffer>) {
          for await (const chunk of source) {
            if (access.refusal(invitation, "history:read", script)) throw new Error("Version access removed.");
            yield chunk;
            sent += chunk.length;
            // why: after the last byte the client may reuse this keep-alive socket, so a revoke must not reset it
            if (sent >= length) unwatch?.();
          }
        }, response);
      }
    } catch {
      if (!response.destroyed) {
        if (!response.headersSent) response.writeHead(500).end();
        else response.destroy();
      }
    } finally {
      unwatch?.();
      response.off("close", abandon);
      if (id !== undefined) reads -= 1;
    }
    return true;
  };
}
