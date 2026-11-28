import type { IncomingMessage, ServerResponse } from "node:http";
import { finished } from "node:stream/promises";
import { Worker } from "node:worker_threads";
import type { scriptAccess } from "./access.ts";
import { NO_CHECKPOINT_LIMIT } from "./history-storage.ts";
import type { historyStorage, HistoryReadPlan, HistoryReadSource } from "./history-storage.ts";
import type { HistoryReadRequest, HistoryReadResult } from "./history-worker.ts";
import { RETRY_AFTER_SECONDS } from "./limits.ts";
import type { versionStorage } from "./version-storage.ts";

const ROUTE = /^\/api\/scripts\/([^/]+)\/(versions|history)(?:\/([^/]+))?$/;
const ACTIVITY_PAGE = 200;
const READER_HEAP_MB = 512;
export const READ_BUDGET_BYTES = 384 * 1024 * 1024;

export function readInWorker(request: HistoryReadRequest, signal: AbortSignal): Promise<HistoryReadResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./history-worker.ts", import.meta.url), {
      workerData: request, resourceLimits: { maxOldGenerationSizeMb: READER_HEAP_MB }
    });
    let result: HistoryReadResult | undefined;
    const abort = () => { void worker.terminate(); };
    signal.addEventListener("abort", abort, { once: true });
    worker.once("message", (message: HistoryReadResult) => { result = message; });
    worker.once("error", error => { result = undefined; reject(error); });
    worker.once("exit", () => {
      signal.removeEventListener("abort", abort);
      if (result) resolve(result);
      else reject(new Error("History read stopped."));
    });
  });
}

type PlanResult = HistoryReadPlan | "missing" | "damaged";

export function versionRequests(
  versions: Pick<ReturnType<typeof versionStorage>, "list" | "plan">,
  history: Pick<ReturnType<typeof historyStorage>, "overview" | "findCut" | "activity" | "planRead">,
  access: Pick<ReturnType<typeof scriptAccess>, "authenticate">,
  origins: ReadonlySet<string>,
  { documentBytes, readLimit, readBudget = READ_BUDGET_BYTES, stopping, read }: {
    documentBytes: number; readLimit: number; readBudget?: number; stopping: () => boolean;
    read: (script: string, source: HistoryReadSource, allowance: number, signal: AbortSignal) => Promise<HistoryReadResult>;
  }
) {
  let reads = 0;
  let reserved = 0;
  function unavailable(response: ServerResponse): void {
    response.writeHead(503, { "Retry-After": RETRY_AFTER_SECONDS }).end();
  }

  async function send(response: ServerResponse, bytes: Uint8Array): Promise<void> {
    response.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": bytes.length }).end(bytes);
    await finished(response, { cleanup: true });
  }

  async function sendRead(script: string, plan: (below: number) => PlanResult, response: ServerResponse): Promise<void> {
    const cancelled = new AbortController();
    const cancel = () => { if (!response.writableFinished) cancelled.abort(); };
    response.once("close", cancel);
    let below = NO_CHECKPOINT_LIMIT;
    try {
      for (;;) {
        const planned = plan(below);
        if (typeof planned === "string") {
          response.writeHead(planned === "missing" ? 404 : 500).end();
          return;
        }
        if (reserved > 0 && reserved + planned.cost > readBudget) {
          unavailable(response);
          return;
        }
        reserved += planned.cost;
        try {
          const result = await read(script, planned.source, planned.cost, cancelled.signal);
          if (cancelled.signal.aborted) return;
          if (result.kind === "damaged-checkpoint" && planned.source.kind === "replay") {
            below = planned.source.through;
            continue;
          }
          if (result.kind === "bytes") await send(response, result.bytes);
          else response.writeHead(result.kind === "missing" ? 404 : 500).end();
          return;
        } finally {
          reserved -= planned.cost;
        }
      }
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
          await sendRead(script, below => history.planRead(script, { seq: Number(id) }, below), response);
        }
      } else if (id === undefined) {
        const entries = [...history.overview(script), ...versions.list(script)].sort((a, b) => b.createdAt - a.createdAt);
        response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(entries));
      } else {
        const legacy = versions.plan(script, id, documentBytes);
        const target = legacy ? undefined : history.findCut(script, id);
        if (legacy) await sendRead(script, () => legacy, response);
        else if (target === undefined) response.writeHead(404).end();
        else await sendRead(script, below => history.planRead(script, target, below), response);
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
