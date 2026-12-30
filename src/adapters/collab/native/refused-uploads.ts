import type { CollaborationPictureCounts, PictureRefusal } from "../../../application/collaboration/state.ts";

// why: the relay may hear of a removal after the first try, and a script that stays full is not asked again and again
const ROOM_TRIES_MS = [500, 5_000, 30_000];

export function createRefusedUploads(tell: ((sha: string, reason: PictureRefusal) => void) | undefined, retry: () => void, ended: AbortSignal) {
  const settled = new Set<string>();
  // why: a try for room sends a refused upload again, but the picture stays unshared until one succeeds
  const unshared = new Map<string, { reason: PictureRefusal; bytes: number }>();
  let tries: number[] = [];
  let changesArrived = false, triedAgain = false, uploading = false;
  let timer: ReturnType<typeof setTimeout> | undefined, timerDelay = 0;
  let used: ReadonlySet<string> = new Set();
  const shownRefusals = () => [...unshared].filter(([sha]) => used.has(sha));
  const waiting = () => [...unshared].filter(([sha, { reason }]) => reason === "in-use-full" && settled.has(sha));
  function stop() {
    clearTimeout(timer);
    timer = undefined;
  }
  function seekRoom() {
    if (ended.aborted || timer !== undefined || !waiting().length) return;
    const delay = tries.shift();
    if (delay === undefined) return;
    timerDelay = delay;
    timer = setTimeout(() => {
      timer = undefined;
      // why: when the smallest picture does not fit, none of the others does
      const [smallest] = waiting().sort(([, a], [, b]) => a.bytes - b.bytes);
      if (!smallest) return;
      settled.delete(smallest[0]);
      retry();
    }, delay);
  }
  // why: a picture removed offline still counts for an upload that overtakes the removal, so these share one more try
  function tryAgainOnce() {
    if (!changesArrived || triedAgain || uploading) return;
    triedAgain = true;
    if (!waiting().length) return;
    // why: a try already planned for later would let an upload that starts meanwhile take this one
    if (timer !== undefined) {
      stop();
      tries.unshift(timerDelay);
    }
    if (tries[0] !== 0) tries.unshift(0);
  }
  function uploadEnded() {
    uploading = false;
    tryAgainOnce();
    seekRoom();
  }
  ended.addEventListener("abort", stop, { once: true });
  return {
    has: (sha: string) => settled.has(sha),
    sending() { uploading = true; },
    uploadEnded,
    changesArrived() {
      changesArrived = true;
      tryAgainOnce();
      seekRoom();
    },
    record(sha: string, outcome: PictureRefusal | "stored", bytes: number) {
      if (outcome === "stored") {
        if (unshared.get(sha)?.reason === "in-use-full") tries.unshift(0);
        unshared.delete(sha);
      } else {
        settled.add(sha);
        unshared.set(sha, { reason: outcome, bytes });
      }
      uploadEnded();
    },
    track(current: ReadonlySet<string>, shown: Iterable<string> = current) {
      const before = used;
      used = new Set(shown);
      const freed = [...before].some(sha => !used.has(sha) && !unshared.has(sha));
      for (const sha of settled) if (!current.has(sha)) settled.delete(sha);
      for (const sha of unshared.keys()) if (!current.has(sha)) unshared.delete(sha);
      if (!freed) return;
      stop();
      tries = [...ROOM_TRIES_MS];
      seekRoom();
    },
    used: () => used,
    counts(transfers: CollaborationPictureCounts): CollaborationPictureCounts {
      const refused = shownRefusals()[0]?.[1].reason;
      return Object.freeze({ ...transfers, ...(refused && { refused }) });
    },
    tell() { for (const [sha, { reason }] of shownRefusals()) tell?.(sha, reason); }
  };
}
