import { documentIdentityOwner } from "./document-identity.ts";
import type { Startup, StartupPorts } from "../startup.ts";
import type { StashResult } from "../startup/initial-document.ts";
import type { ValidatedDocument } from "../../core/document/validated.ts";
import type { MergedStates } from "../../core/merge-states.ts";
import { connectStartup } from "../../application/startup-signal.ts";
import { documentTransitions } from "./transition-owners.ts";
import { suppressUnloadWarning } from "../startup/page-entry.ts";
import { updateHideShotSwitch } from "./hide-shot.ts";
import { documentIdentity } from "./ports/document-identity-controls.ts";
import { loadInitialState } from "../startup/document-entry.ts";
import { migrateRows } from "../document-ports.ts";
import { documentReader } from "./ports/document.ts";
import { heldDocument, projectedSession, sharedSession } from "./session-owner.ts";
import { cloneState } from "../../core/document/clone.ts";
import { LEGACY_SNAPSHOTS_KEY } from "../../application/recovery/legacy-snapshots.ts";
import { toastLastEditor } from "./history-panel.ts";
import { reportMerge } from "./document-merge.ts";
import { historyOwner } from "./history.ts";
import { currentRowsRender } from "./render.ts";
import { updateSaveStatus } from "./save-status.ts";
import { saves } from "./ports/saving.ts";
import { updateAutoSaveMenu } from "./file-saving.ts";
import { applyStashedWork } from "./recovery-owners.ts";
import { localFilesOwner } from "./local-files.ts";
import { seedCheckPasses } from "../../adapters/page/seed-check.ts";
import { startDesktopShell } from "./desktop.ts";
import { notifyDesktopDocumentState } from "./desktop-owners.ts";
import { leftWordsUnstored } from "./not-saved-copies.ts";
import { presence } from "./ports/desktop-presence.ts";
import { applyTakenDraft, draftTaker } from "./drafts.ts";

export function startupPorts(): StartupPorts<unknown, ValidatedDocument, ValidatedDocument | null, MergedStates> {
  let markShotLines: ((doc: ValidatedDocument) => void) | undefined;
  return {
    desktop: presence.running(),
    draft: {
      taker: draftTaker(),
      applyDraft: applyTakenDraft
    },
    document: {
      pristine: seedCheckPasses,
      load: (pristine) => loadInitialState(pristine, mark => { markShotLines = mark; }),
      clone: cloneState,
      applyStash: function (loaded, options) {
        const applied = applyStashedWork(loaded, null, { ...options }, doc => { markShotLines?.(doc); return doc; });
        if (applied instanceof Promise) throw new Error("The stashed work opened at startup must merge without waiting for an undo point");
        const result: StashResult<ValidatedDocument | null, MergedStates> = applied;
        return result;
      },
      liveDocument: function () {
        if (!projectedSession() || sharedSession()) return heldDocument();
        return documentReader.read(doc => doc ? migrateRows(JSON.parse(JSON.stringify(doc))) : null);
      },
      open: function (doc, reason) {
        if (doc === null) throw new Error("The stashed work opened at startup left no document to open");
        documentTransitions().open({ from: { document: doc }, reason: reason });
      },
      firstDraw: () => {
        const render = currentRowsRender();
        if (!render) throw new Error("Rows rendering is not started yet");
        return render.renderFirstDraw();
      },
      refreshChrome: [updateAutoSaveMenu, updateHideShotSwitch, updateSaveStatus],
      reportRecovery: function (report) { reportMerge(report, { kind: "recovery" }); },
      toastLastEditor: toastLastEditor,
      resumeLastProject: (...args: Parameters<ReturnType<typeof localFilesOwner>["tryResumeLastProject"]>) => localFilesOwner().tryResumeLastProject(...args),
      syncIdentity: documentIdentity.syncDocIdentity,
      openIdentityChannel: function () { documentIdentityOwner().initDocIdentityChannel(); },
      notifyDesktop: notifyDesktopDocumentState,
      startHistoryMigration: () => { void historyOwner().startHistoryMigration(); }
    },
    page: {
      window: window,
      snapshotKey: LEGACY_SNAPSHOTS_KEY,
      unsaved: function () { return !suppressUnloadWarning && (saves.unsaved() || (!presence.running() && (saves.busy() || leftWordsUnstored()))); }
    },
    startDesktop: startDesktopShell
  };
}

// why: once the document is on screen, a later startup step failing should not hide a working editor
export function openInitialDocument(startup: Startup, onFail?: (error: unknown) => void): () => void {
  const disconnect = connectStartup(startup);
  const opening = startup.openDocument();
  if (onFail) {
    opening.catch((error: unknown) => {
      if (startup.shown()) console.error(error);
      else onFail(error);
    });
  }
  return disconnect;
}
