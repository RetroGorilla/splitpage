import type { CollaborationPictureCounts, PictureRefusal } from "../../../application/collaboration/state.ts";

export function createRefusedUploads(tell?: (sha: string, reason: PictureRefusal) => void) {
  const settled = new Set<string>();
  // why: a reconnect tries a refused upload again, but the picture stays unshared until one succeeds
  const unshared = new Map<string, PictureRefusal>();
  let used: ReadonlySet<string> = new Set();
  const shownRefusals = () => [...unshared].filter(([sha]) => used.has(sha));
  return {
    has: (sha: string) => settled.has(sha),
    record(sha: string, outcome: PictureRefusal | "stored") {
      if (outcome === "stored") unshared.delete(sha);
      else {
        settled.add(sha);
        unshared.set(sha, outcome);
      }
    },
    track(current: ReadonlySet<string>, shown: Iterable<string> = current) {
      used = new Set(shown);
      for (const sha of settled) if (!current.has(sha)) settled.delete(sha);
      for (const sha of unshared.keys()) if (!current.has(sha)) unshared.delete(sha);
    },
    used: () => used,
    counts(transfers: CollaborationPictureCounts): CollaborationPictureCounts {
      const refused = shownRefusals()[0]?.[1];
      return Object.freeze({ ...transfers, ...(refused && { refused }) });
    },
    tell() { for (const [sha, reason] of shownRefusals()) tell?.(sha, reason); },
    reconnect() { settled.clear(); }
  };
}
