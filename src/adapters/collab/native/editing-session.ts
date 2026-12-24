import { applyNativeWriterEdit } from "./writer-edit.ts";
import type { NativeWriterEdit } from "./writer-edit.ts";
import * as Y from "yjs";
import { ALLOC } from "../format4/undo-guard.ts";
import { continuesSharedTypingWord } from "../../../application/editing/undo/shared-undo.ts";
import { sameTagPlaceStem } from "../../../core/document/tags.ts";
import type { ValidatedDocument } from "../../../core/document/validated.ts";
import type { MigratePorts } from "../../../core/migrate.ts";
import type { Marks, Run } from "../../../core/text/runs.ts";
import { useNativeWriterClientId } from "./client-id.ts";
import { bulkTagNativeVisual, captureNativeBulkTags, captureNativeTagMentions, captureNativeTagOccurrence } from "./bulk-tags.ts";
import { captureNativeTagRanges, tagNativeRanges } from "./tag-ranges.ts";
import {
  createNativeComment, createNativeReply, removeNativeComment, reopenNativeComment, resolveNativeComment, restoreNativeConflict,
  setNativeCommentAssignee, setNativeCommentBody, currentActor
} from "./comment-commands.ts";
import type { NativeCommentTarget, NativeNewComment, NativeNewReply } from "./comment-commands.ts";
import { convertToNativeScript } from "./convert.ts";
import type { NativeConversionPorts } from "./convert.ts";
import { changeNativeTag, completeNativeTypedTag, formatNativeCue, formatNativeJoinedText, formatNativeText, labelNativeVisual } from "./format-commands.ts";
import { createNativeHeading, removeNativeHeading, renameNativeHeading, restoreNativeHeading } from "./heading-commands.ts";
import { createFirstNativeBeat, insertNativeBeatAdjacent, putBackNativeBeat, splitNativeVisual } from "./insert-commands.ts";
import { compareNativeOfflineNotice } from "./offline-notice.ts";
import { nativeHistoryOutline, openNativePendingEdits } from "./pending-edits.ts";
import type { NativePendingEditsData } from "./pending-edits.ts";
import { moveNativeBlocks, moveNativeHeading } from "./move-commands.ts";
import { changeNativePackaging } from "./packaging.ts";
import { clearNativeField, setNativeField } from "./record-commands.ts";
import { setNativeMeta } from "./meta-commands.ts";
import { changeNativeRegistry, closeNativeBroll, nativeMergedTagId, typeNativeTagField } from "./registry-commands.ts";
import type { NativeRegistryChange, NativeTagFieldTyping, NativeTypedTagField } from "./registry-commands.ts";
import { beforeNativeWrite, nativeBrollLines, openNativeScript, withNativeCommand } from "./script.ts";
import type { NativeScript, NativeEditingScript } from "./script.ts";
import { createNativeSizeTracker, resolveNativeSizeOptions } from "./size.ts";
import type { NativeSessionSize, NativeSizeOptions } from "./size.ts";
import { deleteAndSplitNativeRow, finalizeNativeHeading, joinNativeRow, removeNativeRows, splitNativeRow, unjoinNativeRow } from "./structure-commands.ts";
import { anchorNativeProjectedCaret, anchorNativeText, captureNativeCommentRanges, captureNativeCompositionCaret, captureNativeJoinedRange, captureNativeTextIdentity, deleteNativeText, editNativeTitle, replaceAllNativeText, replaceNativeText, resolveNativeTextPoint, resolveNativeUndoSelection, snapshotNativeUndoAnchor, typeNativeText } from "./text-commands.ts";
import type { NativeEditStamp, NativeLiveRange, NativeTextPlacement, NativeTextRange, NativeTextTarget, NativeUndoSelectionInput } from "./text-commands.ts";
import { openNativeUndo } from "./undo-commands.ts";
import type { NativeUndoOutcome, openEditingUndo } from "./undo-commands.ts";
import { withNativeGalleryOwnership } from "./gallery-ownership.ts";
import { hasInlineJoins } from "./joined-text.ts";
import { readableNativeFormat } from "./roots.ts";
import { nativeCellView, nativeStoredOffset } from "./inline.ts";
import type { PresenceLocation, PresencePoint } from "../../../application/collaboration/presence.ts";

export type NativeSessionSource =
  | { readonly kind: "empty" }
  | { readonly kind: "document"; readonly document: ValidatedDocument; readonly conversion: NativeConversionPorts }
  | { readonly kind: "state"; readonly state: Uint8Array }
  | { readonly kind: "stored-script"; readonly state: Uint8Array };

export interface NativeSessionOptions extends NativeSizeOptions {
  readonly actor: string | (() => string);
  readonly sanitize: MigratePorts["sanitize"];
  readonly noticeJournal?: true | NativePendingEditsData;
}

type CloseReason = "requested" | "failed" | "stopped";

export type NativeSessionChange =
  | { readonly kind: "changed" }
  | { readonly kind: "size"; readonly state: NativeSessionSize }
  | { readonly kind: "closed"; readonly reason: CloseReason; readonly state: Uint8Array };

type ChangeListener = (change: NativeSessionChange) => void;

type CaptureGroup =
  | { readonly kind: "typing"; readonly target: NativeTextTarget; readonly endsInSpace: boolean }
  | { readonly kind: "deletion"; readonly target: NativeTextTarget; readonly direction: -1 | 1; readonly at: number; readonly caret: Y.RelativePosition }
  | { readonly kind: "tag-field"; readonly typed: NativeTypedTagField; readonly at: number };

type PresenceSide = NonNullable<PresenceLocation["side"]>;

interface NarrationPlace { readonly row: string; readonly offset: number }
type PlaceUnits = readonly (Y.RelativePosition | null)[];

function presencePointOf(position: Y.RelativePosition | null): PresencePoint | null {
  const json: unknown = position && Y.relativePositionToJSON(position);
  if (!json || typeof json !== "object") return null;
  const { type, item, tname, assoc } = json as { type?: Y.ID; item?: Y.ID; tname?: string; assoc?: number };
  if (!type || tname !== undefined || (assoc !== 0 && assoc !== -1)) return null;
  return Object.freeze({
    type: Object.freeze({ client: type.client, clock: type.clock }),
    item: item ? Object.freeze({ client: item.client, clock: item.clock }) : null,
    assoc
  });
}

const GROUP_PAUSE_MS = 1000;
const COMPOUND_RANGE_REFUSAL = Object.freeze({ kind: "refused", reason: "range" } as const);

function openSessionScript(doc: Y.Doc, source: NativeSessionSource, sizeRefusal: NonNullable<NativeScript["sizeRefusal"]>) {
  const script = openNativeScript(doc);
  try {
    if (source.kind === "document") convertToNativeScript(script, source.document, source.conversion);
    useNativeWriterClientId(doc);
    return { script, undo: openNativeUndo({ ...script, sizeRefusal }) };
  } catch (error) {
    doc.destroy();
    throw error;
  }
}

const legacyEdits = {
  applyNativeWriterEdit,
  createFirstNativeBeat,
  insertNativeBeatAdjacent,
  splitNativeVisual,
  splitNativeRow,
  deleteAndSplitNativeRow,
  putBackNativeBeat,
  joinNativeRow,
  unjoinNativeRow,
  removeNativeRows,
  createNativeHeading,
  finalizeNativeHeading,
  renameNativeHeading,
  removeNativeHeading,
  restoreNativeHeading,
  moveNativeBlocks,
  moveNativeHeading,
  setNativeField,
  clearNativeField
};

export type SessionEdits<S> = {
  [K in keyof typeof legacyEdits]: typeof legacyEdits[K] extends (script: NativeScript, ...args: infer A) => infer R
    ? (script: S, ...args: A) => R : never
};

export function openLegacySession(doc: Y.Doc, source: NativeSessionSource, options: NativeSessionOptions) {
  return openEditingSession<NativeScript>(options, size => openSessionScript(doc, source, size), legacyEdits, withNativeGalleryOwnership);
}

export function openEditingSession<S extends NativeEditingScript>(
  options: NativeSessionOptions,
  open: (size: NonNullable<NativeScript["sizeRefusal"]>) => {
    script: S; undo: ReturnType<typeof openEditingUndo>;
  },
  edits: SessionEdits<S>,
  prepare: (script: S) => S
) {
  const sizeOptions = resolveNativeSizeOptions(options);
  const { sanitize } = options;
  const listeners = new Set<ChangeListener>();
  const localUpdates = new Set<(update: Uint8Array) => void>();
  const commandUpdates: Uint8Array[] = [];
  const journalListeners = new Set<() => void>();
  const commandSettledListeners = new Set<() => void>();
  let caretObservers: Set<(transaction: Y.Transaction) => void> | undefined;
  const body = { sanitize };
  let active = false, runningCommand = false, scheduled = false, publishing = false, changed = false, holds = 0;
  let closing: CloseReason | null = null, revision = 0, peerRevision = 0;
  let group: CaptureGroup | null = null;
  let restoreUndoReset: (() => void) | undefined;
  function notifySet(subscribers: ReadonlySet<() => void>): void {
    for (const listener of [...subscribers]) {
      try { listener(); } catch { continue; }
    }
  }
  const { script, undo } = open(sizeRefusal);
  const doc = script.doc, saved = options.noticeJournal;
  const { journal, size, publishUpdate } = (() => {
    try {
      const journal = saved ? openNativePendingEdits(script.reader, saved === true ? undefined : saved, () => notifySet(journalListeners)) : null;
      const size = createNativeSizeTracker(doc, sizeOptions, schedule);
      const publishUpdate = (update: Uint8Array, _origin: unknown, _doc: Y.Doc, transaction: Y.Transaction) =>
        script.guardSharedCallback(() => updated(update, transaction));
      doc.on("update", publishUpdate);
      return { journal, size, publishUpdate };
    } catch (error) {
      doc.destroy();
      throw error;
    }
  })();
  let reportedSize: NativeSessionSize = size.state;
  const writing = prepare({ ...script, sizeRefusal });
  const adding = prepare({ ...script, sizeRefusal: () => sizeRefusal(true) });
  const compoundWriting = prepare({ ...writing, closed: () => closing !== null || script.closed() });

  function schedule(): void {
    if (scheduled) return;
    // why: only after the stack unwinds can a busy flag distinguish interrupted cleanup from an active transaction
    queueMicrotask(publish);
    scheduled = true;
  }

  function updated(update: Uint8Array, transaction: Y.Transaction): void {
    // why: successive peer updates can remove and restore a caret before publication's microtask
    caretObservers?.forEach(observe => script.guardSharedCallback(() => observe(transaction)));
    if (!transaction.local) {
      useNativeWriterClientId(doc);
      peerRevision = revision + 1;
      journal?.peer();
    }
    revision++;
    changed = true;
    size.recordUpdate(update.byteLength, transaction.deleteSet.clients.size > 0);
    schedule();
    if (transaction.local && localUpdates.size) {
      if (runningCommand && "strandCells" in script && (transaction.origin === ALLOC || commandUpdates.length)) commandUpdates.push(update);
      else emitLocal(update);
    }
  }

  function emitLocal(update: Uint8Array) {
    for (const listener of [...localUpdates]) {
      try { listener(update.slice()); } catch { continue; }
    }
  }

  function settleCommand() {
    runningCommand = false;
    // why: Format 4 allocates blocks outside Undo. Local subscribers must receive their contents in the same packet.
    if (commandUpdates.length) {
      const updates = commandUpdates.splice(0);
      emitLocal(updates.length === 1 && updates[0] ? updates[0] : Y.mergeUpdates(updates));
    }
    notifySet(commandSettledListeners);
  }

  function emit(subscribers: ReadonlySet<ChangeListener>, change: NativeSessionChange): void {
    for (const listener of [...subscribers]) {
      // why: one failed subscriber must not interrupt delivery to the others
      try { listener(change); } catch { continue; }
    }
  }

  function publish(): void {
    scheduled = false;
    publishing = true;
    if (!closing && !holds && restoreUndoReset) finishRestoreUndoReset();
    if (changed) {
      changed = false;
      emit(listeners, { kind: "changed" });
    }
    if (!scheduled && size.state !== reportedSize) {
      reportedSize = size.state;
      emit(listeners, { kind: "size", state: reportedSize });
    }
    if (script.busy()) requestClose("failed");
    publishing = false;
    if (closing && !scheduled) finishClose(closing);
  }

  function finishClose(reason: CloseReason): void {
    const state = Y.encodeStateAsUpdate(doc);
    restoreUndoReset = undefined;
    doc.off("update", publishUpdate);
    caretObservers?.clear();
    caretObservers = undefined;
    undo.destroy();
    script.close();
    try { doc.destroy(); } catch {
      // why: an external destroy listener must not prevent the terminal state from reaching subscribers
    }
    emit(listeners, { kind: "closed", reason, state });
    listeners.clear();
    localUpdates.clear();
    journalListeners.clear();
    commandSettledListeners.clear();
  }

  function perform<T>(run: () => T): T {
    active = true;
    try { return run(); } finally {
      active = false;
      if (script.busy()) requestClose("failed");
    }
  }

  function requestClose(reason: CloseReason): void {
    closing = reason;
    size.stopRecovery();
    if (!publishing) schedule();
  }

  function refusal(): "busy" | "closed" | null {
    if (active || holds) return "busy";
    if (closing) return "closed";
    if (!script.busy()) return null;
    schedule();
    return "busy";
  }

  function sizeRefusal(adds = false): "full" | null {
    if (adds && size.state === "full") {
      if (size.checkRecovery()) schedule();
      if (size.state === "full") return "full";
    }
    return size.atCeiling ? "full" : null;
  }

  function endTypingGroup(): void {
    if (refusal()) return;
    group = null;
    undo.stopCapturing();
  }

  function bindCommand<Args extends unknown[], Result extends { readonly created?: string; readonly kind: string }>(
    command: (script: S, ...args: Args) => Result, commandScript: S, separate: boolean,
    journalMode: "none" | "edit" | "split", selectionRefusal?: () => Result
  ) {
    function run(args: Args, capture?: (write: (prepareWrite: () => boolean) => Result) => Result): Result {
      const reason = refusal();
      if (reason) {
        // why: reentry during argument copying must keep each command's own refusal shape
        return command({ ...script, busy: () => reason === "busy", closed: () => reason === "closed" }, ...args);
      }
      return perform(() => {
        if (separate) {
          group = null;
          undo.stopCapturing();
        }
        if (journalMode !== "none") journal?.sync();
        if (journalMode !== "none") runningCommand = true;
        let synced = false;
        try {
          const result = capture ? capture(prepareWrite => {
            if (!selectionRefusal) return command({ ...commandScript, prepareWrite }, ...args);
            return withNativeCommand(commandScript, prepareWrite) ? command(commandScript, ...args) : selectionRefusal();
          })
            : command(commandScript, ...args);
          if (journalMode !== "none") {
            synced = true;
            journal?.sync(result.created ? { created: result.created, split: journalMode === "split" } : {});
          }
          return result;
        } finally {
          if (journalMode !== "none") {
            if (!synced) {
              try { journal?.sync({}); } catch {
                // why: journal sync must not mask the command failure that triggered close
              }
            }
            settleCommand();
          }
        }
      });
    }
    return {
      run: (...args: Args) => run(args),
      withSelection(before: NativeUndoSelectionInput | null, ...args: Args) {
        let finish: ((after?: NativeUndoSelectionInput | null) => void) | undefined;
        const result = run(args, write => {
          const recorded = undo.captureSelection(before, write, selectionRefusal !== undefined);
          finish = recorded.recordAfter;
          return recorded.result;
        });
        return Object.freeze({
          result,
          recordAfter(after?: NativeUndoSelectionInput | null): void {
            const record = finish;
            if (record && !refusal()) perform(() => record(after));
          }
        });
      }
    };
  }

  function bind<Args extends unknown[], Result extends { readonly created?: string; readonly kind: string }>(
    command: (script: S, ...args: Args) => Result, commandScript: S, separate = true,
    journalMode: "edit" | "split" = "edit", selectionRefusal?: () => Result
  ) {
    const { run, withSelection } = bindCommand(command, commandScript, separate, journalMode, selectionRefusal);
    return Object.freeze(Object.assign(run, { withSelection }));
  }

  function bindCompound<Args extends unknown[], Result extends { readonly created?: string; readonly kind: string }>(
    command: (script: S, ...args: Args) => Result, journalMode: "edit" | "split" = "edit"
  ) {
    return bind<Args, Result | typeof COMPOUND_RANGE_REFUSAL>(command, compoundWriting, true, journalMode, () => COMPOUND_RANGE_REFUSAL);
  }

  function press(direction: "undo" | "redo"): NativeUndoOutcome {
    const reason = refusal();
    if (reason) return { kind: "refused", reason };
    return perform(() => {
      group = null;
      journal?.sync();
      runningCommand = true;
      let synced = false;
      try {
        const result = undo[direction]();
        synced = true;
        journal?.sync({ press: direction });
        return result;
      } finally {
        if (!synced) {
          try { journal?.sync({ press: direction }); } catch {
            // why: journal sync must not mask the command failure that triggered close
          }
        }
        settleCommand();
      }
    });
  }

  function clearUndoHistory(): boolean {
    if (refusal()) return false;
    return perform(() => {
      group = null;
      undo.clear();
      return true;
    });
  }

  function finishRestoreUndoReset(): void {
    if (!restoreUndoReset || closing || holds) return;
    if (!clearUndoHistory()) {
      schedule();
      return;
    }
    const complete = restoreUndoReset;
    restoreUndoReset = undefined;
    complete();
  }

  function beforeTyping(target: NativeTextTarget, text: string): void {
    const previous = group?.kind === "typing" && group.target.beat === target.beat && group.target.cell === target.cell ? group : null;
    if (!previous || !continuesSharedTypingWord(previous.endsInSpace, text)) undo.stopCapturing();
    group = { kind: "typing", target, endsInSpace: text ? /\s$/.test(text) : previous?.endsInSpace ?? false };
  }

  function beforeDeletion(target: NativeTextTarget, live: NativeLiveRange, direction: -1 | 1, at: number): void {
    const previous = group?.kind === "deletion" && group.target.beat === target.beat && group.target.cell === target.cell
      && group.direction === direction && at - group.at < GROUP_PAUSE_MS ? group : null;
    const caret = previous && Y.createAbsolutePositionFromRelativePosition(previous.caret, doc);
    const edge = direction === -1 ? live.pieces.at(-1) ?? live : live;
    if (!caret || caret.type !== edge.text || caret.index !== (direction === -1 ? edge.until : edge.from)) undo.stopCapturing();
    group = { kind: "deletion", target, direction, at, caret: Y.createRelativePositionFromTypeIndex(live.text, live.from, -1) };
  }

  function beforeTagField(typed: NativeTypedTagField, at: number): void {
    const last = group?.kind === "tag-field" && at - group.at < GROUP_PAUSE_MS ? group.typed : null;
    const grows = ({ before, after }: NativeTypedTagField) => after.length > before.length;
    const words = (text: string) => text.split(/\S+/).length;
    // why: the first note on one beat's effect gives that effect an item of its own, under the same words
    const same = last?.cat === typed.cat && last.field === typed.field && sameTagPlaceStem(last.name, typed.name);
    if (!same || grows(last) !== grows(typed) || words(typed.after) > words(typed.before)) undo.stopCapturing();
    group = { kind: "tag-field", typed, at };
  }

  function narrationPlace(point: NativeTextRange["from"], liveUnit = false): NarrationPlace | null {
    try {
      const assoc = point.assoc === -1 ? -1 : 0, position = resolveNativeTextPoint(script, point, assoc, liveUnit);
      const owner = position && script.reader.narrationOwner(position.type, position.index, assoc);
      const row = owner && (!liveUnit || owner.inside) && script.reader.rowMembers(owner.beat)[0]?.id;
      const offset = position && row ? script.reader.narrationOffset(row, position) : null;
      return row && offset !== null ? { row, offset } : null;
    } catch { return null; }
  }

  function presenceVisual(row: string) {
    if (!script.reader.beatBoundary(row)) return null;
    const parts = script.reader.visualCells(row).map(cell => ({ ...cell, view: nativeCellView(cell.items) }));
    const length = parts.reduce((total, part) => total + part.view.length, 0);
    function point(offset: number, assoc: 0 | -1) {
      for (const [index, { text, start, items, view }] of parts.entries()) {
        const next = index + 1 < parts.length && items.at(-1)?.attributes?.visualJoin;
        if (offset < view.length || offset === view.length && !next) {
          const atEnd = "strandCells" in script && index === parts.length - 1 && offset === view.length;
          return Y.createRelativePositionFromTypeIndex(text, start + nativeStoredOffset(view, offset), atEnd ? -1 : assoc);
        }
        offset -= view.length;
      }
      return null;
    }
    function offset(at: Pick<Y.AbsolutePosition, "type" | "index">) {
      let shown = 0;
      for (const { text, start, end, view } of parts) {
        if (at.type === text && at.index >= start && at.index <= end) {
          return shown + view.ends.filter(unit => unit <= at.index - start).length;
        }
        shown += view.length;
      }
      return null;
    }
    return { point, offset, length };
  }

  const commands = Object.freeze({
    createFirstBeat: bindCompound(edits.createFirstNativeBeat),
    insertAdjacentBeat: bindCompound(edits.insertNativeBeatAdjacent),
    splitVisual: bindCompound(edits.splitNativeVisual),
    anchorText: bindCommand((script: S, target: NativeTextTarget, from: number, to?: number, purpose?: "buffered-typing") =>
      anchorNativeText(script, target, from, to, purpose), script, false, "none").run,
    typeText: bind((script: S, range: NativeTextRange, text: string, marks: Marks, stamp?: NativeEditStamp, placement?: NativeTextPlacement) =>
      typeNativeText(script, range, text, marks, stamp, target => beforeTyping(target, text), undo.typingRecorder, placement), writing, false),
    replaceText: bind((script: S, range: NativeTextRange, runs: readonly Run[], stamp?: NativeEditStamp, placement?: NativeTextPlacement, find?: boolean) =>
      replaceNativeText(script, range, runs, stamp, undefined, undefined, undefined, placement, false, find), writing),
    writerEdit: bindCompound((script, edit: NativeWriterEdit, stamp: NativeEditStamp) => edits.applyNativeWriterEdit(script, edit, stamp, body)),
    replaceAll: bindCompound(replaceAllNativeText),
    deleteText: bind(deleteNativeText, writing),
    deleteTextInRun: bind((script: S, range: NativeTextRange, direction: -1 | 1, at: number,
      stamp?: NativeEditStamp, placement?: NativeTextPlacement) => replaceNativeText(script, range, [], stamp,
      (target, live) => beforeDeletion(target, live, direction, at), false, undefined, placement), writing, false),
    typeTitle: bind((script: S, range: NativeTextRange, text: string, placement?: NativeTextPlacement) =>
      editNativeTitle(script, range, text, target => beforeTyping(target, text), text !== "", undo.typingRecorder, placement), writing, false),
    replaceTitle: bind((script: S, range: NativeTextRange, text: string, placement?: NativeTextPlacement) =>
      editNativeTitle(script, range, text, undefined, undefined, undefined, placement), writing),
    deleteTitle: bind((script: S, range: NativeTextRange, placement?: NativeTextPlacement) =>
      editNativeTitle(script, range, "", undefined, false, undefined, placement), writing),
    deleteTitleInRun: bind((script: S, range: NativeTextRange, direction: -1 | 1, at: number, placement?: NativeTextPlacement) =>
      editNativeTitle(script, range, "", (target, live) => beforeDeletion(target, live, direction, at), false, undefined, placement), writing, false),
    formatText: bind(formatNativeText, adding),
    formatJoinedText: bind(formatNativeJoinedText, adding),
    formatCue: bind(formatNativeCue, adding),
    labelVisual: bind(labelNativeVisual, adding),
    completeTypedTag: bind(completeNativeTypedTag, adding),
    changeTag: bind(changeNativeTag, adding),
    bulkTagVisual: bind(bulkTagNativeVisual, adding),
    tagRanges: bind(tagNativeRanges, adding),
    splitRow: bind(edits.splitNativeRow, adding, true, "split"),
    deleteAndSplit: bindCompound(edits.deleteAndSplitNativeRow, "split"),
    putBack: bind(edits.putBackNativeBeat, adding),
    joinRow: bind(edits.joinNativeRow, adding),
    unjoinRow: bind(edits.unjoinNativeRow, writing),
    removeRows: bind(edits.removeNativeRows, writing),
    createHeading: bind(edits.createNativeHeading, adding),
    finalizeHeading: bind(edits.finalizeNativeHeading, adding),
    renameHeading: bind(edits.renameNativeHeading, writing),
    removeHeading: bind(edits.removeNativeHeading, writing),
    restoreHeading: bind(edits.restoreNativeHeading, adding),
    moveBlocks: bind(edits.moveNativeBlocks, adding),
    moveHeading: bind(edits.moveNativeHeading, adding),
    setField: bind(edits.setNativeField, writing),
    setMeta: bind(setNativeMeta, writing),
    clearField: bind(edits.clearNativeField, writing),
    changeRegistry: bind((script: S, change: NativeRegistryChange) => changeNativeRegistry(script, change), writing),
    typeTagField: bind((script: S, change: NativeTagFieldTyping, at: number) =>
      typeNativeTagField(script, change, typed => beforeTagField(typed, at)), writing, false),
    changePackaging: bind((script: S, change: Parameters<typeof changeNativePackaging>[1]) => changeNativePackaging(script, change), writing),
    closeBroll: bind(closeNativeBroll, adding),
    createComment: bind((script, comment: NativeNewComment) => createNativeComment(script, comment, body), adding),
    createReply: bind((script, comment: string, reply: NativeNewReply) => createNativeReply(script, comment, reply, body), adding),
    setCommentBody: bind((script, target: NativeCommentTarget, html: string, own?: string) => setNativeCommentBody(script, target, own ?? currentActor(options.actor), html, body), adding),
    resolveComment: bind(resolveNativeComment, adding),
    reopenComment: bind(reopenNativeComment, adding),
    setCommentAssignee: bind(setNativeCommentAssignee, adding),
    restoreConflict: bind(restoreNativeConflict, writing),
    removeComment: bind(removeNativeComment, writing),
    undo: () => press("undo"),
    redo: () => press("redo")
  });

  return Object.freeze({
    commands,
    endTypingGroup,
    stopCapturing: endTypingGroup,
    latestUndoEntry: (): number | null => undo.latest(),
    undoMarks: Object.freeze({ nextRedo: undo.nextRedo, redoEntries: () => undo.redoStack, mark: undo.mark, lifetime: undo.lifetime, hold: undo.hold }),
    clearUndoHistory,
    clearUndoAfterRestore(complete: () => void): void {
      if (closing) return;
      restoreUndoReset = complete;
      finishRestoreUndoReset();
    },
    endDeletionGroup: () => { if (group?.kind === "deletion") endTypingGroup(); },
    // why: peers apply updates directly between commands. Applying one from a transaction listener is unsupported
    // because Yjs can fold it into local undo
    ydoc: doc,
    isClosingOrClosed: () => closing !== null,
    checkPeerDelivery(): boolean {
      if (!script.busy()) return true;
      schedule();
      return false;
    },
    get size(): NativeSessionSize { return reportedSize; },
    sizeLimits: sizeOptions.limits,
    document: (joinedNarration?: Parameters<typeof script.reader.document>[0]) => script.reader.document(joinedNarration),
    tagGroup: (id: string) => script.reader.tagGroup(id),
    mergedTagId: (id: string) => nativeMergedTagId(script, id),
    ...nativeBrollLines(script),
    shotAlternatives: () => script.reader.shotAlternatives(),
    pictureReferences: () => script.reader.pictureReferences(),
    revision: () => revision,
    peerRevision: () => peerRevision,
    captureTextIdentity: (range: NativeTextRange) => {
      if (refusal()) return null;
      const intact = captureNativeTextIdentity(script, range);
      const capturedAt = revision;
      return intact && (() => !refusal() && (capturedAt === revision || intact()));
    },
    captureBulkTags: (rows: Parameters<typeof captureNativeBulkTags>[1], needle: string, matchCase: boolean) =>
      refusal() ? null : captureNativeBulkTags(script, rows, needle, matchCase),
    captureTagMentions: (rows: Parameters<typeof captureNativeTagMentions>[1], phrase: string) =>
      refusal() ? null : captureNativeTagMentions(script, rows, phrase),
    captureTagOccurrence: (target: Parameters<typeof captureNativeTagOccurrence>[1]) =>
      refusal() ? null : captureNativeTagOccurrence(script, target),
    captureTagRanges: (targets: Parameters<typeof captureNativeTagRanges>[1], check: Parameters<typeof captureNativeTagRanges>[2]) =>
      refusal() ? null : captureNativeTagRanges(script, targets, check),
    captureCommentRanges: (row: string, visual: boolean, from: number, to: number) =>
      refusal() ? null : captureNativeCommentRanges(script, row, visual, from, to),
    usesInlineJoins: () => ("strandCells" in script || hasInlineJoins(doc)),
    captureJoinedRange: (row: string, visual: boolean, from: number, to: number, purpose?: "assign-visual") => {
      if (refusal() || purpose && !("strandCells" in script || hasInlineJoins(doc))) return null;
      const range = captureNativeJoinedRange(script, row, visual, from, to);
      if (!range || !purpose) return range;
      const prior = script.reader.row(row);
      return { ...range, locate() {
        const current = script.reader.row(row);
        return current && prior && current.visualText === prior.visualText && current.audioText === prior.audioText
          ? range.locate() : null;
      } };
    },
    anchorProjectedCaret: (row: string, visual: boolean, offset: number) => refusal() ? null : anchorNativeProjectedCaret(script, row, visual, offset)?.range ?? null,
    captureCompositionCaret: (range: NativeTextRange) => refusal() ? null : captureNativeCompositionCaret(script, range, observe => {
      const observers = caretObservers ??= new Set();
      observers.add(observe);
      return () => {
        observers.delete(observe);
        if (observers === caretObservers && !observers.size) caretObservers = undefined;
      };
    }),
    resolveTextSelection: (range: NativeTextRange) => { const anchor = snapshotNativeUndoAnchor(script, range); return anchor && resolveNativeUndoSelection(script, anchor); },
    narrationCaret: (row: string, offset: number, right?: boolean) => script.reader.narrationCaret(row, offset, right),
    visualCaret: (row: string, offset: number, right?: boolean) => script.reader.visualCaret(row, offset, right),
    projectedCaret: (row: string, offset: number, visual: boolean, right?: boolean) => script.reader.projectedCaret(row, offset, visual, right),
    visualSeams: (row: string) => script.reader.projectedSeams(row, true),
    visualPoint: (beat: string, offset: number) => script.reader.visualPoint(beat, offset),
    readBeat: (beat: string) => script.reader.noticeBeat(beat),
    historyOutline: () => nativeHistoryOutline(script.reader),
    readRow: (row: string) => script.reader.row(row),
    narrationHtml: (row: string) => script.reader.row(row)?.audioText,
    hasBeatMarker: (beat: string) => script.reader.hasBeatMarker(beat),
    narrationOffset: (row: string, range: Pick<NativeTextRange, "from">, assoc?: 0 | -1) => {
      if (refusal()) return null;
      return perform(() => {
        try {
          const position = resolveNativeTextPoint(script, range.from, "strandCells" in script && range.from.assoc === -1 ? -1 : assoc ?? 0);
          return position ? script.reader.narrationOffset(row, position) : null;
        } catch { return null; }
      });
    },
    narrationPlace: (point: NativeTextRange["from"], liveUnit = false): NarrationPlace | null =>
      refusal() ? null : perform(() => narrationPlace(point, liveUnit)),
    trackNarrationPeerSelection: (read: () => { readonly anchor: NarrationPlace; readonly head: NarrationPlace; readonly backward: boolean } | null) => {
      let paintedPeerRevision = peerRevision;
      let retained: { readonly anchor: PlaceUnits; readonly head: PlaceUnits } | null = null;
      const capture = (transaction: Y.Transaction): void => {
        if (transaction.local || peerRevision !== paintedPeerRevision) return;
        script.guardSharedCallback(() => {
          retained = null;
          const selection = read();
          if (!selection) return;
          const { anchor, head, backward } = selection;
          const units = ({ row, offset }: NarrationPlace, ...sides: (0 | -1)[]) => {
            const at = script.reader.narrationPaint(row, false);
            return sides.map(side => at(offset, side));
          };
          if (anchor.row === head.row && anchor.offset === head.offset) {
            const caret = anchor.offset ? units(anchor, -1, 0) : units(anchor, 0, -1);
            retained = { anchor: caret, head: caret };
          } else retained = { anchor: units(anchor, backward ? -1 : 0), head: units(head, backward ? 0 : -1) };
        });
      };
      doc.on("beforeTransaction", capture);
      return {
        take() {
          const held = retained;
          retained = null;
          paintedPeerRevision = peerRevision;
          // why: text a peer deleted or rewrote holds no place, and comparing the words finds a better one
          const place = (units: PlaceUnits) => units.reduce<NarrationPlace | null>((found, unit) =>
            found ?? (unit && narrationPlace(unit, true)), null);
          const anchor = held && place(held.anchor), head = held && place(held.head);
          return anchor && head ? { anchor, head } : null;
        },
        dispose: () => { doc.off("beforeTransaction", capture); }
      };
    },
    trackNarrationPaint: (row: string) => {
      let retained: ReturnType<typeof script.reader.narrationPaint> | null = null;
      const dispose = beforeNativeWrite(script, () => { retained ??= script.reader.narrationPaint(row, true); });
      return {
        point: (offset: number, assoc: 0 | -1) => (retained ?? script.reader.narrationPaint(row, false))(offset, assoc),
        dispose
      };
    },
    trackVisualPeerSelection: (row: string, read: () => { readonly anchor: number; readonly head: number } | null) => {
      let paintedPeerRevision = peerRevision;
      let retained: readonly [Y.RelativePosition, Y.RelativePosition] | null = null;
      const capture = (transaction: Y.Transaction): void => {
        if (transaction.local || peerRevision !== paintedPeerRevision) return;
        script.guardSharedCallback(() => {
          retained = null;
          const selection = read(), visual = selection && presenceVisual(row);
          if (!selection || !visual || Math.max(selection.anchor, selection.head) > visual.length) return;
          const at = visual.point;
          const anchor = at(selection.anchor, selection.anchor < selection.head ? 0 : -1);
          const head = selection.anchor === selection.head ? anchor : at(selection.head, selection.head < selection.anchor ? 0 : -1);
          if (anchor && head) retained = [anchor, head];
        });
      };
      doc.on("beforeTransaction", capture);
      return {
        take() {
          const positions = retained;
          retained = null;
          paintedPeerRevision = peerRevision;
          const visual = positions && presenceVisual(row);
          if (!positions || !visual) return null;
          const offset = (point: Y.RelativePosition) => {
            const at = Y.createAbsolutePositionFromRelativePosition(point, doc);
            return at ? visual.offset(at) : null;
          };
          const anchor = offset(positions[0]), head = offset(positions[1]);
          return anchor === null || head === null ? null : { anchor, head };
        },
        dispose: () => { doc.off("beforeTransaction", capture); }
      };
    },
    titleOffset: (range: Pick<NativeTextRange, "from">, assoc: 0 | -1 = 0) => {
      if (refusal()) return null;
      return perform(() => {
        try {
          const title = script.roots.meta.get("title");
          if (!(title instanceof Y.Text)) return null;
          const position = resolveNativeTextPoint(script, range.from, assoc);
          return position && position.type === title && position.index >= 0 && position.index <= title.length ? position.index : null;
        } catch { return null; }
      });
    },
    presencePoint: (row: string, side: PresenceSide, offset: number, assoc: 0 | -1): PresencePoint | null => {
      if (refusal() || !Number.isSafeInteger(offset) || offset < 0) return null;
      return perform(() => {
        try {
          if (side === "audioText") return presencePointOf(script.reader.narrationPaint(row, false)(offset, assoc));
          const visual = presenceVisual(row);
          return presencePointOf(visual?.point(offset, assoc) ?? null);
        } catch { return null; }
      });
    },
    presenceOffset: (row: string, side: PresenceSide, point: PresencePoint): number | null => {
      if (refusal()) return null;
      return perform(() => {
        try {
          const position = resolveNativeTextPoint(script, point, point.assoc);
          if (!position) return null;
          if (side === "audioText") return script.reader.narrationOffset(row, position);
          const visual = presenceVisual(row);
          return visual?.offset(position) ?? null;
        } catch { return null; }
      });
    },
    trackTitlePaint: () => {
      let retained: ((offset: number, assoc: 0 | -1) => Y.RelativePosition | null) | null = null;
      const capture = (retain: boolean) => {
        const title = script.roots.meta.get("title");
        if (!(title instanceof Y.Text)) return () => null;
        const length = title.length;
        if (!retain) return (offset: number, assoc: 0 | -1) =>
          offset >= 0 && offset <= length ? Y.createRelativePositionFromTypeIndex(title, offset, assoc) : null;
        const starts = new Map<number, Y.RelativePosition>(), ends = new Map<number, Y.RelativePosition>();
        for (let unit = 0; unit <= length; unit++) {
          starts.set(unit, Y.createRelativePositionFromTypeIndex(title, unit, 0));
          ends.set(unit, Y.createRelativePositionFromTypeIndex(title, unit, -1));
        }
        return (offset: number, assoc: 0 | -1) => (assoc === 0 ? starts : ends).get(offset) ?? null;
      };
      const dispose = beforeNativeWrite(script, () => { retained ??= capture(true); });
      return {
        point: (offset: number, assoc: 0 | -1) => (retained ?? capture(false))(offset, assoc),
        dispose
      };
    },
    isStoredScript: () => "strandCells" in script ? script.isStoredScript() : readableNativeFormat(script.roots.meta.get("format"))
      && script.roots.meta.get("title") instanceof Y.Text && script.roots.births.size > 0
      && !!script.reader.document().docId && !script.reader.problems().some(({ kind }) =>
        ["bad-value", "bad-key", "no-text", "no-segment", "no-order", "unknown-embed"].includes(kind)),
    holdIngress: () => {
      holds++;
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        if (--holds === 0 && restoreUndoReset) finishRestoreUndoReset();
      };
    },
    acceptsPeerUpdate: () => refusal() === null,
    inCommand: () => runningCommand,
    encodeState: () => Y.encodeStateAsUpdate(doc),
    pendingEdits: journal && Object.freeze({
      data: journal.data, confirmationPoint: journal.confirmationPoint, clearThrough: journal.clearThrough,
      revision: journal.revision, through: journal.through, hasPending: journal.hasPending,
      hasPendingThrough: journal.hasPendingThrough,
      subscribe(listener: () => void): () => void {
        if (closing) return () => undefined;
        journalListeners.add(listener);
        return () => { journalListeners.delete(listener); };
      }
    }),
    offlineNotice: (connection: "returning" | "online") =>
      connection === "returning" && journal ? compareNativeOfflineNotice(journal.pending(), script.reader) : [],
    subscribe(listener: ChangeListener): () => void {
      if (closing) return () => undefined;
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    subscribeLocalUpdates(listener: (update: Uint8Array) => void): () => void {
      if (closing) return () => undefined;
      localUpdates.add(listener);
      return () => { localUpdates.delete(listener); };
    },
    subscribeCommandSettled(listener: () => void): () => void {
      if (closing) return () => undefined;
      commandSettledListeners.add(listener);
      return () => { commandSettledListeners.delete(listener); };
    },
    close(): void {
      if (closing) return;
      requestClose("requested");
    },
    closeStopped(): void {
      if (closing) return;
      requestClose("stopped");
    }
  });
}
