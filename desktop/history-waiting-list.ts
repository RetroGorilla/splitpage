"use strict";

import type { createBlobStore, isSha256 as IsSha256 } from "./blob-store.ts";

const { isSha256 }: { isSha256: typeof IsSha256 } = require("./blob-store.ts");

function createHistoryWaitingList({ bodies, beforeUnlink, onUnlinked }: {
  bodies: Pick<ReturnType<typeof createBlobStore>, "delete" | "has">;
  beforeUnlink: (sha: string) => Promise<void>;
  onUnlinked: () => void;
}) {
  let gone = new Set<string>();
  const orphans = new Set<string>();

  function waiting(trash: readonly string[], named: ReadonlySet<string>) {
    return trash.filter((s) => !named.has(s) && !gone.has(s));
  }

  function next(trash: readonly string[], dropped: readonly string[], put: readonly string[], named: ReadonlySet<string>) {
    const all = [...(Array.isArray(dropped) ? dropped as readonly string[] : []), ...put, ...trash, ...orphans];
    return [...new Set(all)].filter((s) => isSha256(s) && !named.has(s) && !gone.has(s));
  }

  async function unlink(shas: readonly string[]) {
    let removed = 0;
    for (const s of shas) {
      await beforeUnlink(s);
      const deleted = await bodies.delete(s);
      if (await bodies.has(s)) continue;
      gone.add(s);
      orphans.delete(s);
      onUnlinked();
      if (deleted) removed++;
    }
    return removed;
  }

  return {
    waiting,
    next,
    unlink,
    written: (sha: string) => { gone.delete(sha); },
    left: (put: readonly string[], named: ReadonlySet<string>) => { for (const s of put) if (!named.has(s)) orphans.add(s); },
    // why: the previous index can only name what the current one names or lists as trash, so these are in neither
    inNoIndex: (trash: readonly string[], named: ReadonlySet<string>) => [...orphans].filter((s) => !named.has(s) && !trash.includes(s)),
    listed: () => { gone = new Set(); },
    settled: () => { gone = new Set(); orphans.clear(); },
    inspect: () => ({ gone: [...gone], orphans: [...orphans] })
  };
}

export type { createHistoryWaitingList };

module.exports = { createHistoryWaitingList };
