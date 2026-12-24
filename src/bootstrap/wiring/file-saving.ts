import { refsIn } from "../../../shared/blob-policy.ts";
import { mountFileSaving } from "../../application/save/file-saving.ts";
import type { FileSavingDeferredPorts, FileSavingMount, FileSavingPorts } from "../../application/save/file-saving-ports.ts";
import { checkFileConflict, existingTarget, fileFingerprint, holdSave, holdsWrite, isAbort, pickTarget, releasePick, sameFile, writeToHandle } from "../../adapters/files/file-target.ts";
import type { FileHandle, SaveDialogs } from "../../adapters/files/file-target.ts";
import { rememberLastFileHandle } from "../../adapters/files/last-file.ts";
import { saveDialogs } from "../../adapters/files/save-dialogs.ts";
import { buildMarkdownProject, buildSplitpageFile, fileImagesMissing } from "../../adapters/formats/project-file.ts";
import { blobStore } from "../../adapters/storage/02c-blobs.ts";
import { owned } from "../../features/routing/owned.ts";
import { dismissSaveAdvice, warnImagesLeftOut } from "./effects-owner.ts";
import { captureExportDocument } from "./export-capture.ts";
import { amendHome, currentHome, documentLocation, fileHome, setHome } from "./location-owner.ts";
import { getEditorName, onPreferenceChange, preferences } from "./preferences-owner.ts";
import { autoSaveNewer, autoSavePolicy, confirmSavedNow, flushAutoSave, followAutoSavePreference, haltAutoSave, resumeAutoSave, saveChanges, savesWriting, unsavedEdits } from "./save-owners.ts";
import { activeBackend } from "./shared-session.ts";
import { onDocumentReplaced, runDocumentEdit } from "./session-owner.ts";
import { keepNotSavedCopy, keptTextSaved } from "./not-saved-copies.ts";
import { documentLifetime, documentReader, stamping } from "./ports/document.ts";
import { notices } from "./ports/effects.ts";
import { showDownloaded } from "./save-status.ts";
import { fileDelivery } from "./ports/files.ts";
import { clock, ids } from "./ports/identity.ts";
import { pictures } from "./ports/pictures.ts";
import { beginBundleSave } from "./gallery.ts";
import { undoOwner } from "./undo.ts";
import { capabilities } from "./ports/capabilities.ts";

let started: FileSavingMount | null = null;

function fileSavingPorts(deferred: FileSavingDeferredPorts): FileSavingPorts {
  return {
    capability: capabilities,
    deferred: { ...deferred, setBaseline: (doc, reason) => { deferred.setBaseline(doc, reason); dismissSaveAdvice(); } },
    edits: { edit: runDocumentEdit, setFileTitle: naming => activeBackend()?.setFileTitle?.(naming) },
    history: {
      relinkVideoPaths: links => activeBackend()?.relinkVideoPaths?.(links),
      amendRows: (fix) => undoOwner().amendRows(fix),
      hold: () => undoOwner().hold(),
      reset: () => {
        const clear = activeBackend()?.clearUndo;
        if (clear) clear();
        else undoOwner().reset();
      }
    },
    copies: { keep: keepNotSavedCopy, saved: keptTextSaved },
    ids,
    clock,
    document: { current: documentReader.current, epoch: documentLifetime.epoch, stamp: stamping.stamp },
    location: {
      home: () => currentHome(),
      fileHome: () => fileHome(),
      setHome: (kind, fields) => setHome(kind, fields),
      amendHome: (record, fields) => amendHome(record, fields),
      writtenOut: () => documentLocation().writtenOut(),
      markWrittenOut: (writtenOut) => { documentLocation().markWrittenOut(writtenOut); }
    },
    lastFile: { remember: (handle) => rememberLastFileHandle(handle) },
    pictures,
    exports: { captureExportDocument },
    formats: {
      buildSplitpage: (doc) => buildSplitpageFile(doc),
      buildMarkdown: (doc) => buildMarkdownProject(doc),
      imagesMissing: (doc) => fileImagesMissing(doc)
    },
    files: {
      dialogs: (suggestedName, beside) => saveDialogs(suggestedName, beside as object | null | undefined),
      pick: (dialogs) => pickTarget(dialogs as SaveDialogs<FileHandle>),
      existing: (handle) => existingTarget(handle as FileHandle),
      checkConflict: (handle, lastModified) => checkFileConflict(handle as FileHandle, lastModified),
      write: (handle, body, stillSaving, settle, closing, unchanged) => writeToHandle(handle as FileHandle, body, stillSaving, settle, closing, unchanged),
      holds: (handle, body, lastModified) => holdsWrite(handle as FileHandle, body, lastModified),
      same: (a, b) => sameFile(a, b),
      fingerprint: (handle) => fileFingerprint(handle),
      hold: (handle) => holdSave(handle),
      release: (handle) => releasePick(handle),
      isAbort
    },
    delivery: fileDelivery,
    saves: {
      policy: () => autoSavePolicy(),
      confirmSavedNow: () => { confirmSavedNow(); },
      autoSaveNewer: () => { autoSaveNewer(); },
      halt: (reason) => { haltAutoSave(reason); },
      resume: () => { resumeAutoSave(); },
      changes: saveChanges,
      unsaved: unsavedEdits,
      writing: savesWriting
    },
    notices: { show: notices.show, imagesLeftOut: (count, name) => { warnImagesLeftOut(count, name); }, downloaded: showDownloaded },
    preferences: { editorName: () => getEditorName(), autosave: () => preferences().autosave() },
    page: document,
    bundles: { beginSave: beginBundleSave }
  };
}

export function wireFileSaving(deferred: FileSavingDeferredPorts): FileSavingMount {
  started?.dispose();
  const mounted = mountFileSaving(fileSavingPorts(deferred)) as FileSavingMount;
  started = mounted;
  return mounted;
}

export function updateAutoSaveMenu(): void {
  started?.updateAutoSaveMenu();
}

const pageListeners = owned<{ readonly dispose: () => void }>();

export function mountFileSavingFeature(): void {
  pageListeners.replace(() => {
    let pruneTimer: ReturnType<typeof setTimeout> | undefined;
    const prunePictures = () => {
      clearTimeout(pruneTimer);
      pruneTimer = undefined;
      blobStore.retainDataUrls(refsIn(documentReader.current()));
    };
    prunePictures();
    const stopAdvice = onDocumentReplaced(() => {
      prunePictures();
      dismissSaveAdvice();
    });
    const stopPruning = documentReader.onChange(() => {
      // why: picture references also live in text, so visit them once after a burst of edits
      clearTimeout(pruneTimer);
      pruneTimer = setTimeout(prunePictures, 100);
    });
    const stopFollowing = onPreferenceChange(followAutoSavePreference);
    const blur = function (): void { flushAutoSave(); };
    const visibility = function (): void {
      if (document.visibilityState === "hidden") flushAutoSave();
    };
    window.addEventListener("blur", blur);
    document.addEventListener("visibilitychange", visibility);
    return {
      dispose: () => {
        stopAdvice();
        stopPruning();
        clearTimeout(pruneTimer);
        blobStore.retainDataUrls([]);
        stopFollowing();
        window.removeEventListener("blur", blur);
        document.removeEventListener("visibilitychange", visibility);
      }
    };
  });
}

export const stopFileSavingFeature = pageListeners.stop;
