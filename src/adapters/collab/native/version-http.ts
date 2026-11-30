import { presenceName } from "../../../../shared/collaboration-presence.ts";
import { HISTORY_RESTORE_PATH, HISTORY_RESTORE_PROTOCOL } from "../../../../shared/collaboration-restore.ts";
import { RELAY_MAX_PAYLOAD_BYTES, transferWindowMs } from "../../../../shared/collaboration-transfer.ts";
import type { NativeHistoryRestoreProposal } from "./restore.ts";

const VERSION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export class SharedRestoreHttpError extends Error {
  readonly status: number;

  constructor(status: number) {
    super("Could not restore the shared version.");
    this.status = status;
  }
}

export interface SharedHistoryTiming {
  readonly headerMs: number;
  readonly stallMs: number;
}

const HISTORY_TIMING: SharedHistoryTiming = Object.freeze({ headerMs: transferWindowMs(0), stallMs: transferWindowMs(0) });

export function sharedHistoryHttp(origin: string, script: string, token: string, timing: SharedHistoryTiming = HISTORY_TIMING) {
  const path = "/api/scripts/" + encodeURIComponent(script);
  const history = "/history/v1";

  function send(suffix: string, signal: AbortSignal, options?: Pick<RequestInit, "method" | "body" | "headers">,
    timeoutMs: number | null = transferWindowMs(0)) {
    const headers = new Headers(options?.headers);
    headers.set("Authorization", "Bearer " + token);
    return fetch(new URL(path + suffix, origin), {
      ...options,
      headers,
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      signal: timeoutMs === null ? signal : AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
    });
  }

  async function request(suffix: string, signal: AbortSignal, options?: Pick<RequestInit, "method" | "body" | "headers">,
    timeoutMs?: number | null) {
    const response = await send(suffix, signal, options, timeoutMs);
    if (response.ok) return response;
    await response.body?.cancel();
    throw new Error("Could not access shared versions.");
  }

  async function download(suffix: string, signal: AbortSignal): Promise<Uint8Array> {
    const stalled = new AbortController();
    let timer = setTimeout(() => stalled.abort(new Error("The relay did not answer.")), timing.headerMs);
    const progress = () => {
      clearTimeout(timer);
      timer = setTimeout(() => stalled.abort(new Error("The relay stopped sending the version.")), timing.stallMs);
    };
    try {
      const response = await request(suffix, AbortSignal.any([signal, stalled.signal]), undefined, null);
      progress();
      const reader = response.body?.getReader();
      const parts: Uint8Array[] = [];
      let length = 0;
      for (let part = await reader?.read(); part && !part.done; part = await reader?.read()) {
        progress();
        parts.push(part.value);
        length += part.value.byteLength;
      }
      const bytes = new Uint8Array(length);
      let offset = 0;
      for (const part of parts) {
        bytes.set(part, offset);
        offset += part.byteLength;
      }
      return bytes;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async list(signal: AbortSignal) {
      const result: { cuts?: unknown; canName?: unknown; canRestore?: unknown; restoreProtocol?: unknown; accountDisplayName?: unknown } | null =
        await (await request(history, signal)).json();
      if (!Array.isArray(result?.cuts) || typeof result.canName !== "boolean") throw new Error("Invalid versions list.");
      // why: a v9 relay sends no canRestore, and there only the owner may name.
      const canRestore = typeof result.canRestore === "boolean" ? result.canRestore : result.canName;
      const cuts = result.cuts.map((entry: {
        id?: unknown; sequence?: unknown; createdAt?: unknown; editors?: unknown; kind?: unknown; name?: unknown; namedBy?: unknown;
        beforeRestore?: { prominent?: unknown; targetSequence?: unknown; targetName?: unknown; restoredBy?: unknown; restoredByYou?: unknown };
      }) => {
        if (!entry || typeof entry.createdAt !== "number" || !Number.isFinite(new Date(entry.createdAt).getTime()) ||
            !Array.isArray(entry.editors) || !entry.editors.every(name => typeof name === "string") ||
            (entry.name !== null && typeof entry.name !== "string")) {
          throw new Error("Invalid version entry.");
        }
        const { kind, name, editors, id, sequence } = entry;
        const common = { at: entry.createdAt, names: editors as string[], name };
        if (kind === "legacy" && typeof id === "string" && VERSION_ID.test(id)) return { ...common, id, kind } as const;
        if ((kind === "store" || kind === "reconnect") && typeof sequence === "number" &&
            Number.isSafeInteger(sequence) && sequence > 0) {
          const marker = entry.beforeRestore;
          const beforeRestore = typeof marker?.prominent === "boolean" && typeof marker.restoredBy === "string"
            && typeof marker.targetSequence === "number" && Number.isSafeInteger(marker.targetSequence)
            && marker.targetSequence > 0 && (typeof marker.targetName === "string" || marker.targetName === null)
            ? { prominent: marker.prominent, targetSequence: marker.targetSequence, restoredBy: marker.restoredBy, targetName: marker.targetName,
              ...(typeof marker.restoredByYou === "boolean" && { restoredByYou: marker.restoredByYou }) } : undefined;
          return { ...common, id: String(sequence), sequence, kind, ...(beforeRestore && { beforeRestore }),
            ...(typeof entry.namedBy === "string" && { namedBy: entry.namedBy }) } as const;
        }
        throw new Error("Invalid version entry.");
      });
      return { canName: result.canName, canRestore, restoreSupported: result.restoreProtocol === HISTORY_RESTORE_PROTOCOL, cuts,
        ...(typeof result.accountDisplayName === "string" && { accountDisplayName: result.accountDisplayName }) };
    },
    async readLegacy(id: string, signal: AbortSignal) {
      if (!VERSION_ID.test(id)) throw new Error("Invalid version.");
      return download("/versions/" + id, signal);
    },
    async read(sequence: number, signal: AbortSignal) {
      return download(history + "/" + sequence, signal);
    },
    async name(sequence: number, name: string | null, signal: AbortSignal) {
      await request(history + "/" + sequence + "/name", signal, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(name)
      });
    },
    async restore(sequence: number, proposal: NativeHistoryRestoreProposal, restoredBy: string, signal: AbortSignal) {
      signal.throwIfAborted();
      if (!Number.isSafeInteger(sequence) || sequence <= 0) throw new Error("Invalid version.");
      const { expectedSnapshot, update } = proposal;
      const size = 4 + expectedSnapshot.byteLength + (update?.byteLength ?? 0);
      if (size > RELAY_MAX_PAYLOAD_BYTES) return "too-large" as const;
      const body = new Uint8Array(size);
      new DataView(body.buffer).setUint32(0, expectedSnapshot.length);
      body.set(expectedSnapshot, 4);
      if (update) body.set(update, 4 + expectedSnapshot.length);
      try {
        const response = await send(history + "/" + sequence + "/" + HISTORY_RESTORE_PATH, signal, {
          method: "POST", body,
          headers: {
            "Content-Type": "application/octet-stream",
            "Splitpage-Restored-By": encodeURIComponent(presenceName(restoredBy))
          }
        }, transferWindowMs(size));
        if (response.status === 413) {
          void response.body?.cancel().catch(() => {});
          return "too-large" as const;
        }
        if (response.status !== 200 && response.status !== 409) {
          await response.body?.cancel();
          throw new SharedRestoreHttpError(response.status);
        }
        const contentType = response.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase();
        if (contentType !== "application/json") {
          await response.body?.cancel();
          throw new Error("Invalid shared restore response.");
        }
        const result: { kind?: unknown } | null = await response.json();
        signal.throwIfAborted();
        const kind = result?.kind;
        if (response.status === 409 && kind === "stale") return kind;
        if (response.status === 200 && (kind === "noop" || kind === "restored")) return kind;
        throw new Error("Invalid shared restore response.");
      } catch (error) {
        if (error instanceof SharedRestoreHttpError && [400, 403, 404, 405].includes(error.status)) throw error;
        return "unknown" as const;
      }
    }
  };
}
