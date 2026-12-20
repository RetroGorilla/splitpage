import {
  FIRST_LOAD_INTERRUPTED_MESSAGE, MERGE_TOO_LARGE_MESSAGE, PERMANENT_COLLABORATION_REFUSALS, TRANSFER_TOO_LARGE_MESSAGE
} from "../../../application/collaboration/state.ts";
import { WebSocketStatus } from "@hocuspocus/provider";
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from "y-protocols/awareness";
import { nativeStoreSession } from "./local-store.ts";
import { NATIVE_JOIN_FORMAT } from "./roots.ts";
import { returningJoinCopy, validateJoinedSeed } from "./convert-joins.ts";
import { galleryReturnStatus } from "./convert-gallery.ts";
import { applyNativePeerUpdate } from "./peer-update.ts";
import { openNativeSession } from "./session.ts";
import type { NativeSessionChange, NativeSessionOptions } from "./editing-session.ts";
import { InvitationSnapshotError, readInvitationSnapshot } from "./invitation-snapshot.ts";
import { StateFirstProvider } from "./state-first-provider.ts";
import { bindNativePresence } from "./presence.ts";
import type { PresencePeer, PresenceProfile } from "../../../application/collaboration/presence.ts";
import { COLLABORATION_SCHEMA, joinGeneration } from "../../../../shared/collaboration-schema.ts";
import { COLLABORATION_ROLES_QUERY } from "../../../../shared/collaboration-roles.ts";
import { HISTORY_RESTORE_DOWNLOAD, HISTORY_RESTORE_QUERY, readHistoryRestoreSignal } from "../../../../shared/collaboration-restore.ts";
import { RELAY_HEARTBEAT_MS } from "../../../../shared/collaboration-transfer.ts";
import { DURABILITY_BARRIER, DURABLE_ACK, DURABLE_ACKS, STORAGE_UNAVAILABLE } from "../../../../shared/collaboration-durability.ts";

type Session = ReturnType<typeof openNativeSession>;

export interface NativeRelayStatus {
  readonly connected: boolean;
  readonly firstSyncDone: boolean;
  readonly pendingChangeCount: number;
  readonly serverSaved: boolean;
}

export type NativeRelayEvent<S = Session> =
  | { readonly kind: "status"; readonly status: NativeRelayStatus }
  | { readonly kind: "session-replaced"; readonly session: S; readonly undoHistory: "fresh" }
  | { readonly kind: "session-reopen-failed"; readonly error: unknown }
  | { readonly kind: "authentication-failed"; readonly reason: string }
  | { readonly kind: "temporary-refusal"; readonly reason: string }
  | { readonly kind: "merge-too-large"; readonly message: string }
  | { readonly kind: "join-recovery"; readonly message: string }
  | { readonly kind: "first-load-too-large"; readonly message: string }
  | { readonly kind: "restored"; readonly beforeSequence: number }
  | { readonly kind: "synced" };

export interface NativeRelayOptions<S = Session> {
  readonly url: string;
  readonly name: string;
  readonly token: string;
  readonly readOnly?: boolean;
  readonly sessionOptions: NativeSessionOptions;
  readonly saveJoinRecovery?: (file: string) => Promise<boolean>;
  readonly onEvent: (event: NativeRelayEvent<S>) => void;
  readonly reopen?: (failed: S) => Promise<S>;
  readonly now?: () => number;
  readonly onPresence?: (peers: readonly PresencePeer[]) => void;
  readonly pictureEvidence?: {
    readonly reconnect: (session: S) => void;
    readonly confirmed: (session: S) => boolean;
  };
}

const MESSAGE_TOO_BIG = 1009;
const FIRST_LOAD_RESTARTS = 1;
const FIRST_LOAD_MARGIN_MS = 100;
const BARRIER_RETRY_DELAY_MS = 100;
const STORAGE_RETRY_MS = 500;
const MAX_STORAGE_RETRY_MS = 30_000;
const PERMANENT_REFUSALS = new Set<string>(PERMANENT_COLLABORATION_REFUSALS);
const TEMPORARY_REFUSALS = new Set([
  "too-many-connections",
  "rate-limited"
]);

export function openNativeRelay(session: Session, options: NativeRelayOptions) {
  const replica = nativeStoreSession(session);
  if (replica && options.reopen !== replica.reopen) throw new Error("A store-backed relay requires its store's reopen function.");
  return openEditingRelay<Session>(session, options, openNativeSession, replica);
}

type RelaySession = Omit<Session, "commands">;

export function openEditingRelay<S extends RelaySession>(session: S, { url, name, token, readOnly = false, sessionOptions, onEvent, reopen, onPresence,
  pictureEvidence, saveJoinRecovery, now = () => performance.now() }: NativeRelayOptions<S>,
  restore: (source: { kind: "state"; state: Uint8Array }, options: NativeSessionOptions) => S,
  replica?: Pick<NonNullable<ReturnType<typeof nativeStoreSession>>, "restoreBaseline" | "rememberRestore">
) {
  if (session.isClosingOrClosed()) throw new Error("Cannot open a relay for a closing or closed session.");
  function checkJoinSupport(copy: S) {
    const meta = copy.ydoc.getMap("meta");
    if (meta.get("format") !== NATIVE_JOIN_FORMAT) return;
    if (!saveJoinRecovery || !joinGeneration(meta.get("joinGeneration"))) throw new Error("Upgraded join copies are offline only without recovery support and a conversion ID.");
  }
  const initialStatus: NativeRelayStatus = Object.freeze({ connected: false, firstSyncDone: false, pendingChangeCount: 0, serverSaved: false });
  let current = session, status = initialStatus;
  let closing = false;
  let publicationStopped = false;
  const relayUrl = new URL(url);
  relayUrl.searchParams.set("wire", "1");
  relayUrl.searchParams.set("schema", COLLABORATION_SCHEMA);
  relayUrl.searchParams.set(COLLABORATION_ROLES_QUERY, "1");
  const providerUrl = new URL(relayUrl);
  providerUrl.searchParams.set(HISTORY_RESTORE_QUERY, "1");
  const restoreBaseline = replica?.restoreBaseline();
  let hasDownloaded = restoreBaseline !== undefined;
  let seenRestore = restoreBaseline ?? 0;
  let stopSettled: (() => void) | undefined;
  let stopSession: (() => void) | undefined;
  let credentialGeneration = 0;
  let upgradeCheck: AbortController | undefined;
  let lastRequestId = 0;
  let storageRetryDelay = STORAGE_RETRY_MS;
  let refreshPictures = () => {};
  let releaseGate: () => void = () => {};
  let presenceProfile: PresenceProfile | undefined;
  let sendPresence: ((profile: PresenceProfile) => void) | undefined;
  let provider = attach(current);

  function emit(event: NativeRelayEvent<S>): void {
    // why: provider callbacks can run inside Yjs transactions
    const generation = credentialGeneration;
    queueMicrotask(() => {
      if (generation !== credentialGeneration) return;
      try { onEvent(event); } catch {
        // why: a caller's notification failure must not interrupt the relay lifecycle
      }
    });
  }

  function updateStatus(change: Partial<NativeRelayStatus>): void {
    status = Object.freeze({ ...status, ...change });
    emit({ kind: "status", status });
  }

  function setServerSaved(serverSaved: boolean): void {
    if (status.serverSaved !== serverSaved) updateStatus({ serverSaved });
  }

  function attach(target: S, previous?: Awareness | null): StateFirstProvider {
    checkJoinSupport(target);
    let restarts = 0;
    let downloadStarted: number | null = null;
    let reportedTemporaryClose = false;
    let returning = hasDownloaded;
    type PendingSend =
      | { readonly kind: "noop" }
      | { readonly kind: "pending-update"; readonly beforeThrough: number }
      | { readonly kind: "update"; readonly through: number };
    const pendingSends: PendingSend[] = [];
    const journal = readOnly ? undefined : target.pendingEdits;
    let durableAcks = false;
    let syncedOnConnection = false;
    let unsent = false;
    let refusedWrite = false;
    let sentGeneration = 0;
    let confirmedGeneration = -1;
    let firstRequestId: number | undefined;
    let barrierRetry: ReturnType<typeof setTimeout> | undefined;
    let storageRetry: ReturnType<typeof setTimeout> | undefined;

    function retryStorage(): void {
      if (storageRetry !== undefined || readOnly) return;
      storageRetry = setTimeout(() => {
        storageRetry = undefined;
        if (closing || publicationStopped || target.isClosingOrClosed() || provider !== attached || !attached.socketOpen()) return;
        storageRetryDelay = Math.min(storageRetryDelay * 2, MAX_STORAGE_RETRY_MS);
        reconnectWithToken(token);
      }, storageRetryDelay);
    }

    const readyForBarrier = () => durableAcks && !refusedWrite && syncedOnConnection &&
      !unsent && pendingSends.length === 0 && status.connected && status.firstSyncDone &&
      !publicationStopped && !closing && !target.isClosingOrClosed();

    refreshPictures = () => {
      const covered = readyForBarrier() && attached.socketOpen() && confirmedGeneration === sentGeneration;
      setServerSaved(covered && (pictureEvidence
        ? pictureEvidence.confirmed(target)
        : target.pictureReferences().required.length === 0));
    };

    function requestBarrier(retry = false): void {
      if (!readyForBarrier() || !attached.socketOpen() || confirmedGeneration === sentGeneration ||
          (!retry && firstRequestId !== undefined)) return;
      const requestId = ++lastRequestId;
      // why: IDs are contiguous within a generation, so overlapping retries need no per-request storage.
      firstRequestId ??= requestId;
      attached.sendStateless(JSON.stringify({ kind: DURABILITY_BARRIER, requestId: String(requestId) }));
    }

    function clearBarrier(): void {
      if (barrierRetry !== undefined) {
        clearTimeout(barrierRetry);
        barrierRetry = undefined;
      }
      firstRequestId = undefined;
    }

    function retryAfterPeerSync(): void {
      if (firstRequestId === undefined || barrierRetry !== undefined || !readyForBarrier()) return;
      // why: peer frames can resolve missing predecessors or arrive while the original receipt is still in flight.
      barrierRetry = setTimeout(() => {
        barrierRetry = undefined;
        requestBarrier(true);
      }, BARRIER_RETRY_DELAY_MS);
    }

    function sent(): void {
      sentGeneration++;
      clearBarrier();
      setServerSaved(false);
    }

    function receiveReceipt(payload: string): void {
      if (firstRequestId === undefined || !readyForBarrier()) return;
      let reply: unknown;
      try { reply = JSON.parse(payload); } catch { return; }
      if (!reply || typeof reply !== "object" || !("kind" in reply) || reply.kind !== DURABLE_ACK ||
          !("requestId" in reply) || typeof reply.requestId !== "string") return;
      const requestId = Number(reply.requestId);
      if (!Number.isSafeInteger(requestId) || String(requestId) !== reply.requestId ||
          requestId < firstRequestId || requestId > lastRequestId) return;
      confirmedGeneration = sentGeneration;
      storageRetryDelay = STORAGE_RETRY_MS;
      clearBarrier();
      refreshPictures();
    }

    let offlineThrough = journal?.hasPending() ? journal.through() : 0;
    let maxBlockedConfirmation = 0;
    releaseGate = () => {
      if (refusedWrite) return;
      const gate = Math.max(offlineThrough, maxBlockedConfirmation);
      if (gate <= 0) return;
      offlineThrough = 0;
      maxBlockedConfirmation = 0;
      journal?.clearThrough(gate);
      if (journal?.hasPending() && pendingSends.some(item => item.kind === "update")) {
        journal.confirmationPoint();
      }
    };
    stopSettled?.();
    stopSettled = target.subscribeCommandSettled(() => {
      if (!journal || !pendingSends.length) return;
      for (let index = 0; index < pendingSends.length; index++) {
        const item = pendingSends[index];
        if (item?.kind !== "pending-update") continue;
        if (journal.through() > item.beforeThrough) {
          journal.confirmationPoint();
          pendingSends[index] = { kind: "update", through: journal.through() };
        } else {
          pendingSends[index] = { kind: "noop" };
        }
      }
    });
    stopSession?.();
    stopSession = target.subscribe(sessionChanged);
    // why: stock synced also fires on an upload acknowledgement before the download can have arrived
    const firstReply = () => {
      hasDownloaded = true;
      updateStatus({ firstSyncDone: true });
    };
    // why: the browser sees only complete frames, and the stock server sends this vector before its state reply
    const stateRequest = () => { downloadStarted = now(); };
    function stopPermanently(): void {
      publicationStopped = true;
      stopSettled?.();
      stopSettled = undefined;
      attached.configuration.websocketProvider.disconnect();
      attached.destroy();
      status = Object.freeze({ ...status, connected: false, firstSyncDone: false, serverSaved: false });
    }
    function restoreApplied(beforeSequence: number): void {
      if (beforeSequence <= seenRestore) return;
      target.clearUndoAfterRestore(() => {
        seenRestore = beforeSequence;
        replica?.rememberRestore(beforeSequence);
        emit({ kind: "restored", beforeSequence });
      });
    }
    const confirmations = {
      onReset() {
        clearTimeout(storageRetry);
        storageRetry = undefined;
        pendingSends.length = 0;
        durableAcks = false;
        syncedOnConnection = false;
        unsent = false;
        sentGeneration = 0;
        confirmedGeneration = -1;
        clearBarrier();
        // why: transport loss and permanent refusals must publish with their connection state in one transition.
        if (status.serverSaved) status = Object.freeze({ ...status, serverSaved: false });
      },
      onDocumentClosed() {
        if (status.connected && !publicationStopped) updateStatus({ serverSaved: false });
      },
      onSyncReplySent() {
        unsent = false;
        sent();
        if (journal?.hasPending()) offlineThrough = Math.max(offlineThrough, journal.through());
        pendingSends.push({ kind: "noop" });
      },
      onConnectedUpdateSent() {
        unsent = false;
        sent();
        if (journal && target.inCommand()) {
          pendingSends.push({ kind: "pending-update", beforeThrough: journal.through() });
        } else if (journal?.hasPending()) {
          journal.confirmationPoint();
          pendingSends.push({ kind: "update", through: journal.through() });
        } else {
          pendingSends.push({ kind: "noop" });
        }
      },
      onLocalUpdate() {
        unsent = true;
        setServerSaved(false);
      },
      onSyncStatus(applied: boolean) {
        const entry = pendingSends.shift();
        if (!applied) {
          refusedWrite = true;
          clearBarrier();
          setServerSaved(false);
          return;
        }
        // why: a later accepted update can still depend on the refused one. Only a fresh sync covers that gap.
        if (refusedWrite) return;
        requestBarrier();
        if (!journal || entry?.kind !== "update") return;
        if (offlineThrough > 0) {
          if (journal.hasPendingThrough(offlineThrough)) {
            maxBlockedConfirmation = Math.max(maxBlockedConfirmation, entry.through);
            return;
          }
          offlineThrough = 0;
          maxBlockedConfirmation = 0;
        }
        journal.clearThrough(entry.through);
        const nextUpdate = pendingSends.find(item => item.kind === "update");
        if (nextUpdate && journal.hasPending()) {
          journal.confirmationPoint();
        }
      },
      onSynced() {
        if (syncedOnConnection) retryAfterPeerSync();
        syncedOnConnection = true;
        requestBarrier();
        if (journal) emit({ kind: "synced" });
      },
      onPeerUpdate: retryAfterPeerSync
    };
    const format = target.ydoc.getMap("meta").get("format");
    providerUrl.searchParams.delete("joins");
    providerUrl.searchParams.delete("generation");
    if (format === 4) {
      const generation = joinGeneration(target.ydoc.getMap("meta").get("generation"));
      if (!generation) throw new Error("Missing Format 4 generation");
      providerUrl.searchParams.set("gallery", "4");
      providerUrl.searchParams.set("generation", generation);
    } else if (format === NATIVE_JOIN_FORMAT) {
      providerUrl.searchParams.set("gallery", "3");
      providerUrl.searchParams.set("joins", String(target.ydoc.getMap("meta").get("joinGeneration")));
    } else providerUrl.searchParams.set("gallery", format === 2 ? "2" : format === 1 ? "1" : "empty");
    async function upgrade(joined: boolean, delay = STORAGE_RETRY_MS) {
      const generation = credentialGeneration;
      const active = () => !closing && !target.isClosingOrClosed() && current === target && generation === credentialGeneration;
      const check = new AbortController();
      upgradeCheck = check;
      let reading = true;
      try {
        const base = await readInvitationSnapshot(relayUrl.href, name, token, check.signal);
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
            if (active()) reconnectWithToken(token);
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
              if (active()) void upgrade(true, Math.min(delay * 2, MAX_STORAGE_RETRY_MS));
            }, delay);
            check.signal.addEventListener("abort", () => clearTimeout(retry), { once: true });
            return;
          }
        }
      }
      if (active()) emit({ kind: joined ? "join-recovery" : "merge-too-large", message: "This script was upgraded. Export a copy to keep your local work before rejoining." });
    }
    const awareness = new Awareness(target.ydoc);
    // why: replacing the provider keeps the document's client ID. Its next profile must supersede the old removal.
    if (previous && previous.clientID === awareness.clientID) {
      applyAwarenessUpdate(awareness, encodeAwarenessUpdate(previous, [previous.clientID]), previous);
    }
    const attached = new StateFirstProvider({
      awareness,
      url: providerUrl.href, name, token, document: target.ydoc, flushDelay: false,
      onOpen() {
        refusedWrite = false;
        returning = hasDownloaded;
        reportedTemporaryClose = false;
      },
      onAuthenticated() {
        if (!closing && !publicationStopped && current === target) pictureEvidence?.reconnect(target);
      },
      onStatus({ status: socketStatus }) {
        if (publicationStopped) return;
        const connected = socketStatus === WebSocketStatus.Connected;
        if (connected === status.connected) return;
        updateStatus(connected
          ? { connected, pendingChangeCount: readOnly ? 0 : Math.max(1, status.pendingChangeCount) }
          : { connected, serverSaved: false });
        if (connected) requestBarrier();
        if (!connected) {
          const started = downloadStarted;
          downloadStarted = null;
          const receiveTimeout = attached.configuration.websocketProvider.configuration.messageReconnectTimeout;
          // why: the relay's heartbeat ends a socket still busy with one frame after one sweep, before our own wait runs out
          const interruptedAfter = Math.min(receiveTimeout, RELAY_HEARTBEAT_MS) - FIRST_LOAD_MARGIN_MS;
          const interrupted = started !== null && !status.firstSyncDone && now() - started >= interruptedAfter;
          if (interrupted && ++restarts > FIRST_LOAD_RESTARTS) {
            close();
            emit({ kind: "first-load-too-large", message: FIRST_LOAD_INTERRUPTED_MESSAGE });
          }
        }
      },
      onAuthenticationFailed({ reason }) {
        if (publicationStopped) return;
        if (reason === "format4-upgrade") {
          stopPermanently();
          emit({ kind: "join-recovery", message: "This script was upgraded. This device copy is offline. Reopen this script to reconnect. If needed, save a separate copy to keep your local work." });
          return;
        }
        if (format !== 4 && format !== NATIVE_JOIN_FORMAT && (reason === "gallery-upgrade" && format !== 2 ||
            reason === "join-upgrade" && saveJoinRecovery)) {
          stopPermanently();
          if (reason === "join-upgrade") emit({ kind: "status", status });
          void upgrade(reason === "join-upgrade");
          return;
        }
        if (reason === "join-upgrade") {
          emit({ kind: "authentication-failed", reason: "unsupported-version" });
          stopPermanently();
          return;
        }
        if (TEMPORARY_REFUSALS.has(reason)) {
          reportedTemporaryClose = true;
          updateStatus({ connected: false, serverSaved: false });
          attached.configuration.websocketProvider.webSocket?.close();
          emit({ kind: "temporary-refusal", reason });
          return;
        }
        emit({ kind: "authentication-failed", reason });
        if (PERMANENT_REFUSALS.has(reason)) stopPermanently();
      },
      onClose({ event }) {
        if (publicationStopped) return;
        if (event.code === MESSAGE_TOO_BIG) {
          emit({ kind: "merge-too-large", message: TRANSFER_TOO_LARGE_MESSAGE });
          stopPermanently();
          return;
        }
        if (PERMANENT_REFUSALS.has(event.reason)) {
          emit({ kind: "authentication-failed", reason: event.reason });
          stopPermanently();
          return;
        }
        if (TEMPORARY_REFUSALS.has(event.reason) && !reportedTemporaryClose) {
          reportedTemporaryClose = true;
          updateStatus({ connected: false, serverSaved: false });
          attached.configuration.websocketProvider.webSocket?.close();
          emit({ kind: "temporary-refusal", reason: event.reason });
        }
      },
      onStateless({ payload }) {
        if (publicationStopped) return;
        if (payload === DURABLE_ACKS) {
          durableAcks = !readOnly;
          requestBarrier();
          return;
        }
        if (payload === STORAGE_UNAVAILABLE) {
          refusedWrite = true;
          clearBarrier();
          setServerSaved(false);
          retryStorage();
          emit({ kind: "temporary-refusal", reason: STORAGE_UNAVAILABLE });
          return;
        }
        if (payload[0] === "{") receiveReceipt(payload);
        if (payload === HISTORY_RESTORE_DOWNLOAD) {
          attached.awaitRestoreDownload();
          return;
        }
        const restore = readHistoryRestoreSignal(payload);
        if (restore?.kind === "apply") {
          attached.afterNextPeerUpdate(() => restoreApplied(restore.beforeSequence));
          return;
        }
        if (restore?.kind === "sync") {
          if (returning) restoreApplied(restore.beforeSequence);
          else if (restore.beforeSequence > seenRestore) {
            seenRestore = restore.beforeSequence;
            replica?.rememberRestore(seenRestore);
          }
          return;
        }
        if (payload !== "merge-too-large") return;
        emit({
          kind: "merge-too-large",
          message: MERGE_TOO_LARGE_MESSAGE
        });
        stopPermanently();
      },
      onUnsyncedChanges({ number }) {
        if (publicationStopped) return;
        if (!readOnly) updateStatus({ pendingChangeCount: number });
      }
    }, firstReply, stateRequest, target.checkPeerDelivery, confirmations, readOnly);
    if (onPresence) {
      const send = bindNativePresence(attached, onPresence);
      sendPresence = send;
      if (presenceProfile) send(presenceProfile);
      attached.on("destroy", () => {
        if (sendPresence === send) sendPresence = undefined;
      });
    }
    return attached;
  }

  function sessionChanged(change: NativeSessionChange): void {
    if (change.kind === "changed") {
      refreshPictures();
      return;
    }
    if (change.kind !== "closed") return;
    upgradeCheck?.abort();
    stopSettled?.();
    stopSettled = undefined;
    if (!publicationStopped) provider.destroy();
    if (closing || change.reason !== "failed") {
      if (publicationStopped) status = Object.freeze({ ...status, connected: false, serverSaved: false });
      else updateStatus({ connected: false, serverSaved: false });
      return;
    }
    if (reopen) {
      if (publicationStopped) status = Object.freeze({ ...status, connected: false, serverSaved: false });
      else updateStatus({ connected: false, serverSaved: false });
      void reopenStored(current, reopen);
    } else {
      const savedJournal = current.pendingEdits?.data();
      replace(restore(
        { kind: "state", state: change.state },
        savedJournal ? { ...sessionOptions, noticeJournal: savedJournal } : sessionOptions
      ));
    }
  }

  async function reopenStored(failed: S, open: NonNullable<NativeRelayOptions<S>["reopen"]>): Promise<void> {
    let replacement: S | undefined;
    try {
      replacement = await open(failed);
      replace(replacement);
    }
    catch (error) {
      replacement?.close();
      emit({ kind: "session-reopen-failed", error });
    }
  }

  function replace(session: S): void {
    if (closing) { session.close(); return; }
    current = session;
    updateStatus(initialStatus);
    if (!publicationStopped) provider = attach(current);
    else stopSession = current.subscribe(sessionChanged);
    emit({ kind: "session-replaced", session: current, undoHistory: "fresh" });
  }

  function reconnectWithToken(next: string, nextReadOnly = readOnly): void {
    if (closing || current.isClosingOrClosed()) throw new Error("The shared session is closing.");
    if (!publicationStopped) provider.destroy();
    upgradeCheck?.abort();
    credentialGeneration++;
    token = next;
    readOnly = nextReadOnly;
    publicationStopped = false;
    updateStatus(initialStatus);
    provider = attach(current, provider.awareness);
  }

  function close(): void {
    closing = true;
    upgradeCheck?.abort();
    current.close();
  }

  function publishPresence(profile: PresenceProfile): void {
    presenceProfile = profile;
    sendPresence?.(profile);
  }

  return Object.freeze({
    session: () => current,
    status: () => status,
    releaseOfflineGate: () => releaseGate(),
    refreshPictures: () => refreshPictures(),
    reconnectWithToken,
    publishPresence,
    readHistoryBase: (signal?: AbortSignal) => readInvitationSnapshot(relayUrl.href, name, token, signal),
    close
  });
}
