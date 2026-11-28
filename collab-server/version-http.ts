import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { finished } from "node:stream/promises";
import { promisify } from "node:util";
import { Worker } from "node:worker_threads";
import { zstdDecompress } from "node:zlib";
import type { scriptAccess } from "./access.ts";
import type { CutTarget, historyStorage } from "./history-storage.ts";
import type { CutReadRequest, CutReadResult } from "./history-worker.ts";
import { RETRY_AFTER_SECONDS } from "./limits.ts";
import type { versionStorage } from "./version-storage.ts";

const decompress = promisify(zstdDecompress);
const ROUTE = /^\/api\/scripts\/([^/]+)\/(versions|history)(?:\/([^/]+))?$/;
const ACTIVITY_PAGE = 200;
const READER_HEAP_MB = 512;

export function readCutInWorker(request: CutReadRequest, signal: AbortSignal): Promise<CutReadResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./history-worker.ts", import.meta.url), {
      workerData: request, resourceLimits: { maxOldGenerationSizeMb: READER_HEAP_MB }
    });
    let result: CutReadResult | undefined;
    const abort = () => { void worker.terminate(); };
    signal.addEventListener("abort", abort, { once: true });
    worker.once("message", (message: CutReadResult) => { result = message; });
    worker.once("error", error => { result = undefined; reject(error); });
    worker.once("exit", () => {
      signal.removeEventListener("abort", abort);
      if (result) resolve(result);
      else reject(new Error("History read stopped."));
    });
  });
}

export function versionRequests(
  versions: Pick<ReturnType<typeof versionStorage>, "list" | "read">,
  history: Pick<ReturnType<typeof historyStorage>, "overview" | "findCut" | "activity">,
  access: Pick<ReturnType<typeof scriptAccess>, "authenticate">,
  origins: ReadonlySet<string>,
  { documentBytes, readLimit, stopping, readCut }: {
    documentBytes: number; readLimit: number; stopping: () => boolean;
    readCut: (script: string, target: CutTarget, signal: AbortSignal) => Promise<CutReadResult>;
  }
) {
  let reads = 0;
  function unavailable(response: ServerResponse): void {
    response.writeHead(503, { "Retry-After": RETRY_AFTER_SECONDS }).end();
  }

  async function send(response: ServerResponse, bytes: Uint8Array): Promise<void> {
    response.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": bytes.length }).end(bytes);
    await finished(response, { cleanup: true });
  }

  async function sendCut(script: string, target: CutTarget, response: ServerResponse): Promise<void> {
    const cancelled = new AbortController();
    const cancel = () => { if (!response.writableFinished) cancelled.abort(); };
    response.once("close", cancel);
    try {
      const result = await readCut(script, target, cancelled.signal);
      if (cancelled.signal.aborted) return;
      if (result.kind === "cut") await send(response, result.bytes);
      else response.writeHead(result.kind === "missing" ? 404 : result.kind === "too-large" ? 507 : 500).end();
    } finally {
      response.off("close", cancel);
    }
  }

  return async (request: IncomingMessage, response: ServerResponse): Promise<boolean> => {
    const [path = "", query = ""] = (request.url ?? "").split("?");
    const match = ROUTE.exec(path);
    if (!match) return false;
    const [, encodedScript = "", kind, id] = match;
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
    let script: string;
    try {
      script = decodeURIComponent(encodedScript);
      access.authenticate(script, /^Bearer ([A-Za-z0-9_-]+)$/.exec(request.headers.authorization ?? "")?.[1] ?? "");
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
    try {
      if (kind === "history") {
        if (id === undefined) {
          const before = Number(new URLSearchParams(query).get("before") ?? Number.MAX_SAFE_INTEGER);
          if (!Number.isSafeInteger(before) || before < 1) {
            response.writeHead(400).end();
            return true;
          }
          response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(history.activity(script, before, ACTIVITY_PAGE)));
        } else if (!/^(?:0|[1-9]\d{0,15})$/.test(id)) {
          response.writeHead(404).end();
        } else {
          await sendCut(script, { seq: Number(id) }, response);
        }
      } else if (id === undefined) {
        const entries = [...history.overview(script), ...versions.list(script)].sort((a, b) => b.createdAt - a.createdAt);
        response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(entries));
      } else {
        const version = versions.read(script, id);
        const target = version ? undefined : history.findCut(script, id);
        if (version) {
          const bytes = await decompress(version.compressed, { maxOutputLength: documentBytes });
          if (!createHash("sha256").update(bytes).digest().equals(version.hash)) {
            response.writeHead(500).end();
            return true;
          }
          await send(response, bytes);
        } else if (target === undefined) {
          response.writeHead(404).end();
        } else {
          await sendCut(script, target, response);
        }
      }
    } catch {
      if (!response.destroyed) {
        if (!response.headersSent) response.writeHead(500).end();
        else response.destroy();
      }
    } finally {
      if (id !== undefined) reads -= 1;
    }
    return true;
  };
}
