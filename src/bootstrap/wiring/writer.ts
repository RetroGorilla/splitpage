import type { TextInsertion } from "../../application/session/ports.ts";
import { preferenceKey } from "../../application/preferences/preferences.ts";
import { dismissesTagGhost, plainTagKeydown, typedTagListKeydown } from "../../features/common/tag-completion-keys.ts";
import { startWriter } from "../../features/writer/writer.ts";
import { writerActions as definitions } from "../../features/writer/actions.ts";
import type { WriterFeaturePorts } from "../../features/writer/ports.ts";
import { owned } from "../../features/routing/owned.ts";
import { documentLifetime, documentReader, refresh } from "./ports/document.ts";
import { edits, wholeFieldText, writerEditing, writerUndo } from "./ports/editing.ts";
import { capabilities } from "./ports/capabilities.ts";
import { text } from "./ports/text.ts";
import { writerPanels } from "./ports/panels.ts";
import { writerPreferences, writerView } from "./ports/preferences.ts";
import { onPreferenceChange } from "./preferences-owner.ts";
import { notices } from "./ports/effects.ts";
import { actions } from "./ports/actions.ts";
import { screen } from "./ports/screen.ts";
import { shotHiding } from "./shot-hiding.ts";
import { releaseScriptPlace } from "./side-panels.ts";
import { currentRowsRender } from "./render.ts";
import { hideTagGhost, maybeAutoTagShortcut, scheduleIdleRefresh, tagGhost, tagGhostKeys, updateTagGhost } from "../../features/tags/production-tags.ts";
import { cellRuns, cellTextCommand } from "../../application/commands/cell-text.ts";
import { deleteBeatCommand, swapBeatsCommand } from "../../application/commands/rows.ts";
import { createFlowWriter } from "../../features/writer/flow-writer.ts";
import { createFlowTagEdit } from "../../features/writer/flow-tag-edit.ts";
import { caretAfterStep, replayPlacement } from "../../features/undo/caret.ts";
import { exposeTestHook } from "../../features/common/test-hooks.ts";
import { randomIds } from "../../adapters/identity/ids.ts";
import { gallerySize } from "../../core/document/gallery.ts";
import type { FlowDoc, FlowPorts, FlowRow } from "../../core/flow/flow.ts";
import { pastedTagRemovalNotice, pastedTagWords } from "../../core/production/tag-rename.ts";
import type { PastedTagRemoval } from "../../core/production/tag-rename.ts";
import { OBJ, projection } from "../../core/text/runs.ts";
import type { Run } from "../../core/text/runs.ts";
import { paintGuard, sceneView, undoGuard } from "./editor-owners.ts";
import { screenIsStale } from "../../features/rows/render.ts";
import { breakUndoGroup, sharedUndoRoute, undoOwner } from "./undo.ts";
import type { UndoDirection } from "../../application/editing/undo/undo.ts";
import { initializeFlowParagraphs } from "../../application/commands/flow.ts";
import { liveSession, projectedSession, standaloneSession } from "./session-owner.ts";
import { activeBackend, bindNativeWriterPaint, hasNativeWriterPreview, nativeEditorActive, nativeEditorRecords } from "./shared-session.ts";
import { stopNativeCaretWait } from "./native-switch-caret.ts";
import type { WholeFieldTextCommit } from "../../application/editing/ports.ts";
import type { CommandOutcome } from "../../application/session/document-session.ts";
import { toHtml } from "../../core/text/html.ts";
import { maybeCueShortcut, maybeDirectionShortcut, maybeLinkShortcut, typeAtAnnotationEdge } from "../../features/rows/render.ts";
import { anchorBrollInLeftCell, maybeCaptureBroll } from "./broll.ts";
import { pictures } from "./ports/pictures.ts";
import { beatLinks } from "./ports/beat-links.ts";
import { currentPlainTags } from "./plain-tags.ts";
import { currentWhoList } from "./who-list.ts";
import { mountFlowClipboardRoutes } from "../../features/clipboard/routes.ts";
import { copyFromCell, visualPasteComments } from "../../features/clipboard/cell-clipboard.ts";
import { copyFlowClipboard, pasteFlowClipboard } from "../../features/clipboard/flow-clip.ts";
import { randomHexBytes } from "../../adapters/identity/ids.ts";
import { migrateRows } from "../document-ports.ts";

const MEDIA_CELL = Object.freeze({ media: true });
const flowCells = new Map<string, Run[]>();
const UNCHANGED: CommandOutcome = Object.freeze({ kind: "noop" });

// why: the native session refuses every command before planning, so an unchanged beat sync must not reach it
const writerFieldText: WholeFieldTextCommit = Object.freeze({
  commit: (rowId: string, field: string, runs: readonly Run[], insertion?: TextInsertion): CommandOutcome => {
    // why: leaving a beat during selection changes can sync its preview while native input still owns the write
    if (field === "audioText" && hasNativeWriterPreview(rowId)) return UNCHANGED;
    const row = nativeEditorActive() ? documentReader.current()?.rows.find(candidate => candidate.id === rowId) : undefined;
    return row?.[field] === toHtml(runs) ? UNCHANGED : wholeFieldText.commit(rowId, field, runs, insertion);
  }
});

// why: screen positions count pictures and video cards, so this reader keeps them; a paint asks once per beat
function flowCell(html: string | null | undefined): Run[] {
  const source = html ?? "";
  const hit = flowCells.get(source);
  if (hit) return hit;
  const made = text.fromHtml(source, MEDIA_CELL);
  if (flowCells.size > 20000) flowCells.clear();
  flowCells.set(source, made);
  return made;
}

function plainVisual(row: FlowRow): string {
  const label = flowCell(row.visualText).map(run => run.atom && run.atom !== "broll" ? OBJ : run.text).join("");
  const words = label.replace(/\s+/g, " ").trim();
  if (words) return words.length > 70 ? words.slice(0, 69) + "…" : words;
  return gallerySize(row) ? "Picture" : "";
}

export const writerFlowPorts: FlowPorts = {
  cells: flowCell,
  newId: () => randomIds.id("r"),
  hasVisual: row => !!projection(flowCell(row.visualText)) || !!gallerySize(row)
};

const tagEdit = createFlowTagEdit({
  openBeat: () => currentPlainTags()?.heldBeat() ?? null,
  whilePainting: paint => currentPlainTags()?.whilePainting(paint) ?? false,
  finish: (beat, cancel) => { currentPlainTags()?.finishEditing(beat, cancel); },
  format: (beat, command) => { currentRowsRender()?.toggleCellFormat(beat, command); }
});

const writer = owned<ReturnType<typeof startWriter>>();
const connections = new Set<(control: ReturnType<typeof startWriter> | null) => void>();

export function connectWriter(controlChanged: (control: ReturnType<typeof startWriter> | null) => void): () => void {
  connections.add(controlChanged);
  controlChanged(writer.owner());
  return () => {
    if (!connections.delete(controlChanged)) return;
    controlChanged(null);
  };
}

export function mountWriterRuntimeFeature() {
  if (!stopWriterRuntimeFeature()) throw new Error("The Writer could not finish");
  return writer.replace(() => {
    const render = currentRowsRender();
    if (!render) throw new Error("Writer needs the row renderer to be mounted");
    const ports: WriterFeaturePorts = {
      flow: {
        splitReady: () => !screenIsStale(),
        prepareSplit: rowId => {
          releaseScriptPlace();
          const doc = documentReader.current();
          if (rowId && doc) {
            sceneView().reveal(doc, rowId);
            shotHiding().reveal(rowId);
          }
        },
        create: (root, selectionMoved, undoStep) => {
          const openedDocument = documentReader.current() as unknown as FlowDoc;
          // why: rule 78: opening the Writer in a shared session writes no paragraphs
          if (!projectedSession()) {
            undoOwner().flush();
            const initialized = standaloneSession().amend(initializeFlowParagraphs(writerFlowPorts, edits.allowed, starts => { undoOwner().settleAfterApply(starts); }));
            if (initialized.kind === "failed") throw initialized.error;
          } else activeBackend()?.decideParagraphs?.(initializeFlowParagraphs(writerFlowPorts, edits.allowed, () => {}));
          const nativePaint: { binding?: ReturnType<typeof bindNativeWriterPaint> } = {};
          const flow = createFlowWriter({
            insertionSession: () => projectedSession() ? null : liveSession(),
            ...(nativeEditorActive() ? {
              nativeHeadingCandidate: (beat: string) => nativePaint.binding?.headingCandidate(beat) ?? false,
              captureVisualSelection: range => nativePaint.binding?.captureVisualSelection(range) ?? null,
              anchorComment: (id: string, rowId: string, from: number, to: number) => {
                const records = nativeEditorRecords(), row = documentReader.current()?.rows.find(candidate => candidate.id === rowId);
                if (records && row) return records.anchor(id, rowId, "audioText", from, to, row.audioText ?? "");
                notices.show("Could not anchor a comment to that selection.", "error");
                return false;
              }
            } : {}),
            selectionPlaced: () => stopNativeCaretWait("writer"),
            beatLink: beatLinks,
            tagEdit,
            openFind: () => { actions.invoke("find", "shortcut"); },
            closeFind: () => { actions.invoke("find", "button", "close"); },
            pictures,
            visualBeforeWrite: cell => currentPlainTags()?.beforeWrite(cell) ?? null,
            ...(!projectedSession() ? { visualClipboard: { copy: copyFromCell, comments: visualPasteComments } } : {}),
            visualPasteTags: runs => {
              if (projectedSession()) return runs;
              const taken: PastedTagRemoval[] = [], named = pastedTagWords(runs, documentReader.current()?.productionTags ?? [], taken);
              const untagged = pastedTagRemovalNotice(taken);
              if (untagged) notices.show(untagged, "warn");
              return named;
            },
            visualDrafting: cell => currentPlainTags()?.draftingOccurrence(cell) ?? false,
            visualInput: (event, cell) => {
              const plain = currentPlainTags();
              maybeAutoTagShortcut(event, cell);
              if (plain?.draftingOccurrence(cell)) {
                plain.maybeOpen(event, cell);
                plain.refresh();
                return;
              }
              maybeCaptureBroll(event, cell);
              plain?.maybeOpen(event, cell);
              plain?.refresh();
              currentWhoList()?.maybeOpen(event, cell);
              updateTagGhost(cell);
            },
            visualLeave: (cell, reason) => {
              if (currentPlainTags()?.finishEditing(cell)) return;
              if (nativeEditorActive()) { nativePaint.binding?.leaveVisual(cell); return; }
              currentWhoList()?.cancel();
              const plain = currentPlainTags();
              if (plain?.isOpen(cell)) {
                if (reason === "history") plain.cancel();
                else plain.close();
              }
              cell.innerHTML = text.sanitizeHtml(cell.innerHTML);
              writerEditing.cells().leave(cell);
              anchorBrollInLeftCell(cell);
              hideTagGhost();
            },
            visualKeydown: (event, cell) => {
              if (event.isComposing || event.keyCode === 229) return true;
              if (currentWhoList()?.keydown(event, cell)) return true;
              const plain = currentPlainTags();
              if (typedTagListKeydown(event, tagGhost?.cellEl === cell, tagGhostKeys)) return true;
              if (plain?.isOpen(cell) && plainTagKeydown(event, plain, () => {})) return true;
              if (((event.key === "Escape" && (plain?.finishEditing(cell, true) || plain?.finishEditing())) ||
                (event.key === "Enter" && plain?.finishEditing(cell)))) { event.preventDefault(); event.stopPropagation(); return true; }
              return false;
            },
            clipboard: {
              mount: handlers => mountFlowClipboardRoutes(root, handlers),
              copy: (range, data, cut) => {
                const doc = documentReader.current();
                if (doc && copyFlowClipboard(doc, range, data, writerFlowPorts, cut ? randomHexBytes(16) : null, migrateRows)) {
                  notices.show("Some pictures didn't fit on the clipboard: they paste only where their files are available.", "warn");
                }
              },
              paste: (range, data) => {
                const doc = documentReader.current();
                return doc ? pasteFlowClipboard(doc, range, data, writerFlowPorts, text.inertBody, migrateRows, undefined, true) : null;
              }
            },
            lifetime: documentLifetime,
            heldSelection: writerEditing.selection(),
            root,
            // why: disposal can finish the old surface between the owner swap and shared hydration
            doc: () => documentReader.current() as unknown as FlowDoc ?? openedDocument,
            flow: writerFlowPorts,
            decode: flowCell,
            storedHtml: text.storedHtmlFromDom,
            run: edits.run,
            wholeFieldText: writerFieldText,
            moveBeat: swapBeatsCommand,
            shown: edit => paintGuard().whileShown(edit),
            editingBlocked: () => paintGuard().painting() || undoGuard().applying() || screenIsStale(),
            text: edits.text,
            undo: {
              step: undoStep,
              flush: () => { undoOwner().flush(); },
              breakCoalescing: breakUndoGroup,
              last: () => undoOwner().last(),
              nextRedo: () => undoOwner().nextRedo()
            },
            caretAfterStep: step => caretAfterStep(html => flowCell(html as string | null | undefined), step),
            replayPlacement: (recorded, dir, steps) => replayPlacement({ surface: "writer", dir, recorded, steps }),
            notice: (message, tone) => { notices.show(message, tone); },
            changed: () => { ["production", "broll", "writerStats"].forEach(job => { scheduleIdleRefresh(job); }); },
            selectionMoved,
            plainVisual,
            beatInput: (event, beat) => {
              maybeAutoTagShortcut(event, beat);
              maybeDirectionShortcut(event, beat);
              maybeCueShortcut(event, beat);
              maybeLinkShortcut(event, beat);
            },
            typeAtBeatEdge: (beat, words) => !!typeAtAnnotationEdge(beat, words),
            beatKeydown: (event, beat) => {
              if (typedTagListKeydown(event, tagGhost?.cellEl === beat, tagGhostKeys)) return true;
              if (dismissesTagGhost(event.key)) hideTagGhost();
              return false;
            },
            beatSelection: beat => {
              if (!beat) {
                const ghost = tagGhost;
                if (ghost && ghost.cellEl === document.activeElement && ghost.cellEl.classList.contains("wr-flow-visual-text")) {
                  const caret = document.getSelection();
                  if (caret?.isCollapsed && caret.anchorNode === ghost.node && caret.anchorOffset === ghost.offset) return;
                }
                hideTagGhost();
                return;
              }
              updateTagGhost(beat);
            },
            leaveBeat: beat => {
              if (nativeEditorActive()) return;
              if (paintGuard().painting() || undoGuard().applying() || screenIsStale()) return;
              const clean = text.sanitizeHtml(beat.innerHTML);
              if (clean !== text.storedHtmlFromDom(beat.innerHTML)) beat.innerHTML = clean;
              writerEditing.cells().leave(beat);
              anchorBrollInLeftCell(beat);
            },
            newCommentId: () => randomIds.id("c"),
            openComment: at => { actions.invoke("comment-on-selection", "button", at); }
          });
          let binding = bindNativeWriterPaint(root);
          nativePaint.binding = binding;
          const rebind = () => {
            binding?.dispose();
            binding = bindNativeWriterPaint(root);
            nativePaint.binding = binding;
          };
          activeWriterRebind = rebind;
          const dispose = () => {
            if (flow.dispose() === false) return false;
            if (activeWriterRebind === rebind) activeWriterRebind = null;
            stopNativeCaretWait("writer");
            binding?.dispose();
            return true;
          };
          if (!binding) return { ...flow, dispose };
          return { ...flow, beforeReplay: () => {}, holdsPlainLabel, settle: () => (binding?.settle() ?? true) && flow.settle?.() !== false, finish: () => {
            binding?.finish();
            return flow.finish();
          }, dispose };
        }
      },
      document: documentReader, edits, capability: capabilities, text, editing: writerEditing, undo: writerUndo,
      panels: writerPanels, preferences: writerPreferences, view: writerView, notices, actions,
      formatting: {
        selection: render.handleToolbarCmd,
        confirmLink: render.confirmLink,
        cancelLink: render.cancelLink
      },
      dismissTagGhost: hideTagGhost, scheduleStats: scheduleIdleRefresh,
      cancelStats: () => { refresh.cancel(["writerStats"]); }
    };
    const mounted = startWriter(ports);
    const writeOutside = (rowId: string, field: string, words: string) => {
      const command = cellTextCommand(rowId, field, cellRuns(flowCell(words)), edits.text);
      return (activeBackend()?.tagCell ?? edits.run)(command);
    };
    let withdrawHook: (() => void) | null = null;
    exposeTestHook("__writerFlowTest", () => ({
      on: () => !!mounted.writerFlowControl(),
      selection: () => mounted.writerFlowControl()?.selection() ?? null,
      place: (range: never) => { mounted.writerFlowControl()?.place(range); },
      check: () => mounted.writerFlowControl()?.check() ?? ["the flow writer isn't open"],
      fullRender: () => { currentRowsRender()?.render(); },
      outsideEdit: (rowId: string, words: string) => writeOutside(rowId, "audioText", words),
      outsideVisual: (rowId: string, words: string) => writeOutside(rowId, "visualText", words),
      openVisual: (rowId: string, highlight?: { from: number; to: number }) => { mounted.writerFlowControl()?.openVisual(rowId, highlight); },
      outsideRemove: (rowId: string) => edits.run(deleteBeatCommand(rowId))
    }), (withdraw) => { withdrawHook = withdraw; });
    const control = { ...mounted, dispose: (): boolean => {
      if (mounted.writerFlowControl()?.settle?.() === false || mounted.dispose() === false) return false;
      withdrawHook?.();
      if (writer.owner() === control) writer.stop();
      return true;
    } };
    return control;
  }, (control) => [() => onPreferenceChange(({ key }, elsewhere) => {
    if (elsewhere && key === preferenceKey("writerSize") && writerView().writerOpen()) {
      control.applyWriterSize(control.readWriterSize(), false);
    }
  }), () => {
    for (const connected of connections) connected(control);
    return () => { for (const connected of connections) connected(null); };
  }]);
}

export function stopWriterRuntimeFeature(): boolean {
  return writer.owner()?.dispose() ?? true;
}
export const writerControls = writer.owner;

function holdsPlainLabel(): boolean {
  return !!document.activeElement?.closest(".wr-flow-visual-text");
}

export function stepWriterHistory(direction: UndoDirection): boolean {
  const route = sharedUndoRoute();
  if (route && !route.writerMarks?.ready()) return false;
  return writerControls()?.writerUndoStep(direction) ?? false;
}

interface WriterScreenPaint {
  readonly doc: object;
  readonly title: string;
  readonly readOnly: boolean;
  readonly titleFocused: boolean;
}

let screenWriterPaint: WriterScreenPaint | null = null;
let shownWriterPublish = false;
let activeWriterRebind: (() => void) | null = null;

export function rebindNativeWriterPaint(): void {
  activeWriterRebind?.();
}

export function whileWriterShown<T>(run: () => T): T {
  const outer = shownWriterPublish;
  shownWriterPublish = true;
  try { return run(); }
  finally { shownWriterPublish = outer; }
}

function writerTitleFocused(): boolean {
  return !!document.activeElement && document.activeElement.id === "writer-title";
}

export function paintWriterForScreen(): void {
  screenWriterPaint = null;
  const control = writerControls();
  if (!control) return;
  const shown = documentReader.current(), draw = control.drawWriter(), titleFocused = writerTitleFocused();
  control.paintWriterDraw(draw);
  if (!shown || !Object.isFrozen(shown)) return;
  const mark = { doc: shown, ...draw, titleFocused };
  screenWriterPaint = mark;
  queueMicrotask(() => { if (screenWriterPaint === mark) screenWriterPaint = null; });
}

function samePaint(mark: WriterScreenPaint | null, draw: { readonly title: string; readonly readOnly: boolean }): boolean {
  return !!mark && mark.doc === documentReader.current() && mark.title === draw.title && mark.readOnly === draw.readOnly
    && mark.titleFocused === writerTitleFocused();
}

// why: a shared publish paints the screen, Writer included, before its session listeners run; repainting the same
// frozen document again costs a frame, so only the visual aside and tag suggestion follow layout that moved between
export function repaintWriterAfterPublish(): void {
  const mark = screenWriterPaint;
  screenWriterPaint = null;
  if (shownWriterPublish) return;
  const control = writerControls();
  if (!control) return;
  if (samePaint(mark, control.drawWriter())) {
    control.writerFlowControl()?.placeVisualAside();
    if (tagGhost) updateTagGhost(tagGhost.cellEl);
    return;
  }
  control.renderWriter();
}

export function setWriterDocumentObservers(active: boolean): void {
  writerControls()?.writerFlowControl()?.setDocumentObservers(active);
}

export function writerActions() {
  return definitions(writer.owner, { screen });
}
