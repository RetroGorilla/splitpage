import { createBrowserNativeLocalStore } from "../../adapters/collab/native/browser-local-store.ts";
import { createBrowserOwnerSharing } from "../../adapters/collab/native/browser-owner-sharing.ts";
import { createDesktopNativeLocalStore, noteDesktopSharedScript } from "../../adapters/collab/native/desktop-local-store.ts";
import type { NativeInvitationStage, NativeLocalStoreOpen, NativeLocalStoreReceipt } from "../../adapters/collab/native/local-store.ts";
import { applyNativePeerUpdate } from "../../adapters/collab/native/peer-update.ts";
import { openNativeSession } from "../../adapters/collab/native/session.ts";
import { openFormat4Relay } from "../../adapters/collab/format4/relay.ts";
import { fileDelivery } from "./ports/files.ts";
import { sharedPresence } from "./ports/presence.ts";
import type { NativeRelayEvent } from "../../adapters/collab/native/relay.ts";
import { InvitationSnapshotError, readInvitationSeed } from "../../adapters/collab/native/invitation-snapshot.ts";
import type { NativeInvitationSeed } from "../../adapters/collab/native/invitation-snapshot.ts";
import { nativeStorageFailure, nativeStorageRefusal, nativeStoreSession } from "../../adapters/collab/native/local-store.ts";
import { readInviteLinkToken } from "../../adapters/collab/native/invite-link-http.ts";
import { sharingPeopleRequest } from "../../adapters/collab/native/sharing-people-http.ts";
import { ownerOwnershipHttp } from "../../adapters/collab/native/ownership-http.ts";
import { relayAccountsPort } from "./ports/relay-accounts.ts";
import type { SharingChange, SharingPeople } from "../../../shared/collaboration-sharing.ts";
import { checkLinkPasswordRecovery, exchangeLinkPassword } from "../../adapters/collab/native/password-exchange.ts";
import { requestJoinApproval } from "../../adapters/collab/native/join-approval.ts";
import { ensureBytes, inlineStateImages, missingInlineImages, showSharedPicturePending } from "../../adapters/storage/02c-blobs.ts";
import { desktopPort, runningOnDesktop } from "../../adapters/desktop/desktop-port.ts";
import { ACCESS_CHANGED_REOPEN, canReenterLinkPassword, isPermanentCollaborationRefusal, localWriteErrorMessage, OLDER_FORMAT_COPY, VIEWER_READ_ONLY } from "../../application/collaboration/state.ts";
import type { CollaborationLocalWriteError } from "../../application/collaboration/state.ts";
import { sanitizeHtml } from "../richtext.ts";
import { guardUnload, waitDuringLifetime } from "../startup/page-lifetime.ts";
import { collaborationState, setSharedRetryLocalWrite, setSharedTextWriteError } from "./collaboration-owner.ts";
import { notifyDesktopDocumentState, trackSharedDesktopUnsaved } from "./desktop-owners.ts";
import { notices } from "./ports/effects.ts";
import { browserSharedCatalogue } from "./ports/shared-scripts.ts";
import { bindNativeEditor } from "./native-shared-session.ts";
import { bindSharedPictures } from "./shared-picture-session.ts";
import { STORAGE_UNAVAILABLE } from "../../../shared/collaboration-durability.ts";
import { holdMergeBase, holdSessionCommands, sessionEntryRefusal, sharedSession } from "./session-owner.ts";
import { eraseOnceKept } from "./left-script.ts";
import { enterSharedSession, leaveRunningSharedSession, SHARED_ALREADY, SHARED_ENTER_FAILED, SHARED_NOT_RUNNING } from "./shared-session.ts";
import type { SharedEditorBackend, SharedSwitchOutcome, SharedSwitchPorts } from "./shared-session.ts";
import type { NativeMembershipRecord } from "../../../shared/native-replica.d.ts";
import { keepLandedFile, openSharedFileCopy } from "./shared-file-copy.ts";
import type { FileCopyWritten } from "../../application/collaboration/file-copy.ts";
import type { BeatLinkSession, SharingOperation } from "../../features/collaboration/ports.ts";
import { activateSharedHistory, createSharedHistory, noteSharedVersionStored } from "./shared-history.ts";
import { relayHttpOrigin } from "./relay-address.ts";
import { desktopHandoffHref, sharedBeatHref } from "../../../shared/shared-script.ts";
import { setSharedMediaIdentity, sharedMediaIdentity } from "./ports/shared-media.ts";
import { currentRowsRender } from "./render.ts";
import { repaintWriterAfterPublish } from "./writer.ts";

declare const SPLITPAGE_COLLAB_UI: boolean | undefined;

const desktopSharing = typeof SPLITPAGE_COLLAB_UI !== "undefined" && SPLITPAGE_COLLAB_UI
  ? () => {
    const desktop = desktopPort();
    return { manage: desktop?.manageSharing, status: desktop?.relayOwner?.status };
  }
  : () => undefined;
const exchangePassword = typeof SPLITPAGE_COLLAB_UI !== "undefined" && SPLITPAGE_COLLAB_UI ? exchangeLinkPassword : null;
const requestApproval = typeof SPLITPAGE_COLLAB_UI !== "undefined" && SPLITPAGE_COLLAB_UI ? requestJoinApproval : null;
const browserOwnerSharing = typeof SPLITPAGE_COLLAB_UI !== "undefined" && SPLITPAGE_COLLAB_UI ? createBrowserOwnerSharing() : null;
const accountClient = typeof SPLITPAGE_COLLAB_UI !== "undefined" && SPLITPAGE_COLLAB_UI ? relayAccountsPort : null;
const ownershipHttp = typeof SPLITPAGE_COLLAB_UI !== "undefined" && SPLITPAGE_COLLAB_UI ? ownerOwnershipHttp : null;

type RetainedReplica = Extract<NativeLocalStoreOpen, { kind: "opened" }>;
let localCopy: RetainedReplica | null = null;
let sharingControls: (() => RetainedSharingControls) | null = null;
let leaveWithFile: (() => Promise<SharedSwitchOutcome>) | undefined;

interface RetainedSharingControls {
  readonly role: NativeMembershipRecord["role"];
  readonly ownerLeaving: boolean;
  readonly accountEditor: boolean;
  readonly localOnlyEdits: boolean;
  readonly link: string | null;
  readonly inviteLink: () => Promise<string | null>;
  readonly desktopHandoff: string | null;
  readonly beatSession: BeatLinkSession;
  readonly beatLink: (beat: string) => string | null;
  readonly canManage: () => Promise<boolean>;
  readonly passwordRequired: boolean;
  readonly editorsCanName?: boolean;
  readonly recoveryPasswordRequired: boolean | null;
  readonly people: (change?: SharingChange) => Promise<SharingPeople | null>;
  readonly ownership: {
    readonly origin: string;
    readonly deployment: string;
    readonly script: string;
    readonly owner: ReturnType<typeof ownerOwnershipHttp> | null;
    readonly claimProof: string | null;
    readonly install: (token: string, level: "owner" | "editor") => Promise<"opened" | "reopen" | "unavailable">;
  } | null;
  readonly manage: (operation: SharingOperation, password?: string) => Promise<void>;
  readonly reenter: (password: string | null, signal: AbortSignal, waiting?: () => void) => Promise<string | null>;
  readonly retryPasswordCheck: () => void;
}

export function retainedSharingControls() {
  return sharingControls?.() ?? null;
}

const sharingListeners = new Set<() => void>();

export function onRetainedSharingChange(listener: () => void): () => void {
  sharingListeners.add(listener);
  return () => { sharingListeners.delete(listener); };
}

function setSharingControls(next: typeof sharingControls): void {
  sharingControls = next;
  queueMicrotask(() => { for (const listener of [...sharingListeners]) listener(); });
}
const closingCopies = new Map<string, Promise<unknown>>();
let activeSessionToken = 0;

function trackClosing(name: string, closed: Promise<unknown>): void {
  closingCopies.set(name, closed);
  const clear = () => {
    if (closingCopies.get(name) === closed) closingCopies.delete(name);
  };
  void closed.then(clear, clear);
}

export interface RetainedSharedScript {
  readonly deployment: string;
  readonly script: string;
  readonly invitation?: Partial<NativeInvitationSeed> & { readonly token: string; readonly guestLinkToken?: string;
    readonly accountLevel?: "owner" | "editor" | "viewer" };
  readonly created?: {
    readonly membership: NativeMembershipRecord;
    readonly state: Uint8Array;
    readonly complete: () => Promise<boolean>;
  };
  readonly relayUrl?: string;
  readonly pictureOrigin?: string;
  readonly signal?: AbortSignal;
  readonly onPictureProgress?: (pending: number) => void;
  readonly pictureStallMs?: number;
  readonly onRelayConnected?: (connected: boolean) => void;
  readonly onOfflineNotice?: (clashes: ReturnType<ReturnType<typeof openNativeSession>["offlineNotice"]>) => void;
  readonly connect?: (replica: RetainedReplica, token: string) => () => void;
}

export function createRetainedPictureBinding(options: {
  readonly pictureOrigin: string;
  readonly script: string;
  readonly token: string;
  readonly sessionCurrent: () => boolean;
  readonly onLocalError: (error: CollaborationLocalWriteError | null) => void;
  readonly onRelayConnected?: ((connected: boolean) => void) | undefined;
  readonly onPictureAvailable?: () => void;
  readonly onPictureEvidenceChanged?: () => void;
  readonly waitForAdmission?: boolean;
  readonly readOnly?: boolean;
}) {
  let pictures: ReturnType<typeof bindSharedPictures> | undefined;
  let token = options.token;
  let stopCounts: (() => void) | undefined;
  let stopStorage: (() => void) | undefined;
  let started = false;
  let permanentlyStopped = false;
  const bind = (copy: Parameters<typeof bindSharedPictures>[0], signal?: AbortSignal) =>
    bindSharedPictures(copy, options.pictureOrigin, options.script, token, signal, undefined,
      options.onPictureAvailable, options.readOnly, options.onPictureEvidenceChanged);

  let hideOfflinePending: (() => void) | undefined;
  function waitingForAdmission(): void {
    if (started && options.waitForAdmission && !pictures && !permanentlyStopped && options.sessionCurrent()) {
      hideOfflinePending ??= showSharedPicturePending(() => true);
    }
  }

  function detach(): void {
    hideOfflinePending?.();
    hideOfflinePending = undefined;
    pictures?.stop();
    pictures = undefined;
    stopCounts?.();
    stopStorage?.();
    stopCounts = undefined;
    stopStorage = undefined;
    options.onPictureEvidenceChanged?.();
    if (options.sessionCurrent()) options.onLocalError(null);
  }

  function attach(next: ReturnType<typeof bindSharedPictures>): void {
    if (!options.sessionCurrent() || permanentlyStopped) {
      next.stop();
      return;
    }
    hideOfflinePending?.();
    hideOfflinePending = undefined;
    pictures = next;
    stopCounts = next.subscribeCounts(counts => {
      if (options.sessionCurrent()) collaborationState().setPictures(counts);
    });
    stopStorage = next.subscribeStorageError(failed => {
      if (!options.sessionCurrent()) return;
      options.onLocalError(failed ? { reason: "io", message: localWriteErrorMessage("io"), code: "io" } : null);
    });
    collaborationState().setPictures(next.counts());
    options.onLocalError(next.storageError() ? { reason: "io", message: localWriteErrorMessage("io"), code: "io" } : null);
    if (started) next.activate();
  }

  return {
    attach,
    detach,
    replaceToken(session: RetainedReplica["session"], next: string) {
      detach();
      token = next;
      permanentlyStopped = false;
      if (!options.waitForAdmission) attach(bind({ session }));
      else waitingForAdmission();
    },
    bindCopy(copy: Parameters<typeof bindSharedPictures>[0], signal?: AbortSignal) {
      const bound = bind(copy, signal);
      attach(bound);
      return bound;
    },
    activate() {
      started = true;
      waitingForAdmission();
      pictures?.activate();
      if (pictures && options.sessionCurrent()) collaborationState().setPictures(pictures.counts());
    },
    reconnect(session: RetainedReplica["session"]) {
      if (!options.sessionCurrent() || permanentlyStopped) return;
      if (!pictures) attach(bind({ session }));
    },
    confirmedOnRelay: (session: RetainedReplica["session"]) => pictures?.confirmedOnRelay(session) === true,
    retryStorage() { pictures?.retryStorage(); },
    finishPreparation() { pictures?.finishPreparation(); },
    onRelayEvent(event: NativeRelayEvent, recoverAccess?: () => void) {
      if (!options.sessionCurrent()) return;
      if (event.kind === "status") {
        if (permanentlyStopped) return;
        if (options.waitForAdmission && !event.status.connected) {
          if (pictures) detach();
          waitingForAdmission();
        }
        collaborationState().setRelay(event.status);
        if (event.status.connected && event.status.firstSyncDone && event.status.pendingChangeCount === 0) pictures?.changesArrived();
        options.onRelayConnected?.(event.status.connected && event.status.firstSyncDone);
      } else if (event.kind === "temporary-refusal") {
        if (event.reason !== STORAGE_UNAVAILABLE) options.onRelayConnected?.(false);
      } else if (event.kind === "merge-too-large" || event.kind === "join-recovery") {
        permanentlyStopped = true;
        collaborationState().setMergeTooLarge(event.message);
        detach();
        options.onRelayConnected?.(false);
      } else if (event.kind === "authentication-failed") {
        const permanent = isPermanentCollaborationRefusal(event.reason);
        if (permanent) {
          permanentlyStopped = true;
          if (recoverAccess) recoverAccess();
          else collaborationState().setRefusal(event.reason);
        }
        detach();
        options.onRelayConnected?.(false);
      } else if (event.kind === "session-replaced") {
        detach();
        options.onRelayConnected?.(false);
        if (!permanentlyStopped && !options.waitForAdmission) {
          attach(bind({ session: event.session }));
        } else waitingForAdmission();
      } else if (event.kind === "synced" || event.kind === "restored") {
        return;
      } else {
        permanentlyStopped = true;
        if (event.kind === "first-load-too-large") collaborationState().setConnectionProblem(event.message);
        detach();
        options.onRelayConnected?.(false);
      }
    }
  };
}

export const RETAINED_SHARED_COPY_UNAVAILABLE = "retained-shared-copy-unavailable";
export const OLDER_FORMAT_REFUSED = "older-format";
export const inOlderFormat = (session: Pick<RetainedReplica["session"], "ydoc">) => session.ydoc.getMap("meta").get("format") !== 4;
const rolesOf = (older: boolean, stored: NativeMembershipRecord["role"] = "guest") => ({ role: older ? "viewer" : stored, ownerLeaving: stored === "owner" } as const);

export async function enterRetainedSharedScript(ports: SharedSwitchPorts, entry: RetainedSharedScript, cancellation?: AbortSignal): Promise<SharedSwitchOutcome> {
  if (sharedSession()) return { ok: false, reason: SHARED_ALREADY };
  const resuming = !entry.created && !entry.invitation;
  const invalidCopy = resuming ? RETAINED_SHARED_COPY_UNAVAILABLE : SHARED_ENTER_FAILED;
  const identity = /^[A-Za-z0-9_-]{1,64}(?![\s\S])/;
  if (!identity.test(entry.deployment) || !identity.test(entry.script)) return { ok: false, reason: invalidCopy };
  const name = entry.deployment + "/" + entry.script;
  const desktop = desktopPort();
  const sharing = desktopSharing();
  const store = desktop ? createDesktopNativeLocalStore(desktop.nativeReplica, sharing?.manage)
    : createBrowserNativeLocalStore({
      indexedDB: globalThis.indexedDB, locks: globalThis.navigator?.locks, storage: globalThis.navigator?.storage,
      ...(browserOwnerSharing && { manage: browserOwnerSharing })
    });
  const prepared: { replica?: RetainedReplica; membership?: NativeMembershipRecord } = {};
  let staged: NativeInvitationStage | undefined;
  let preparation: Promise<string | null> | undefined;
  let opening: ReturnType<typeof store.open> | undefined;
  let active = false;
  let discardNewCopy = false;
  let discarded: Promise<boolean> | undefined;
  const sessionToken = ++activeSessionToken;
  let sessionDisposed = false;
  const sessionCurrent = () => !sessionDisposed && sessionToken === activeSessionToken;
  let stopConnection: (() => void) | undefined;
  let pictures: ReturnType<typeof bindSharedPictures> | undefined;
  let state = entry.invitation?.state;
  const preparePicturesOnCopy = !!entry.pictureOrigin && !entry.relayUrl;
  let pictureOrigin = entry.pictureOrigin;
  if (entry.relayUrl) {
    const origin = relayHttpOrigin(entry.relayUrl);
    if (!origin) return { ok: false, reason: SHARED_ENTER_FAILED };
    pictureOrigin = origin;
  }
  const signals = [cancellation, entry.signal].filter(s => s !== undefined);
  const signal = signals.length ? AbortSignal.any(signals) : undefined;
  function stop() {
    try { stopConnection?.(); }
    catch { throw new Error("The retained connection could not close."); }
    stopConnection = undefined;
    pictures?.stop();
  }
  async function hydrate(copy: Parameters<typeof bindSharedPictures>[0], token: string, readOnly: boolean) {
    if (!pictureOrigin) return null;
    const binding = bindSharedPictures(copy, pictureOrigin, entry.script, token, signal, entry.pictureStallMs, undefined, readOnly);
    pictures = binding;
    const progress = () => {
      const { checking, downloading, uploading } = binding.counts();
      entry.onPictureProgress?.(checking + downloading + uploading);
    };
    const unsubscribe = binding.subscribeCounts(progress);
    try {
      progress();
      const work = binding.hydrate();
      if (await (signal ? waitDuringLifetime(work, signal) : work)) return null;
      return binding.stalled() ? "pictures-stalled" : "pictures-unavailable";
    } finally { unsubscribe(); }
  }
  async function prepare(): Promise<string | null> {
    const refusal = await ports.prepare?.();
    if (refusal) return refusal;
    signal?.throwIfAborted();
    await closingCopies.get(name)?.catch(() => {});
    signal?.throwIfAborted();
    const replica = await (opening = store.open(name, { actor: () => ports.editor(), sanitize: sanitizeHtml, noticeJournal: true }));
    if (replica.kind === "opened") prepared.replica = replica;
    signal?.throwIfAborted();
    if (replica.kind === "failed") {
      if (replica.reason === "locked") notices.show("This shared script is already open in another tab.", "warn");
      return replica.reason;
    }
    if (resuming && (!replica.restored || !replica.session.isStoredScript())) return RETAINED_SHARED_COPY_UNAVAILABLE;
    let current: NativeMembershipRecord | null;
    try {
      const membership = replica.membership;
      if (!membership) return SHARED_ENTER_FAILED;
      const saved = membership.record();
      const record = await (signal ? waitDuringLifetime(saved, signal) : saved);
      current = record;
      signal?.throwIfAborted();
      if (resuming && record === null) return RETAINED_SHARED_COPY_UNAVAILABLE;
      discardNewCopy = !replica.restored && record === null && !!(entry.created || entry.invitation);
      if (resuming && record && entry.relayUrl && replica.session.ydoc.getMap("meta").get("format") === 3) {
        // why: replace a covered copy before the editor binds to its Yjs document. Offline copies still open locally.
        const timeout = AbortSignal.timeout(5000);
        const preloadSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
        const seed = await readInvitationSeed(entry.relayUrl, entry.script, record.token, preloadSignal).catch(() => null);
        signal?.throwIfAborted();
        if (seed && replica.seed(seed.state)) {
          nativeStoreSession(replica.session)?.rememberRestore(seed.lastRestore ?? 0);
          if ((await replica.flush()).kind !== "stored" || replica.hasUnstoredChanges()) return SHARED_ENTER_FAILED;
        }
      } else if (entry.created) {
        if (replica.restored || !replica.seed(entry.created.state) || !replica.session.isStoredScript() || inOlderFormat(replica.session)) {
          return SHARED_ENTER_FAILED;
        }
        if ((await replica.flush()).kind !== "stored" || replica.hasUnstoredChanges()) return SHARED_ENTER_FAILED;
        await membership.join(entry.created.membership);
        current = entry.created.membership;
      } else if (entry.invitation) {
        let keepOwner = replica.restored && record?.role === "owner" && !entry.invitation.accountLevel;
        let token = keepOwner && record ? record.token : entry.invitation.token;
        const { guestLinkToken } = entry.invitation;
        let readOnly = entry.invitation.readOnly === true;
        if (entry.relayUrl) {
          let seed: NativeInvitationSeed;
          try {
            seed = state && !keepOwner ? { ...entry.invitation, state }
              : await readInvitationSeed(entry.relayUrl, entry.script, token, signal);
          } catch (error) {
            if (!keepOwner || !(error instanceof InvitationSnapshotError) ||
                !["access-removed", "invitation-revoked", "permission-denied", "unauthorized"].includes(error.reason)) throw error;
            signal?.throwIfAborted();
            keepOwner = false;
            token = entry.invitation.token;
            seed = await readInvitationSeed(entry.relayUrl, entry.script, token, signal);
          }
          state = seed.state;
          readOnly = seed.readOnly === true;
          let converting = false;
          const preview = openNativeSession({ kind: "stored-script", state }, { actor: ports.editor(), sanitize: sanitizeHtml });
          try {
            if (inOlderFormat(preview)) return OLDER_FORMAT_REFUSED;
            converting = replica.restored && inOlderFormat(replica.session);
            const compatible = preview.ydoc.getMap("meta").get("generation") === replica.session.ydoc.getMap("meta").get("generation");
            if (replica.restored && !compatible && !converting) return SHARED_ENTER_FAILED;
            if (replica.restored && compatible && !applyNativePeerUpdate(preview, replica.session.encodeState())) {
              return SHARED_ENTER_FAILED;
            }
            if (!preview.isStoredScript()) return SHARED_ENTER_FAILED;
            // why: even a matching invitation can predate conversion, so uploads wait for live admission.
            const pictureProblem = await hydrate({ session: preview }, token, true);
            if (pictureProblem) return pictureProblem;
          } finally { pictures?.stop(); pictures = undefined; preview.close(); }
          signal?.throwIfAborted();
          if (!replica.restored || converting) {
            if (!replica.seed(state)) {
              if (converting) notices.show("This device has a different copy. Save a separate copy before rejoining.", "warn");
              return SHARED_ENTER_FAILED;
            }
            // why: a relay can upgrade before live sync, so a legacy seed has no acknowledged restore.
            nativeStoreSession(replica.session)?.rememberRestore(seed.lastRestore ?? 0);
          }
          if (!replica.session.isStoredScript() || (await replica.flush()).kind !== "stored" || replica.hasUnstoredChanges()) {
            return SHARED_ENTER_FAILED;
          }
          signal?.throwIfAborted();
        }
        if (preparePicturesOnCopy) {
          if (!replica.restored && (!state || !replica.seed(state))) return SHARED_ENTER_FAILED;
          if (!replica.session.isStoredScript()) return SHARED_ENTER_FAILED;
          stopConnection = entry.connect?.(replica, token);
          const pictureProblem = await hydrate(replica, token, readOnly);
          if (pictureProblem) return pictureProblem;
        }
        if (keepOwner && record) {
          prepared.membership = record;
          return null;
        }
        const role = readOnly ? "viewer" : entry.invitation.accountLevel === "owner" ? "owner" : "guest";
        const invited: NativeMembershipRecord = { role, token, ...(guestLinkToken && { guestLinkToken }),
          ...(role === "guest" && entry.invitation.accountLevel === "editor" && { accountEditor: true as const }) };
        if (signal && membership.stageInvitation) {
          if (replica.restored && !replica.session.isStoredScript()) return SHARED_ENTER_FAILED;
          staged = await membership.stageInvitation(invited, record, signal);
        } else if (cancellation) {
          return SHARED_ENTER_FAILED;
        } else {
          if (!replica.restored && !pictureOrigin && (!state || !replica.seed(state))) return SHARED_ENTER_FAILED;
          if (!replica.session.isStoredScript()) return SHARED_ENTER_FAILED;
          await membership.join(invited);
        }
        current = invited;
      }
      if (!current || ((!signal || !entry.invitation) && !replica.session.isStoredScript())) return SHARED_ENTER_FAILED;
    } catch (error) { return error instanceof InvitationSnapshotError ? error.reason : nativeStorageFailure(error, SHARED_ENTER_FAILED); }
    prepared.membership = current;
    return null;
  }
  function discardPreparedCopy(replica: RetainedReplica) {
    if (discardNewCopy) discarded ??= replica.discardOnClose?.();
  }
  async function closePrepared() {
    const replica = prepared.replica;
    if (!replica) return;
    trackClosing(name, replica.closed);
    discardPreparedCopy(replica);
    try { await staged?.rollback(); }
    finally {
      try { stop(); } finally { replica.session.close(); await replica.closed; }
      if (discarded && !await discarded) ports.report(new Error("Could not erase the refused shared copy."));
    }
  }
  let connectCreated: (() => void) | undefined;
  let startFileCopy: (() => void) | undefined;
  let catalogueReady: Promise<void> | undefined;
  try {
    const outcome = await enterSharedSession({ ...ports, prepare: () => (preparation = prepare().then(reason => nativeStorageRefusal(reason, prepared.replica, SHARED_ENTER_FAILED))) }, (_, failedClose) => {
      const { replica } = prepared;
      let membership = prepared.membership;
      if (!replica || !membership) throw new Error("The retained copy was not prepared.");
      const { token } = membership;
      if (staged && entry.invitation && !replica.restored && !pictureOrigin &&
          (!state || !replica.seed(state) || !replica.session.isStoredScript())) {
        throw new Error("The invitation did not contain a shared script.");
      }
      const older = inOlderFormat(replica.session), readOnly = () => older || membership?.role === "viewer";
      let docWriteError: CollaborationLocalWriteError | null = null;
      let pictureWriteError: CollaborationLocalWriteError | null = null;
      let fileCopy: ReturnType<typeof openSharedFileCopy> | undefined;
      const syncLocalError = () => {
        if (!sessionCurrent()) return;
        setSharedTextWriteError(docWriteError);
        collaborationState().setLocalWriteError(docWriteError ?? pictureWriteError);
      };
      let liveRelay: ReturnType<typeof openFormat4Relay> | undefined;
      const pictureBinding = pictureOrigin
        ? createRetainedPictureBinding({
          pictureOrigin,
          script: entry.script,
          token,
          get readOnly() { return readOnly(); },
          sessionCurrent,
          onLocalError: error => { pictureWriteError = error; syncLocalError(); },
          waitForAdmission: !!entry.relayUrl,
          onRelayConnected: entry.onRelayConnected,
          onPictureAvailable: () => fileCopy?.picturesChanged(),
          onPictureEvidenceChanged: () => liveRelay?.refreshPictures()
        })
        : null;
      const recoveryLifetime = new AbortController();
      let managementFinished: Promise<void> | undefined;
      let accountInstallation: Promise<"opened" | "reopen" | "unavailable"> | undefined;
      let accountRecovery = false;
      let credentialForReopen: NativeMembershipRecord | undefined;
      let retryAccessCheck: (() => void) | undefined;
      let recoveryPasswordRequired: boolean | null = null;
      function adoptCredential(next: NativeMembershipRecord, relay: NonNullable<typeof liveRelay>, wasViewer = false) {
        const viewer = next.role === "viewer";
        membership = next;
        collaborationState().clearRefusal();
        pictureBinding?.replaceToken(relay.session(), next.token);
        relay.reconnectWithToken(next.token, viewer);
        if (viewer) collaborationState().dismissOfflineClashes();
        if (!viewer && !wasViewer) return;
        currentRowsRender()?.render();
        repaintWriterAfterPublish();
      }
      async function installAccount(token: string, level: "owner" | "editor" | "viewer") {
        await managementFinished;
        const previous = credentialForReopen ?? membership, relay = liveRelay, stage = replica?.membership?.stageInvitation;
        const signal = recoveryLifetime.signal;
        if (!previous || !relay || !stage || !sessionCurrent() || signal.aborted) return "unavailable" as const;
        const role = level === "editor" ? "guest" : level;
        if (previous.role === role && previous.token === token) return credentialForReopen ? "reopen" as const : "opened" as const;
        const next: NativeMembershipRecord = role === "owner" && previous.role === "owner"
          ? { ...previous, token }
          : { role, token, ...(level === "editor" && { accountEditor: true as const }) };
        const staged = await stage(next, previous, signal);
        if (signal.aborted || !sessionCurrent()) {
          await staged.rollback();
          return "unavailable" as const;
        }
        staged.commit();
        retryAccessCheck = undefined;
        // why: typing is settled while this copy can still be edited; the credential is kept even if that fails
        if (readOnly() || (role === "viewer" && backend.settle())) {
          credentialForReopen = next;
          collaborationState().requireReopen();
          return "reopen" as const;
        }
        adoptCredential(next, relay);
        return "opened" as const;
      }

      async function installAccountCredential(token: string, level: "owner" | "editor" | "viewer") {
        const next = Promise.resolve(accountInstallation).catch(() => {}).then(() => installAccount(token, level));
        accountInstallation = next;
        try {
          const result = await next;
          if (result === "reopen" && !recoveryLifetime.signal.aborted) {
            const notice = notices.show(ACCESS_CHANGED_REOPEN, "", true);
            recoveryLifetime.signal.addEventListener("abort", notice.dismiss, { once: true });
          }
          return result;
        }
        finally { if (accountInstallation === next) accountInstallation = undefined; }
      }
      function markRelayOffline() {
        const owner = collaborationState();
        owner.setRelay({ ...owner.snapshot().relay, connected: false, firstSyncDone: false, serverSaved: false });
      }

      async function checkAccountAccess(origin: string, previous: NativeMembershipRecord) {
        const current = () => sessionCurrent() && !recoveryLifetime.signal.aborted && membership === previous && !credentialForReopen;
        if (accountRecovery || !current()) return;
        const owner = collaborationState();
        markRelayOffline();
        accountRecovery = true;
        const account = accountClient?.();
        const exchange = () => account?.(origin, entry.deployment, ["exchange", entry.script]);
        try {
          let result = await exchange();
          if (result?.kind === "failed" && result.reason === "unreachable" && current()) result = await exchange();
          if (!current()) return;
          if (result?.kind === "failed" && (result.reason === "unreachable" || result.reason === "storage")) {
            owner.setPasswordRecoveryCheck("retryable");
            return;
          }
          if (result?.kind === "credential" && result.token !== previous.token &&
            await installAccountCredential(result.token, result.level) !== "unavailable") return;
          if (current()) {
            retryAccessCheck = undefined;
            owner.setRefusal("access-removed");
          }
        } catch {
          if (current()) owner.setPasswordRecoveryCheck("retryable");
        } finally { accountRecovery = false; }
      }
      const connect = () => {
        if (entry.relayUrl && pictureBinding && !older) {
          let presence: ReturnType<ReturnType<typeof sharedPresence>["bind"]> | undefined;
          const relay = openFormat4Relay(replica.session, {
            url: entry.relayUrl, name: entry.script, token, readOnly: readOnly(), reopen: replica.reopen,
            sessionOptions: { actor: () => ports.editor(), sanitize: sanitizeHtml, noticeJournal: true },
            async saveJoinRecovery(file) {
              if (!sessionCurrent()) return false;
              const copy: unknown = JSON.parse(file);
              await ensureBytes(missingInlineImages(copy));
              if (!sessionCurrent()) return false;
              const missing = inlineStateImages(copy);
              const savedMsg = runningOnDesktop() ? "Saved a separate recovery copy." : "Check your downloads for the recovery copy.";
              return fileDelivery.deliver("Recovered script.splitpage", JSON.stringify(copy, null, 2), {
                savedMsg: savedMsg + (missing.length ? " Keep this device copy for missing pictures." : "")
              });
            },
            pictureEvidence: { reconnect: pictureBinding.reconnect, confirmed: pictureBinding.confirmedOnRelay },
            onVersionStored: () => { if (sessionCurrent()) noteSharedVersionStored(); },
            ...(typeof SPLITPAGE_COLLAB_UI !== "undefined" && SPLITPAGE_COLLAB_UI && {
              onPresence: peers => { if (sessionCurrent()) presence?.receive(peers); }
            }),
            onEvent(event) {
              if (event.kind === "synced") {
                if (sessionCurrent()) {
                  try {
                    const clashes = relay.session().offlineNotice("returning");
                    collaborationState().setOfflineClashes(clashes);
                    entry.onOfflineNotice?.(clashes);
                  } finally {
                    relay.releaseOfflineGate();
                  }
                }
                return;
              }
              if (event.kind === "restored") {
                if (sessionCurrent()) collaborationState().noteRestore(event.beforeSequence, event.removed);
                return;
              }
              if (event.kind === "session-replaced" && sessionCurrent()) collaborationState().dismissOfflineClashes();
              const previous = membership;
              const origin = pictureOrigin;
              if (accountClient && event.kind === "authentication-failed" && event.reason === "access-removed" && origin && previous) {
                pictureBinding.onRelayEvent(event, () => {
                  if (credentialForReopen) return markRelayOffline();
                  retryAccessCheck = () => { void checkAccountAccess(origin, previous); };
                  retryAccessCheck();
                });
                return;
              }
              if (typeof SPLITPAGE_COLLAB_UI !== "undefined" && SPLITPAGE_COLLAB_UI
                && event.kind === "authentication-failed" && origin && (previous?.role === "guest" || previous?.role === "viewer")
                && (event.reason === "password-changed" || (event.reason === "permission-denied" && previous.guestLinkToken))) {
                const linkToken = previous.guestLinkToken ?? previous.token;
                const check = async () => {
                  const owner = collaborationState();
                  const snapshot = owner.snapshot();
                  if (!sessionCurrent() || recoveryLifetime.signal.aborted || membership !== previous
                    || snapshot.refusal || snapshot.mergeTooLarge || snapshot.passwordRecoveryCheck === "checking") return;
                  owner.setPasswordRecoveryCheck("checking");
                  const outcome = await checkLinkPasswordRecovery(origin, entry.script, linkToken, recoveryLifetime.signal);
                  if (!sessionCurrent() || recoveryLifetime.signal.aborted || membership !== previous
                    || owner.snapshot().passwordRecoveryCheck !== "checking") return;
                  if (outcome.kind === "retryable") {
                    owner.setPasswordRecoveryCheck("retryable");
                    return;
                  }
                  retryAccessCheck = undefined;
                  recoveryPasswordRequired = outcome.kind === "eligible" ? outcome.passwordRequired
                    : outcome.kind === "approval" ? false : null;
                  owner.setRefusal(outcome.kind === "denied" ? "access-removed"
                    : event.reason === "password-changed" ? "password-changed" : "device-credential-expired");
                };
                retryAccessCheck = () => { void check(); };
                pictureBinding.onRelayEvent(event, retryAccessCheck);
                return;
              }
              pictureBinding.onRelayEvent(event);
            }
          });
          liveRelay = relay;
          if (typeof SPLITPAGE_COLLAB_UI !== "undefined" && SPLITPAGE_COLLAB_UI) {
            presence = sharedPresence().bind(relay.publishPresence);
          }
          stopConnection = () => { presence?.dispose(); relay.close(); entry.onRelayConnected?.(false); };
        } else {
          if (pictures && pictureBinding) {
            pictureBinding.attach(pictures);
            pictures = undefined;
          } else if (pictureBinding) {
            pictureBinding.bindCopy(replica);
          }
          stopConnection ??= entry.connect?.(replica, token);
          pictureBinding?.finishPreparation();
        }
      };
      if (entry.created) connectCreated = connect;
      else {
        try { connect(); }
        catch { throw new Error("The retained connection could not start."); }
      }
      const { backend } = bindNativeEditor(ports, replica.session, failedClose);
      let managing = false;
      let editorSession: Parameters<SharedEditorBackend["bind"]>[0] | undefined;
      let freshRevision: number | undefined;
      if (typeof SPLITPAGE_COLLAB_UI !== "undefined" && SPLITPAGE_COLLAB_UI && desktop?.shareScript) {
        startFileCopy = () => {
          if (!fileCopy && editorSession && sessionCurrent()) {
            fileCopy = openSharedFileCopy(desktop.nativeReplica, name, editorSession, freshRevision);
          }
        };
      }
      const ensureFileCopy = async () => {
        await catalogueReady;
        startFileCopy?.();
        return fileCopy;
      };
      const checkFileBeforeDeparture = async (reason: "leave" | "stop") => {
        const copy = await ensureFileCopy();
        return copy ? copy.beforeDeparture(reason) : startFileCopy ? false as const : null;
      };
      const leave = async () => {
        if (!startFileCopy) return finishRetainedLeave(replica);
        if (sessionEntryRefusal()) return { ok: false, reason: "shared-switching" } as const;
        const refused = backend.settle();
        if (refused) return { ok: false, reason: refused } as const;
        const unhold = editorSession?.hold("file-copy");
        const release = holdSessionCommands("file-copy");
        const ingress = backend.stopIngress?.();
        try {
          let written: FileCopyWritten | null | false;
          try { written = await checkFileBeforeDeparture("leave"); }
          finally { unhold?.(); release(); }
          if (written === false || !sessionCurrent()) return { ok: false, reason: "file-copy-cancelled" } as const;
          return await finishRetainedLeave(replica, written);
        } finally { ingress?.(); }
      };
      const manage = replica.membership?.manage;
      const history = typeof SPLITPAGE_COLLAB_UI !== "undefined" && SPLITPAGE_COLLAB_UI && entry.relayUrl && pictureOrigin
        ? createSharedHistory(pictureOrigin, entry.script, recoveryLifetime.signal, () => membership?.token ?? "",
          () => sessionCurrent() && !recoveryLifetime.signal.aborted && collaborationState().snapshot().relay.connected,
          beat => backend.offlineReview?.putBack(beat) ?? false,
          async signal => {
            if (!liveRelay) throw new Error("Shared version history needs a connection.");
            return liveRelay.readHistoryBase(signal);
          }, !older)
        : null;
      let stopHistory: (() => void) | undefined;
      const desktopHandoff = !desktop && !older && pictureOrigin === window.location.origin ? desktopHandoffHref(entry) : null;
      const joinLink = (origin: string, token: string) => {
        const link = new URL("/", origin);
        link.searchParams.set("join", entry.script);
        link.hash = token;
        return link.href;
      };
      const beatSession: BeatLinkSession = Object.freeze({
        deployment: entry.deployment, script: entry.script, paintIsCurrent: () => backend.paintIsCurrent?.() ?? true
      });
      const controls = () => {
        return {
          ...rolesOf(older, membership?.role),
          accountEditor: membership?.accountEditor === true,
          localOnlyEdits: readOnly() && (liveRelay?.session() ?? replica.session).pendingEdits?.hasPending() === true,
          link: pictureOrigin && membership?.role === "owner" && membership.guestLinkToken
            ? joinLink(pictureOrigin, membership.guestLinkToken) : null,
          async inviteLink() {
            if (!sessionCurrent() || !pictureOrigin || membership?.role !== "guest") throw new Error("The shared script is unavailable.");
            const token = await readInviteLinkToken(pictureOrigin, entry.script, membership.token, recoveryLifetime.signal);
            if (!sessionCurrent()) throw new Error("The shared script is unavailable.");
            return token === null ? null : joinLink(pictureOrigin, token);
          },
          desktopHandoff,
          beatSession,
          beatLink: (beat: string) => pictureOrigin ? sharedBeatHref(pictureOrigin, { deployment: entry.deployment, script: entry.script, beat }) : null,
          passwordRequired: membership?.linkPasswordRequired ?? false,
          ...(membership?.role === "owner" && membership.editorsCanName !== undefined && { editorsCanName: membership.editorsCanName }),
          recoveryPasswordRequired,
          retryPasswordCheck() { retryAccessCheck?.(); },
          async canManage() {
            if (!manage || !pictureOrigin || membership?.role !== "guest" || membership.accountEditor) return false;
            const settings = await sharing?.status?.();
            return sessionCurrent() && !!settings?.address
              && new URL(settings.address).origin === pictureOrigin;
          },
          async reenter(password: string | null, signal: AbortSignal, waiting = () => {}) {
            let previous = membership;
            const stage = replica.membership?.stageInvitation;
            const relay = liveRelay;
            const relayUrl = entry.relayUrl;
            const owner = collaborationState();
            if (!exchangePassword || !sessionCurrent() || !relay || !relayUrl || !stage || !pictureOrigin || !previous
              || previous.role === "owner" || managing || !canReenterLinkPassword(owner.snapshot().refusal)) return "access-removed";
            managing = true;
            const lifetime = AbortSignal.any([signal, recoveryLifetime.signal]);
            const guestLinkToken = previous.guestLinkToken ?? previous.token;
            let releaseEdits: (() => void) | undefined;
            let finishManagement = () => {};
            const storeAccess = async (next: NativeMembershipRecord, current: NativeMembershipRecord) => {
              const staged = await stage(next, current, lifetime);
              if (lifetime.aborted || !sessionCurrent()) {
                await staged.rollback();
                return false;
              }
              staged.commit();
              membership = next;
              return true;
            };
            try {
              let viewer = false;
              let result = await exchangePassword(pictureOrigin, entry.script, guestLinkToken, password, lifetime);
              lifetime.throwIfAborted();
              if (result.kind === "failed" && result.reason === "awaiting-approval" && requestApproval) {
                if (membership !== previous || accountInstallation) return "access-removed";
                managementFinished = new Promise<void>(resolve => {
                  finishManagement = () => { managementFinished = undefined; resolve(); };
                });
                let applicant = previous.approvalRecovery;
                const reused = applicant !== undefined;
                if (!applicant) {
                  const bytes = crypto.getRandomValues(new Uint8Array(32));
                  applicant = { displayName: ports.editor(),
                    token: btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") };
                  const pending = { ...previous, approvalRecovery: applicant };
                  if (!await storeAccess(pending, previous)) return "cancelled";
                  previous = pending;
                }
                result = await requestApproval(pictureOrigin, entry.script, guestLinkToken, { ...applicant, waiting },
                  password, lifetime);
                let seed: Awaited<ReturnType<typeof readInvitationSeed>> | null = null;
                if (reused && result.kind === "failed" && result.reason === "access-removed") {
                  seed = await readInvitationSeed(relayUrl, entry.script, applicant.token, lifetime).catch(() => null);
                  if (seed) result = { kind: "credential", token: applicant.token };
                }
                if (result.kind === "failed" && (result.reason === "declined" || result.reason === "expired")) {
                  const cleared = { ...previous };
                  delete cleared.approvalRecovery;
                  if (!await storeAccess(cleared, previous)) return "cancelled";
                }
                lifetime.throwIfAborted();
                if (result.kind === "credential") {
                  viewer = (seed ?? await readInvitationSeed(relayUrl, entry.script, result.token, lifetime)).readOnly === true;
                }
              }
              if (result.kind === "failed") {
                if (result.reason === "access-removed") {
                  recoveryPasswordRequired = null;
                  owner.setRefusal(result.reason);
                }
                return result.reason;
              }
              const next: NativeMembershipRecord = { role: viewer ? "viewer" : "guest", token: result.token, guestLinkToken };
              if (viewer) {
                if (backend.settle()) return "password-save-failed";
                releaseEdits = editorSession?.hold(VIEWER_READ_ONLY);
                if (replica.hasUnstoredChanges() && (await replica.flush()).kind !== "stored") return "password-save-failed";
                lifetime.throwIfAborted();
              }
              if (!await storeAccess(next, previous)) return "cancelled";
              recoveryPasswordRequired = null;
              adoptCredential(next, relay, previous.role === "viewer");
              return null;
            } catch (error) {
              return lifetime.aborted ? "cancelled" : error instanceof InvitationSnapshotError ? error.reason : "password-save-failed";
            } finally {
              releaseEdits?.();
              managing = false;
              finishManagement();
            }
          },
          async people(change?: SharingChange) {
            if (!sessionCurrent() || !pictureOrigin || membership?.role !== "owner" || recoveryLifetime.signal.aborted) return null;
            return sharingPeopleRequest(pictureOrigin, entry.script, membership.token, recoveryLifetime.signal, change);
          },
          ownership: ownershipHttp && pictureOrigin ? {
            origin: pictureOrigin, deployment: entry.deployment, script: entry.script,
            owner: membership?.role === "owner" ? ownershipHttp(pictureOrigin, entry.script, membership.token, recoveryLifetime.signal) : null,
            claimProof: membership?.role === "owner" ? membership.token : null,
            install: installAccountCredential
          } : null,
          async manage(operation: SharingOperation, password?: string) {
            if (!sessionCurrent() || !manage || !pictureOrigin || !liveRelay || managing || sessionEntryRefusal()) {
              throw new Error("The shared script is busy.");
            }
            const stopSharing = operation === "stop";
            if (stopSharing && !collaborationState().snapshot().relay.connected) throw new Error("The relay is offline.");
            if (stopSharing && backend.settle()) throw new Error("Finish editing before stopping sharing.");
            managing = true;
            let finishManagement!: () => void;
            managementFinished = new Promise<void>(resolve => { finishManagement = resolve; });
            const unhold = stopSharing ? editorSession?.hold("sharing-controls") : undefined;
            const release = holdSessionCommands("sharing-controls", stopSharing ? "all" : "entries");
            const ingress = stopSharing && startFileCopy ? backend.stopIngress?.() : undefined;
            let written: FileCopyWritten | null | false = null;
            let finishStop = false;
            try {
              if (stopSharing) {
                written = await checkFileBeforeDeparture("stop");
                if (written === false || !sessionCurrent()) return;
              }
              if (stopSharing && ((await replica.flush()).kind !== "stored" || replica.hasUnstoredChanges())) {
                throw new Error("The shared copy could not be saved.");
              }
              membership = await manage(operation, pictureOrigin, password);
              if (!sessionCurrent()) return;
              if (stopSharing && written) {
                written = await checkFileBeforeDeparture("stop").catch(() => false as const);
                if (written === false) {
                  notices.show("Sharing ended. Your local shared copy is still on this device.", "warn", true);
                  return;
                }
              }
              finishStop = stopSharing;
              if (operation === "promote") {
                recoveryPasswordRequired = null;
                adoptCredential(membership, liveRelay);
              }
            } finally {
              unhold?.();
              release();
              managing = false;
              managementFinished = undefined;
              finishManagement();
              if (!finishStop) ingress?.();
            }
            if (stopSharing && sessionCurrent()) {
              const left = await finishRetainedLeave(replica, written || null, true).catch(() => null).finally(() => ingress?.());
              if (!left || (!left.ok && left.reason !== "shared-copy-erase-failed")) notices.show("Sharing ended. This computer could not finish cleaning up the local shared copy.", "warn", true);
            }
          }
        } satisfies RetainedSharingControls;
      };
      const pending = () => {
        if (!replica.hasUnstoredChanges()) return false;
        void replica.flush();
        return true;
      };
      let stopUnload: (() => void) | undefined;
      let stopDesktop: (() => void) | undefined;
      let stopChanges: (() => void) | undefined;
      let stopReceipts: (() => void) | undefined;
      let wasDirty = false;
      let pendingSyncQueued = false;
      const notifyDesktop = () => {
        if (!stopDesktop || wasDirty === replica.hasUnstoredChanges()) return;
        wasDirty = replica.hasUnstoredChanges();
        notifyDesktopDocumentState();
      };
      const syncLocalPending = () => {
        pendingSyncQueued = false;
        if (!sessionCurrent()) return;
        collaborationState().setLocalPending(replica.hasUnstoredChanges());
        notifyDesktop();
      };
      const handleReceipt = (receipt: NativeLocalStoreReceipt) => {
        if (!sessionCurrent()) return;
        if (receipt.kind === "stored") {
          docWriteError = null;
          collaborationState().setLocalPending(replica.hasUnstoredChanges());
          syncLocalError();
        } else if (receipt.operation !== "compact" || replica.hasUnstoredChanges()) {
          collaborationState().setLocalPending(replica.hasUnstoredChanges());
          docWriteError = {
            reason: receipt.reason,
            message: localWriteErrorMessage(receipt.reason),
            code: receipt.reason
          };
          syncLocalError();
        }
        notifyDesktop();
      };
      const stopActive = () => {
        recoveryLifetime.abort();
        stop();
        pictureBinding?.detach();
      };
      const retained: SharedEditorBackend = { ...backend,
        get readOnly() { return readOnly(); },
        bind(session) { editorSession = session; backend.bind(session); },
        ...(entry.created && { async finishEntry() {
          if (!await entry.created?.complete()) throw new Error("Could not complete sharing.");
        } }),
        beforeDocumentSwitch: () => pending() ? "shared-copy-unsaved" : null,
        beforeExplicitLeave: stopActive,
        start() {
          pictureBinding?.activate();
          backend.start();
          if (entry.created) freshRevision = editorSession?.readAt((_document, revision) => revision);
          if (older) collaborationState().setConnectionProblem(OLDER_FORMAT_COPY);
          if (entry.relayUrl) setSharingControls(controls);
          if (history) stopHistory = activateSharedHistory(history, readOnly);
          stopUnload = guardUnload(window, pending);
          leaveWithFile = leave;
          setSharedRetryLocalWrite(async () => {
            if (!sessionCurrent() || replica.session.isClosingOrClosed()) return;
            docWriteError = null;
            pictureWriteError = null;
            syncLocalError();
            if (replica.hasUnstoredChanges()) {
              collaborationState().setLocalPending(true);
              try {
                handleReceipt(await replica.flush());
              } catch {
                if (!sessionCurrent()) return;
                docWriteError = { reason: "io", message: localWriteErrorMessage("io"), code: "io" };
                collaborationState().setLocalPending(replica.hasUnstoredChanges());
                syncLocalError();
              }
            }
            pictureBinding?.retryStorage();
          });
          if (desktop) stopDesktop = trackSharedDesktopUnsaved(replica.hasUnstoredChanges, async mode => {
            try {
              const refusal = backend.settle();
              const saved = !replica.hasUnstoredChanges() || (await replica.flush()).kind === "stored";
              const fileCopyProblem = !refusal && saved && mode ? await (await ensureFileCopy())?.flushOnClose(mode) : null;
              return { ok: !refusal && saved && !replica.hasUnstoredChanges(), ...(fileCopyProblem && { fileCopyProblem }) };
            } catch { return { ok: false }; }
          });
          stopChanges = replica.session.subscribe(() => {
            if (pendingSyncQueued) return;
            pendingSyncQueued = true;
            queueMicrotask(syncLocalPending);
          });
          stopReceipts = replica.subscribe(handleReceipt);
          syncLocalPending();
        },
        dispose(attempt) {
          if (!active) discardPreparedCopy(replica);
          sessionDisposed = true;
          if (sharingControls === controls) setSharingControls(null);
          stopHistory?.();
          if (leaveWithFile === leave) leaveWithFile = undefined;
          attempt(() => fileCopy?.dispose());
          if (localCopy === replica) {
            localCopy = null;
            setSharedMediaIdentity(null);
          }
          trackClosing(name, replica.closed);
          attempt(() => { if (sessionToken === activeSessionToken) setSharedRetryLocalWrite(null); });
          attempt(() => pictureBinding?.detach());
          attempt(() => stopUnload?.());
          attempt(() => stopChanges?.());
          attempt(() => stopReceipts?.());
          attempt(() => stopDesktop?.());
          stopDesktop = undefined;
          attempt(stopActive);
          backend.dispose(attempt);
        }
      };
      return retained;
    }, entry.created ? undefined : signal);
    if (outcome.ok && prepared.replica) {
      staged?.commit();
      localCopy = prepared.replica;
      active = true;
      if (typeof SPLITPAGE_COLLAB_UI !== "undefined" && SPLITPAGE_COLLAB_UI && entry.relayUrl) {
        const { deployment, script } = entry;
        const details = { deployment, script, relayUrl: new URL(entry.relayUrl).href, title: prepared.replica.session.document().title };
        try {
          if (desktop) {
            catalogueReady = noteDesktopSharedScript(desktop.nativeReplica, { ...details, at: Date.now() }).catch(() => {
              notices.show("Could not remember this shared script for reopening.", "warn");
            });
            await catalogueReady;
            if (sessionCurrent() && localCopy === prepared.replica) setSharedMediaIdentity(name);
            startFileCopy?.();
          }
          else await browserSharedCatalogue().note(details);
        } catch { notices.show("Could not remember this shared script for reopening.", "warn"); }
      }
      try { connectCreated?.(); }
      catch { notices.show("Could not connect to the shared script right now.", "warn"); }
    }
    return outcome;
  } catch {
    return { ok: false, reason: SHARED_ENTER_FAILED };
  } finally {
    if (!active) {
      if (signal?.aborted && preparation) {
        // why: a copy still opening already holds the writer lock, so a retry waits until that copy has closed
        if (opening) trackClosing(name, opening.then(replica => replica.kind === "opened" ? replica.closed : undefined));
        void preparation.then(closePrepared, closePrepared).catch(() => { ports.report(new Error("Could not close the refused shared copy.")); });
      } else await closePrepared();
    }
  }
}

export async function leaveRetainedSharedScript(): Promise<SharedSwitchOutcome> {
  const copy = localCopy;
  if (!copy || !sharedSession()) return { ok: false, reason: SHARED_NOT_RUNNING };
  return leaveWithFile?.() ?? finishRetainedLeave(copy);
}

async function finishRetainedLeave(copy: RetainedReplica, written?: FileCopyWritten | null, stopped = false): Promise<SharedSwitchOutcome> {
  const only = stopped || inOlderFormat(copy.session), key = sharedMediaIdentity(), outcome = leaveRunningSharedSession(true, written?.file.docId);
  if (!outcome.ok) return outcome;
  // why: once sharing has stopped, or for an older format, this copy is the only one the writer has
  if (only && !written) holdMergeBase(null);
  if (typeof SPLITPAGE_COLLAB_UI !== "undefined" && SPLITPAGE_COLLAB_UI && written) keepLandedFile(written);
  return eraseOnceKept(mayStart => copy.discardOnClose?.(mayStart), key, stopped);
}

export function retainedSharedScriptActive(): boolean {
  return localCopy !== null && sharedSession();
}

export async function leaveActiveSharedSession(): Promise<SharedSwitchOutcome> {
  return retainedSharedScriptActive() ? leaveRetainedSharedScript() : leaveRunningSharedSession();
}
