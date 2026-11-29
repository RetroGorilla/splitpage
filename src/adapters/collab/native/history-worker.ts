import type { HistoryWorkerReply, HistoryWorkerRequest } from "./history-worker-entry.ts";

declare const SPLITPAGE_HISTORY_WORKER: string | undefined;

export function startHistoryWorker(onFailure: () => void) {
  if (typeof SPLITPAGE_HISTORY_WORKER !== "string") throw new Error("The version preview is unavailable.");
  let url: string | undefined = URL.createObjectURL(new Blob([SPLITPAGE_HISTORY_WORKER], { type: "text/javascript" }));
  function releaseUrl() {
    if (url === undefined) return;
    URL.revokeObjectURL(url);
    url = undefined;
  }
  let worker: Worker;
  try { worker = new Worker(url); }
  catch (error) { releaseUrl(); throw error; }
  let pending: { resolve: (reply: HistoryWorkerReply) => void; reject: (error: Error) => void } | undefined;
  let closed = false;
  worker.onmessage = (event: MessageEvent<HistoryWorkerReply>) => {
    releaseUrl();
    const reply = pending;
    pending = undefined;
    reply?.resolve(event.data);
  };
  function fail() {
    close();
    onFailure();
  }
  worker.onerror = fail;
  worker.onmessageerror = fail;

  function close() {
    if (closed) return;
    closed = true;
    worker.terminate();
    releaseUrl();
    pending?.reject(new Error("The version preview closed."));
    pending = undefined;
  }

  return {
    request(input: HistoryWorkerRequest): Promise<HistoryWorkerReply> {
      if (closed) throw new Error("The version preview closed.");
      if (pending) throw new Error("Another version is opening.");
      return new Promise((resolve, reject) => {
        const bytes = input.kind === "legacy" ? input.state : input.base;
        worker.postMessage(input, bytes?.buffer instanceof ArrayBuffer ? [bytes.buffer] : []);
        pending = { resolve, reject };
      });
    },
    close
  };
}
