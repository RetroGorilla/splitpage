import type { Operations } from "../../../application/session/operation.ts";
import type { FileConflicts } from "../../../application/save/file-conflict.ts";
import type { AutoSaveReads, FileWriteInFlight, FileWritesInFlight, SaveConfirmation, SaveState } from "../../../application/save/save-state.ts";
import type { ActiveWrite, PickedWrite } from "../../../application/save/coordinator.ts";
import type { SaveChangeNotes } from "../../../application/save/session-effects.ts";
import { autoSavePolicy, autoSaveTarget, confirmSavedNow, fileConflicts as liveFileConflicts, noteSaveChange, onFileWritten, onSaveChange, resumeAutoSave, saveBusy, saveBusyHere, savesWriting, scheduleAutoSave, setAutoSaveEnabled, unsavedChanges } from "../save-owners.ts";
import { captureOperation, stillOwns } from "../transition-owners.ts";
import { currentHome } from "../location-owner.ts";
import { sameFile } from "../../../adapters/files/file-target.ts";

export const saves: SaveState = {
  unsaved: () => unsavedChanges(),
  busy: () => saveBusy(),
  busyHere: () => saveBusyHere(),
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

export const fileConflicts: Pick<FileConflicts, "close" | "current"> = {
  current: () => liveFileConflicts().current(),
  close: () => { liveFileConflicts().close(); }
};

function asFileWrite({ identity, settled }: ActiveWrite): FileWriteInFlight[] {
  const target = (identity as { readonly handle?: unknown } | null)?.handle;
  if (!target || typeof target !== "object") return [];
  const picked = "closing" in (identity as object) ? identity as PickedWrite : null;
  return [{
    writes: (handle: object) => sameFile(target, handle), settled,
    committed: () => !picked || picked.closing,
    ofLiveScript: () => picked ? picked.ofLiveScript() : currentHome() === identity
  }];
}

export const fileWrites: FileWritesInFlight = {
  inFlight: () => savesWriting().flatMap(asFileWrite),
  onWritten: (listener) => onFileWritten(write => asFileWrite(write).forEach(listener))
};

export const autoSaves: AutoSaveReads = {
  policy: () => autoSavePolicy(),
  target: () => autoSaveTarget()
};
