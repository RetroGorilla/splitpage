import type { Operations } from "../../../application/session/operation.ts";
import type { FileConflicts } from "../../../application/save/file-conflict.ts";
import type { AutoSaveReads, FileWritesInFlight, SaveConfirmation, SaveState } from "../../../application/save/save-state.ts";
import type { SaveChangeNotes } from "../../../application/save/session-effects.ts";
import { autoSavePolicy, autoSaveTarget, confirmSavedNow, fileConflicts as liveFileConflicts, noteSaveChange, onSaveChange, resumeAutoSave, saveBusy, savesWritingInPlace, scheduleAutoSave, setAutoSaveEnabled, unsavedChanges } from "../save-owners.ts";
import { captureOperation, stillOwns } from "../transition-owners.ts";
import { sameFile } from "../../../adapters/files/file-target.ts";

export const saves: SaveState = {
  unsaved: () => unsavedChanges(),
  busy: () => saveBusy(),
  onChange: (listener) => onSaveChange(listener),
  dueNow: () => { autoSavePolicy().dueNow(); },
  resume: () => { resumeAutoSave(); },
  setAutoSaveEnabled: (on) => { setAutoSaveEnabled(on); }
};

export const ownership: Operations = { capture: captureOperation, stillOwns };

export const confirmation: SaveConfirmation = { confirmSavedNow: () => { confirmSavedNow(); } };

export const saveChangeNotes: SaveChangeNotes = {
  noteChange: () => { noteSaveChange(); },
  scheduleAutoSave: () => { scheduleAutoSave(); }
};

export const fileConflicts: Pick<FileConflicts, "close"> = {
  close: () => { liveFileConflicts().close(); }
};

export const fileWrites: FileWritesInFlight = {
  settle: async (handle) => {
    let waited = false;
    for (;;) {
      let settling: Promise<unknown> | null = null;
      for (const write of savesWritingInPlace()) {
        const home = write.identity as { readonly handle?: unknown } | null;
        if (!home || !home.handle || typeof home.handle !== "object") continue;
        if (await sameFile(home.handle, handle)) { settling = write.settled; break; }
      }
      if (!settling) return waited;
      await settling;
      waited = true;
    }
  }
};

export const autoSaves: AutoSaveReads = {
  policy: () => autoSavePolicy(),
  target: () => autoSaveTarget()
};
