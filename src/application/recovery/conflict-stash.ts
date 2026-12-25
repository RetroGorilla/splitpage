import { isSha256Hex } from "../../../shared/blob-policy.ts";
import type { CapabilityPort } from "../session/ports.ts";

const STASH_KEY = "splitpage-conflict-stash";
const RELOAD_GUARD_KEY = "splitpage-conflict-reloaded";

export interface KeyValueStorage {
  readonly getItem: (key: string) => string | null;
  readonly setItem: (key: string, value: string) => void;
  readonly removeItem: (key: string) => void;
}

export interface ConflictStashPorts {
  readonly capability: Pick<CapabilityPort, "stash">;
  readonly entryCapability: Pick<CapabilityPort, "stash">;
  readonly storage: () => KeyValueStorage | null | undefined;
  readonly internImage: (dataUrl: string) => void;
}

export interface StashedWork {
  [field: string]: unknown;
  mine?: unknown;
  base?: unknown;
  blobs?: unknown;
}

export interface ConflictStash {
  readonly save: (payload: StashedWork) => boolean;
  readonly read: () => StashedWork | null;
  readonly clear: () => void;
  readonly accept: <T>(stash: T) => T;
  readonly dropReloadGuard: () => void;
}

export function createConflictStash(ports: ConflictStashPorts): ConflictStash {
  function refused(): boolean {
    return !ports.capability.stash().allowed;
  }

  function storage(): KeyValueStorage {
    const found = ports.storage();
    if (!found) throw new Error("no session storage");
    return found;
  }

  function internBlobs(blobs: unknown): void {
    if (!blobs || typeof blobs !== "object") return;
    const table = blobs as Record<string, unknown>;
    Object.keys(table).forEach(function (sha) {
      const dataUrl = table[sha];
      if (isSha256Hex(sha) && typeof dataUrl === "string") ports.internImage(dataUrl);
    });
  }

  return Object.freeze({
    save: function (payload: StashedWork): boolean {
      if (refused()) return false;
      try {
        storage().setItem(STASH_KEY, JSON.stringify(payload));
        return true;
      } catch (e) { return false; }
    },
    read: function (): StashedWork | null {
      if (!ports.entryCapability.stash().allowed) return null;
      try {
        const raw = storage().getItem(STASH_KEY);
        return raw ? JSON.parse(raw) as StashedWork : null;
      } catch (e) { return null; }
    },
    clear: function (): void {
      if (refused()) return;
      try { storage().removeItem(STASH_KEY); } catch (e) {}
    },
    accept: function <T>(stash: T): T {
      if (!ports.entryCapability.stash().allowed) return stash;
      if (!stash || typeof stash !== "object") return stash;
      internBlobs((stash as StashedWork).blobs);
      return stash;
    },
    dropReloadGuard: function (): void {
      if (refused()) return;
      try { storage().removeItem(RELOAD_GUARD_KEY); } catch (e) {}
    }
  });
}
