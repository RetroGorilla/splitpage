import type { TextInsertion } from "../../application/session/ports.ts";
import { setCellSelection } from "../../features/common/cell-selection.ts";
import { screen as rowScreen } from "./ports/screen.ts";
import { galleryFullText } from "../../core/document/gallery.ts";
import { dismissesTagGhost, plainTagKeydown, typedTagListKeydown } from "../../features/common/tag-completion-keys.ts";
import { documentReader as numberedDocument } from "./ports/document.ts";
import type { UndoRoutePorts } from "../../features/undo/routes.ts";
import { syncAnchorResolvedClasses } from "../../features/common/comment-anchors.ts";
import { closeWorkspace } from "./ports/workspace.ts";
import type { ActionDefinition } from "../../application/actions.ts";
import { rowActions } from "../../features/rows/actions.ts";
import { owned } from "../../features/routing/owned.ts";
import { ROOT_CLICK_ORDER, ROOT_MOUSEDOWN_ORDER, createRootRouter } from "../../features/routing/root-router.ts";
import type { RootClickSlot, RootMouseDownSlot, RootRoute } from "../../features/routing/root-router.ts";
import { createCellEditing } from "../../application/editing/cell-editing.ts";
import { notifiedUndo, undoControl, wholeFieldText } from "./ports/editing.ts";
import { pictures } from "./ports/pictures.ts";
import { capabilities, entryCapabilities } from "./ports/capabilities.ts";
import { caretTextOffset, placeCaretAtTextOffset } from "../../features/common/caret.ts";
import { createCellPage, isDraftBox, isScriptCell } from "../../features/editing/cell-page.ts";
import { mountComposition } from "../../features/editing/composition.ts";
import type { CompositionCell } from "../../features/editing/composition.ts";
import { editorBlur, mountEditorFocus } from "../../features/editing/focus.ts";
import type { EditorFocusPorts } from "../../features/editing/focus.ts";
import { mountEditorToolbar } from "../../features/editing/toolbar.ts";
import type { EditorToolbarPorts } from "../../features/editing/toolbar.ts";
import { mountCaretToolbar } from "../../features/editing/caret-toolbar.ts";
import type { CaretToolbarPorts } from "../../features/editing/caret-toolbar.ts";
import { caretScrollAmount } from "../../features/editing/caret-scroll.ts";
import { mountClipboardRoutes } from "../../features/clipboard/routes.ts";
import { mountMediaRoutes } from "../../features/media/routes.ts";
import type { MediaRoutePorts } from "../../features/media/routes.ts";
import { mountMergeBanner } from "../../features/merge/banner.ts";
import type { MergeReport } from "../../features/merge/banner.ts";
import { mountRowsEditor } from "../../features/rows/editor.ts";
import type { RowsEditorPorts } from "../../features/rows/editor.ts";
import { mountRowRoutes } from "../../features/rows/routes.ts";
import type { RowRoutePorts } from "../../features/rows/routes.ts";
import { mountTitleRoutes } from "../../features/title/routes.ts";
import type { Run } from "../../core/text/runs.ts";
import { caretAfterStep, replayPlacement } from "../../features/undo/caret.ts";
import type { PlacedReplayStep } from "../../features/undo/caret.ts";
import { mountUndoRoutes, undoGesture } from "../../features/undo/routes.ts";
import { mountVideoPopover } from "../../features/video/popover.ts";
import { mountWriterRoutes } from "../../features/writer/routes.ts";
import type { WriterRoutePorts } from "../../features/writer/routes.ts";
import type { LiveDocumentPort } from "../../application/transitions/ports.ts";
import { captureOperation, stillOwns } from "./transition-owners.ts";
import { cellEditing, focusMemory, installCellEditing, installPicturePicker, mergeUndo, paintGuard, rowDrag, undoGuard } from "./editor-owners.ts";
import { selectedBeatIds } from "./clipboard.ts";
import { storesSameText } from "../../core/text/html.ts";
import { RECORD_REFUSED } from "../../application/commands/shared-records.ts";
import { attachToGallery } from "../../application/commands/clipboard.ts";
import { liveDocumentPort, liveSession, runCommand, sessionTextPorts, sharedSession } from "./session-owner.ts";
import { fromHtml } from "../richtext.ts";
import { cycleRowStatus } from "./beat-status.ts";
import { expandHiddenShotStrip } from "./hide-shot.ts";
import { shotHiding } from "./shot-hiding.ts";
import { restoreMergeSnapshot } from "./session-merge.ts";
import { installMergeBanner } from "./document-merge.ts";
import { ensureTrailingCaretSpot } from "../../features/common/dom.ts";
import { safeId } from "../../adapters/identity/safe-id.ts";
import { sanitizeHtml, storedHtmlFromDom } from "../richtext.ts";
import { cssAttr } from "../../features/common/dom.ts";
import { announceGalleryEdit } from "../../features/gallery/overlay.ts";
import {
  cancelLink,
  cancelVideo,
  confirmLink,
  confirmVideo,
  forgetStalePendingMarks,
  handleToolbarCmd,
  insertLineBreak,
  maybeCueShortcut,
  maybeDirectionShortcut,
  maybeLinkShortcut,
  noteFieldPainted,
  paintingScreen as renderPaintingScreen,
  screenIsStale,
  syncPageTitle,
  toggleCellFormat,
  typeAtAnnotationEdge,
  typePendingMarks,
  updateToolbarState
} from "../../features/rows/render.ts";
import { copyFromCell, hasMediaFiles, notAttachableText, pasteIntoCell, readClipboardFiles } from "../../features/clipboard/cell-clipboard.ts";
import { pasteBeatsAt } from "../../features/clipboard/beat-select.ts";
import { offerBundleAfterDrop, thumbnailsAfterPaste } from "./gallery.ts";
import {
  draftRedo,
  draftUndo,
  noteDraftInput,
  pasteIntoDraft
} from "../../features/editing/draft-edit.ts";
import {
  addRow,
  addRowAtCaret,
  armDelete,
  archiveBeat,
  showArchive,
  capturePastePlace,
  clearDropMarkers,
  focusRowField,
  handleImageFile,
  moveRow,
  removeImage,
  removeImageLink,
  restorePastePlace,
  setDropMarkerForRow,
  showPictureNotAdded,
  splitCellField,
  stopDragScroll,
  swapAdjacentRows,
  updateDragScroll
} from "./rows.ts";
import { closeRowMenus, rowMenuKeydown, toggleRowMenu } from "../../features/rows/row-menu.ts";
import { videoFirstFrame } from "../../features/rows/beat-media.ts";
import { compressImageFile } from "../../features/common/image-compress.ts";
import { videoFiles } from "./video-files.ts";
import { desktopVideo } from "./desktop-video.ts";
import { externalLinks } from "./ports/desktop.ts";
import { sharedGalleryCommands } from "./ports/shared-commands.ts";
import { IS_MAC } from "../../features/common/key-chips.ts";
import {
  acceptUntaggedMention,
  hideTagGhost,
  hideUntaggedPrompt,
  maybeAutoTagShortcut,
  scheduleProductionRefresh,
  scheduleUntaggedScan,
  tagGhost,
  tagGhostKeys,
  untaggedSuggestion,
  updateTagGhost,
  updateUntaggedPrompt
} from "../../features/tags/production-tags.ts";
import { currentPlainTags } from "./plain-tags.ts";
import { currentWhoList } from "./who-list.ts";
import { renderProduction } from "../../features/tags/panels.ts";
import { anchorBrollInLeftCell, maybeCaptureBroll, scheduleBrollRefresh } from "./broll.ts";
import {
  captureReplyDrafts,
  jumpToComment,
  openCommentsPanel,
  renderComments
} from "../../features/comments/comments.ts";
import { showActionToast, showToast } from "./effects-owner.ts";
import { viewFlags } from "./preferences-owner.ts";
import { breakUndoGroup, configureUndo, sharedUndoRoute, undoOwner } from "./undo.ts";
import { nativeEditorActive, nativeEditorRecords } from "./shared-session.ts";
import { connectWriter, stepWriterHistory } from "./writer.ts";
import { mountSceneHeaders } from "./scene-headers.ts";
import { sceneView } from "./editor-owners.ts";
import { timingMarks } from "../../../shared/timing-marks.ts";

declare const SPLITPAGE_TEST_HOOKS: boolean | undefined;

function inactiveWriter(): void {}
function skipWriterUndo(): boolean { return false; }
let scheduleWriterStats: () => void = inactiveWriter;

type RootInput = Pick<Event, "target">;

const paintingScreen: () => boolean = renderPaintingScreen;

function decodeCell(html: unknown): Run[] {
  return fromHtml(html);
}

type ScriptClipboardExtra = Awaited<ReturnType<typeof readClipboardFiles>>;

interface PasteAttached {
  readonly pictures: number;
  readonly videos: number;
  readonly files?: number | undefined;
  readonly full?: number | undefined;
  readonly had?: { readonly pictures: number; readonly videos: number; readonly files: number } | undefined;
  readonly paths?: readonly string[] | undefined;
  readonly links?: readonly unknown[];
}

interface PasteOutcome {
  readonly done: boolean;
  readonly lost: number;
  readonly attached: PasteAttached | null;
  readonly rowIndex: number;
  readonly cellEl: Element;
  readonly movedComments: boolean;
}

interface CellSuggestion {
  readonly cellEl: Element;
}

function shownTagGhost(): CellSuggestion | null {
  return tagGhost;
}

function shownUntaggedSuggestion(): CellSuggestion | null {
  return untaggedSuggestion;
}

const liveDocument: LiveDocumentPort = liveDocumentPort;

const rootClicks = createRootRouter<RootClickSlot, MouseEvent>(ROOT_CLICK_ORDER);

const rootMouseDowns = createRootRouter<RootMouseDownSlot, MouseEvent>(ROOT_MOUSEDOWN_ORDER);

export function onRootClick(e: MouseEvent): void {
  rootClicks.handle(e);
}

export function routeRootClick(slot: RootClickSlot, handler: RootRoute<MouseEvent>): () => void {
  return rootClicks.route(slot, handler);
}

export function routeRootMouseDown(slot: RootMouseDownSlot, handler: RootRoute<MouseEvent>): () => void {
  return rootMouseDowns.route(slot, handler);
}

export function rootRoutesTaken(): { click: readonly RootClickSlot[]; mousedown: readonly RootMouseDownSlot[] } {
  return { click: rootClicks.routed(), mousedown: rootMouseDowns.routed() };
}

function refocusRowMenu(rowId: string): void {
  closeRowMenus();
  const a = document.activeElement;
  if (a && a !== document.body && a.isConnected && !(a.closest && a.closest(".row-menu"))) return;
  const btn = document.querySelector<HTMLElement>('#rows .row[data-id="' + cssAttr(rowId) + '"] .row-more');
  if (btn) btn.focus({ preventScroll: true });
}

export function onRootMouseDown(e: MouseEvent): void {
  hideTagGhost();
  const links = rowRoutes.owner();
  if (links && links.linkMouseDown(e)) return;
  const target = e.target as Element;
  const grip = target.closest('[data-action="drag-grip"]');
  if (grip) {
    const gripRow = grip.closest(".row");
    if (gripRow) gripRow.setAttribute("draggable", "true");
  }
  if (target.closest(".mini-toolbar button")) e.preventDefault();
  const anchor = target.closest(".cmt-anchor");
  if (anchor) jumpToComment(anchor.getAttribute("data-cmt"));

  rootMouseDowns.handle(e);
}

function nearestScrollAncestor(el: Element): Element {
  let node = el.parentElement;
  while (node && node !== document.body) {
    const cs = getComputedStyle(node);
    if (/(auto|scroll)/.test(cs.overflowY) && node.scrollHeight > node.clientHeight) return node;
    node = node.parentElement;
  }
  return document.scrollingElement || document.documentElement;
}

function pageScroller(): Element {
  return document.scrollingElement || document.documentElement;
}

function chromeBottom(): number {
  return document.querySelector(".topbar")?.getBoundingClientRect().bottom ?? 0;
}

let caretScroll: { readonly scroller: Element; readonly top: number; readonly left: number; readonly frame: number } | null = null;

function forgetCaretScroll(): void {
  const kept = caretScroll;
  caretScroll = null;
  if (kept) window.cancelAnimationFrame(kept.frame);
}

export function keepCaretInView(cellEl: Element): void {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return;
  const caret = sel.getRangeAt(0).getBoundingClientRect();
  let cellBox: DOMRect | null = null;
  let chrome: number | null = null;
  const cell = (): DOMRect => cellBox ??= cellEl.getBoundingClientRect();
  const underChrome = caretScrollAmount(caret, cell, window.innerHeight, () => chrome ??= chromeBottom());
  const plain = chrome === null ? underChrome : caretScrollAmount(caret, cell, window.innerHeight, () => 0);
  if (!underChrome && !plain) return;
  const scroller = nearestScrollAncestor(cellEl);
  // why: the top bar sits over the page's top edge; an inner scroller keeps the window's own margins, as before
  const delta = scroller === pageScroller() ? underChrome : plain;
  if (!delta) return;
  const before = scroller.scrollTop;
  // why: an instant scroll is done before the typed list is placed and is reported as one scroll event,
  // which scrolledToCaret can tell from a scroll the person makes
  scroller.scrollBy({ top: delta, behavior: "instant" });
  if (scroller.scrollTop === before) return;
  forgetCaretScroll();
  // why: scroll events are dispatched before animation frame callbacks, so an unclaimed record ends with its frame
  const frame = window.requestAnimationFrame(() => { if (caretScroll?.frame === frame) caretScroll = null; });
  caretScroll = { scroller, top: scroller.scrollTop, left: scroller.scrollLeft, frame };
}

export function scrolledToCaret(scrolled: EventTarget | null): boolean {
  const kept = caretScroll;
  if (!kept || scrolled !== (kept.scroller === pageScroller() ? document : kept.scroller)) return false;
  forgetCaretScroll();
  return kept.scroller.scrollTop === kept.top && kept.scroller.scrollLeft === kept.left;
}

function onDraftUndoKey(e: KeyboardEvent, box: Element): boolean {
  if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return false;
  const dir = undoGesture(e);
  if (!dir) return false;
  if (!isDraftBox(box)) return false;
  e.preventDefault();
  if (dir === "redo") draftRedo(box); else draftUndo(box);
  return true;
}

function refreshFormatState(cellEl: Element): void {
  updateToolbarState(cellEl);
}

const noWriterReplay = (): boolean => false;
let writerReplayed: (steps: readonly unknown[], offset?: number) => boolean = noWriterReplay;

const editorToolbar = owned<ReturnType<typeof mountEditorToolbar>>();

const editorToolbarPorts: EditorToolbarPorts = {
  command: handleToolbarCmd,
  confirmLink: confirmLink,
  cancelLink: cancelLink,
  format: function (cellEl, cmd) {
    const toggled: Element | null = toggleCellFormat(cellEl, cmd);
    refreshFormatState(toggled || cellEl);
  }
};

const caretToolbarPorts: CaretToolbarPorts = {
  chromeBottom: chromeBottom,
  narrow: function () { return typeof window.matchMedia === "function" && window.matchMedia("(max-width: 760px)").matches; },
  typedListOpen: function () { return !!tagGhost; }
};

export function mountToolbarFeature(): ReturnType<typeof mountEditorToolbar> {
  return editorToolbar.replace(function () {
    return mountEditorToolbar({ window: window, ports: editorToolbarPorts });
  }, function (owner) {
    return [
      function () { return routeRootClick("toolbar", function (e) { return owner.click(e); }); },
      function () { return mountCaretToolbar({ window: window, rows: document.getElementById("rows") as Element, ports: caretToolbarPorts }); }
    ];
  });
}

export const stopToolbarFeature = editorToolbar.stop;

const cellEditingMount = owned<{ readonly dispose: () => void }>();

const MEDIA_CELL = Object.freeze({ media: true });

export function mountCellEditingFeature(): { readonly dispose: () => void } {
  return cellEditingMount.replace(function () {
    const editing = createCellEditing<Element, unknown>({
      page: createCellPage({ storedHtml: function (html) { return storedHtmlFromDom(html); }, caretSpot: ensureTrailingCaretSpot,
        beforeWrite: cell => currentPlainTags()?.beforeWrite(cell) ?? null }),
      document: liveDocument.current,
      run: runCommand,
      text: sessionTextPorts,
      wholeFieldText: {
        commit: (id, field, runs, insertion) => {
          if (nativeEditorActive() && !sharedSession()) {
            const row = liveDocument.current()?.rows.find(item => item.id === id);
            if (row && storesSameText(row[field], runs, html => fromHtml(html, MEDIA_CELL))) return { kind: "noop" };
          }
          return wholeFieldText.commit(id, field, runs, insertion);
        }
      },
      decode: {
        text: function (html) { return fromHtml(html); },
        withMedia: function (html) { return fromHtml(html, MEDIA_CELL); }
      },
      undo: {
        applying: function () { return undoGuard().applying(); },
        breakCoalescing: breakUndoGroup,
        flush: () => { undoOwner().flush(); },
        latest: () => undoOwner().last()
      },
      stale: screenIsStale,
      painted: noteFieldPainted,
      shown: function <T>(edit: () => T): T { return paintGuard().whileShown(edit); },
      announce: announceGalleryEdit,
      gallery: sharedGalleryCommands,
      drafting: cell => currentPlainTags()?.draftingOccurrence(cell) ?? false
    });
    return { dispose: installCellEditing(editing) };
  }, () => [() => connectWriter((control) => {
    scheduleWriterStats = control?.scheduleWriterStats ?? inactiveWriter;
    undoRoutePorts.writerStep = control ? stepWriterHistory : skipWriterUndo;
    writerReplayed = control?.writerReplayed ?? noWriterReplay;
    control?.connectFlowUndo((dir) => { undoRoutes.owner()?.step(dir); });
    writerRoutePorts.format = control?.onWriterFormat ?? inactiveWriter;
  })]);
}

export const stopCellEditingFeature = cellEditingMount.stop;

function editorRoots(): Element[] {
  return [document.getElementById("rows") as Element, document.getElementById("writer-doc") as Element];
}

const undoRoutes = owned<ReturnType<typeof mountUndoRoutes>>();

const undoRoutePorts: { -readonly [K in keyof UndoRoutePorts]: UndoRoutePorts[K] } = {
  replay: function (dir) {
    const shared = sharedUndoRoute();
    if (shared?.replay) { shared.replay(dir); return; }
    if (dir === "redo") undoOwner().redo(); else undoOwner().undo();
  },
  writerStep: skipWriterUndo,
  stale: screenIsStale,
  scriptCell: isScriptCell,
  latest: () => sharedSession() ? undoOwner().last() : notifiedUndo.last(),
  warn: function (message) { showToast(message, "warn"); },
  afterReplay: afterUndoApplied,
  install: configureUndo
};

export function mountUndoFeature(): ReturnType<typeof mountUndoRoutes> {
  return undoRoutes.replace(function () {
    return mountUndoRoutes({
      window: window,
      roots: editorRoots(),
      ports: undoRoutePorts
    });
  });
}

export const stopUndoFeature = undoRoutes.stop;

const mergeBanner = owned<ReturnType<typeof mountMergeBanner>>();

export function mountMergeBannerFeature(): ReturnType<typeof mountMergeBanner> {
  return mergeBanner.replace(function () {
    return mountMergeBanner({
      window: window,
      ports: {
        capability: capabilities,
        entryCapability: entryCapabilities,
        lastUndo: function () { return mergeUndo().last(); },
        sameDocument: function (docId) {
          const doc = liveDocument.current();
          return !!doc && docId === doc.docId;
        },
        restore: restoreMergeSnapshot,
        warn: function (message) { showToast(message, "warn"); },
        openComments: openCommentsPanel,
        rowElement: function (rowId) { return document.querySelector('#rows .row[data-id="' + safeId(rowId, "r") + '"]'); },
        logError: function (e) { if (window.console) console.error(e); },
        install: function (banner) {
          return installMergeBanner({ show: function (result, opts) { return banner.show(result as MergeReport, opts); } });
        }
      }
    });
  });
}

export const stopMergeBannerFeature = mergeBanner.stop;

const mediaRoutes = owned<ReturnType<typeof mountMediaRoutes>>();

const mediaRoutePorts: MediaRoutePorts = {
  choose: function () { (document.getElementById("file-input") as HTMLElement).click(); },
  addPicture: handleImageFile,
  attachFile: function (rowId, file) {
    if (!hasMediaFiles([file])) { showToast(notAttachableText([String(file.name || "")]), "warn"); return; }
    const cell = document.querySelector('#rows .cell-editable[data-id="' + cssAttr(rowId) + '"][data-field="visualText"]');
    if (cell) insertIntoScriptCell(cell, "", "", [file]);
  },
  removePicture: removeImage,
  removeLink: removeImageLink,
  openLink: videoFiles.openGallery
};

export function mountMediaFeature(): ReturnType<typeof mountMediaRoutes> {
  return mediaRoutes.replace(function () {
    return mountMediaRoutes({ window: window, fileInput: document.getElementById("file-input") as HTMLInputElement, ports: mediaRoutePorts });
  }, function (owner) {
    return [
      function () { return routeRootClick("media-picker", function (e) { return owner.pickerClick(e); }); },
      function () { return routeRootClick("media-link", function (e) { return owner.linkClick(e); }); },
      function () { return installPicturePicker(function (rowId) { owner.pick(rowId); }); }
    ];
  });
}

export const stopMediaFeature = mediaRoutes.stop;

const rowRoutes = owned<ReturnType<typeof mountRowRoutes>>();

let sceneHeaders: ReturnType<typeof mountSceneHeaders> | null = null;

function openLinkInNewWindow(href: string): void {
  try {
    new URL(href);
    if (externalLinks.available()) externalLinks.open(href);
    else window.open(href, "_blank", "noopener");
  } catch {
    showToast("That link could not be opened — its address is not complete.", "warn");
  }
}

const rowRoutePorts: RowRoutePorts = {
  mac: IS_MAC,
  scriptCell: isScriptCell,
  openLink: openLinkInNewWindow,
  dragging: function () { return rowDrag().dragging(); },
  draggingIds: function () { return rowDrag().draggingIds(); },
  selectedIds: selectedBeatIds,
  setDragging: function (rowId, rowIds) { if (rowId) rowDrag().start(rowId, rowIds); else rowDrag().end(); },
  clearMarkers: clearDropMarkers,
  markDrop: setDropMarkerForRow,
  scroll: updateDragScroll,
  stopScroll: stopDragScroll,
  move: function (rowId, targetId, after) { cellEditing().moveRow(rowId, targetId, after); },
  moveMany: function (rowIds, targetId, after) { cellEditing().moveRows(rowIds, targetId, after); },
  add: addRow,
  moveBy: function (rowId, dir) {
    if (sceneHeaders?.confirmMove(rowId, dir)) return;
    moveRow(rowId, dir);
    refocusRowMenu(rowId);
  },
  toggleMenu: toggleRowMenu,
  archive: archiveBeat,
  armDelete: armDelete,
  cycleStatus: cycleRowStatus,
  expandHidden: expandHiddenShotStrip,
  reveal: function (rowId) { const doc = numberedDocument.current(); if (doc) sceneView().reveal(doc, rowId); shotHiding().reveal(rowId); },
  gone: function () { showToast("That beat is no longer here.", "warn"); }
};

export function mountRowsFeature(): ReturnType<typeof mountRowRoutes> {
  return rowRoutes.replace(function () {
    const routes = mountRowRoutes({ window: window, rows: document.getElementById("rows") as Element, ports: rowRoutePorts });
    const scenes = mountSceneHeaders();
    sceneHeaders = scenes;
    return { ...routes, dispose() { if (sceneHeaders === scenes) sceneHeaders = null; scenes.dispose(); routes.dispose(); } };
  }, function (owner) {
    return [
      function () { return routeRootClick("cell-link", function (e) { return owner.linkClick(e); }); },
      function () { return routeRootClick("rows-add", function (e) { return owner.addClick(e); }); },
      function () { return routeRootClick("rows-scene", function (e) { return owner.beatClick(e); }); },
      function () { return routeRootClick("rows-menu", function (e) { return owner.menuClick(e); }); },
      function () { return rowDrag().onEnd(clearDropMarkers); }
    ];
  });
}

export const stopRowsFeature = rowRoutes.stop;

export function rowsActions(): ActionDefinition[] {
  return rowActions({ showArchive, screen: rowScreen, reveal: (rowId) => {
    closeWorkspace();
    const doc = numberedDocument.current();
    if (doc) sceneView().reveal(doc, rowId);
    shotHiding().reveal(rowId);
  } });
}

const rowsEditor = owned<ReturnType<typeof mountRowsEditor>>();

const rowsEditorPorts: RowsEditorPorts = {
  click: onRootClick,
  mousedown: onRootMouseDown,
  undo: undoControl,
  insertionSession: () => sharedUndoRoute() || composition.owner()?.composing() ? null : liveSession(),
  input: onRootInput,
  keydown: onRootKeydown,
  rowDragging: function () { return !!rowDrag().dragging(); },
  rowDragOver: function (e) { const routes = rowRoutes.owner(); return !!routes && routes.dragOver(e); },
  rowDrop: function (e) { const routes = rowRoutes.owner(); return !!routes && routes.drop(e); },
  scriptCell: isScriptCell,
  hasMedia: hasMediaFiles,
  insert: insertIntoScriptCell,
  notMedia: showNotAttached
};

function showNotAttached(files: FileList | readonly File[] | null | undefined): void {
  showToast(notAttachableText(Array.prototype.map.call(files || [], function (f: File) { return String(f.name || ""); }) as string[]), "warn");
}

export function mountRowsEditingFeature(): ReturnType<typeof mountRowsEditor> {
  return rowsEditor.replace(function () {
    return mountRowsEditor({ window: window, rows: document.getElementById("rows") as Element, addBar: document.querySelector(".add-row-bar"), ports: rowsEditorPorts });
  }, () => [() => forgetCaretScroll]);
}

export const stopRowsEditingFeature = rowsEditor.stop;

function undoCellStep(steps: readonly unknown[]): PlacedReplayStep | null {
  const doc = liveDocument.current();
  const placed = replayPlacement({ surface: "cells", dir: "undo", recorded: null, steps, rowExists: function (rowId) {
    if (!doc) throw new TypeError("An undo step was applied without a document");
    return doc.rows.some(function (r) { return r.id === rowId; });
  } });
  return placed?.kind === "step" ? placed.step : null;
}

export function cellCaretAfterStep(step: { readonly before?: unknown; readonly after?: unknown }): number {
  return caretAfterStep(decodeCell, step);
}

function placeCellCaret(cellStep: PlacedReplayStep | null, offset?: number): boolean {
  if (!cellStep) return false;
  const sel = '.cell-editable[data-id="' + cssAttr(cellStep.rowId) + '"][data-field="' + cellStep.key + '"]';
  const cell = document.querySelector<HTMLElement>((viewFlags().writerOpen() ? "#writer-doc " : "#rows ") + sel) || document.querySelector<HTMLElement>(sel);
  if (!cell) return false;
  cell.focus();
  if (offset !== undefined) setCellSelection(cell, offset);
  else placeCaretAtTextOffset(cell, cellCaretAfterStep(cellStep));
  return true;
}

function afterUndoApplied(steps: readonly unknown[], _dir: "undo" | "redo", offset?: number): void {
  const cellStep = undoCellStep(steps);
  undoGuard().whileApplying(renderProduction);
  undoOwner().settleAfterApply();
  if (writerReplayed(steps, offset)) return;
  placeCellCaret(cellStep, offset);
}

export function onRootInput(e: RootInput, insertion?: TextInsertion): void {
  const target = e.target as Element | null;
  const cellEl = target?.closest(".cell-editable");
  if (!cellEl) return;
  if (!isScriptCell(cellEl)) { noteDraftInput(cellEl); return; }
  const plain = currentPlainTags();
  plain?.noteInput(cellEl);
  maybeAutoTagShortcut(e as InputEvent, cellEl);
  if (plain?.draftingOccurrence(cellEl)) {
    plain.maybeOpen(e as InputEvent, cellEl);
    plain.refresh();
    return;
  }
  maybeDirectionShortcut(e as InputEvent, cellEl);
  maybeCueShortcut(e as InputEvent, cellEl);
  maybeLinkShortcut(e as InputEvent, cellEl);
  maybeCaptureBroll(e, cellEl);
  plain?.maybeOpen(e as InputEvent, cellEl);
  cellEditing().sync(cellEl, insertion);
  settleEndedComposition(e);
  afterScriptCellChange(cellEl);
  currentWhoList()?.maybeOpen(e as InputEvent, cellEl);
}

function afterScriptCellChange(cellEl: Element): void {
  if (!((typeof SPLITPAGE_TEST_HOOKS === "undefined" || SPLITPAGE_TEST_HOOKS) && timingMarks.marksOn)) { refreshScriptCell(cellEl); return; }
  if ((typeof SPLITPAGE_TEST_HOOKS === "undefined" || SPLITPAGE_TEST_HOOKS) && timingMarks.marksOn) performance.mark("measure:cell-refresh:start");
  try { refreshScriptCell(cellEl); }
  finally { if ((typeof SPLITPAGE_TEST_HOOKS === "undefined" || SPLITPAGE_TEST_HOOKS) && timingMarks.marksOn) performance.mark("measure:cell-refresh:end"); }
}

function refreshScriptCell(cellEl: Element): void {
  keepCaretInView(cellEl);
  scheduleProductionRefresh();
  scheduleBrollRefresh();
  scheduleWriterStats();
  focusMemory().unmutePrompt();
  scheduleUntaggedScan();
  updateTagGhost(cellEl);
  currentPlainTags()?.refresh();
}

const composition = owned<ReturnType<typeof mountComposition>>();

function scriptCellOf(target: EventTarget | null): CompositionCell | null {
  const cellEl = target && (target as Element).closest && (target as Element).closest(".cell-editable");
  return cellEl && isScriptCell(cellEl) && !currentPlainTags()?.draftingOccurrence(cellEl)
    ? { rowId: cellEl.getAttribute("data-id") as string, field: cellEl.getAttribute("data-field") as string }
    : null;
}

export function mountCompositionFeature(): ReturnType<typeof mountComposition> {
  return composition.replace(function () {
    return mountComposition({
      roots: editorRoots(),
      ports: {
        cellOf: scriptCellOf,
        epoch: function () { return liveSession().epoch(); },
        mark: function (cell) { return undoOwner().compositionMark(cell.rowId, cell.field); },
        dropEmptySince: (mark, cancelled) => undoOwner().dropEmptySince(mark, cancelled)
      }
    });
  });
}

export const stopCompositionFeature = composition.stop;

function settleEndedComposition(e: RootInput): void {
  const owner = composition.owner();
  if (owner) owner.settle(e as Event);
}

const titleRoutes = owned<ReturnType<typeof mountTitleRoutes>>();

export function mountTitlesFeature(): ReturnType<typeof mountTitleRoutes> {
  return titleRoutes.replace(function () {
    return mountTitleRoutes({
      main: document.getElementById("doc-title") as HTMLInputElement,
      writer: document.getElementById("writer-title") as HTMLInputElement,
      ports: {
        run: function (command) { return paintGuard().whileShown(function () { return runCommand(command); }); },
        current: function () {
          const doc = liveDocument.current();
          return doc ? doc.title || "" : null;
        },
        pageTitle: syncPageTitle,
        undo: undoControl,
        gesture: undoGesture,
        step: function (dir) { undoRoutes.owner()?.step(dir); }
      }
    });
  });
}

export const stopTitlesFeature = titleRoutes.stop;

const writerRoutes = owned<ReturnType<typeof mountWriterRoutes>>();

const writerRoutePorts: { -readonly [K in keyof WriterRoutePorts]: WriterRoutePorts[K] } = {
  format: inactiveWriter
};

export function mountWriterFeature(): ReturnType<typeof mountWriterRoutes> {
  return writerRoutes.replace(function () {
    return mountWriterRoutes({ window: window, bar: document.querySelector(".writer-bar") as HTMLElement, ports: writerRoutePorts });
  });
}

export const stopWriterFeature = writerRoutes.stop;

const editorFocusPorts: EditorFocusPorts = {
  isScriptCell: isScriptCell,
  blurSuppressed: function () { return undoGuard().applying() || paintingScreen(); },
  leftEditable: function () {
    hideTagGhost();
    currentPlainTags()?.cancel();
    currentWhoList()?.cancel();
    hideUntaggedPrompt();
    focusMemory().unmutePrompt();
  },
  blurredCell: function (cellEl) {
    if (currentPlainTags()?.finishEditing(cellEl)) return;
    if (nativeEditorActive()) return;
    const clean = sanitizeHtml(cellEl.innerHTML);
    if (clean !== storedHtmlFromDom(cellEl.innerHTML)) cellEl.innerHTML = clean;
    cellEditing().leave(cellEl);
    if (!undoGuard().applying()) anchorBrollInLeftCell(cellEl);
  },
  typeAtMarks: function (cellEl, data) {
    const marked: Element | null = typePendingMarks(cellEl, data);
    if (marked) return marked;
    return typeAtAnnotationEdge(cellEl, data);
  },
  typed: function (cellEl, data) { onRootInput({ target: cellEl, inputType: "insertText", data: data } as RootInput); },
  focusedRow: function (rowId) {
    focusMemory().focusedRow(rowId);
    document.querySelectorAll<HTMLElement>(".shoot-beat").forEach((cell) => {
      cell.classList.toggle("is-current", cell.dataset.row === rowId);
      if (cell.dataset.row === rowId) cell.setAttribute("aria-current", "true");
      else cell.removeAttribute("aria-current");
    });
  },
  selectionChanged: function (active) {
    forgetStalePendingMarks();
    if (active && active.classList && active.classList.contains("cell-editable")) {
      updateToolbarState(active);
    }
    currentPlainTags()?.refresh();
    currentWhoList()?.refresh();
    updateUntaggedPrompt();
  }
};

export const onRootFocusOut = editorBlur(editorFocusPorts);

const editorFocus = owned<{ readonly dispose: () => void }>();

export function mountFocusFeature(): { readonly dispose: () => void } {
  return editorFocus.replace(function () {
    const roots = editorRoots();
    return { dispose: mountEditorFocus({ rows: roots[0] as Element, doc: document, ports: editorFocusPorts }) };
  });
}

export const stopFocusFeature = editorFocus.stop;

const clipboardRoutes = owned<ReturnType<typeof mountClipboardRoutes>>();

const clipboardRoutePorts = {
  scriptCell: isScriptCell,
  copy: copyFromCell,
  afterCut: afterScriptCellChange,
  pasteBeats: pasteBeatsAt,
  pasteDraft: pasteIntoDraft,
  hasMedia: hasMediaFiles,
  readMedia: function (files: FileList | readonly File[], html: string) {
    return readClipboardFiles(files, compressImageFile, { frame: videoFirstFrame, grant: videoFiles.grant, path: desktopVideo.pathOf }, html);
  },
  capture: captureOperation,
  stillOwns: stillOwns,
  notAdded: showPictureNotAdded,
  refused: showNotAttached,
  placeOf: capturePastePlace,
  restorePlace: restorePastePlace,
  findCell: function (rowId: string, field: string) {
    return document.querySelector('#rows .cell-editable[data-id="' + cssAttr(rowId) + '"][data-field="' + field + '"]');
  },
  insertNow: function (cellEl: Element, html: string, text: string, extra: ScriptClipboardExtra | null, fromPaste: boolean) { insertIntoScriptCellNow(cellEl, html, text, extra, fromPaste); }
};

export function mountClipboardFeature(): ReturnType<typeof mountClipboardRoutes> {
  return clipboardRoutes.replace(function () {
    return mountClipboardRoutes({ window: window, roots: editorRoots(), ports: clipboardRoutePorts });
  });
}

export const stopClipboardFeature = clipboardRoutes.stop;

function insertIntoScriptCell(cellEl: Element, html: string, text: string, files: FileList | readonly File[] | null | undefined): void {
  const clipboard = clipboardRoutes.owner();
  if (clipboard) clipboard.insert(cellEl, html, text, files);
}

function attachSoloFiles(cellEl: Element, extra: ScriptClipboardExtra): PasteOutcome {
  const id = cellEl.getAttribute("data-id") ?? "";
  const rowIndex = numberedDocument.current()?.rows.findIndex(row => row.id === id) ?? -1;
  const pictureShas = extra.attach.flatMap(item => item.kind === "image" && item.ref?.sha256 ? [item.ref.sha256] : []);
  if (pictureShas.length) void pictures.persist(pictureShas);
  let attached: PasteAttached | null = null;
  const result = nativeEditorRecords()?.gallery(id, "", row => {
    const count = attachToGallery(row, extra.attach);
    attached = count;
    return !!(count.pictures || count.videos || count.files);
  });
  return { done: !!result && result !== RECORD_REFUSED, attached, rowIndex, cellEl, lost: 0, movedComments: false };
}

function insertIntoScriptCellNow(cellEl: Element, html: string, text: string, extra: ScriptClipboardExtra | null, fromPaste: boolean): void {
  if (screenIsStale()) {
    showToast("Could not paste — press Redraw first.", "error");
    return;
  }
  const before = sharedSession() ? undoOwner().last() : notifiedUndo.last();
  const soloNative = !fromPaste && nativeEditorActive() && !sharedSession();
  if (soloNative && !extra) return;
  const soloFiles = soloNative && !!extra;
  const res: PasteOutcome = soloFiles ? attachSoloFiles(cellEl, extra) : pasteIntoCell(cellEl, html, text, extra, fromPaste);
  if (!res.done) return;
  const lost = res.lost + (extra ? extra.lost : 0);
  if (lost) showToast((lost === 1 ? "A picture" : lost + " pictures") + " couldn't be added — only a link to it was copied. Save it, then paste or drop the file.", "warn");
  const refused = extra ? extra.refused : [];
  if (refused.length) showToast(notAttachableText(refused), "warn");
  if (res.attached) {
    const attachedRowId = cellEl.getAttribute("data-id");
    announceAttached(res.attached, res.rowIndex, before);
    if (res.attached.links && res.attached.links.length) {
      const entry = undoOwner().last();
      thumbnailsAfterPaste(attachedRowId, res.attached.links, entry === before ? null : entry);
    }
    const taken = res.attached.paths || [];
    const located = (extra ? extra.attach : []).flatMap(function (item) {
      return (item.kind === "videoFile" || item.kind === "file") && item.path && taken.includes(item.path)
        ? [{ name: item.name, size: item.size, path: item.path }] : [];
    });
    if (attachedRowId && (res.attached.videos || res.attached.files) && located.length) {
      const entry = soloFiles ? null : undoOwner().last();
      offerBundleAfterDrop(attachedRowId, located, entry === before ? null : entry);
    }
  }
  if (res.movedComments) {
    syncAnchorResolvedClasses(numberedDocument.current(), document);
    captureReplyDrafts();
    renderComments();
  }
  if (!soloFiles) afterScriptCellChange(res.cellEl);
}

function announceAttached(attached: PasteAttached, rowIndex: number, before: unknown): void {
  function n(count: number, one: string): string { return count === 1 ? one : count + " " + one + "s"; }
  const row = numberedDocument.current()?.rows[rowIndex];
  const beat = numberedDocument.numbering().beats[row?.id ?? ""]?.full ?? "";
  function listed(parts: readonly string[]): string {
    return parts.length > 1 ? parts.slice(0, -1).join(", ") + " and " + parts[parts.length - 1] : parts[0] || "";
  }
  const had = attached.had ? ([[attached.had.pictures, "picture"], [attached.had.videos, "video"], [attached.had.files, "file"]] as const)
    .filter(function (p) { return p[0] > 0; }) : [];
  const hadCount = had.reduce(function (sum, p) { return sum + p[0]; }, 0);
  if (attached.full) showToast(galleryFullText(beat, row), "warn");
  const parts = ([[attached.pictures, "picture"], [attached.videos, "video"], [attached.files || 0, "file"]] as const)
    .filter(function (p) { return p[0] > 0; }).map(function (p) { return n(p[0], p[1]); });
  if (!parts.length) {
    if (!hadCount) return;
    const these = hadCount === 1 ? "this " + (had[0] as readonly [number, string])[1]
      : had.length === 1 ? "these " + n(hadCount, (had[0] as readonly [number, string])[1])
        : "these " + listed(had.map(function (p) { return p[1] + "s"; }));
    showToast("Beat " + beat + " already has " + these, "ok");
    return;
  }
  const what = listed(parts);
  const msg = what.charAt(0).toUpperCase() + what.slice(1) + " added to beat " + beat + (hadCount ? " · " + hadCount + " already there" : "");
  const entry = sharedSession() ? undoOwner().last() : notifiedUndo.last();
  if (!entry || entry === before) { showToast(msg, "ok"); return; }
  const route = sharedUndoRoute();
  showActionToast(msg, "ok", "Undo", function () {
    if (route === sharedUndoRoute()) undoRoutes.owner()?.undoIfLatest(entry);
  });
}

export function onRootPaste(e: ClipboardEvent): void {
  const clipboard = clipboardRoutes.owner();
  if (clipboard) clipboard.paste(e);
}

const videoPopover = owned<ReturnType<typeof mountVideoPopover>>();

export function mountVideoFeature(): ReturnType<typeof mountVideoPopover> {
  return videoPopover.replace(function () {
    return mountVideoPopover({ window: window, ports: { confirm: confirmVideo, cancel: cancelVideo } });
  }, function (owner) {
    return [function () { return routeRootClick("video", function (e) { return owner.click(e); }); }];
  });
}

export const stopVideoFeature = videoPopover.stop;

export function onRootKeydown(e: KeyboardEvent): void {
  if (rowMenuKeydown(e)) return;
  const toolbar = editorToolbar.owner();
  if (toolbar && toolbar.keydown(e)) return;
  const video = videoPopover.owner();
  if (video && video.keydown(e)) return;
  const target = e.target as Element | null;
  const cellEl = target?.closest(".cell-editable");
  if (!cellEl) return;
  if (!isScriptCell(cellEl) && onDraftUndoKey(e, cellEl)) return;
  const undoOwner = undoRoutes.owner();
  if (!e.isComposing && undoGesture(e)) currentPlainTags()?.finishEditing(cellEl);
  if (undoOwner && undoOwner.key(e)) return;
  if (currentWhoList()?.keydown(e, cellEl)) { hideTagGhost(); return; }
  if (!e.isComposing && e.keyCode !== 229) {
    const plainTag = currentPlainTags();
    if (typedTagListKeydown(e, shownTagGhost()?.cellEl === cellEl, tagGhostKeys)) return;
    if (plainTag && plainTag.isOpen(cellEl) && plainTagKeydown(e, plainTag, hideTagGhost)) return;
    if (((e.key === "Escape" && (plainTag?.finishEditing(cellEl, true) || plainTag?.finishEditing())) ||
      (e.key === "Enter" && plainTag?.finishEditing(cellEl)))) { e.preventDefault(); e.stopPropagation(); return; }
    const suggestion = shownUntaggedSuggestion();
    if (e.key === "Tab" && !shownTagGhost() && suggestion && suggestion.cellEl === cellEl) {
      if (acceptUntaggedMention()) { e.preventDefault(); return; }
    }
    if (dismissesTagGhost(e.key)) {
      hideTagGhost();
    }
    if (e.key === "Escape" && shownUntaggedSuggestion()) {
      e.preventDefault();
      focusMemory().mutePrompt(cellEl);
      hideUntaggedPrompt();
    }
  }
  const mod = e.ctrlKey || e.metaKey;
  if (e.key === "Enter" && e.altKey && !mod && isScriptCell(cellEl)) {
    e.preventDefault();
    hideTagGhost();
    cellEditing().sync(cellEl);
    splitCellField(cellEl);
    return;
  }
  if ((e.key === "ArrowUp" || e.key === "ArrowDown") && e.altKey && !mod && isScriptCell(cellEl)) {
    e.preventDefault();
    cellEditing().sync(cellEl);
    const mvId = cellEl.getAttribute("data-id");
    const mvField = cellEl.getAttribute("data-field");
    const mvOffset = caretTextOffset(cellEl);
    if (swapAdjacentRows(mvId, e.key === "ArrowUp" ? -1 : 1)) {
      const moved = numberedDocument.current();
      if (moved && mvId) sceneView().reveal(moved, mvId);
      if (!viewFlags().writerOpen()) focusRowField(mvId, mvField, mvOffset);
      renderProduction();
    }
    return;
  }
  if (e.key === "Enter" && mod && isScriptCell(cellEl)) {
    e.preventDefault();
    hideTagGhost();
    cellEditing().sync(cellEl);
    addRowAtCaret(cellEl);
    return;
  }
  if (e.key === "Enter") {
    e.preventDefault();
    const broken: Element = insertLineBreak(cellEl);
    cellEditing().sync(broken);
    return;
  }
  if (toolbar) toolbar.formatKey(e, cellEl);
}
