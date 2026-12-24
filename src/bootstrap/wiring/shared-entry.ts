import type { DocumentView } from "../../application/session/document-session.ts";
import { documentReader } from "./ports/document.ts";
import { finishShotLine } from "./finish-shot-line.ts";
import { settleBeforeHandoff } from "./settle-document-input.ts";
import { mintDocId } from "../../adapters/identity/ids.ts";
import { startupReady } from "../../application/startup-signal.ts";
import { migrateRows } from "../document-ports.ts";
import { announceOtherScript, currentCapabilities, sharedSession } from "./session-owner.ts";
import { SHARED_ALREADY, SHARED_NOT_RUNNING, SHARED_SWITCHING, activeBackend, enterSharedSession, forceLeaveSharedSession, leaveRunningSharedSession } from "./shared-session.ts";
import type { SharedSwitchOutcome, SharedSwitchPorts } from "./shared-session.ts";
import type { Home } from "../../application/location/document-location.ts";
import { previousNotSaved } from "../../application/save/file-conflict.ts";
import { DRAFTS_NOT_KEPT } from "../../application/recovery/drafts-ports.ts";
import type { FileConflict } from "../../application/save/file-conflict.ts";
import { sharedCommandRefusalNotice } from "./ports/shared-command-notices.ts";
import { notices } from "./ports/effects.ts";
import { keepBeforeJoining } from "./not-saved-copies.ts";
import { forgetCommentDrafts, withholdComments } from "../../features/comments/comments.ts";
import { openingStatus } from "./ports/transitions.ts";
import { getEditorName } from "./preferences-owner.ts";
import { draftResume, flushDraftNow, noteDraftChange } from "./recovery-owners.ts";
import { draftSource } from "./drafts.ts";
import { autoSaveArmed, autoSavePolicy, confirmSavedNow, fileConflicts, haltAutoSave, markUnsaved, noteSaveChange, openBoxes, saveBeforeLeaving, scheduleAutoSave, stayedAfterAll, unsavedEdits } from "./save-owners.ts";
import { currentHome, documentLocation, setHome } from "./location-owner.ts";
import { enterRetainedSharedScript, leaveRetainedSharedScript, retainedSharedScriptActive } from "./retained-shared-script.ts";
import type { RetainedSharedScript } from "./retained-shared-script.ts";
import { forgetTabSharedScript, keepTabSharedScript } from "./ports/shared-scripts.ts";
import { sharedScriptKey } from "../../../shared/shared-script.ts";

const DRAFT_NOT_KEPT = "draft-not-kept";
const DRAFT_NOT_KEPT_NOTICE = "The shared session did not start: your recovery copy could not be saved.";
const APP_STOPPED = "app-stopped";
type CreatedEntry = { readonly owns: () => boolean; readonly release: () => void };
function sharedEntryRefusal(ready: boolean, composing: boolean): string | null {
  return (!ready ? "startup-pending" : null)
    ?? (composing ? "buffer-composition" : null)
    ?? (draftResume().restorePending() ? "draft-restore-pending" : null);
}

function draftDetachRefusal(): string | null {
  const reason = draftSource.detachRefusal();
  if (!reason) return null;
  notices.show(DRAFT_NOT_KEPT_NOTICE, "warn");
  return `draft-${reason}`;
}

async function keepDraftBeforeEntry(refusal: () => string | null): Promise<string | null> {
  let flushed, tries = 0;
  // why: a save that lands during the flush makes the draft just stored out of date, though no words changed
  do flushed = await flushDraftNow(); while (++tries < 3 &&
    (flushed.ok ? draftSource.detachRefusal() === "pending" : flushed.code === DRAFTS_NOT_KEPT));
  const refused = refusal();
  if (refused) return refused;
  if (flushed.ok) return draftDetachRefusal();
  notices.show(DRAFT_NOT_KEPT_NOTICE, "warn");
  return DRAFT_NOT_KEPT;
}

interface Detached {
  readonly home: Home;
  readonly writtenOut: boolean;
  readonly unsaved: boolean;
  readonly conflict: FileConflict | null;
  readonly autoSaveHalted: string;
  readonly autoSaveArmed: boolean;
}

function scriptMark(doc: DocumentView | null): string {
  return JSON.stringify([doc?.title, doc?.rows.map(row => [row.id, row.audioText ?? "", row.visualText ?? ""]),
    (doc?.brollShots ?? []).map(shot => [shot.id, shot.name])]);
}

function runEvery(steps: readonly (() => void)[]): void {
  const errors: unknown[] = [];
  for (const step of steps) { try { step(); } catch (error) { errors.push(error); } }
  if (errors.length) throw errors[0];
}

function reattachDraft(kept: Detached): void {
  runEvery([() => { documentLocation().restoreHome(kept.home); }, () => { documentLocation().markWrittenOut(kept.writtenOut); },
    () => { if (kept.unsaved) markUnsaved(); }, () => { draftSource.resumeWriting(); }]);
}

// why: detaching cleared the timer and any pause, and only the next edit would start the timer again;
// a restored draft is unsaved without a timer, and must not be written to the file by itself
function resumeAutoSaving(kept: Detached): void {
  if (currentHome() !== kept.home) return;
  if (kept.autoSaveHalted) haltAutoSave(kept.autoSaveHalted);
  else if (kept.autoSaveArmed && unsavedEdits()) scheduleAutoSave();
}

function leaveHome(): void { setHome("none"); documentLocation().markWrittenOut(false); }

function startSharedEntry(onLeft: () => void) {
  let detached: Detached | null = null, tellReplaced: (() => void) | null = null;
  let switching = false, composing = false, live = true, detachRefused: string | null = null;
  const report = (error: unknown): void => { console.error(error); };
  const composition = (event: Event): void => { composing = event.type === "compositionstart"; };
  document.addEventListener("compositionstart", composition, true);
  document.addEventListener("compositionend", composition, true);
  const left = (landed: boolean): void => {
    const kept = detached, tell = tellReplaced;
    detached = tellReplaced = null;
    // why: closing the app lands a copy too, and a reload has to find the tab's script again
    if (live && landed && !tell) forgetTabSharedScript();
    // why: the landed copy has a new docId and was never saved, so it is unsaved (rules 75 and 76)
    const marks = landed ? [() => { noteSaveChange(); }, () => { noteDraftChange(); }, () => { tell?.(); }] : [];
    // why: a session that closed before the detach leaves its copy where the replaced script was saved
    if (landed && !kept) marks.unshift(leaveHome);
    runEvery([onLeft, ...(kept ? [() => { draftSource.resumeWriting(); }] : []), ...marks]);
  };
  const enter = async (retained: RetainedSharedScript | undefined, signal?: AbortSignal,
    handoff?: CreatedEntry, open?: (ports: SharedSwitchPorts) => Parameters<typeof enterSharedSession>[1]): Promise<SharedSwitchOutcome> => {
    if (!live) return { ok: false, reason: APP_STOPPED };
    if (switching) return { ok: false, reason: SHARED_SWITCHING };
    if (sharedSession()) return { ok: false, reason: SHARED_ALREADY };
    switching = true;
    detachRefused = null;
    const comments: { release?: () => void } = {};
    try {
      let ready = false;
      startupReady()?.then(() => { ready = true; }, report);
      await Promise.resolve();
      const standalone = currentCapabilities();
      const common = { edit: standalone.edit, comment: standalone.edit };
      const back: { draft: Detached | null } = { draft: null };
      let armed = false;
      const refusal = (): string | null => (!live ? APP_STOPPED : null)
        ?? (signal?.aborted ? "opening-pending" : null) ?? sharedEntryRefusal(ready, composing || !!activeBackend()?.isComposing?.());
      const entering: SharedSwitchPorts = {
        refusal, commandRefused: sharedCommandRefusalNotice(notices),
        ...(handoff && { ownsEntry: handoff.owns }),
        settle: () => { openBoxes.commit(); finishShotLine(true); settleBeforeHandoff(); },
        prepare: () => keepDraftBeforeEntry(refusal),
        keepOutgoing: outgoing => {
          armed = autoSaveArmed();
          const offerKept = keepBeforeJoining(outgoing, !!handoff);
          // why: a script you share yourself stays on screen; only another script leaves its refused save behind
          const notSavedTo = !handoff && unsavedEdits() ? fileConflicts().current()?.fileName : undefined;
          const outgoingMark = scriptMark(outgoing);
          tellReplaced = () => {
            if (!handoff && scriptMark(documentReader.current()) !== outgoingMark) {
              forgetCommentDrafts();
              announceOtherScript();
            }
            if (notSavedTo) notices.show(previousNotSaved(notSavedTo), "warn");
            offerKept();
          };
          // why: preparing can take long and be refused, so the last words are taken only here, right before the swap;
          // a script you share yourself has its own writer for the file
          if (!handoff) { saveBeforeLeaving(); comments.release = withholdComments(); }
        },
        detach: () => {
          const draft = draftSource.detachSource();
          if (!draft.ok) { detachRefused = draft.reason; throw new Error(`The draft writer did not detach: ${draft.reason}`); }
          detached = { home: currentHome(), writtenOut: documentLocation().writtenOut(), unsaved: unsavedEdits(), conflict: fileConflicts().current(),
            autoSaveHalted: autoSavePolicy().halted(), autoSaveArmed: armed };
          leaveHome(); confirmSavedNow();
        },
        reattach: () => {
          const kept = detached;
          detached = null;
          back.draft = kept;
          if (kept) reattachDraft(kept);
        },
        left,
        common, standalone, migrate: migrateRows, docId: mintDocId, editor: getEditorName,
        report,
        timers: { now: () => Date.now(), start: (run, ms) => setTimeout(run, ms), stop: timer => { clearTimeout(timer as ReturnType<typeof setTimeout>); } },
        now: () => Date.now(),
        opening: openingStatus
      };
      handoff?.release();
      const result = retained ? await enterRetainedSharedScript(entering, retained, signal)
        : open ? await enterSharedSession(entering, open(entering)) : { ok: false as const, reason: APP_STOPPED };
      if (result.ok && sharedSession()) {
        if (retained) keepTabSharedScript(sharedScriptKey(retained));
        const tell = tellReplaced;
        tellReplaced = null;
        try { tell?.(); } catch (error) { report(error); }
        return result;
      }
      if (live) stayedAfterAll();
      if (live && back.draft) resumeAutoSaving(back.draft);
      // why: the dialog offers its merge only once the failed entry has let go of the commands
      if (live && back.draft?.conflict && currentHome() === back.draft.home && !fileConflicts().current()) fileConflicts().show(back.draft.conflict);
      if (result.ok) return { ok: false, reason: APP_STOPPED };
      if (detachRefused) {
        const reason = detachRefused;
        detachRefused = null;
        notices.show(DRAFT_NOT_KEPT_NOTICE, "warn");
        return { ok: false, reason: `draft-${reason}` };
      }
      return result;
    } finally { switching = false; tellReplaced = null; comments.release?.(); }
  };
  const leave = (): SharedSwitchOutcome | Promise<SharedSwitchOutcome> => {
    if (!live) return { ok: false, reason: APP_STOPPED };
    if (switching) return { ok: false, reason: SHARED_SWITCHING };
    if (!sharedSession()) return { ok: false, reason: SHARED_NOT_RUNNING };
    openBoxes.commit();
    finishShotLine(false);
    switching = true;
    if (retainedSharedScriptActive()) return leaveRetainedSharedScript().finally(() => { switching = false; });
    try { return leaveRunningSharedSession(); } finally { switching = false; }
  };
  return {
    enter, leave,
    switching: () => switching,
    close() {
      live = false;
      try { forceLeaveSharedSession(); }
      finally {
        document.removeEventListener("compositionstart", composition, true);
        document.removeEventListener("compositionend", composition, true);
      }
    }
  };
}

let current: ReturnType<typeof startSharedEntry> | undefined;

export function sharedEntry() { return current; }

export function mountSharedEntry(onLeft: () => void): () => void {
  const entry = startSharedEntry(onLeft);
  current = entry;
  return () => {
    current = undefined;
    entry.close();
  };
}

export async function enterCreatedSharedScript(entry: RetainedSharedScript, handoff: CreatedEntry): Promise<boolean> {
  return (await current?.enter(entry, undefined, handoff))?.ok ?? false;
}
