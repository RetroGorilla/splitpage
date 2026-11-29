import type { HistoryWorkerReply, HistoryWorkerRequest } from "./history-worker-entry.ts";

declare const SPLITPAGE_HISTORY_WORKER: string | undefined;

export function startHistoryWorker() {
  if (typeof SPLITPAGE_HISTORY_WORKER !== "string") throw new Error("The version preview is unavailable.");
  const url = URL.createObjectURL(new Blob([SPLITPAGE_HISTORY_WORKER], { type: "text/javascript" }));
  let worker: Worker;
  try { worker = new Worker(url); }
  finally { URL.revokeObjectURL(url); }
  let pending: { resolve: (reply: HistoryWorkerReply) => void; reject: (error: Error) => void } | undefined;
  let closed = false;
  worker.onmessage = (event: MessageEvent<HistoryWorkerReply>) => {
    const reply = pending;
    pending = undefined;
    reply?.resolve(event.data);
  };
  worker.onerror = () => close();
  worker.onmessageerror = () => close();

  function close() {
    if (closed) return;
    closed = true;
    worker.terminate();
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
