"use strict";

type HistoryStoreError = "quota" | "enospc" | "io" | "read-only";

export interface HistoryRoomResult { readonly evicted: number; readonly refused?: true; readonly short?: boolean }
export interface HistoryRoomSteps<T> {
  readonly attempt: () => Promise<T>;
  readonly emptyWaiting: () => Promise<number>;
  readonly makeRoom: () => Promise<HistoryRoomResult>;
}
export type HistoryRoomOutcome<T> =
  | { readonly ok: true; readonly stored: T; readonly evicted: number }
  | { readonly ok: false; readonly code: string; readonly evicted: number; readonly full: boolean };

export function errorCode(e: unknown): HistoryStoreError {
  const c = e && (e as Record<string, unknown>).code;
  if (c === "quota" || c === "enospc" || c === "io" || c === "read-only") return c;
  if (e && (e as Record<string, unknown>).name === "QuotaExceededError") return "quota";
  if (c === "ENOSPC" || c === "EDQUOT") return "enospc";
  return "io";
}
export function isNoRoom(code: unknown): boolean { return code === "quota" || code === "enospc"; }

export function textsSize(entries: readonly { readonly sha: string; readonly sizeBytes: number }[]): number {
  const sizes = new Map<string, number>();
  let total = 0;
  for (const { sha, sizeBytes } of entries) {
    const counted = sizes.get(sha) || 0;
    if (sizeBytes <= counted) continue;
    sizes.set(sha, sizeBytes);
    total += sizeBytes - counted;
  }
  return total;
}

export function createHistoryRoom() {
  let stuck = false;

  function full<T>(code: string, evicted: number): HistoryRoomOutcome<T> {
    return { ok: false, code: code, evicted: evicted, full: true };
  }

  async function retry<T>(code: string, steps: HistoryRoomSteps<T>): Promise<HistoryRoomOutcome<T>> {
    async function tryAgain(evicted: number): Promise<HistoryRoomOutcome<T>> {
      try {
        return { ok: true, stored: await steps.attempt(), evicted: evicted };
      } catch (error) {
        const again = errorCode(error);
        if (!isNoRoom(again)) return { ok: false, code: "io", evicted: evicted, full: evicted > 0 };
        // why: the refused attempt can leave its own text on disk, in the room the next step needs
        await steps.emptyWaiting();
        return full(again, evicted);
      }
    }

    if (await steps.emptyWaiting()) {
      const result = await tryAgain(0);
      if (result.ok || !result.full) return result;
      code = result.code;
    }
    if (stuck) return full(code, 0);
    const room = await steps.makeRoom().catch(function (): HistoryRoomResult { return { evicted: 0 }; });
    if (room.refused) return { ok: false, code: "io", evicted: 0, full: false };
    if (!room.evicted) { if (!room.short) stuck = true; return full(code, 0); }
    await steps.emptyWaiting();
    const result = await tryAgain(room.evicted);
    if (!result.ok && result.code !== "io") stuck = true;
    return result;
  }

  return { retry: retry, landed: function () { stuck = false; } };
}
