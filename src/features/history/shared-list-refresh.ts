import type { SharedHistorySource } from "./ports.ts";

export function createSharedListRefresh(
  source: () => SharedHistorySource | null,
  blocked: () => boolean,
  publish: (listed: Awaited<ReturnType<SharedHistorySource["list"]>>, signal: AbortSignal) => void
) {
  let listing: AbortSignal | undefined;
  let running: AbortController | undefined;
  let waiting = false;

  async function refresh() {
    const from = source();
    if (!from || blocked()) return;
    if (listing || running) { waiting = true; return; }
    const mine = running = new AbortController();
    try {
      const listed = await from.list(mine.signal);
      if (!mine.signal.aborted && from === source() && !blocked()) publish(listed, mine.signal);
    } catch { }
    finally {
      if (running === mine) {
        running = undefined;
        runWaiting();
      }
    }
  }

  function runWaiting() {
    if (!waiting) return;
    waiting = false;
    void refresh();
  }

  function cancel() {
    running?.abort();
    running = undefined;
  }

  return {
    refresh,
    cancel,
    reset() { cancel(); listing = undefined; waiting = false; },
    start(signal: AbortSignal) { listing = signal; },
    finish(signal: AbortSignal) {
      if (listing !== signal) return;
      listing = undefined;
      runWaiting();
    }
  };
}
