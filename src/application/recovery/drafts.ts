import { NO_DESTINATION } from "../transitions/ports.ts";
import { keepCompetingThreadText } from "./competing-threads.ts";
import { prepareIdentityReplacement } from "./identity-replacement.ts";
import { createCaptureSchedule } from "./capture-schedule.ts";
import { cloneState } from "../../core/document/clone.ts";
import type { DocumentView } from "../session/document-session.ts";
import type { OperationContext } from "../session/operation.ts";
import type { Notice, NoticeKind } from "../effects/ports.ts";
import type { ValidatedDocument } from "../../core/document/validated.ts";
import type { CaptureSchedule, CaptureTiming } from "./capture-schedule.ts";
import type { StashedWork } from "./conflict-stash.ts";
import { UNDO_LABELS } from "../session/apply-merge.ts";
import { undoPointTicket } from "../session/apply-merge.ts";
import type { UndoPointTicket } from "../session/apply-merge.ts";
import {
  EDITED_WHILE_RESTORING_NOTICE, KEPT_NOTICE, RESTORE_FAILED_NOTICE, alreadySavedNotice, differentScriptCopy, draftMigrate as migrateDraft, draftReasonFor, draftRefId,
  hasHeader, importCopy, mergedFileNotice, missingFileCopy, missingFileName, restoredFileNotice, sameDocContent as sameDraftContent,
  takenDraftFate, unreadableFileCopy, untitledRestoredNotice
} from "./draft-restore.ts";
import { desktopDraftOrigin, draftOriginSignature, draftPayloadFor, draftRefsFor, draftRefusal } from "./draft-origin.ts";
import type { DraftOrigin, DraftPayload } from "./draft-origin.ts";
import type { DraftCopy, DraftRestoreOutcome, HeaderedDraft, TakenDraft, TakenOrigin } from "./draft-restore.ts";
import { DRAFTS_DETACHED, DRAFTS_NOT_KEPT } from "./drafts-ports.ts";
import type { DraftDetach, DraftDetachRefusal, DraftFile, DraftFlush, DraftOpening, DraftParsedFile, DraftsMount, DraftsPorts } from "./drafts-ports.ts";

interface DraftToast {
  readonly dismiss?: (() => void) | undefined;
  readonly parentNode?: { readonly removeChild: (child: DraftToast) => unknown } | null | undefined;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

interface DraftTiming extends Mutable<CaptureTiming> {
  largeBytes: number;
  slowStringifyMs: number;
}

export function startDrafts(given: DraftsPorts): DraftsMount {
  let ports: DraftsPorts | null = given;

  function live(): DraftsPorts {
    if (!ports) throw new TypeError("Drafts are not started");
    return ports;
  }

  function runningOnDesktop(): boolean { return live().running(); }
  function draftsRefused(): boolean { return !live().capability.drafts().allowed; }
  function draftEntryRefused(): boolean { return !live().entryCapability.drafts().allowed; }
  function currentDocument(): DocumentView | null { return live().document.current(); }
  function mergeBase(): unknown { return live().session.mergeBase(); }
  function noteAbsorbedDirty(reason: Parameters<DraftsPorts["session"]["noteAbsorbedDirty"]>[0]): void { live().session.noteAbsorbedDirty(reason); }
  function fileHome(): ReturnType<DraftsPorts["place"]["fileHome"]> { return live().place.fileHome(); }
  function importHome(): ReturnType<DraftsPorts["place"]["importHome"]> { return live().place.importHome(); }
  function documentLocation(): { readonly writtenOut: () => boolean; readonly markWrittenOut: (on: boolean) => void } { return { writtenOut: live().place.writtenOut, markWrittenOut: live().markWrittenOut }; }
  function migrateRows(raw: unknown): ValidatedDocument { return live().entry.migrate(raw); }
  function persist(refs: readonly string[]): Promise<string[]> { return live().pictures.persist(refs); }
  function inlineStateJson(json: string, failed: readonly string[]): string { return live().pictures.inline(json, failed); }
  function copyDocHistorySafe(fromId: string, toId: string): void { live().identity.copyHistory(fromId, toId); }
  function keepSnapshot(label: string, doc: ValidatedDocument): UndoPointTicket | null { return undoPointTicket(live().history.keep(label, doc)); }
  function syncDocIdentity(): void { live().identity.sync(); }
  function resetProductionPanelState(): void { live().resetProductionPanel(); }
  function showToast(message: string, kind?: NoticeKind, sticky?: boolean): Notice { return live().notices.show(message, kind, sticky); }
  function applyStashedWork(disk: ValidatedDocument, work: StashedWork | null, options?: Readonly<Record<string, unknown>> | null): ReturnType<DraftsPorts["recovery"]["applyStashedWork"]> { return live().recovery.applyStashedWork(disk, work, options); }
  function captureRestore(): OperationContext { return live().recovery.captureRestore(); }
  function desktopDrafts(): ReturnType<DraftsPorts["recovery"]["desktopDrafts"]> { return live().recovery.desktopDrafts(); }
  function draftResume(): ReturnType<DraftsPorts["recovery"]["draftResume"]> { return live().recovery.draftResume(); }
  function stillRestoring(ctx: OperationContext): boolean { return live().recovery.stillRestoring(ctx); }
  function documentTransitions(): DraftsPorts["transitions"] { return live().transitions; }
  function openDocument(opening: DraftOpening): Promise<unknown> { return live().documents.open(opening); }
  function saveChanges(): number { return live().saves.editSeq(); }
  function unsavedChanges(): boolean { return live().saves.unsaved(); }
  function parseProjectFileState(file: unknown): Promise<DraftParsedFile | null> { return live().files.parse(file); }
  function makeDesktopHandle(entry: unknown): ReturnType<DraftsPorts["files"]["handle"]> { return live().files.handle(entry); }
  function notifyDesktopDocumentState(): void { live().documentState.notify(); }
  function now(): number { return live().clock.now(); }
  function setTimer(run: () => void, ms: number): unknown { return live().timers.set(run, ms); }
  function clearTimer(handle: unknown): void { live().timers.clear(handle); }
  function reportError(error: unknown): void { live().report(error); }

  let draftOnDisk = false;

  const draftTiming: DraftTiming = {
    idle: 1500,
    max: 5000,
    slow: 15000,
    largeBytes: 8388608,
    slowStringifyMs: 50,
    backoffMin: 5000,
    backoffMax: 60000
  };

  let draftSchedule: CaptureSchedule | null = null;

  function schedule(): CaptureSchedule {
    if (!draftSchedule) {
      draftSchedule = createCaptureSchedule({
        timing: function () { return draftTiming; },
        timers: {
          set: function (run, ms) { return setTimer(run, ms); },
          clear: function (handle) { clearTimer(handle); }
        },
        capture: function () { captureAndSendDraft(); }
      });
    }
    return draftSchedule;
  }

  let draftSeq = 0;
  let draftInFlight: Promise<DraftFlush | null | undefined> | null = null;
  let draftStopped = false;
  let draftRetryOnChange = false;
  let draftPausedReason = "";
  let draftPausedToast: DraftToast | null = null;
  let draftSentEditSeq: number | null = null;
  let draftSentBase: unknown = {};
  let draftSentSignature = "";
  let draftStopCode = "";
  let detached = false;
  const outstanding: Record<"write" | "discard" | "restore" | "flush", number> = { write: 0, discard: 0, restore: 0, flush: 0 };
  const openTakes: { settled: boolean; value: unknown }[] = [];

  function claimTake(taken: unknown): void {
    const at = openTakes.findIndex(function (entry) { return entry.settled && Object.is(entry.value, taken); });
    if (at >= 0) openTakes.splice(at, 1);
  }

  function countRestore<T>(started: Promise<T>): Promise<T> {
    outstanding.restore++;
    return started.then(function (value) {
      outstanding.restore--;
      return value;
    }, function (error: unknown) {
      outstanding.restore--;
      throw error;
    });
  }
  const draftStats: { writes: number; failures: number; discards: number; obsolete: number; lastCode: string | null } =
    { writes: 0, failures: 0, discards: 0, obsolete: 0, lastCode: null };

  function draftBackendWrite(payload: DraftPayload): ReturnType<ReturnType<DraftsPorts["recovery"]["desktopDrafts"]>["write"]> {
    return desktopDrafts().write(payload);
  }

  function draftBackendCanDiscard(): boolean {
    return desktopDrafts().canDiscard();
  }

  function draftBackendDiscard(seq: number): ReturnType<ReturnType<DraftsPorts["recovery"]["desktopDrafts"]>["discard"]> {
    return desktopDrafts().discard(seq);
  }

  function draftWriterLive(): boolean {
    if (draftStopped || detached || !runningOnDesktop() || draftsRefused()) return false;
    return desktopDrafts().writable();
  }

  function noteDraftChange(): void {
    if (draftStopped && draftRetryOnChange) {
      draftStopped = false;
      draftRetryOnChange = false;
    }
    if (!draftWriterLive()) return;
    schedule().noteChange();
  }

  function draftOriginOf(): DraftOrigin {
    return desktopDraftOrigin(fileHome(), importHome);
  }

  function keepWake(): void {
    const plan = schedule();
    if (!plan.pending() || plan.armed() || plan.backingOff() || draftInFlight) return;
    if (draftStopped || detached || draftResume().restorePending()) return;
    plan.resume();
  }

  function captureAndSendDraft(keepClean?: boolean): Promise<DraftFlush | null | undefined> {
    let isLive = draftWriterLive();
    const settleInput = isLive ? live().settleInput : undefined;
    if (settleInput) {
      settleInput();
      isLive = draftWriterLive();
    }
    const doc = isLive ? currentDocument() : null;
    if (!doc || draftResume().restorePending()) {
      if (doc) schedule().keepPending();
      keepWake();
      return Promise.resolve(null);
    }
    schedule().cancel();
    if (draftInFlight) { schedule().keepPending(); return draftInFlight; }

    const unsaved = unsavedChanges();
    const keepCleanFile = !unsaved && keepClean === true && draftOriginOf().kind === "file";
    if (!unsaved && !keepCleanFile) {
      schedule().dropPending();
      if (!draftOnDisk || !draftBackendCanDiscard()) return Promise.resolve(null);
      const discardSeq = ++draftSeq;
      draftOnDisk = false;
      draftStats.discards++;
      outstanding.discard++;
      return Promise.resolve().then(function () {
        return draftBackendDiscard(discardSeq);
      }).then(function (r) {
        try {
          if (r && r.ok === false) {
            draftStats.lastCode = r.code || "error";
            draftOnDisk = true;
          }
          return r || null;
        } finally { outstanding.discard--; }
      }, function () {
        try { draftOnDisk = true; return null; } finally { outstanding.discard--; }
      });
    }

    const origin = draftOriginOf();
    const signature = draftOriginSignature(origin, currentDocument(), documentLocation().writtenOut());
    if ((draftOnDisk || !keepCleanFile) &&
        saveChanges() === draftSentEditSeq && draftSentBase === mergeBase() && signature === draftSentSignature) {
      schedule().dropPending();
      return Promise.resolve(null);
    }

    const startedAt = now();
    let stateJson: string;
    try {
      stateJson = JSON.stringify(doc);
    } catch (e) {
      draftStopped = true;
      draftStopCode = "TOO_LARGE";
      draftRetryOnChange = true;
      schedule().setSlow(true);
      showDraftPaused("TOO_LARGE");
      return Promise.resolve({ ok: false, code: "TOO_LARGE" });
    }
    const elapsed = now() - startedAt;
    schedule().setSlow(stateJson.length > draftTiming.largeBytes || elapsed > draftTiming.slowStringifyMs);

    const editSeqAtCapture = saveChanges();
    const baseAtCapture = mergeBase();
    const sendBase = mergeBase() !== draftSentBase;
    let baseTextCache: string | null = null;
    let inlineFailed: string[] | null = null;
    function baseTextFor(): string {
      if (baseTextCache === null) {
        baseTextCache = baseAtCapture ? JSON.stringify(baseAtCapture) : "null";
        if (inlineFailed) baseTextCache = inlineStateJson(baseTextCache, inlineFailed);
      }
      return baseTextCache;
    }
    const payload = draftPayloadFor({
      seq: ++draftSeq,
      editSeq: editSeqAtCapture,
      doc: doc,
      writtenOut: documentLocation().writtenOut(),
      origin: origin,
      stateJson: stateJson,
      baseJson: sendBase ? baseTextFor() : null
    });

    const draftRefs = draftRefsFor(doc, baseAtCapture, sendBase);

    schedule().dropPending();
    outstanding.write++;
    let sent: ReturnType<typeof sendDraftPayload>;
    try {
      sent = draftRefs.length
        ? persist(draftRefs).then(function (failed: string[]) {
            if (!ports) return null;
            if (failed.length) {
              inlineFailed = failed;
              payload.stateJson = inlineStateJson(payload.stateJson, failed);
              if (baseTextCache !== null) baseTextCache = inlineStateJson(baseTextCache, failed);
              if (payload.baseJson) payload.baseJson = baseTextCache;
            }
            return sendDraftPayload(payload, baseTextFor, false);
          })
        : sendDraftPayload(payload, baseTextFor, false);
    } catch (error) {
      outstanding.write--;
      throw error;
    }
    draftInFlight = sent.then(function (r) {
      try {
        draftInFlight = null;
        if (!ports) return null;
        if (r && r.ok) {
          draftStats.writes++;
          draftStats.lastCode = null;
          if (r.obsolete) {
            draftStats.obsolete++;
            schedule().keepPending();
          } else {
            draftOnDisk = true;
            draftSentEditSeq = editSeqAtCapture;
            draftSentBase = baseAtCapture;
            draftSentSignature = signature;
          }
          schedule().landed();
          if (draftPausedReason) {
            draftPausedReason = "";
            clearDraftPausedToast();
            showToast("Crash recovery is working again", "ok");
          }
        } else {
          noteDraftWriteRefused((r && r.code) || "error");
        }
        schedule().resume();
        return r;
      } finally { outstanding.write--; }
    }, function (err) {
      try {
        draftInFlight = null;
        if (!ports) return null;
        reportError(err);
        noteDraftWriteRefused("offline");
        return { ok: false, code: "offline" };
      } finally { outstanding.write--; }
    });
    return draftInFlight;
  }

  function sendDraftPayload(payload: DraftPayload, baseTextFor: () => string, retriedWithBase: boolean): Promise<Awaited<ReturnType<typeof draftBackendWrite>> | null> {
    return Promise.resolve().then(function () {
      if (!ports) return null;
      return draftBackendWrite(payload);
    }).then(function (r) {
      if (!ports) return null;
      if (r && r.ok === false && r.code === "NEED_BASE" && !retriedWithBase) {
        const again: DraftPayload = Object.assign({}, payload);
        again.seq = ++draftSeq;
        again.baseJson = baseTextFor();
        return sendDraftPayload(again, baseTextFor, true);
      }
      return r;
    });
  }

  function isTimingKey(k: string): k is keyof DraftTiming {
    return Object.prototype.hasOwnProperty.call(draftTiming, k);
  }

  function presentDocument(): DocumentView {
    const doc = currentDocument();
    if (!doc) throw new TypeError("There is no document open");
    return doc;
  }

  function clearDraftPausedToast(): void {
    const el = draftPausedToast;
    draftPausedToast = null;
    if (!el) return;
    if (typeof el.dismiss === "function") el.dismiss();
    else if (el.parentNode) el.parentNode.removeChild(el);
  }

  function showDraftPaused(code: string): void {
    const reason = draftReasonFor(code);
    if (draftPausedReason === reason) return;
    clearDraftPausedToast();
    draftPausedReason = reason;
    draftPausedToast = showToast("Crash recovery is paused — " + draftPausedReason, "warn", true);
  }

  function noteDraftWriteRefused(code: string): void {
    draftStats.lastCode = code;
    if (code !== "HELD") draftStats.failures++;

    const refusal = draftRefusal(code);
    if (refusal === "stop") { draftStopped = true; draftStopCode = code; return; }

    if (refusal === "pause") showDraftPaused(code);

    schedule().refused();
  }

  function flushDraftNow(opts?: { readonly keep?: boolean } | null): Promise<DraftFlush> {
    const keepClean = !!(opts && opts.keep === true);
    if (!draftWriterLive()) return Promise.resolve(keptAnswer(keepClean));
    schedule().cancel();
    schedule().cancelRetry();
    outstanding.flush++;
    return Promise.resolve(draftInFlight).then(function () {
      if (!ports) return null;
      return captureAndSendDraft(keepClean);
    }).then(function (r) {
      try {
        if (!ports) return { ok: false, code: "CANCELLED" };
        if (r && r.ok === false) return r;
        const answer = keptAnswer(keepClean);
        return answer.ok && r ? r : answer;
      } finally { outstanding.flush--; }
    }, function (err) {
      try {
        if (!ports) return { ok: false, code: "CANCELLED" };
        reportError(err);
        return { ok: false, code: "EIO" };
      } finally { outstanding.flush--; }
    });
  }

  function storedIsCurrent(): boolean {
    const doc = currentDocument();
    if (!doc || !draftOnDisk || draftSentEditSeq === null) return false;
    if (saveChanges() !== draftSentEditSeq || draftSentBase !== mergeBase()) return false;
    return draftOriginSignature(draftOriginOf(), doc, documentLocation().writtenOut()) === draftSentSignature;
  }

  function keptAnswer(keepClean: boolean): DraftFlush {
    if (detached || (runningOnDesktop() && draftsRefused())) return { ok: false, code: DRAFTS_DETACHED };
    if (!runningOnDesktop()) return { ok: true };
    if (draftStopped) return { ok: false, code: draftStopCode };
    if (storedIsCurrent()) return { ok: true };
    if (!unsavedChanges() && !(keepClean && draftOriginOf().kind === "file")) return { ok: true };
    return { ok: false, code: DRAFTS_NOT_KEPT };
  }

  function outstandingWork(): DraftDetachRefusal | null {
    if (outstanding.write) return "writing";
    if (outstanding.discard) return "discarding";
    if (outstanding.restore || openTakes.some(function (entry) { return !entry.settled; })) return "restoring";
    if (openTakes.length) return "taken";
    if (outstanding.flush) return "flushing";
    return null;
  }

  function detachRefusal(): DraftDetachRefusal | null {
    if (!ports) return "disposed";
    if (detached) return "detached";
    const work = outstandingWork();
    if (work) return work;
    if (draftResume().restorePending()) return "restoring";
    if (draftStopped) return "stopped";
    if (schedule().backingOff()) return "retrying";
    if (schedule().pending() || schedule().armed()) return "pending";
    return null;
  }

  function detachSource(): DraftDetach {
    const reason = detachRefusal();
    if (reason) return { ok: false, reason };
    detached = true;
    return { ok: true };
  }

  function resumeWriting(): boolean {
    if (!ports || !detached) return false;
    detached = false;
    return true;
  }

  function draftMigrate(json: unknown): ValidatedDocument | null {
    return migrateDraft(json, migrateRows);
  }

  function sameDocContent(a: DocumentView | null | undefined, b: DocumentView | null | undefined): boolean {
    return sameDraftContent(a, b, migrateRows);
  }

  function recoverDraftAsUnsavedCopy(t: TakenDraft | null | undefined, reasonText: string, mine?: ValidatedDocument | null): boolean {
    if (!t || !hasHeader(t)) return false;
    mine = mine || draftMigrate(t.stateJson);
    if (!mine) return false;
    const origin: TakenOrigin = t.header.origin || {};
    const wasUntitled = origin.kind === "untitled";
    adoptUnsavedCopy(mine, !wasUntitled, wasUntitled ? !!t.header.docIdWrittenOut : false);
    showToast(reasonText, "warn", true);
    return true;
  }

  function adoptUnsavedCopy(mine: ValidatedDocument, detached: boolean, writtenOut: boolean): ValidatedDocument {
    resetProductionPanelState();
    const arrived = documentTransitions().recover({
      from: { document: mine },
      reason: "recoverDraftAsUnsavedCopy: a copy with no home has no ancestor",
      destination: NO_DESTINATION,
      baseline: null,
      detached,
      writtenOut
    });
    if (arrived.forkedFrom) copyDocHistorySafe(arrived.forkedFrom, arrived.document.docId);
    syncDocIdentity();
    noteAbsorbedDirty("recovery");
    return arrived.document;
  }

  function openUnsavedCopy(doc: ValidatedDocument, keepLabel: string, notice: string): void {
    const kept = presentDocument().rows.length ? live().history.keep(keepLabel) : null;
    const before = kept ? cloneState(presentDocument()) : null;
    const copy = adoptUnsavedCopy(doc, true, false);
    // why: an open script with no file has an id nothing opens again, so its text must also be in the copy's own history
    if (before) live().history.keep(keepLabel, Object.assign(before, { docId: copy.docId }));
    showToast(notice + (before ? " The script before is in Version history." : ""), "warn", true);
  }

  function recoverAsCopy(t: HeaderedDraft, copy: DraftCopy, mine: ValidatedDocument): DraftRestoreOutcome {
    recoverDraftAsUnsavedCopy(t, copy.notice, mine);
    return copy.outcome;
  }

  function keptForNextLaunch(): DraftRestoreOutcome {
    showToast(KEPT_NOTICE, "warn", true);
    return "kept";
  }

  async function restoreFileDraft(t: HeaderedDraft, mine: ValidatedDocument, base: ValidatedDocument | null, origin: TakenOrigin, ctx: OperationContext): Promise<DraftRestoreOutcome> {
    const missingName = missingFileName(mine, origin);

    if (!t.file) return recoverAsCopy(t, missingFileCopy(t, missingName), mine);

    const handle = makeDesktopHandle(t.file);
    let file: DraftFile | null;
    try { file = await handle.getFile(); } catch (e) { file = null; }
    const parsed = file ? await parseProjectFileState(file) : null;
    if (!stillRestoring(ctx)) return keptForNextLaunch();
    if (draftEntryRefused()) return "kept";
    if (!file || !parsed || parsed.error) return recoverAsCopy(t, unreadableFileCopy(missingName), mine);

    const disk = parsed.state;
    const refId = draftRefId(mine, base);
    const different = differentScriptCopy(parsed, refId, missingName);
    if (different) return recoverAsCopy(t, different, mine);
    if (refId) disk.docId = refId;

    const opening: DraftOpening = { kind: "file", file: file, handle: handle, parsed: parsed, options: { skipSnapshot: true, silent: true } };

    if (sameDocContent(mine, disk)) {
      void countRestore(openDocument(opening));
      documentLocation().markWrittenOut(!!t.header.docIdWrittenOut);
      showToast(alreadySavedNotice(disk, file.name), "ok");
      return "nothing-unsaved";
    }

    if (sameDocContent(base, disk)) {
      void countRestore(openDocument(opening));
      documentTransitions().restore({ from: { document: mine } });
      documentLocation().markWrittenOut(!!t.header.docIdWrittenOut);
      noteAbsorbedDirty("recovery");
      showToast(restoredFileNotice(t, presentDocument().title, file.name), "ok", true);
      return "applied";
    }

    const replaced = prepareIdentityReplacement(base, mine, disk, live().entry.cell);
    const prepared = { ...replaced, mine: keepCompetingThreadText(base, replaced.mine, replaced.disk) };
    const editsBeforeBackup = saveChanges();
    const undoPoint = keepSnapshot(UNDO_LABELS["stash"] as string, cloneState(prepared.disk));
    keepSnapshot("Your unsaved changes, recovered", prepared.mine);
    // why: the file opens only once its undo point is stored, so nothing can be typed into it before the merge lands
    if (undoPoint?.done) await Promise.resolve(undoPoint.done).then(null, () => undefined);
    if (!stillRestoring(ctx)) return keptForNextLaunch();
    if (draftEntryRefused()) return "kept";
    if (saveChanges() !== editsBeforeBackup) {
      showToast(EDITED_WHILE_RESTORING_NOTICE, "warn", true);
      return "kept-after-edit";
    }

    void countRestore(openDocument(opening));
    const diskCopy = cloneState(disk);
    const merged = await applyStashedWork(prepared.disk, { base: prepared.base, mine: prepared.mine }, {
      recovery: true,
      undoPointKept: undoPoint,
      newBase: diskCopy,
      historyFrom: mine.docId,
      chips: true,
      noAutoSave: true,
      toast: {
        text: mergedFileNotice(file.name),
        tone: "warn",
        sticky: true
      }
    });
    if (merged && (merged.replaced || merged.reason !== undefined)) return keptForNextLaunch();
    documentLocation().markWrittenOut(!!t.header.docIdWrittenOut);
    return "merged";
  }

  function adoptUntitledDraft(t: HeaderedDraft, mine: ValidatedDocument, base: ValidatedDocument | null): DraftRestoreOutcome {
    resetProductionPanelState();
    documentTransitions().recover({
      from: { document: mine },
      reason: "adoptUntitledDraft: the draft's own base, if it had one",
      destination: NO_DESTINATION,
      baseline: base || null,
      detached: false,
      writtenOut: !!t.header.docIdWrittenOut
    });
    syncDocIdentity();
    noteAbsorbedDirty("recovery");
    showToast(untitledRestoredNotice(t), "warn", true);
    return "applied";
  }

  async function runDraftRestore(t: TakenDraft | null | undefined): Promise<DraftRestoreOutcome> {
    const fate = takenDraftFate(t, migrateRows);
    if (fate.kind === "settled") {
      if (fate.notice !== null) showToast(fate.notice, "warn", true);
      return fate.outcome;
    }
    const ctx = captureRestore();
    const { draft, mine, base, origin } = fate;

    if (fate.route === "file") return await restoreFileDraft(draft, mine, base, origin, ctx);
    if (fate.route === "import") return recoverAsCopy(draft, importCopy(origin), mine);
    return adoptUntitledDraft(draft, mine, base);
  }

  function draftTaker(): ReturnType<DraftsMount["taker"]> {
    if (!runningOnDesktop() || draftEntryRefused()) return null;
    const take = desktopDrafts().taker();
    if (!(take && draftResume().restorePending())) return null;
    return function () {
      if (detached) return Promise.resolve(null);
      const entry: { settled: boolean; value: unknown } = { settled: false, value: null };
      openTakes.push(entry);
      let started: ReturnType<typeof take>;
      try {
        started = take();
      } catch (e) {
        openTakes.splice(openTakes.indexOf(entry), 1);
        throw e;
      }
      // why: the caller gets the store's own promise; the entry stays open until the applyTaken that consumes it
      started.then(function (value) { entry.settled = true; entry.value = value; }, function () { entry.settled = true; });
      return started;
    };
  }

  async function applyTakenDraft(taken: unknown): Promise<string> {
    if (detached) return DRAFTS_DETACHED;
    outstanding.restore++;
    claimTake(taken);
    try {
      const t = taken as TakenDraft | null | undefined;
      const resume = draftResume();
      let outcome: DraftRestoreOutcome;
      try {
        outcome = draftEntryRefused() ? "kept" : await runDraftRestore(t);
      } catch (e) {
        reportError(e);
        outcome = "failed";
        showToast(RESTORE_FAILED_NOTICE, "warn", true);
      }
      resume.setRestorePending(false);
      if (runningOnDesktop()) {
        try { desktopDrafts().restoreDone(outcome); } catch (e2) {}
      }
      notifyDesktopDocumentState();
      noteDraftChange();
      keepWake();
      return outcome === "kept-after-edit" ? "kept" : outcome;
    } finally { outstanding.restore--; }
  }

  draftResume().setRestorePending(!!(runningOnDesktop() && desktopDrafts().hasDraftToRestore()));

  draftOnDisk = !!(runningOnDesktop() && desktopDrafts().hasDraftToRestore());

  return {
    flush: flushDraftNow,
    noteChange: noteDraftChange,
    taker: draftTaker,
    applyTaken: applyTakenDraft,
    openUnsavedCopy: openUnsavedCopy,
    detachRefusal: detachRefusal,
    detachSource: detachSource,
    resumeWriting: resumeWriting,
    testing: {
      flushNow: function () { return flushDraftNow(); },
      status: function () {
        return {
          seq: draftSeq,
          writes: draftStats.writes,
          failures: draftStats.failures,
          discards: draftStats.discards,
          obsolete: draftStats.obsolete,
          lastCode: draftStats.lastCode,
          paused: !!draftPausedReason,
          pausedReason: draftPausedReason,
          pending: schedule().pending(),
          onDisk: draftOnDisk,
          stopped: draftStopped,
          slow: schedule().slow(),
          restorePending: draftResume().restorePending()
        };
      },
      setTiming: function (t: Readonly<Record<string, number>> | null | undefined) {
        if (!t) return;
        for (const [k, value] of Object.entries(t)) {
          if (isTimingKey(k)) draftTiming[k] = value;
        }
      },
      restorePending: function () { return draftResume().restorePending(); },
      applyForTest: function (taken: unknown) {
        draftResume().setRestorePending(true);
        return applyTakenDraft(taken);
      },
      noteChange: function () { noteDraftChange(); },
      sameDocContent: sameDocContent
    },
    dispose: function () {
      if (!ports) return;
      schedule().cancel();
      schedule().cancelRetry();
      ports = null;
    }
  };
}
