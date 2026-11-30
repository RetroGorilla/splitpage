import { createHash } from "node:crypto";

export function scriptUsageKey(script: string): string {
  return createHash("sha256").update(script).digest("hex").slice(0, 16);
}

export function accountUsageKey(account: string): string {
  return createHash("sha256").update("account:").update(account).digest("hex").slice(0, 16);
}

export interface RelayLatency {
  readonly count: number;
  readonly lastMs: number | null;
  readonly maxMs: number;
}

export interface RelayTransferRecord {
  readonly largestIncomingBytes: number;
  readonly largestOutgoingBytes: number;
  readonly refusals: number;
  readonly lastRefusalAt: string | null;
}

export interface RelayDiagnosticsSnapshot {
  readonly transfer: RelayTransferRecord;
  readonly latency: { readonly store: RelayLatency; readonly load: RelayLatency };
  readonly startedAt: number;
}

function latencyRecorder() {
  let count = 0, lastMs: number | null = null, maxMs = 0;
  return {
    record(ms: number): void {
      count++;
      lastMs = ms;
      maxMs = Math.max(maxMs, ms);
    },
    snapshot: (): RelayLatency => ({ count, lastMs, maxMs })
  };
}

export function relayDiagnostics(clock = () => performance.now(), wallClock = () => Date.now()) {
  const store = latencyRecorder(), load = latencyRecorder();
  const startedAt = wallClock();
  let largestIncomingBytes = 0, largestOutgoingBytes = 0, refusals = 0;
  let lastRefusalAt: string | null = null;

  function timed<T>(recorder: ReturnType<typeof latencyRecorder>, run: () => T): T {
    const started = clock();
    try { return run(); } finally { recorder.record(clock() - started); }
  }

  return {
    incoming(bytes: number): void { largestIncomingBytes = Math.max(largestIncomingBytes, bytes); },
    outgoing(bytes: number): void { largestOutgoingBytes = Math.max(largestOutgoingBytes, bytes); },
    refused(): void {
      refusals++;
      lastRefusalAt = new Date(wallClock()).toISOString();
    },
    timeStore: <T>(run: () => T): T => timed(store, run),
    timeLoad: <T>(run: () => T): T => timed(load, run),
    snapshot: (): RelayDiagnosticsSnapshot => ({
      transfer: { largestIncomingBytes, largestOutgoingBytes, refusals, lastRefusalAt },
      latency: { store: store.snapshot(), load: load.snapshot() },
      startedAt
    })
  };
}
