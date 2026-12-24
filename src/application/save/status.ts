import { ACCESS_CHANGED_REOPEN, accessRemovedMessage, PASSWORD_RECOVERY_UNREACHABLE, refusedPictureMessage } from "../collaboration/state.ts";
import type { CollaborationSnapshot } from "../collaboration/state.ts";

export type AutoSaveTarget = "file" | null;

export interface SaveStatusInput {
  readonly busy: boolean;
  readonly dirty: boolean;
  readonly boxOpen?: boolean;
  readonly halted: string;
  readonly autoSaveOn: boolean;
  readonly target: AutoSaveTarget;
  readonly where: string;
  readonly homeKind: string;
}

export interface SaveStatusLine {
  readonly text: string;
  readonly cls: "warn" | "busy" | "ok" | "pending";
  readonly title: string;
  readonly where?: string;
}

export interface SaveButtonView {
  readonly label: string;
  readonly dirty: boolean;
  readonly disabled: boolean;
}

export interface SaveStatus {
  readonly line: SaveStatusLine | null;
  readonly button: SaveButtonView;
}

export const SAVE_LABEL = "Save";
export const SAVE_DIRTY_LABEL = "Save •";
export const SAVING_LABEL = "Saving…";

export function saveButtonView(input: Pick<SaveStatusInput, "busy" | "dirty">): SaveButtonView {
  if (input.busy) return Object.freeze({ label: SAVING_LABEL, dirty: false, disabled: true });
  return Object.freeze({ label: input.dirty ? SAVE_DIRTY_LABEL : SAVE_LABEL, dirty: input.dirty, disabled: false });
}

export const UNSAVED_LABEL = "Unsaved changes";
const OPEN_BOX_TITLE = "The words in an open box are not in the script yet. Leave the box or press Save to add them.";

function line(input: SaveStatusInput): SaveStatusLine | null {
  const where = input.where;
  if (input.busy) {
    return { text: "Saving…", cls: "busy", title: where ? "Writing your changes to " + where + "." : "Writing your changes." };
  }
  if (input.halted) return { text: "Not saving", cls: "warn", title: input.halted };
  if (!input.dirty) {
    if (!input.target && input.homeKind !== "file" && !where) return null;
    return { text: "Saved", cls: "ok", title: "", where: where };
  }
  if (input.boxOpen) return { text: UNSAVED_LABEL, cls: "pending", title: OPEN_BOX_TITLE };
  if (input.target && input.autoSaveOn) {
    return { text: UNSAVED_LABEL, cls: "pending", title: "Autosave will write these to " + where + " a moment after you stop typing." };
  }
  return {
    text: UNSAVED_LABEL,
    cls: "pending",
    title: input.target
      ? "Autosave is off — press Save to write these to " + where + "."
      : "Press Save to choose where this script is kept."
  };
}

export function saveStatus(input: SaveStatusInput): SaveStatus {
  const view = line(input);
  return Object.freeze({ line: view ? Object.freeze(view) : null, button: saveButtonView(input) });
}

export function flowSaveStatus(input: SaveStatusInput): { readonly text: string; readonly actionable: boolean; readonly problem: boolean } {
  if (input.busy) return { text: SAVING_LABEL, actionable: false, problem: false };
  if (input.halted) return { text: "Not saving", actionable: true, problem: true };
  if (!input.target) return { text: "Not saved yet", actionable: true, problem: false };
  if (!input.autoSaveOn) return { text: "Autosave off", actionable: true, problem: false };
  return { text: input.dirty ? UNSAVED_LABEL : "Saved", actionable: false, problem: false };
}

export type SharedSaveBannerKind = "save-error" | "merge-too-large" | "access-removed" | "password-recovery" | "connection" | null;

export interface SharedSaveStatusView {
  readonly label: string;
  readonly state: "busy" | "ok" | "pending" | "warn";
  readonly actionable: boolean;
  readonly title: string;
  readonly banner: SharedSaveBannerKind;
  readonly bannerMessage: string;
}

export function sharedSaveStatus(snapshot: CollaborationSnapshot, boxOpen = false): SharedSaveStatusView {
  if (snapshot.localWriteError) {
    return Object.freeze({
      label: "Could not save on this device",
      state: "warn",
      actionable: true,
      title: snapshot.localWriteError.message,
      banner: "save-error",
      bannerMessage: snapshot.localWriteError.message
    });
  }
  if (snapshot.mergeTooLarge) {
    return Object.freeze({
      label: "Too large to sync · local work kept",
      state: "warn",
      actionable: true,
      title: snapshot.mergeTooLarge,
      banner: "merge-too-large",
      bannerMessage: snapshot.mergeTooLarge
    });
  }
  if (snapshot.refusal) {
    const message = accessRemovedMessage(snapshot.refusal);
    return Object.freeze({
      label: "Access removed · local work kept",
      state: "warn",
      actionable: true,
      title: message,
      banner: "access-removed",
      bannerMessage: message
    });
  }
  if (snapshot.connectionProblem) {
    return Object.freeze({
      label: "Offline · local work kept",
      state: "warn",
      actionable: true,
      title: snapshot.connectionProblem,
      banner: "connection",
      bannerMessage: snapshot.connectionProblem
    });
  }
  if (boxOpen) {
    return Object.freeze({
      label: UNSAVED_LABEL,
      state: "pending",
      actionable: false,
      title: OPEN_BOX_TITLE,
      banner: null,
      bannerMessage: ""
    });
  }
  if (snapshot.localPending || snapshot.pictures.checking > 0) {
    return Object.freeze({
      label: "Saving on this device…",
      state: "busy",
      actionable: false,
      title: "Writing your changes on this device.",
      banner: null,
      bannerMessage: ""
    });
  }
  if (snapshot.passwordRecoveryCheck === "retryable") {
    return Object.freeze({
      label: "Offline · saved on this device",
      state: "warn",
      actionable: true,
      title: PASSWORD_RECOVERY_UNREACHABLE,
      banner: "password-recovery",
      bannerMessage: PASSWORD_RECOVERY_UNREACHABLE
    });
  }
  if (snapshot.relay.unsent) {
    return Object.freeze({
      label: "Not sent · local work kept",
      state: "warn",
      actionable: false,
      title: "Some changes were not sent and are only on this device. " + (snapshot.relay.reopenRequired
        ? ACCESS_CHANGED_REOPEN : "Viewer access cannot send them. Use Save a copy… to keep them in a separate script."),
      banner: null,
      bannerMessage: ""
    });
  }
  if (!snapshot.relay.connected || snapshot.relay.reopenRequired) {
    return Object.freeze({
      label: "Offline · saved on this device",
      state: "warn",
      actionable: false,
      title: snapshot.relay.reopenRequired ? ACCESS_CHANGED_REOPEN
        : "The relay cannot be reached. Editing continues on this device and catches up on reconnect.",
      banner: null,
      bannerMessage: ""
    });
  }
  if (!snapshot.relay.firstSyncDone || snapshot.relay.pendingChangeCount > 0) {
    return Object.freeze({
      label: "Saved on this device · syncing",
      state: "pending",
      actionable: false,
      title: "Written on this device. Changes are on their way to the relay.",
      banner: null,
      bannerMessage: ""
    });
  }
  if (snapshot.pictures.uploading > 0) {
    return Object.freeze({
      label: "Saved on this device · uploading pictures",
      state: "pending",
      actionable: false,
      title: "Written on this device. Pictures are still uploading.",
      banner: null,
      bannerMessage: ""
    });
  }
  if (snapshot.pictures.downloading > 0) {
    return Object.freeze({
      label: "Saved on this device · syncing",
      state: "pending",
      actionable: false,
      title: "Written on this device. Pictures are still downloading.",
      banner: null,
      bannerMessage: ""
    });
  }
  if (snapshot.pictures.refused) {
    return Object.freeze({
      label: "Saved on this device · picture not shared",
      state: "warn",
      actionable: false,
      title: "Written on this device. " + refusedPictureMessage(snapshot.pictures.refused),
      banner: null,
      bannerMessage: ""
    });
  }
  return Object.freeze({
    label: snapshot.relay.serverSaved ? "Saved to server" : "Saved on this device",
    state: "ok",
    actionable: false,
    title: snapshot.relay.serverSaved
      ? "The server has stored this device’s edits and their pictures."
      : "Written on this device and in step with the relay.",
    banner: null,
    bannerMessage: ""
  });
}
