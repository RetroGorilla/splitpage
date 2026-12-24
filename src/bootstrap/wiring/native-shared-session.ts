import { whileWriterShown, writerControls } from "./writer.ts";
import { followTypedCaret } from "./follow-typed-caret.ts";
import { holdReadingPlaces } from "./keep-reading-place.ts";
import type { Format4StandaloneWrites } from "../../adapters/collab/format4/live-session.ts";
import { openFormat4LiveSession } from "../../adapters/collab/format4/live-session.ts";
import { openNativeSession } from "../../adapters/collab/native/session.ts";
import type { NativeJoinedRowPaint } from "../../adapters/collab/native/reader.ts";
import type { CommandOutcome } from "../../application/session/document-session.ts";
import type { ReplicaOrigin, ReplicaPort } from "../../application/session/shared-session.ts";
import { WHOLE_PROJECTION } from "../../application/session/shared-session.ts";
import { changesBetween } from "../../application/session/projection-changes.ts";
import { enterSharedDocument } from "../../core/migrate.ts";
import type { DocumentShape, ValidatedDocument } from "../../core/document/validated.ts";
import { scriptCellOf, sanitizeHtml } from "../richtext.ts";
import { htmlWithoutSpots } from "../../features/common/dom.ts";
import { paintRowTimes } from "../../features/rows/render.ts";
import { scheduleUntaggedScan } from "../../features/tags/production-tags.ts";
import { keepNativeFieldPaint, mountNativeSharedInput } from "./native-shared-input.ts";
import { captureNativeSwitchSelection, visualTextSurface } from "./native-narration-surfaces.ts";
import { brollAnchoring } from "./ports/preferences.ts";
import { createNativeEditorRecords } from "./native-shared-records.ts";
import { currentBrollRecords } from "./broll.ts";
import { createNativeEditorFind } from "./native-shared-find.ts";
import { mountNativeRecordEvents } from "./native-shared-record-events.ts";
import { createNativeEditorStructure } from "./native-shared-structure.ts";
import { followNativeWords } from "./native-tag-follow.ts";
import { currentPlainTags } from "./plain-tags.ts";
import { nativeUndoRoute } from "./native-shared-undo.ts";
import { createNativePresenceCarets } from "./native-presence-carets.ts";
import { paintGuard } from "./editor-owners.ts";
import { notices } from "./ports/effects.ts";
import { trackUnconfirmedEdits } from "./unconfirmed-edits.ts";
import type { UnconfirmedEdits } from "./unconfirmed-edits.ts";
import { viewFlags } from "./preferences-owner.ts";
import { currentRowsRender } from "./render.ts";
import { editAllowed, pendingAttribution, requestRefresh } from "./session-owner.ts";
import type { SharedEditorBackend, SharedSwitchPorts } from "./shared-session.ts";
import { fileTitleCommand } from "../../application/commands/title.ts";
import { applyBrollRecords, hasBrollRecordWork, planBrollRecords } from "../../core/production/broll.ts";
import { randomIds } from "../../adapters/identity/ids.ts";
import { text as textPorts } from "./ports/text.ts";
import { collaborationState } from "./collaboration-owner.ts";
import type { Run } from "../../core/text/runs.ts";

const UNSUPPORTED = "native-command-unavailable";

export function nativePublication() {
  let document: unknown, revision = 0;
  let peerProjection = false, stamp = false, saveNow = false;
  let observe: ((origin: ReplicaOrigin) => void) | null = null;
  const replica: ReplicaPort = {
    revision: () => revision,
    isStamp: () => stamp,
    saveNow: () => saveNow,
    isPeerProjection: () => peerProjection,
    project: () => document,
    changes: () => WHOLE_PROJECTION,
    recovery: () => [],
    observe: listener => { observe = listener; return () => { observe = null; }; }
  };
  return {
    replica,
    publish: (snapshot: unknown, origin: "hydration" | "remote" | "local" | "stamp", fromPeer = origin === "remote", now = false) => {
      document = snapshot;
      peerProjection = fromPeer;
      revision++;
      stamp = origin === "stamp";
      saveNow = now;
      observe?.(origin === "stamp" ? "local" : origin);
    }
  };
}

type NativeEditorMode ="shared" | "standalone";

export function openNativeStandaloneEditor(ports: SharedSwitchPorts, source: ValidatedDocument, failedClose: () => boolean) {
  const actor = ports.editor(), at = new Date(ports.now()).toISOString();
  const options = { actor: () => ports.editor(), sanitize: sanitizeHtml, noticeJournal: true as const };
  let writes: Format4StandaloneWrites | undefined;
  const native = openFormat4LiveSession({
    kind: "document", document: source, conversion: { cells: scriptCellOf, creation: source.docId, at, by: actor }
  }, options, value => { writes = value; });
  try {
    return bindNativeEditor(ports, native, failedClose, "standalone", writes);
  } catch (error) { native.close(); throw error; }
}

// why: a restore deletes the beat's record, so words still in the input box cannot be written anywhere
function offerDiscardedWords({ beat, field, text, marks }: { beat: string; field: string; text: string; marks: Run["marks"] }): void {
  const collaboration = collaborationState();
  if (!text || collaboration.snapshot().restoredSequence === null) return;
  const runs = [{ text, marks }], id = beat + "#typing";
  const mine = { id, row: beat, narration: field === "visualText" ? [] : runs, visual: field === "visualText" ? runs : [],
    fields: {}, joined: null, placement: { scene: null, left: null, right: null, sceneOrder: [] } };
  collaboration.setOfflineClashes([{ id, mine, restore: true }]);
}

export function openNativeEditor(ports: SharedSwitchPorts, source: ValidatedDocument, failedClose: () => boolean, stored?: Uint8Array) {
  const actor = ports.editor(), at = new Date(ports.now()).toISOString();
  const options = { actor: () => ports.editor(), sanitize: sanitizeHtml, noticeJournal: true as const };
  const native = stored ? openNativeSession({ kind: "stored-script", state: stored }, options) : openFormat4LiveSession({
    kind: "document", document: source, conversion: { cells: scriptCellOf, creation: source.docId, at, by: actor }
  }, options);
  try {
    if (stored && !native.isStoredScript()) throw new Error("The stored state does not hold a well-formed native script");
    return bindNativeEditor(ports, native, failedClose);
  } catch (error) { native.close(); throw error; }
}

function isShownCellChange(previous: DocumentShape | null, snapshot: DocumentShape,
  buffered: Parameters<typeof keepNativeFieldPaint>[0]): boolean {
  if (!previous || buffered.field === "title" || !buffered.cell.isConnected) return false;
  const changes = changesBetween(previous, snapshot);
  if (changes.whole || changes.rowsInserted.length || changes.rowsRemoved.length || changes.rowsMoved || changes.docFields.length) return false;
  return changes.cells.every(({ rowId, field }) => rowId === buffered.beat
    && (field === buffered.field || field === "updatedAt" || field === "updatedBy"));
}

export function bindNativeEditor(ports: SharedSwitchPorts, native: ReturnType<typeof openNativeSession>, failedClose: () => boolean,
  mode: NativeEditorMode = "shared", writes?: Format4StandaloneWrites) {
  const currentEditor = () => ports.editor();
  const options = { actor: currentEditor, sanitize: sanitizeHtml };
  const publication = nativePublication();
  const editAttribution = () => ({ at: new Date(ports.now()).toISOString(), by: currentEditor() });
  let input: ReturnType<typeof mountNativeSharedInput> | null = null, terminal: Uint8Array | null = null;
  let commandSession: Parameters<SharedEditorBackend["bind"]>[0] | null = null;
  let stopRecords: (() => void) | null = null;
  let unconfirmed: UnconfirmedEdits | null = null;
  const records = createNativeEditorRecords(native, () => commandSession, currentEditor(), ports.now, ports.report,
    () => input?.finish(undefined, false, true) ?? null, writes ? (...args) => {
      const result = writes.restoreImage(...args);
      if (result.kind === "written") publish(undefined, true);
      return result;
    } : undefined, writes ? saveNow => { publish(undefined, saveNow); } : undefined, currentEditor, {
      pending: id => currentBrollRecords()?.pendingShot(id),
      key: line => input?.keyShotLine(line.rowId, line) ?? false,
      settle: () => { input?.keyWaitingBroll(); }
    }, () => { publish(); });
  let initial: ValidatedDocument | null = null;
  let lastPublished: DocumentShape | null = null;
  let published = native.revision();
  let paintedJoins: ReadonlyMap<string, NativeJoinedRowPaint> = new Map();
  let shotAlternatives: ReturnType<typeof native.shotAlternatives>;
  const readPaint = () => native.document(joins => { paintedJoins = joins; });
  const paintIsCurrent = () => published === native.revision();
  function publish(buffered?: Parameters<typeof keepNativeFieldPaint>[0], saveNow = false): void {
    if (published === native.revision()) return;
    if (writes && commandSession && mode === "standalone") {
      const attribution = pendingAttribution();
      if (attribution) writes.stampStandalone({ name: "attribute", plan: () => attribution }, commandSession.generation());
    }
    const revision = native.revision();
    const fromPeer = native.peerRevision() > published;
    const restorePlaces = fromPeer ? holdReadingPlaces() : null;
    const restoreTags = fromPeer ? input?.beforePeerTagPaint() : null;
    const snapshot = readPaint();
    const row = buffered ? snapshot.rows.find(candidate => candidate.id === buffered.beat) : undefined;
    const writerOpen = !!buffered && !fromPeer && viewFlags().writerOpen();
    const writerFlow = writerOpen ? writerControls()?.writerFlowControl() : null;
    const shownCell = !fromPeer && !paintGuard().shown() && !!buffered && !!row && isShownCellChange(lastPublished, snapshot, buffered);
    const splitShown = shownCell && !writerOpen && !!buffered.cell.closest("#rows") && buffered.field !== "title"
      && row[buffered.field] === htmlWithoutSpots(buffered.cell);
    const writerShown = shownCell && writerOpen && buffered.field === "audioText" && !!writerFlow?.canKeepShownBeat
      && buffered.cell instanceof HTMLElement && !!buffered.cell.closest("#writer-doc")
      && writerFlow.canKeepShownBeat(buffered.beat, buffered.cell, row);
    input?.clearMovePaint();
    published = revision;
    const emit = () => {
      try {
        if (mode === "standalone") publication.publish(snapshot, "local", false, saveNow);
        else publication.publish(snapshot, "remote", fromPeer);
        lastPublished = snapshot;
      } catch (error) {
        lastPublished = null;
        throw error;
      }
    };
    if (splitShown || writerShown) {
      if (splitShown && buffered) keepNativeFieldPaint(buffered, row);
      if (writerShown) whileWriterShown(() => { paintGuard().whileShown(emit); });
      else paintGuard().whileShown(emit);
      if (writerShown && buffered && row && buffered.cell instanceof HTMLElement) writerFlow?.markShownBeat?.(buffered.beat, buffered.cell, row);
      requestRefresh("production");
      if (writerShown) requestRefresh("writerStats");
      else {
        if (buffered?.field === "visualText") requestRefresh("broll");
        scheduleUntaggedScan();
      }
    } else {
      if (buffered) keepNativeFieldPaint(buffered, row);
      emit();
    }
    restoreTags?.(snapshot);
    input?.settleEmptiedHeadings();
    restorePlaces?.();
    const nextAlternatives = native.shotAlternatives();
    if (nextAlternatives !== shotAlternatives) {
      shotAlternatives = nextAlternatives;
      requestRefresh("broll");
    }
  }
  function publishHeld(): void {
    // why: painting the cell would end the character being composed in Edit tag and leave its letters in the tag
    if (!input?.buffered() && !currentPlainTags()?.composingOccurrence()) publish();
  }
  const stop = native.subscribe(event => {
    try {
      if (event.kind === "size") return;
      if (event.kind === "changed") {
        publishHeld();
      } else {
        terminal = event.state;
        if (event.reason === "requested") {
          if (input?.buffered()) input.stop();
          return;
        }
        const stopped = event.reason === "stopped" ? "The shared copy on this device stopped." : "The shared session stopped.";
        if (input?.buffered() || input?.emptied()) {
          let bytes: Uint8Array | null = null;
          try {
            const recovered = openNativeSession({ kind: "state", state: terminal }, options);
            try { bytes = input.recover(recovered); } finally { recovered.close(); }
          } catch (error) {
            ports.report(error);
          }
          if (!bytes) {
            input.stop();
            notices.show(`${stopped} Unsent writing is still in the editor.`, "warn");
            return;
          }
          terminal = bytes;
        }
        if (failedClose()) {
          notices.show(input
            ? `${stopped} Leaving again will retry keeping your writing.`
            : `${stopped} Your writing was kept in a standalone copy.`, "warn");
        }
      }
    } catch (error) { ports.report(error); }
  });
  const landing = (): ValidatedDocument => {
    if (!terminal) return enterSharedDocument(native.document());
    const recovered = openNativeSession({ kind: "state", state: terminal }, options);
    try { return enterSharedDocument(recovered.document()); } finally { recovered.close(); }
  };
  function standaloneCommand(command: Parameters<NonNullable<SharedEditorBackend["importRows"]>>[0],
    capability: Parameters<NonNullable<SharedEditorBackend["importRows"]>>[1],
    apply: (plan: Exclude<ReturnType<typeof command.plan>, null | { readonly refused: string }>) => { readonly kind: "written" } | { readonly kind: "unchanged" } | { readonly kind: "refused"; readonly reason: string }): CommandOutcome {
    if (!writes) return { kind: "rejected", reason: UNSUPPORTED };
    if (!commandSession) return { kind: "rejected", reason: "no-document" };
    const refusal = commandSession.admit();
    if (refusal) return refusal;
    const can = capability.edit();
    if (!can.allowed) return commandSession.refuse(can.reason);
    try {
      const pending = input?.finish(undefined, false, true);
      if (pending) return commandSession.refuse(pending);
      publish();
      const plan = command.plan(enterSharedDocument(native.document()), capability);
      if (!plan) return { kind: "noop" };
      if ("refused" in plan) return commandSession.refuse(plan.refused);
      const result = apply(plan);
      if (result.kind === "refused") return commandSession.refuse(result.reason);
      if (result.kind === "unchanged") return { kind: "noop" };
      publish(undefined, plan.changes.saveNow);
      return { kind: "applied", generation: commandSession.generation(), changes: plan.changes };
    } catch (error) { return { kind: "failed", error }; }
  }
  const backend: SharedEditorBackend = {
    ...(writes && mode === "standalone" ? {
      importRows: (command, capability) => standaloneCommand(command, capability, plan => writes.importRows(plan, scriptCellOf, (next, rows) => {
        const ids = new Set(rows.map(row => row.id));
        const shots = planBrollRecords(next, textPorts.productionReaders, randomIds, textPorts.htmlToPlainText, id => ids.has(id));
        if (hasBrollRecordWork(shots)) applyBrollRecords(next.brollShots, shots);
      })),
      tagCell: command => standaloneCommand(command, ports.standalone, plan => writes.tagCell(plan, scriptCellOf)),
      renameTag: (command, capability) => standaloneCommand(command, capability, plan => writes.renameTag(plan, scriptCellOf)),
      stampStandalone: task => {
        try {
          if (!commandSession) return { kind: "rejected", reason: "no-document" };
          publish();
          const result = writes.stampStandalone(task, commandSession.generation());
          if (published !== native.revision()) {
            lastPublished = readPaint();
            published = native.revision();
            publication.publish(lastPublished, "stamp");
          }
          return result;
        } catch (error) { return { kind: "failed", error }; }
      },
      setTitle: (command, capability) => standaloneCommand(command, capability, plan =>
        writes.setFileTitle({ name: command.name, plan: () => plan }) ? { kind: "written" } : { kind: "unchanged" }),
      setFileTitle: naming => {
        if (!commandSession || commandSession.admit()) return false;
        const command = fileTitleCommand(naming);
        const changed = writes.setFileTitle(command);
        if (changed) publish();
        return changed;
      },
      relinkVideoPaths: links => {
        if (!commandSession || commandSession.admit()) return "refused";
        const outcome = writes.relinkVideoPaths(links);
        if (outcome === "applied") publish();
        return outcome;
      },
      decideParagraphs: task => {
        if (commandSession && !commandSession.admit() && writes.decideParagraphs(task)) publish();
      },
      fillGallery: change => {
        if (!commandSession || commandSession.admit()) return false;
        const filled = writes.fillGallery(change);
        if (filled) publish();
        return filled;
      },
      clearUndo: writes.clearUndo
    } : {}),
    replica: publication.replica,
    unsupportedCommands: UNSUPPORTED,
    nativeRecords: records,
    nativeFind: createNativeEditorFind({ native, session: () => commandSession, input: () => input, editAttribution, publish, report: ports.report }),
    offlineReview: {
      readBeat: id => native.isClosingOrClosed() ? null : native.readBeat(id),
      putBack: beat => {
        if (!commandSession || !input) return false;
        try {
          const admission = commandSession.admit();
          if (admission?.kind === "failed") throw admission.error;
          if (admission || !editAllowed() || input.beforePress()) return false;
          return native.commands.putBack(beat).kind === "written";
        } catch (error) {
          ports.report(error);
          return false;
        }
      }
    },
    paintIsCurrent,
    publishHeld,
    hasWriterPreview: beat => input?.hasWriterPreview(beat) ?? false,
    finishShotLine: (cell, keepsRedo) => {
      const beat = visualTextSurface.cellAt(cell) === cell ? cell.getAttribute("data-id") : null;
      if (!beat || !input || !commandSession || input.finish() || commandSession.admit() || !editAllowed()) return;
      if (mode === "standalone" && brollAnchoring.declined(beat) || keepsRedo && native.undoMarks.redoEntries().length) return;
      if (input.keyShotLine(beat)) publish();
    },
    tagVisual: cell => input?.tagVisual(cell) ?? false,
    changeTag: (cell, change) => input?.changeTag(cell, change) ?? "refused",
    completeBeatTag: (cell, pick) => input?.completeBeatTag(cell, pick) ?? false,
    followWords: (row, field, from, to) => paintIsCurrent() ? followNativeWords(native, row, field, from, to) : null,
    bindWriterPaint: root => input?.bindWriterPaint(root),
    structure: createNativeEditorStructure({ native, session: () => commandSession, input: () => input,
      paintedMembers: id => paintedJoins.get(id)?.members ?? [id], publish: saveNow => { publish(undefined, saveNow); }, report: ports.report }),
    presenceCarets: createNativePresenceCarets(native, (beat, side) => input?.bufferedIn(beat, side) ?? false),
    undo: admission => ({
      ...(writes && { depth: writes.undoDepth, redoDepth: writes.redoDepth }),
      ...nativeUndoRoute({
        native, standalone: mode === "standalone", admission, input: () => input, publish: () => { publish(); }, warn: message => { notices.show(message, "warn"); }
      })
    }),
    bind: session => {
      commandSession = session;
      if (!stopRecords) {
        const stopFollow = followTypedCaret(window);
        const stopEvents = mountNativeRecordEvents(records);
        const stopTimes = session.subscribe(change => {
          if (currentRowsRender() && change.changes.cells.some(({ field }) => field === "lengthSeconds")) paintRowTimes();
        });
        stopRecords = () => { try { stopEvents(); } finally { stopTimes(); stopFollow(); } };
      }
      input ??= mountNativeSharedInput({
        native, session, editAttribution, preparePictures: records.preparePictures, now: ports.now, report: ports.report,
        publish, paintIsCurrent,
        discarded: draft => { if (mode === "shared") offerDiscardedWords(draft); },
        paintedJoinSeams: beat => paintedJoins.get(beat)?.seams ?? null
      });
    },
    unbind: () => {
      commandSession = null;
      const unmountRecords = stopRecords, unmountInput = input;
      stopRecords = null;
      input = null;
      try { unmountRecords?.(); } finally { unmountInput?.dispose(); }
    },
    settle: () => input?.settle() ?? null,
    // why: background captures flush buffered typing quietly without forcing an active heading rename to leave
    flushForCapture: () => input?.finish(undefined, true, true) ?? null,
    isComposing: () => input?.composing() ?? false,
    captureSelection: entering => native.isClosingOrClosed() ? null
      : captureNativeSwitchSelection(native, entering, () => !native.isClosingOrClosed() && published === native.revision()),
    abandon: () => { input?.abandonComposition(); },
    drop: () => { writerControls()?.writerFlowControl()?.discardVisual?.(); },
    unconfirmedEdits: () => unconfirmed?.any() ?? false,
    start: () => {
      if (mode === "shared") unconfirmed ??= trackUnconfirmedEdits(native);
      initial = enterSharedDocument(readPaint());
      shotAlternatives = native.shotAlternatives();
      published = native.revision();
      publication.publish(initial, "hydration");
      lastPublished = initial;
    },
    failedEntry: () => {
      if (!terminal) return null;
      const recovered = landing();
      return JSON.stringify(initial) === JSON.stringify(recovered) ? null : recovered;
    },
    stopIngress: native.holdIngress,
    isClosingOrClosed: native.isClosingOrClosed,
    landing,
    live: () => {},
    dispose: attempt => { attempt(() => { unconfirmed?.dispose(); }); attempt(stop); attempt(native.close); }
  };
  return { backend, native };
}
