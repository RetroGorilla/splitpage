import { Doc, encodeStateAsUpdate } from "yjs";
import { HISTORY_RESTORE_DOWNLOAD, HISTORY_RESTORE_QUERY, readHistoryRestoreSignal } from "../../../../shared/collaboration-restore.ts";
import { COLLABORATION_SCHEMA } from "../../../../shared/collaboration-schema.ts";
import { COLLABORATION_ROLES_QUERY } from "../../../../shared/collaboration-roles.ts";
import { RELAY_FRAME_WINDOW_MS, transferWindowMs } from "../../../../shared/collaboration-transfer.ts";
import { StateFirstProvider } from "./state-first-provider.ts";

export class InvitationSnapshotError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super("Could not load the shared script from the relay.");
    this.reason = reason;
  }
}

export interface NativeInvitationSeed {
  readonly state: Uint8Array;
  readonly lastRestore?: number;
  readonly readOnly?: true;
}

const CONNECT_WAIT_MS = transferWindowMs(0);

async function captureInvitation(url: string, script: string, token: string, includeRestore: boolean,
  signal?: AbortSignal, waitMs = RELAY_FRAME_WINDOW_MS): Promise<NativeInvitationSeed> {
  const relay = new URL(url);
  relay.searchParams.set("wire", "1");
  relay.searchParams.set("schema", COLLABORATION_SCHEMA);
  relay.searchParams.set("gallery", "read");
  relay.searchParams.set(COLLABORATION_ROLES_QUERY, "1");
  if (includeRestore) relay.searchParams.set(HISTORY_RESTORE_QUERY, "1");

  async function attempt(): Promise<NativeInvitationSeed | "stalled" | "dropped"> {
    signal?.throwIfAborted();
    const document = new Doc({ gc: false });
    let authenticated = false;
    let provider: StateFirstProvider | undefined;
    let abort: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const synced = await new Promise<NativeInvitationSeed | "stalled" | "dropped">((resolve, reject) => {
        let awaitCheckpoint = false, downloaded = false;
        function finish(lastRestore?: number) {
          try {
            resolve({ state: encodeStateAsUpdate(document), ...(lastRestore !== undefined && { lastRestore }),
              ...(provider?.authorizedScope === "readonly" && { readOnly: true }) });
          }
          catch (error) { reject(error); }
        }
        abort = () => reject(signal?.reason);
        signal?.addEventListener("abort", abort, { once: true });
        timer = setTimeout(() => resolve("dropped"), CONNECT_WAIT_MS);
        provider = new StateFirstProvider({
          url: relay.href, name: script, token, document, awareness: null,
          onAuthenticated() {
            if (authenticated) return;
            authenticated = true;
            clearTimeout(timer);
            timer = setTimeout(() => resolve("stalled"), waitMs);
          },
          onAuthenticationFailed({ reason }) { reject(new InvitationSnapshotError(reason)); },
          onStateless({ payload }) {
            if (!includeRestore) return;
            if (payload === HISTORY_RESTORE_DOWNLOAD) {
              awaitCheckpoint = true;
              provider?.awaitRestoreDownload();
            } else if (awaitCheckpoint && downloaded) {
              const restore = readHistoryRestoreSignal(payload);
              // why: later frames can already be queued when the snapshot promise resumes.
              if (restore?.kind === "sync") finish(restore.beforeSequence);
            }
          },
          onClose({ event }) {
            if (event.reason === "access-removed" || event.reason === "password-changed") reject(new InvitationSnapshotError(event.reason));
            else resolve("dropped");
          }
        }, () => {
          downloaded = true;
          if (!awaitCheckpoint) finish();
        }, () => {}, () => true);
      });
      signal?.throwIfAborted();
      return synced;
    } finally {
      clearTimeout(timer);
      if (abort) signal?.removeEventListener("abort", abort);
      try { provider?.destroy(); }
      finally { document.destroy(); }
    }
  }

  const first = await attempt();
  if (typeof first !== "string") return first;
  const second = await attempt();
  if (typeof second !== "string") return second;
  throw new InvitationSnapshotError(second === "stalled" ? "script-too-large-for-connection" : "relay-unreachable");
}

export function readInvitationSeed(url: string, script: string, token: string, signal?: AbortSignal): Promise<NativeInvitationSeed> {
  return captureInvitation(url, script, token, true, signal);
}

export async function readInvitationSnapshot(url: string, script: string, token: string, signal?: AbortSignal,
  waitMs = RELAY_FRAME_WINDOW_MS): Promise<Uint8Array> {
  return (await captureInvitation(url, script, token, false, signal, waitMs)).state;
}
