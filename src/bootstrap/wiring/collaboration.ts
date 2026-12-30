import { documentToFormat4 } from "../../adapters/collab/format4/convert.ts";
import { desktopPort } from "../../adapters/desktop/desktop-port.ts";
import { createShareAttempt } from "../../application/collaboration/share.ts";
import type { ActionRegistry } from "../../application/actions.ts";
import { mintDocId } from "../../adapters/identity/ids.ts";
import { joinScriptAction, leaveScriptAction, shareScriptAction, sharingDetailsAction, SHARING_COMMAND, JOIN_SCRIPT_COMMAND, LEAVE_SCRIPT_COMMAND, SHARE_SCRIPT_COMMAND } from "../../features/collaboration/actions.ts";
import { mountLeaveDialog } from "../../features/collaboration/leave.ts";
import { mountSharedPopover } from "../../features/collaboration/shared-popover.ts";
import { mountPasswordDialog } from "../../features/collaboration/password-dialog.ts";
import { collaboration } from "./ports/collaboration.ts";
import { mountShareDialog } from "../../features/collaboration/mount.ts";
import { scriptCellOf } from "../richtext.ts";
import { migrateRows } from "../document-ports.ts";
import { documentReader } from "./ports/document.ts";
import { notices } from "./ports/effects.ts";
import { fileDelivery } from "./ports/files.ts";
import { localFileMenuControls } from "./local-files.ts";
import { openDesktopJoin } from "./collaboration-join.ts";
import { relayOriginAllowed, relaySocketUrl } from "./relay-address.ts";
import { retainedSharedScriptActive, retainedSharingControls } from "./retained-shared-script.ts";
import { screen } from "./ports/screen.ts";
import { getEditorName, onPreferenceChange, preferences } from "./preferences-owner.ts";
import { cloneState } from "../../core/document/clone.ts";
import { hashedPersonColor } from "../../core/document/person-colors.ts";
import { presenceName } from "../../../shared/collaboration-presence.ts";
import { mountPresenceView } from "../../features/collaboration/presence.ts";
import { sharedPresence } from "./ports/presence.ts";
import { mountPresenceCarets } from "../../features/collaboration/presence-carets.ts";
import { nativePresenceCarets } from "./shared-session.ts";
import { cssAttr } from "../../features/common/dom.ts";
import { writePendingText } from "../../features/common/pending-clipboard.ts";
import { writerControls } from "./writer.ts";
import { holdSessionCommands, liveSession, sessionEntryRefusal, sharedSession } from "./session-owner.ts";
import { enterCreatedSharedScript, sharedEntry } from "./shared-entry.ts";
import { captureOperation, stillOwns } from "./transition-owners.ts";
import { undoOwner } from "./undo.ts";
import { holdDesktopDocumentPublication } from "./desktop-owners.ts";
import { autoSavePolicy, openBoxes, saveBusy, scheduleAutoSave } from "./save-owners.ts";
import { mountFileCopyBanner } from "../../features/collaboration/file-copy-banner.ts";
import { outgoingPlaces, sharedFileCopy } from "./shared-file-copy.ts";
import { announceCollaboration, mountCollaborationAnnouncements } from "../../features/collaboration/announcements.ts";
import { shareHostIdentity } from "../../application/collaboration/share-host.ts";
import type { ShareHost } from "../../application/collaboration/share-host.ts";
import { browserShares, rememberedAccountScope, shareCapability, watchShareCapability } from "./share-capability.ts";
import { sharingOwnershipPorts } from "./sharing-ownership.ts";
import { mountBeatLinks } from "./beat-links.ts";

declare const SPLITPAGE_COLLAB_UI: boolean | undefined;

const canJoin = () => !!desktopPort() && !sharedSession();
const canShare = () => shareCapability().available() && !sharedSession();
const hasSharingDetails = () => sharedSession() || !!rememberedAccountScope();

export const collaborationMenuItems = typeof SPLITPAGE_COLLAB_UI !== "undefined" && SPLITPAGE_COLLAB_UI ? () => [
  { ...SHARE_SCRIPT_COMMAND, group: "Collaborate", available: canShare },
  { ...JOIN_SCRIPT_COMMAND, group: "Collaborate", available: canJoin },
  { ...SHARING_COMMAND, group: "Collaborate", available: hasSharingDetails },
  { ...LEAVE_SCRIPT_COMMAND, group: "Collaborate", available: sharedSession }
] : () => [];

let leaveDialog: ReturnType<typeof mountLeaveDialog> | undefined;

function openLeave() {
  if (!retainedSharedScriptActive()) return false;
  if (leaveDialog && !leaveDialog.signal.aborted) return true;
  const context = captureOperation();
  leaveDialog = mountLeaveDialog({
    owner: retainedSharingControls()?.ownerLeaving === true,
    collaboration,
    async saveCopy() {
      if (!stillOwns(context)) return false;
      openBoxes.commit();
      // why: a shared script shows its own writes a microtask later, and the copy holds what it shows
      await Promise.resolve();
      const files = localFileMenuControls();
      const file = await files.buildFileData("splitpage", files.exportBaseName());
      const saved = await fileDelivery.deliver(file.filename, file.data, { savedMsg: "Saved a separate copy" });
      if (saved) file.warnings.forEach(warning => { notices.show(warning, "warn"); });
      return saved;
    },
    async leave() {
      if (!stillOwns(context)) return false;
      const result = await sharedEntry()?.leave();
      if (result?.ok) announceCollaboration(document, "Left the shared script.");
      // why: a copy that stayed has its own notice, and there is nothing left to leave
      return result?.ok || result?.reason === "shared-copy-erase-failed" ? true : result?.reason === "file-copy-cancelled" ? "cancelled" : false;
    }
  });
  return true;
}

export const requestRetainedLeave = typeof SPLITPAGE_COLLAB_UI !== "undefined" && SPLITPAGE_COLLAB_UI ? openLeave : () => false;

let recoveryDialog: ReturnType<typeof mountPasswordDialog> | undefined;

function openPasswordRecovery(): void {
  if (recoveryDialog && !recoveryDialog.signal.aborted) return;
  const controls = retainedSharingControls();
  if (!controls || controls.recoveryPasswordRequired === null) return;
  recoveryDialog = mountPasswordDialog({
    title: "Re-enter password", submit: "Reconnect",
    recovery: controls.recoveryPasswordRequired ? {} : { check: (signal, waiting) => controls.reenter(null, signal, waiting) },
    save: controls.reenter
  });
}

export const requestPasswordRecovery = typeof SPLITPAGE_COLLAB_UI !== "undefined" && SPLITPAGE_COLLAB_UI
  ? openPasswordRecovery : undefined;
export const retryPasswordRecovery = typeof SPLITPAGE_COLLAB_UI !== "undefined" && SPLITPAGE_COLLAB_UI
  ? () => retainedSharingControls()?.retryPasswordCheck() : undefined;

function registerCollaboration(registry: Pick<ActionRegistry, "invoke" | "register">): () => void {
  const unmountAnnouncements = mountCollaborationAnnouncements(document, { collaboration });
  const unmountFileCopy = mountFileCopyBanner(sharedFileCopy);
  const stopCapability = watchShareCapability(window);
  const stopBeatLinks = mountBeatLinks();
  let attempt: ReturnType<typeof createShareAttempt> | undefined;
  let attemptRelay: unknown;
  let dispose: (() => void) | undefined;
  let browserHost: ShareHost | null = null;
  const unregister = registry.register(shareScriptAction({
    screen,
    visible: canShare,
    open() {
      const desktop = desktopPort();
      const owner = desktop?.relayOwner;
      const capability = shareCapability();
      if (desktop ? !desktop.shareScript || !owner : !capability.available()) return;
      const relayKey = desktop?.shareScript ?? "browser";
      if (attemptRelay !== relayKey) attempt = undefined;
      attemptRelay = relayKey;
      const workflow = attempt ??= createShareAttempt({
        relay: desktop?.shareScript ?? browserShares().relay(() => browserHost),
        identity: () => shareHostIdentity(browserHost),
        operations: { capture: captureOperation, stillOwns },
        generation: () => liveSession().generation(),
        current: documentReader.current,
        hold: () => {
          if (sessionEntryRefusal() || sharedSession() || saveBusy()) throw new Error("The script is already switching or saving.");
          openBoxes.commit();
          undoOwner().flush();
          return holdSessionCommands("sharing-script");
        },
        snapshot(source) {
          const docId = mintDocId();
          return documentToFormat4(migrateRows({ ...cloneState(source), docId }), scriptCellOf);
        },
        async hash(bytes) {
          const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", Uint8Array.from(bytes)));
          return Array.from(hash, byte => byte.toString(16).padStart(2, "0")).join("");
        },
        newId: () => crypto.randomUUID(),
        link(created) {
          const link = new URL("/", created.address);
          link.searchParams.set("join", created.scriptId);
          link.hash = created.guest;
          return link.href;
        },
        async enter(created, state, owns, release, complete) {
          const relayUrl = relaySocketUrl(created.address) as string;
          const publish = holdDesktopDocumentPublication(), outgoing = outgoingPlaces();
          try {
            return await enterCreatedSharedScript({
              deployment: created.deployment,
              script: created.scriptId,
              relayUrl,
              created: { state, membership: { token: created.owner, role: "owner", guestLinkToken: created.guest,
                ...(created.passwordRequired && { linkPasswordRequired: true }) }, complete, outgoing }
            }, { owns, release });
          } finally { publish(); }
        }
      });
      dispose?.();
      dispose = mountShareDialog({
        address: owner
          ? () => owner.status().then(({ address }) => address && relayOriginAllowed(address) ? address : null)
          : async () => {
            await capability.refresh();
            browserHost = capability.host();
            return browserHost?.origin ?? null;
          },
        share: async (...args) => {
          if (!relayOriginAllowed(args[0])) return { kind: "not-configured" };
          const autosave = autoSavePolicy();
          const pending = autosave.pending();
          const reason = "Sharing script…";
          const paused = !autosave.halted() && autosave.enabled();
          if (paused) autosave.halt(reason);
          try {
            const result = await workflow.share(...args);
            if (result.kind === "account-changed" || result.kind === "not-allowed") void capability.refresh();
            return result;
          } finally {
            if (paused && autosave.halted() === reason) {
              autosave.resume();
              if (pending) scheduleAutoSave();
            }
          }
        },
        copy: text => navigator.clipboard.writeText(text),
        settings: () => { registry.invoke("settings", "button", { focus: owner ? "settings-relay-setup" : "settings-account-address" }); }
      });
    }
  }));
  const presence = sharedPresence();
  const stopPresence = mountPresenceView({
    collaboration, document: documentReader, presence,
    identity() {
      const name = presenceName(getEditorName());
      return { name, color: preferences().myColor() || hashedPersonColor(name) };
    },
    onIdentityChange: listener => onPreferenceChange(({ key }) => {
      const name = preferences().nameOf(key);
      if (name === "commentAuthor" || name === "personColor") listener();
    }),
    setLocal: presence.setLocal,
    caret: (location, cell, ends) => nativePresenceCarets()?.caret(location, cell, ends) ?? null
  });
  const stopCarets = mountPresenceCarets({
    collaboration, presence,
    resolve: (peer, cell, local) => nativePresenceCarets()?.resolve(peer, cell, local) ?? null
  });
  const popover = mountSharedPopover({
    collaboration,
    presence,
    document: documentReader,
    revealBeat(id, side) {
      const beat = '[data-id="' + cssAttr(id) + '"]';
      const writer = writerControls()?.writerFlowControl();
      let target: HTMLElement | null;
      if (writer) {
        const visual = side === "visualText" ? document.querySelector<HTMLElement>(".wr-flow-visual-text" + beat) : null;
        target = visual && !visual.closest("[hidden]") ? visual : document.querySelector<HTMLElement>("#writer-doc .wr-beat" + beat);
      } else {
        const row = document.querySelector<HTMLElement>("#rows .row" + beat);
        target = row?.querySelector<HTMLElement>('.cell-editable[data-field="' + side + '"]') ?? row;
        if (!target) {
          const scene = documentReader.numbering().beats[id]?.scene;
          target = scene ? document.querySelector<HTMLElement>('#rows .section-header[data-section-id="' + cssAttr(scene.id ?? "") + '"]') : null;
        }
      }
      target?.scrollIntoView({ block: "center", behavior: "instant" });
      return target;
    },
    membership: retainedSharingControls,
    desktopHandoff: () => retainedSharingControls()?.desktopHandoff ?? null,
    async inviteLink() {
      const controls = retainedSharingControls();
      if (!controls) throw new Error("The shared script is unavailable.");
      return controls.inviteLink();
    },
    canManage: () => retainedSharingControls()?.canManage() ?? Promise.resolve(false),
    people: change => retainedSharingControls()?.people(change) ?? Promise.resolve(null),
    ownership: sharingOwnershipPorts(),
    async manage(operation, password) {
      const controls = retainedSharingControls();
      if (!controls) throw new Error("The shared script is unavailable.");
      await controls.manage(operation, password);
    },
    saveCopy: () => { registry.invoke("save-as", "button"); },
    copy: link => writePendingText(link),
    async leave() {
      if (!openLeave() && !((await sharedEntry()?.leave())?.ok ?? false)) throw new Error("Could not leave the shared script.");
    },
    open: () => { registry.invoke(SHARING_COMMAND.id, "button"); },
    stopped: () => { notices.show("Sharing stopped."); },
    confirm: message => window.confirm(message)
  });
  const unregisterSharing = registry.register(sharingDetailsAction({ screen, visible: hasSharingDetails, open: popover.open }));
  const unregisterJoin = registry.register(joinScriptAction({ screen, visible: canJoin, open: openDesktopJoin }));
  const unregisterLeave = registry.register(leaveScriptAction({ screen, visible: sharedSession, open: () => { if (!openLeave()) void sharedEntry()?.leave(); } }));
  return () => {
    stopBeatLinks();
    stopCapability();
    unregisterLeave();
    unmountAnnouncements();
    unmountFileCopy();
    unregisterSharing();
    popover.dispose();
    stopPresence();
    stopCarets();
    unregisterJoin();
    unregister();
    leaveDialog?.dispose();
    leaveDialog = undefined;
    recoveryDialog?.dispose();
    recoveryDialog = undefined;
    dispose?.();
  };
}

export const registerCollaborationActions = typeof SPLITPAGE_COLLAB_UI !== "undefined" && SPLITPAGE_COLLAB_UI ? registerCollaboration : () => () => {};
