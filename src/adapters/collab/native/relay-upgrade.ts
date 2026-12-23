import {
  FIRST_LOAD_INTERRUPTED_MESSAGE, PERMANENT_COLLABORATION_REFUSALS
} from "../../../application/collaboration/state.ts";
import { returningJoinCopy, validateJoinedSeed } from "./convert-joins.ts";
import { galleryReturnStatus } from "./convert-gallery.ts";
import { applyNativePeerUpdate } from "./peer-update.ts";
import type { openNativeSession } from "./session.ts";
import { InvitationSnapshotError, readInvitationSnapshot } from "./invitation-snapshot.ts";

export const STORAGE_RETRY_MS = 500;
export const MAX_STORAGE_RETRY_MS = 30_000;
export const PERMANENT_REFUSALS = new Set<string>(PERMANENT_COLLABORATION_REFUSALS);
export const TEMPORARY_REFUSALS = new Set([
  "too-many-connections",
  "rate-limited"
]);

type UpgradeEvent =
  | { readonly kind: "authentication-failed" | "temporary-refusal"; readonly reason: string }
  | { readonly kind: "join-recovery" | "first-load-too-large" | "merge-too-large"; readonly message: string };

export interface RelayCopyUpgrade {
  readonly target: Omit<ReturnType<typeof openNativeSession>, "commands">;
  readonly url: string;
  readonly name: string;
  readonly token: () => string;
  readonly saveJoinRecovery: ((file: string) => Promise<boolean>) | undefined;
  readonly emit: (event: UpgradeEvent) => void;
  readonly reconnect: () => void;
  readonly begin: (check: AbortController) => () => boolean;
}

export async function upgradeRelayCopy(joined: boolean, copy: RelayCopyUpgrade, delay = STORAGE_RETRY_MS): Promise<void> {
  const { target, url, name, saveJoinRecovery, emit } = copy;
  const check = new AbortController();
  const active = copy.begin(check);
  let reading = true;
  try {
    const base = await readInvitationSnapshot(url, name, copy.token(), check.signal);
    reading = false;
    if (!active()) return;
    const device = target.encodeState();
    const empty = device.length === 2 && device[0] === 0 && device[1] === 0;
    if (joined) {
      validateJoinedSeed(base);
      const result = empty ? null : returningJoinCopy(base, device);
      if (result?.kind === "recover") {
        // why: sending the old update would introduce unverified text into the converted script.
        const revision = target.revision();
        const saved = await saveJoinRecovery?.(result.file);
        if (active() && saved && target.revision() === revision) {
          emit({ kind: "join-recovery", message: "This script was upgraded. Check your separate recovery copy for local edits. This device remains offline." });
          return;
        }
        throw new Error("Recovery copy was not saved");
      }
    }
    if ((joined || empty || galleryReturnStatus(base, device) === "covered") && applyNativePeerUpdate(target, base)) {
      target.clearUndoAfterRestore(() => {
        if (active()) copy.reconnect();
      });
      return;
    }
  } catch (error) {
    if (!active() || check.signal.aborted) return;
    if (joined && reading && error instanceof InvitationSnapshotError) {
      const { reason } = error;
      if (PERMANENT_REFUSALS.has(reason)) {
        emit({ kind: "authentication-failed", reason });
        return;
      }
      if (reason === "script-too-large-for-connection") {
        emit({ kind: "first-load-too-large", message: FIRST_LOAD_INTERRUPTED_MESSAGE });
        return;
      }
      if (reason === "relay-unreachable" || TEMPORARY_REFUSALS.has(reason)) {
        // why: only the read may retry until the relay proves it already has this device's edits.
        emit({ kind: "temporary-refusal", reason });
        const retry = setTimeout(() => {
          if (active()) void upgradeRelayCopy(true, copy, Math.min(delay * 2, MAX_STORAGE_RETRY_MS));
        }, delay);
        check.signal.addEventListener("abort", () => clearTimeout(retry), { once: true });
        return;
      }
    }
  }
  if (active()) emit({ kind: joined ? "join-recovery" : "merge-too-large", message: "This script was upgraded. Export a copy to keep your local work before rejoining." });
}
