import { settleBeforeCapture } from "./settle-document-input.ts";
import { presence } from "./ports/desktop-presence.ts";
import { startDrafts as mountDrafts } from "../../application/recovery/drafts.ts";
import type { DraftsMount, DraftsPorts } from "../../application/recovery/drafts-ports.ts";
import type { OpeningProtection } from "../../application/transitions/ports.ts";
import type { ValidatedDocument } from "../../core/document/validated.ts";
import { documentEntry } from "./ports/document-entry.ts";
import { openBoxNames, writeOpenBoxes } from "./ports/open-boxes.ts";
import { wordsLeftNotice } from "../../application/editing/open-boxes.ts";
import { desktopPort } from "../../adapters/desktop/desktop-port.ts";
import { makeDesktopHandle } from "../../adapters/desktop/desktop-handle.ts";
import { parseProjectFileState } from "../../adapters/formats/project-file.ts";
import { inlineStateJson, internDataUrl, persist } from "../../adapters/storage/02c-blobs.ts";
import { owned } from "../../features/routing/owned.ts";
import { migrateRows } from "../document-ports.ts";
import { cellOf } from "../richtext.ts";
import { documentIdentity } from "./ports/document-identity-controls.ts";
import { notifyDesktopDocumentState } from "./desktop-owners.ts";
import { documentLocation } from "./location-owner.ts";
import { applyMerge } from "./document-merge.ts";
import { resetProductionPanelState } from "./production-editing-owners.ts";
import { applyStashedWork, desktopDrafts, draftResume } from "./recovery-owners.ts";
import type { LegacyDraftPorts } from "./recovery-owners.ts";
import { saveChanges, unsavedEdits } from "./save-owners.ts";
import { noteAbsorbedDirty } from "./session-owner.ts";
import { confirmedMergeBase } from "./shared-session.ts";
import { documentOpenings, openDocument } from "./transition-owners.ts";
import { documentReader as portDocument } from "./ports/document.ts";
import { lateNotices } from "./ports/effects.ts";
import { place as portPlace } from "./ports/location.ts";
import { history as portHistory, transitions as portTransitions } from "./ports/transitions.ts";
import { capabilities as portCapabilities, entryCapabilities } from "./ports/capabilities.ts";

const drafts = owned<DraftsMount>();

function draftsPorts(): DraftsPorts {
  return {
    capability: portCapabilities,
    entryCapability: entryCapabilities,
    running: presence.running,
    clock: { now: () => Date.now() },
    timers: {
      set: (run, ms) => setTimeout(run, ms),
      clear: (handle) => { clearTimeout(handle as ReturnType<typeof setTimeout>); }
    },
    report: (error) => { if (window.console && window.console.error) window.console.error(error); },
    document: portDocument,
    settleInput: settleBeforeCapture,
    session: { mergeBase: confirmedMergeBase, noteAbsorbedDirty: (reason) => { noteAbsorbedDirty(reason as Parameters<typeof noteAbsorbedDirty>[0]); } },
    place: portPlace,
    markWrittenOut: (on) => { documentLocation().markWrittenOut(on); },
    saves: { unsaved: () => unsavedEdits(), editSeq: () => saveChanges() },
    notices: lateNotices,
    entry: { migrate: (raw) => migrateRows(raw), cell: cellOf },
    identity: { copyHistory: (fromId, toId) => { documentIdentity.copyDocHistorySafe(fromId, toId); }, sync: () => { documentIdentity.syncDocIdentity(); } },
    history: portHistory,
    transitions: portTransitions,
    documents: { open: (opening) => openDocument(opening as Parameters<typeof openDocument>[0]) },
    writeOpenBoxes,
    openBoxNames,
    resetProductionPanel: () => { resetProductionPanelState(); },
    pictures: { persist: (refs) => persist(refs), inline: (json, failed) => inlineStateJson(json, failed) as string },
    files: {
      handle: (entry) => makeDesktopHandle(entry as Parameters<typeof makeDesktopHandle>[0]),
      parse: (file, afterRead) => parseProjectFileState(file as Parameters<typeof parseProjectFileState>[0], { afterRead })
    },
    recovery: {
      draftResume: draftResume,
      desktopDrafts: desktopDrafts,
      protectOpening: documentOpenings.protect,
      bytesRead: documentOpenings.bytesRead,
      applyStashedWork: applyStashedWork
    },
    documentState: { notify: () => { notifyDesktopDocumentState(); } }
  };
}

function listenToPage(mounted: DraftsMount): () => void {
  const blur = (): void => { void mounted.flush(); };
  const visibility = (): void => { if (document.visibilityState === "hidden") void mounted.flush(); };
  const pagehide = (): void => { void mounted.flush(); };
  window.addEventListener("blur", blur);
  document.addEventListener("visibilitychange", visibility);
  window.addEventListener("pagehide", pagehide);
  return () => {
    window.removeEventListener("blur", blur);
    document.removeEventListener("visibilitychange", visibility);
    window.removeEventListener("pagehide", pagehide);
  };
}

export function mountDraftsFeature(): DraftsMount {
  return drafts.replace(() => {
    const mounted = mountDrafts(draftsPorts());
    let unlisten: () => void;
    try {
      unlisten = listenToPage(mounted);
    } catch (error) {
      mounted.dispose();
      throw error;
    }
    return {
      ...mounted,
      dispose: () => {
        unlisten();
        mounted.dispose();
      }
    };
  });
}

export const stopDraftsFeature = drafts.stop;

export function draftsTesting(): DraftsMount["testing"] | undefined {
  return drafts.owner()?.testing;
}

export function draftRecoveryPorts() {
  return {
    capability: portCapabilities,
    entryCapability: entryCapabilities,
    desktop: desktopPort,
    sessionStorage: function () { return sessionStorage; },
    localStorage: function () { return localStorage; },
    internImage: internDataUrl,
    merge: applyMerge,
    drafts: draftPorts
  };
}

const draftPorts: LegacyDraftPorts = {
  flush: (opts) => { const mounted = drafts.owner(); return mounted ? mounted.flush(opts) : Promise.resolve({ ok: true }); },
  noteChange: () => { drafts.owner()?.noteChange(); }
};

export const draftSource: Pick<DraftsMount, "detachRefusal" | "detachSource" | "resumeWriting"> = {
  detachRefusal: () => { const mounted = drafts.owner(); return mounted ? mounted.detachRefusal() : "no-owner"; },
  detachSource: () => drafts.owner()?.detachSource() ?? { ok: false, reason: "no-owner" },
  resumeWriting: () => drafts.owner()?.resumeWriting() ?? false
};

export function draftTaker(): ReturnType<DraftsMount["taker"]> {
  const mounted = drafts.owner();
  return mounted ? mounted.taker() : null;
}

export function applyTakenDraft(taken: unknown, protection?: OpeningProtection): Promise<string> {
  const mounted = drafts.owner();
  return mounted ? documentOpenings.track(() => mounted.applyTaken(taken, protection)) : Promise.resolve("failed");
}

export function openUnsavedCopy(doc: ValidatedDocument, keep: string, notice: string): boolean {
  const mounted = drafts.owner();
  if (!mounted) return false;
  if (!writeOpenBoxes()) {
    lateNotices.show(wordsLeftNotice(openBoxNames()), "warn");
    return false;
  }
  if (documentEntry.replacing()) return false;
  mounted.openUnsavedCopy(doc, keep, notice);
  return true;
}
