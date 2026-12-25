import type { TestContext } from "node:test";
import { Worker as Thread } from "node:worker_threads";
import { historyWorkerJs } from "../../../../build.mjs";
import type { HistoryWorkerReply, HistoryWorkerRequest } from "../../../../src/adapters/collab/native/history-worker-entry.ts";

let workerBundle: string | undefined;

export function installRealHistoryWorker(t: TestContext, deliver?: (reply: HistoryWorkerReply, send: () => void) => void) {
  const bundle = workerBundle ??= historyWorkerJs();
  t.mock.method(URL, "createObjectURL", () => "blob:history-test");
  t.mock.method(URL, "revokeObjectURL", () => {});
  const threads = new Set<Thread>();
  class RealWorker {
    onmessage?: (event: { data: HistoryWorkerReply }) => void;
    onerror?: (error: Error) => void;
    onmessageerror?: () => void;
    readonly thread = new Thread(`
      const { parentPort } = require("node:worker_threads");
      globalThis.postMessage = (data, transfer) => parentPort.postMessage(data, transfer);
      ${bundle}
      parentPort.on("message", data => globalThis.onmessage({ data }));
    `, { eval: true });
    constructor() {
      threads.add(this.thread);
      this.thread.on("exit", () => threads.delete(this.thread));
      this.thread.on("message", (data: HistoryWorkerReply) => {
        const send = () => this.onmessage?.({ data });
        if (deliver) deliver(data, send);
        else send();
      });
      this.thread.on("error", (error: Error) => this.onerror?.(error));
      this.thread.on("messageerror", () => this.onmessageerror?.());
    }
    postMessage(data: HistoryWorkerRequest, transfer?: ArrayBuffer[]) { this.thread.postMessage(data, transfer); }
    terminate() { void this.thread.terminate(); }
  }
  Reflect.set(globalThis, "SPLITPAGE_HISTORY_WORKER", bundle);
  Reflect.set(globalThis, "Worker", RealWorker);
  t.after(async () => {
    await Promise.all([...threads].map(thread => thread.terminate()));
    Reflect.deleteProperty(globalThis, "Worker");
    Reflect.deleteProperty(globalThis, "SPLITPAGE_HISTORY_WORKER");
  });
}
