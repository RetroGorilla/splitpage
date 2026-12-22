import { randomHexBytes, randomIds } from "../../adapters/identity/ids.ts";
import type { NativeNarrationSeams } from "../../adapters/collab/native/reader.ts";
import type { openNativeSession } from "../../adapters/collab/native/session.ts";
import type { NativeEditStamp, NativeTextPlacement, NativeTextRange, NativeUndoPoint, NativeUndoSelection, NativeUndoSelectionInput } from "../../adapters/collab/native/text-commands.ts";
import type { CellRange } from "../../application/editing/cell-editing.ts";
import type { ReportPort } from "../../application/session/ports.ts";
import type { DocumentView } from "../../application/session/document-session.ts";
import type { SharedDocumentSession } from "../../application/session/shared-session.ts";
import { addBeatCommand, isBlankBeat, swapBeatsCommand } from "../../application/commands/rows.ts";
import { hasMediaFiles, notAttachableText, videoLinksInText } from "../../features/clipboard/cell-clipboard.ts";
import { galleryAddedText, galleryFullText, rowSlots, rowVideoLinks } from "../../core/document/gallery.ts";
import { sceneBeforeBeat, sceneForBeat, scenesInOrder, storedSceneName } from "../../core/document/scenes.ts";
import type { SceneDocument } from "../../core/document/scenes.ts";
import { titleInsertion } from "../../core/document/file-title.ts";
import { enterSharedDocument } from "../../core/migrate.ts";
import { brollInCell, brollMarkerLines, brollNameJoins } from "../../core/production/broll.ts";
import { backspaceAt, beatPos, comparePos, deleteForwardAt, enterAt, enterInHeading, FLOW_REFUSALS, HEADING_MARKER, headingPos, inlineMarkdown, isCollapsed, joinWithPrevious, lineBreakAt, orderedRange, pasteText, replaceRange, SCENE_NAME_MAX, setMarkAcross, startsParagraph, withinOneBeat } from "../../core/flow/flow.ts";
import type { FlowDoc, FlowOutcome, FlowPorts, FlowPos, FlowRange } from "../../core/flow/flow.ts";
import { setVisualForRange } from "../../core/flow/visual.ts";
import { cueShortcutRange } from "../../core/text/cues.ts";
import { directionRangeAt, directionShortcut, directionShortcutAt, directionToggleRange } from "../../core/text/directions.ts";
import { autoLinkBefore, autoLinkCell } from "../../core/text/links.ts";
import { breakLine, clampRange, deleteRange, firstReplacementMarks, linkThroughout, markThroughout, replaceText, sliceCell, typingMarks, wholeTags } from "../../core/text/edits.ts";
import { cellLength, cleanText, holdsMedia, projection, sameCell, withTagStack } from "../../core/text/runs.ts";
import type { Marks, Run } from "../../core/text/runs.ts";
import { isRuledTagCategory, isTagPlaceName } from "../../core/document/tags.ts";
import { cappedText } from "../../core/document/text-policy.ts";
import { brollSeedOf } from "../../application/production/broll-records.ts";
import { newBrollShot } from "../../core/document/broll.ts";
import { brollAnchoring } from "./ports/preferences.ts";
import { text as portText } from "./ports/text.ts";
import type { DocumentShot, DocumentTag } from "../../core/document/validated.ts";
import type { ProductionIndexOwner } from "../../core/production/index.ts";
import { registryEntryOf } from "../../core/production/records.ts";
import { isBlankTagName, tagOccurrences } from "../../core/production/tags.ts";
import { tagPickOutcome } from "../../core/production/tag-field.ts";
import { endAfterTaggingAll, nameRunAround, tagsKeptAround, tagWordAtCaret } from "../../core/production/tag-word.ts";
import type { NativePlainMark, NativeVisualLabel } from "../../adapters/collab/native/format-commands.ts";
import { pasteBeatsAt } from "../../features/clipboard/beat-select.ts";
import { copyFlowClipboard, hasFlowClipboardData } from "../../features/clipboard/flow-clip.ts";
import { domKeys, domToPos, posToDom, readSelection } from "../../features/common/cell-dom.ts";
import { openLinkPopover } from "../../features/common/link-popover.ts";
import { caretOutOfLinkEnd } from "../../features/common/caret.ts";
import { cellSelection, setCellSelection } from "../../features/common/cell-selection.ts";
import { ensureCaretSpots, htmlWithoutSpots, passCaretSpot } from "../../features/common/dom.ts";
import { placeDropCaret } from "../../features/rows/editor.ts";
import { cueShortcutHint, DIRECTION_HINT, invalidateRowPaint, linkShortcutHint, marksForTyping, noteFieldPainted, renderRow, togglePendingMark, updateToolbarState } from "../../features/rows/render.ts";
import { plainTagPhrase } from "../../features/tags/plain-tag-text.ts";
import { repaintTagFieldTrigger, showTagFieldOpen, TAG_REFUSAL_NOTICE, tagPickMemory } from "../../features/tags/plain-tags.ts";
import { hideTagGhost, maybeAutoTagShortcut, scheduleUntaggedScan, tagEveryMention, tagGhost, tagGhostKeys, tagOneOccurrence, updateTagGhost } from "../../features/tags/production-tags.ts";
import type { SharedTagChange, SharedTagChangeResult, TypedTagPick } from "../../features/tags/ports.ts";
import { typedTagListKeydown } from "../../features/common/tag-completion-keys.ts";
import { startSharedTagDraft } from "../../features/tags/shared-tag-draft.ts";
import { openTagField } from "../../features/tags/tag-field.ts";
import type { TagFieldHandle, TagFieldPick } from "../../features/tags/tag-field.ts";
import { undoGesture } from "../../features/undo/routes.ts";
import { migrateRows } from "../document-ports.ts";
import { scriptCellOf } from "../richtext.ts";
import type { NativeWriterEdit } from "../../adapters/collab/native/writer-edit.ts";
import type { NativeEditorRecords } from "./native-shared-records.ts";
import { readSharedCellPaste, readSharedWriterPaste, separatePastedPlaces, sharedPastedRecords, writeSharedTextCopy, writeSharedTextCut, writeSharedWriterCut } from "./native-shared-clipboard.ts";
import { guardUnload } from "../startup/page-lifetime.ts";
import { narrationAt, narrationSurfaceOf, shownNarrationSurface, splitNarration, visualTextSurface, writerNarration, writerSelectionCells } from "./native-narration-surfaces.ts";
import { currentRowsRender } from "./render.ts";
import { focusMemory, paintGuard, rowDrag } from "./editor-owners.ts";
import type { NativeTextSurface } from "./native-narration-surfaces.ts";
import { awaitsNativeCaret } from "./native-switch-caret.ts";
import { documentReader } from "./ports/document.ts";
import { productionOwner } from "./ports/production.ts";
import { currentPlainTags } from "./plain-tags.ts";
import { text as textServices } from "./ports/text.ts";
import { notices } from "./ports/effects.ts";
import { NATIVE_REMOVED_TYPING, NATIVE_SPLIT_TYPING } from "./ports/shared-command-notices.ts";
import { keepCaretInView, readScriptMedia } from "./editor.ts";
import { thumbnailsAfterPaste } from "./gallery.ts";
import { offerGalleryUndo } from "../../features/gallery/overlay.ts";
import { titleCommand } from "../../application/commands/title.ts";
import { editAllowed, sessionStamps, sharedSession } from "./session-owner.ts";
import { sharedUndoRoute } from "./undo.ts";
import { repaintWriterAfterPublish, stepWriterHistory, writerControls, writerFlowPorts } from "./writer.ts";
import { currentWhoList } from "./who-list.ts";
import { writerEditPlan } from "./native-writer-edit.ts";

interface NativeInputPorts {
  readonly preparePictures?: NativeEditorRecords["preparePictures"];
  readonly native: Pick<ReturnType<typeof openNativeSession>, "commands" | "document" | "readRow" | "endTypingGroup" | "endDeletionGroup" | "narrationCaret" | "narrationHtml" | "narrationOffset" | "narrationPlace" | "projectedCaret" | "visualCaret" | "visualPoint" | "visualSeams" | "trackNarrationPaint" | "trackNarrationPeerSelection" | "trackVisualPeerSelection" | "titleOffset" | "trackTitlePaint" | "resolveTextSelection" | "captureTextIdentity" | "captureCompositionCaret" | "usesInlineJoins" | "captureJoinedRange" | "captureTagMentions" | "anchorProjectedCaret" | "isClosingOrClosed" | "subscribe" | "revision" | "hasBeatMarker" | "brollClaimState" | "latestUndoEntry" | "undoMarks">;
  readonly session: Pick<SharedDocumentSession, "admit" | "refuse" | "run" | "subscribe">;
  readonly editAttribution: () => NativeEditStamp;
  readonly now?: () => number;
  readonly report: ReportPort;
  readonly paintIsCurrent?: () => boolean;
  readonly paintedJoinSeams?: (beat: string) => NativeNarrationSeams | null;
  readonly publish?: (buffered?: Pick<Draft, "cell" | "beat" | "field">) => void;
}

const EDITABLE = "#rows .cell-editable, #writer-doc, .wr-flow-visual-text, #doc-title, #writer-title";
const UNDO_SURFACES = "#rows .cell-editable, #writer-doc, .wr-flow-visual-text";
const ROW_MENU_BUTTON = '#rows [data-action="row-menu"]';
const HISTORY = /^history(Undo|Redo)$/;
const FORMAT_MARKS = new Map<string, NativePlainMark>([
  ["bold", "b"], ["italic", "i"], ["underline", "u"], ["strikeThrough", "s"], ["highlight", "hl"], ["direction", "dir"]
]);
const EVENTS = ["beforeinput", "input", "compositionstart", "compositionupdate", "compositionend", "copy", "paste", "cut", "drop", "keydown", "click", "pointerdown", "focusin", "focusout"] as const;
const UNSUPPORTED = "native-input-unavailable";
const STALE = "native-selection-stale";
const PENDING = "native-input-pending";
const BATCH_MS = 32;
const BATCH_UNITS = 256;
// why: the old shared backend starts a new undo step after a pause of one second between typing records
const GROUP_PAUSE_MS = 1000;

type RelativePoint = NativeTextRange["from"];
type TrackedPaint = ReturnType<NativeInputPorts["native"]["trackNarrationPaint"]>;

interface SelectionCapture {
  readonly pasteRevision?: number | undefined;
  readonly indices: NativeTextPlacement;
  inserted?: readonly [RelativePoint | null, RelativePoint | null];
  removed?: "written" | "discarded" | "refused";
  moved?: string;
}

interface MoveEndpoint {
  readonly cell: Element;
  readonly offset: number;
}

interface WriterHeadingTarget extends CellRange {
  readonly beat: string;
}

interface Draft {
  queuedPaste?: string;
  readonly beat: string;
  readonly moved?: { readonly focused: boolean };
  readonly cell: Element;
  readonly surface: NativeTextSurface;
  readonly field: "audioText" | "visualText" | "title";
  range: NativeTextRange | null;
  readonly deletion: { readonly direction: -1 | 1; readonly at: number } | null;
  readonly before: NativeUndoSelectionInput | null;
  readonly after: NativeTextRange | null;
  endsGroup: boolean;
  readonly selection: CellRange;
  readonly html: string;
  readonly marks: Marks;
  composing: boolean;
  readonly composition: boolean;
  readonly startsWord?: boolean;
  compositionIdentity?: (() => boolean) | null;
  compositionCaret?: ReturnType<NativeInputPorts["native"]["captureCompositionCaret"]>;
  readonly joinedComposition?: NonNullable<ReturnType<NativeInputPorts["native"]["captureJoinedRange"]>>;
  readonly paint: TrackedPaint | null;
  text: string;
  units: number;
  previewCaret: number;
}

const titleTextSurface: NativeTextSurface = Object.freeze({
  cellAt: (target: Element) => target instanceof HTMLInputElement && (target.id === "doc-title" || target.id === "writer-title") ? target : null,
  cell: () => document.getElementById(writerControls()?.writerFlowControl() ? "writer-title" : "doc-title"),
  painted: () => true,
  mayRestore: (old: Element, fresh: Element) => document.activeElement === document.body || document.activeElement === old || document.activeElement === fresh,
  place: (cell: HTMLElement, _beat: string, anchor: number, head: number) => {
    if (!(cell instanceof HTMLInputElement)) return;
    cell.focus({ preventScroll: true });
    cell.setSelectionRange(Math.min(anchor, head), Math.max(anchor, head), anchor > head ? "backward" : "forward");
  }
});

function titleInputOf(cell: Element | null): HTMLInputElement | null {
  return cell instanceof HTMLInputElement && (cell.id === "doc-title" || cell.id === "writer-title") ? cell : null;
}

function titleSelection(input: HTMLInputElement): CellRange | null {
  return input.selectionStart !== null && input.selectionEnd !== null
    ? { from: input.selectionStart, to: input.selectionEnd } : null;
}

function readCellSelection(cell: Element): CellRange | null {
  return cell instanceof HTMLInputElement ? titleSelection(cell) : cellSelection(cell);
}

const titleGraphemes = typeof Intl.Segmenter === "function" ? new Intl.Segmenter() : null;
const titleWords = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "word" }) : null;

function stepCodePoint(value: string, at: number, dir: -1 | 1): number {
  if (dir === -1) {
    if (at <= 0) return 0;
    return at >= 2 && /[\ud800-\udbff]/.test(value.charAt(at - 2)) && /[\udc00-\udfff]/.test(value.charAt(at - 1)) ? at - 2 : at - 1;
  }
  if (at >= value.length) return value.length;
  return at + 1 < value.length && /[\ud800-\udbff]/.test(value.charAt(at)) && /[\udc00-\udfff]/.test(value.charAt(at + 1)) ? at + 2 : at + 1;
}

function graphemeRange(value: string, at: number, dir: -1 | 1): CellRange {
  const previous = dir === -1 ? stepCodePoint(value, at, -1) : at;
  // why: the browser's Backspace removes a combining mark alone, but variation selectors and keycaps with their emoji
  if (dir === -1 && /^\p{M}$/u.test(value.slice(previous, at)) && !/[\u{FE00}-\u{FE0F}\u{20E3}\u{E0100}-\u{E01EF}]/u.test(value.slice(previous, at))) return { from: previous, to: at };
  const part = titleGraphemes?.segment(value).containing(dir === -1 ? at - 1 : at);
  if (part) return { from: part.index, to: part.index + part.segment.length };
  const boundary = stepCodePoint(value, at, dir);
  return { from: Math.min(at, boundary), to: Math.max(at, boundary) };
}

function stepAsciiWord(value: string, at: number, dir: -1 | 1): number {
  let index = at;
  if (dir === -1) {
    while (index > 0 && /\s/.test(value.charAt(index - 1))) index--;
    const word = index > 0 && /\w/.test(value.charAt(index - 1));
    while (index > 0 && !/\s/.test(value.charAt(index - 1)) && /\w/.test(value.charAt(index - 1)) === word) index--;
    return index;
  }
  while (index < value.length && /\s/.test(value.charAt(index))) index++;
  const word = index < value.length && /\w/.test(value.charAt(index));
  while (index < value.length && !/\s/.test(value.charAt(index)) && /\w/.test(value.charAt(index)) === word) index++;
  return index;
}

function stepWord(value: string, at: number, dir: -1 | 1): number {
  if (!titleWords) return stepAsciiWord(value, at, dir);
  const parts = titleWords.segment(value);
  const adjacent = (index: number) => parts.containing(dir === -1 ? index - 1 : index);
  const edge = (part: Intl.SegmentData) => dir === -1 ? part.index : part.index + part.segment.length;
  const isSpace = (part: Intl.SegmentData) => /^\s+$/.test(part.segment);
  const skipSpace = (index: number) => {
    for (let part = adjacent(index); part && isSpace(part); part = adjacent(index)) index = edge(part);
    return index;
  };
  const first = adjacent(at);
  // why: Windows Ctrl+Delete runs to the next word's start, so it keeps the spaces after a word only at the title's end
  if (dir === 1 && first && isSpace(first)) return skipSpace(at);
  if (dir === -1) at = skipSpace(at);
  let part = adjacent(at);
  if (!part) return at;
  at = edge(part);
  if (!part.isWordLike) for (part = adjacent(at); part && !part.isWordLike && !isSpace(part); part = adjacent(at)) at = edge(part);
  if (dir === -1) return at;
  const next = skipSpace(at);
  return next < value.length ? next : at;
}

function titleInputRange(input: InputEvent, el: HTMLInputElement): CellRange | "boundary" | null {
  const selection = titleSelection(el);
  if (!selection) return null;
  if (selection.from !== selection.to || !input.inputType.startsWith("delete")) return selection;
  const { from } = selection, value = el.value;
  if (input.inputType === "deleteContentBackward") return from > 0 ? graphemeRange(value, from, -1) : "boundary";
  if (input.inputType === "deleteContentForward") return from < value.length ? graphemeRange(value, from, 1) : "boundary";
  if (input.inputType === "deleteWordBackward") return from > 0 ? { from: stepWord(value, from, -1), to: from } : "boundary";
  if (input.inputType === "deleteWordForward") return from < value.length ? { from, to: stepWord(value, from, 1) } : "boundary";
  if (input.inputType === "deleteSoftLineBackward" || input.inputType === "deleteHardLineBackward") return from > 0 ? { from: 0, to: from } : "boundary";
  if (input.inputType === "deleteSoftLineForward" || input.inputType === "deleteHardLineForward") return from < value.length ? { from, to: value.length } : "boundary";
  return null;
}

function insideDraft(draft: Draft, cell: Element, { from, to }: CellRange): boolean {
  return draft.cell === cell && from >= draft.selection.from && to <= draft.selection.from + draft.text.length;
}

function reviseDraft(draft: Draft, selection: CellRange, text: string): void {
  const from = selection.from - draft.selection.from, to = selection.to - draft.selection.from;
  draft.text = draft.text.slice(0, from) + text + draft.text.slice(to);
  draft.units += Math.max(text.length, to - from);
  draft.previewCaret = selection.from + text.length;
}

function protectedRanges(cell: Element): CellRange[] {
  return Array.from(cell.querySelectorAll('[contenteditable="false"]')).flatMap(atom => {
    const parent = atom.parentNode as Node, index = Array.prototype.indexOf.call(parent.childNodes, atom) as number;
    const from = domToPos(cell, parent, index), to = domToPos(cell, parent, index + 1);
    return from !== null && to !== null ? [{ from, to }] : [];
  });
}

// why: beside a break, a tag or a caret spot the browser's own delete range can hold nothing or two things at once
function caretDeletion(cell: Element, at: number, dir: -1 | 1, from: number | null, to: number | null): CellRange | null {
  if (!cell.querySelector('br, [contenteditable="false"]') && !cell.textContent.includes("\u200b")) return null;
  const first = dir === -1 ? at - 1 : at, atoms = protectedRanges(cell);
  const atom = atoms.find(range => range.from <= first && first < range.to);
  if (atom) return atom;
  const keys = domKeys(cell);
  if (first < 0 || first >= keys.length) return null;
  const plain = from !== null && to !== null && from < to && at === (dir === -1 ? to : from)
    && keys.slice(from, to).every(key => key.length === 1 && key !== "\n") && atoms.every(range => to <= range.from || from >= range.to);
  return plain ? { from, to } : graphemeRange(keys.map(key => key.length === 1 ? key : "\ufffc").join(""), at, dir);
}

function inputRange(input: InputEvent, cell: Element): CellRange | null {
  const selection = cellSelection(cell);
  if (!selection) return null;
  const range = input.getTargetRanges?.()[0];
  if (!range) return input.inputType.startsWith("delete") && selection.from === selection.to ? null : selection;
  const from = domToPos(cell, range.startContainer, range.startOffset), to = domToPos(cell, range.endContainer, range.endOffset);
  if (selection.from === selection.to) {
    // why: the browser may name the far side of a break or beat edge, though the letter belongs at the caret shown
    if (input.inputType === "insertText" && range.collapsed) return selection;
    const direction = input.inputType === "deleteContentBackward" ? -1 : input.inputType === "deleteContentForward" ? 1 : null;
    const deletion = direction && caretDeletion(cell, selection.from, direction, from, to);
    if (deletion) return deletion;
  }
  if (from === null || to === null) return null;
  if (input.inputType === "insertText" && (from !== selection.from || to !== selection.to)) return null;
  return { from, to };
}

function compositionSelection(cell: Element, { from, to }: CellRange): Run[] {
  if (from === to) return [];
  return cell instanceof HTMLInputElement ? [{ text: cell.value.slice(from, to), marks: {} }]
    : sliceCell(scriptCellOf(cell.innerHTML), from, to);
}

function touchesProtectedText(cell: Element, { from, to }: CellRange, replacing = false): boolean {
  return protectedRanges(cell).some(({ from: start, to: end }) => from < end && to > start && !(replacing && from <= start && to >= end));
}

function preview(cell: Element, { from, to }: CellRange, text: string): void {
  if (cell instanceof HTMLInputElement) {
    cell.value = cell.value.slice(0, from) + text + cell.value.slice(to);
    const caret = from + text.length;
    cell.setSelectionRange(caret, caret);
    return;
  }
  const keyword = from === to && !sharedSession() && currentPlainTags()?.isOpen(cell) ? cell.querySelector(".plain-tag-keyword") : null;
  const tail = keyword?.nextSibling;
  const at = tail instanceof Text && domToPos(cell, tail, 0) === from
    ? { node: tail, offset: tail.data.startsWith("\u200b") ? 1 : 0 } : null;
  const start = at ?? posToDom(cell, from), end = at ?? posToDom(cell, to), range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  if (start.node === end.node && start.node instanceof Text) {
    start.node.replaceData(start.offset, end.offset - start.offset, text);
    range.setStart(start.node, start.offset + text.length);
  } else {
    range.deleteContents();
    if (text) {
      const inserted = document.createTextNode(text);
      range.insertNode(inserted);
      range.setStartAfter(inserted);
    }
  }
  range.collapse(true);
  const selection = document.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

function textTransfer(data: DataTransfer | null): data is DataTransfer {
  return !!data && !data.files?.length && !data.types.includes("application/x-splitpage-scenes") &&
    (data.types.includes("text/plain") || data.types.includes("text/html"));
}

function clipboardText(data: DataTransfer | null): string {
  if (!textTransfer(data)) return "";
  return data.getData("text/plain").replace(/\r\n?/g, "\n");
}

function editingKey(key: KeyboardEvent): boolean {
  const mod = key.ctrlKey || key.metaKey;
  return key.key === "Enter" || mod && /^[biuyz]$/i.test(key.key)
    || key.altKey && (key.key === "ArrowUp" || key.key === "ArrowDown");
}

function movesSelection(key: KeyboardEvent): boolean {
  return key.key.startsWith("Arrow") || /^(Home|End|PageUp|PageDown|Tab)$/.test(key.key)
    || (key.ctrlKey || key.metaKey) && /^a$/i.test(key.key);
}

function moveDirection(key: KeyboardEvent): -1 | 1 | null {
  if (!key.altKey || key.ctrlKey || key.metaKey) return null;
  return key.key === "ArrowUp" ? -1 : key.key === "ArrowDown" ? 1 : null;
}

function formattingMark(event: Event, button: Element | null, key: KeyboardEvent | null): NativePlainMark | undefined {
  if (button) return FORMAT_MARKS.get(button.getAttribute("data-cmd") ?? "");
  if (key && (key.ctrlKey || key.metaKey) && !key.altKey) {
    const mark = key.key.toLowerCase();
    return mark === "b" || mark === "i" || mark === "u" ? mark : undefined;
  }
  if (event.type !== "beforeinput" || !event.cancelable || (event as InputEvent).isComposing) return undefined;
  const type = (event as InputEvent).inputType;
  return type.startsWith("format") ? FORMAT_MARKS.get(type.charAt(6).toLowerCase() + type.slice(7)) : undefined;
}

function insertPlacement(doc: SceneDocument, id: string, side: "above" | "below") {
  const at = doc.rows.findIndex(row => row.id === id);
  if (at < 0) return null;
  const scene = sceneForBeat(doc, id)?.id ?? null;
  const next = doc.rows[at + (side === "above" ? -1 : 1)]?.id;
  const heading = side === "above" ? sceneBeforeBeat(doc, id) : next ? sceneBeforeBeat(doc, next) : undefined;
  return { scene, neighbour: heading?.id ?? next ?? null, kind: heading ? "heading" : "beat" };
}

export function sameNativeInsertPlacement(shown: SceneDocument | null, live: SceneDocument, beat: string, side: "above" | "below"): boolean {
  const before = shown && insertPlacement(shown, beat, side), after = insertPlacement(live, beat, side);
  return !!before && !!after && before.scene === after.scene && before.neighbour === after.neighbour && before.kind === after.kind;
}

export function mountNativeSharedInput({ native, session, preparePictures, editAttribution, now = Date.now, report, paintIsCurrent = () => false,
  paintedJoinSeams = () => null, publish = () => {} }: NativeInputPorts) {
  let cutNonce: string | null = null;
  let draft: Draft | null = null, stopped: string | null = null, uncertain = false;
  let insertMenuSelection: ReturnType<typeof captureInsertMenuSelection> | null = null;
  let lastWriterEnterRefusal: string | null = null;
  let imeTarget: Element | null = null;
  let compositionRefused = false, fullRefused = false;
  let refusedJoinComposition: (Pick<Draft, "cell" | "selection" | "html"> & { readonly revision: number | null }) | null = null;
  let composingInside: Pick<Draft, "cell" | "selection" | "html"> | null = null;
  let composingText = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let placement: { readonly buffered: Draft; readonly caret: RelativePoint | number } | null = null;
  let lastWrite: number | null = null;
  let stopWriterPaint: (() => void) | null = null;
  let closeLink: (() => void) | null = null;
  let tagField: {
    readonly beat: string;
    readonly cell: HTMLElement;
    readonly handle: TagFieldHandle;
    readonly restore: () => void;
    readonly repaint: () => void;
  } | null = null;
  const typedTag = startSharedTagDraft<NativeTextRange, NativeUndoSelectionInput>({
    document: { current: () => enterSharedDocument(native.document()) },
    text: textServices,
    surface: visualTextSurface,
    anchorKeyword: visualRange,
    resolveKeyword: anchor => {
      const row = native.visualPoint(anchor.target.beat, 0)?.row;
      return row ? shownVisualSelection(native.resolveTextSelection(anchor), row) : null;
    },
    trackPeerSelection: native.trackVisualPeerSelection,
    prepareEdit: structureCaret,
    onAccepted: labelVisual
  });
  let headingComposition: { readonly emptyRange?: FlowRange; readonly id: string; readonly range: NativeTextRange; readonly before: NativeUndoSelectionInput } | null = null;
  const emptiedHeadings = new Map<string, { readonly stored: string; readonly first: string; readonly above: string | null; readonly range: NativeTextRange }>();
  let emptyWriter: {
    readonly paint: () => void;
    readonly composing: () => boolean;
    readonly hasText: () => boolean;
    readonly commit: (quiet?: boolean) => string | null;
    readonly abandon: () => void;
    readonly dispose: () => void;
  } | null = null;
  const movePaint = new Map<Element, TrackedPaint>();
  const brollSteps = new Map<number, string>();
  const heldBroll = new Set<string>();
  let titleTrack: { readonly input: HTMLInputElement; readonly paint: ReturnType<NativeInputPorts["native"]["trackTitlePaint"]> } | null = null;
  function clearTitleTrack(): void {
    titleTrack?.paint.dispose();
    titleTrack = null;
  }
  function syncTitleTrack(input: Element | null = document.activeElement): void {
    if (!(input instanceof HTMLInputElement) || input.id !== "doc-title" && input.id !== "writer-title") {
      clearTitleTrack();
      return;
    }
    if (draft?.cell === input || !paintIsCurrent()) return;
    clearTitleTrack();
    titleTrack = { input, paint: native.trackTitlePaint() };
  }
  const stopSize = native.subscribe(event => {
    if (event.kind === "size" && event.state !== "full") fullRefused = false;
    if (event.kind !== "changed" || !brollSteps.size && !heldBroll.size) return;
    const waiting = native.undoMarks.redoEntries();
    for (const entry of waiting) {
      const beat = brollSteps.get(entry);
      if (beat) heldBroll.add(beat);
    }
  });
  let paintedTitle = documentReader.current()?.title;
  const restingSelection = native.trackNarrationPeerSelection(() => draft || awaitsNativeCaret() || !paintIsCurrent() ? null : readRestingSelection());
  const stopPaint = session.subscribe(change => {
    if (sharedSession() || currentRowsRender()) repaintWriterAfterPublish();
    const title = documentReader.current()?.title ?? "";
    const previousTitle = paintedTitle;
    paintedTitle = title;
    for (const id of ["doc-title", "writer-title"]) {
      const input = document.getElementById(id);
      if (!(input instanceof HTMLInputElement) || draft?.cell === input) continue;
      const focused = document.activeElement === input;
      if (focused && !sharedSession() && change.kind === "edit" && !placement && input.value !== previousTitle) continue;
      if (input.value !== title) {
        const start = input.selectionStart, end = input.selectionEnd, direction = input.selectionDirection ?? undefined;
        const tracked = focused && titleTrack?.input === input ? titleTrack.paint : null;
        const startPoint = tracked && start !== null ? tracked.point(start, 0) : null;
        const endPoint = tracked && end !== null ? (end === start ? startPoint : tracked.point(end, 0)) : null;
        const nextStart = startPoint ? native.titleOffset({ from: startPoint }, 0) : null;
        const nextEnd = endPoint ? (endPoint === startPoint ? nextStart : native.titleOffset({ from: endPoint }, 0)) : null;
        input.value = title;
        if (focused && !placement && start !== null && end !== null) {
          input.setSelectionRange(nextStart ?? Math.min(start, title.length), nextEnd ?? Math.min(end, title.length), direction);
        }
      }
      if (focused) syncTitleTrack(input);
    }
    emptyWriter?.paint();
    const placed = placement, resting = restingSelection.take();
    placement = null;
    if (!placed) {
      if (resting) followRestingSelection(resting);
      if (currentWhoList()?.isOpen()) currentWhoList()?.refresh();
      return;
    }
    const { beat, moved, cell, surface, field } = placed.buffered, fresh = surface.cell(beat);
    if (!fresh || !moved?.focused && !surface.mayRestore(cell, fresh)) return;
    const offset = typeof placed.caret === "number" ? placed.caret
      : field === "title" ? native.titleOffset({ from: placed.caret }, -1)
      : native.narrationOffset(beat, { from: placed.caret }, -1);
    if (offset === null) return;
    const focused = surface === writerNarration ? document.activeElement === document.querySelector("#writer-doc") : document.activeElement === fresh;
    const current = fresh === cell && focused ? readCellSelection(fresh) : null;
    if (!current || current.from !== offset || current.to !== offset) surface.place(fresh, beat, offset, offset, false);
    if (field === "audioText" && tagGhost?.cellEl === cell) {
      updateTagGhost(fresh, { ...tagGhost, cellEl: fresh });
      if (surface === splitNarration) audioListCaret = typeof placed.caret === "number" ? null : placed.caret;
    }
  });

  function readRestingSelection() {
    const captured = captureMoveSelection();
    if (!captured) return null;
    const place = (cell: Element, offset: number) => ({ row: cell.getAttribute("data-id") ?? "", offset });
    if (captured.kind === "across") {
      const { anchor, head, backward } = captured;
      return { anchor: place(anchor.cell, anchor.offset), head: place(head.cell, head.offset), backward };
    }
    const { cell, selection: { anchor, head } } = captured;
    return { anchor: place(cell, anchor), head: place(cell, head), backward: anchor > head };
  }

  function followRestingSelection({ anchor, head }: NonNullable<ReturnType<typeof restingSelection.take>>): void {
    const surface = shownNarrationSurface(), cell = surface.cell(head.row), across = anchor.row !== head.row;
    if (!cell || across && surface !== writerNarration || !surface.mayRestore(cell, document.activeElement ?? cell)) return;
    const shown = readRestingSelection();
    if (shown && [[shown.anchor, anchor], [shown.head, head]].every(([a, b]) => a?.row === b?.row && a?.offset === b?.offset)) return;
    if (across) writerControls()?.writerFlowControl()?.place({ anchor: beatPos(anchor.row, anchor.offset), head: beatPos(head.row, head.offset) });
    else surface.place(cell, head.row, anchor.offset, head.offset, false);
  }

  function updateVisualWhoList(beat: string, input?: Pick<InputEvent, "inputType" | "data">): void {
    const who = currentWhoList();
    if (!who) return;
    const live = visualTextSurface.cell(beat);
    if (!live) {
      if (who.isOpen()) who.refresh();
      return;
    }
    if (who.isOpen() && !who.isOpen(live)) who.refresh();
    if (input) who.maybeOpen(input, live);
    else if (who.isOpen(live)) who.refresh();
  }

  function clearMovePaint(): void {
    for (const paint of movePaint.values()) paint.dispose();
    movePaint.clear();
  }

  const headingCandidates = new Set<string>();
  let pendingHeading: string | null = null;
  let draggingHeading = false;

  function shownWriterBeat(cell: Element, beat: string): boolean {
    const row = documentReader.read(doc => doc?.rows.find(item => item.id === beat));
    return !!row && writerNarration.painted(cell, row);
  }

  function trackMovePaint(): void {
    noteHeadingSelection();
    leaveHeadingLine();
    leaveEmptiedHeadings();
    if (draft?.surface !== writerNarration || draft.composing || stopped) { clearMovePaint(); return; }
    const active = document.activeElement;
    const cells = active && writerSelectionCells(active, document.getSelection());
    if (!cells || cells.anchor === cells.head) { clearMovePaint(); return; }
    for (const [cell, paint] of movePaint) {
      if (cell === cells.anchor || cell === cells.head) continue;
      paint.dispose();
      movePaint.delete(cell);
    }
    // why: identical visible text can contain different native positions after an unpublished edit
    if (!paintIsCurrent()) return;
    for (const cell of [cells.anchor, cells.head]) {
      const beat = cell.getAttribute("data-id");
      if (beat && cell !== draft?.cell && !movePaint.has(cell) && shownWriterBeat(cell, beat)) {
        movePaint.set(cell, native.trackNarrationPaint(beat));
      }
    }
  }

  function mountEmptyWriter(root: HTMLElement) {
    const area = root.ownerDocument.createElement("div");
    area.className = "empty-script";
    const input = area.appendChild(root.ownerDocument.createElement("textarea"));
    input.className = "empty-script-input";
    input.rows = 2;
    input.placeholder = "Start writing";
    input.setAttribute("aria-label", "Start writing");
    input.dataset.undoOwner = "document";
    root.before(area);
    let composing = false, beforeComposition = "", committing = false, disposed = false;

    const isEmpty = () => (documentReader.current()?.rows.length ?? 0) === 0;

    function paint(): void {
      if (disposed) return;
      area.hidden = !isEmpty() && !composing && !input.value;
      input.disabled = !editAllowed();
    }

    function commit(quiet = false): string | null {
      if (disposed || committing) return null;
      if (composing) {
        if (!quiet) refuseCommand(PENDING);
        return PENDING;
      }
      if (!input.value) { paint(); return null; }
      const refusal = admissionRefusal();
      if (refusal) {
        if (!quiet) refuseCommand(refusal);
        return refusal;
      }
      const normalized = input.value.replace(/\r\n?/g, "\n");
      if (cleanText(normalized) !== normalized) {
        if (!quiet) refuseCommand(UNSUPPORTED);
        return UNSUPPORTED;
      }
      committing = true;
      try {
        let step = native.commands.createFirstBeat.withSelection(null, normalized, editAttribution());
        if (step.result.kind === "unchanged") {
          const first = native.document().rows.find(row => native.hasBeatMarker(row.id))?.id;
          if (first) step = native.commands.insertAdjacentBeat.withSelection(null, first, "above", editAttribution(), false, normalized);
        }
        if (step.result.kind === "refused") {
          if (!quiet) refuseCommand(step.result.reason);
          return step.result.reason;
        }
        if (step.result.kind !== "written") return null;
        const created = step.result.created;
        const offset = cellLength(scriptCellOf(native.narrationHtml(created) ?? ""));
        step.recordAfter(caretAnchor(created, offset));
        input.value = "";
        paint();
        publish();
        const fresh = writerNarration.cell(created);
        if (fresh) writerNarration.place(fresh, created, offset, offset, true);
        return null;
      } catch (error) {
        report(error);
        if (!quiet) refuseCommand(UNSUPPORTED);
        return UNSUPPORTED;
      } finally {
        committing = false;
      }
    }

    const onKeydown = (event: Event): void => {
      const key = event as KeyboardEvent;
      const undoing = undoGesture(key);
      if (!undoing) return;
      key.preventDefault();
      key.stopImmediatePropagation();
      if (composing || input.value) {
        if (!stopped) refuseCommand(PENDING);
        return;
      }
      sharedUndoRoute()?.replay?.(undoing);
    };

    const onBeforeInput = (event: Event): void => {
      const change = event as InputEvent;
      if (HISTORY.test(change.inputType)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (composing || input.value) {
          if (!stopped) refuseCommand(PENDING);
          return;
        }
        sharedUndoRoute()?.replay?.(change.inputType === "historyUndo" ? "undo" : "redo");
        return;
      }
      if (!editAllowed() || !isEmpty() && !composing && !input.value) {
        event.preventDefault();
        if (!editAllowed()) refuseCommand(UNSUPPORTED);
      }
    };

    const onCompositionStart = (event: Event): void => {
      const refusal = admissionRefusal();
      if (refusal) { refuseCommand(refusal); event.preventDefault(); return; }
      if (finish()) { event.preventDefault(); return; }
      composing = true;
      beforeComposition = input.value;
    };

    const onCompositionEnd = (event: Event): void => {
      if (!composing) return;
      composing = false;
      const data = (event as CompositionEvent).data;
      if (!data) {
        input.value = beforeComposition;
        if (!input.value) {
          publish();
          paint();
          return;
        }
      } else if (input.value === beforeComposition) {
        input.value = beforeComposition + data;
      }
      commit();
    };

    const onInput = (event: Event): void => {
      if (composing || (event as InputEvent).isComposing) return;
      commit();
    };

    const onBlur = (): void => {
      if (!composing && input.value) commit();
    };

    const listeners: readonly (readonly [string, EventListener])[] = [
      ["keydown", onKeydown], ["beforeinput", onBeforeInput],
      ["compositionstart", onCompositionStart], ["compositionend", onCompositionEnd],
      ["input", onInput], ["blur", onBlur]
    ];
    for (const [name, listener] of listeners) input.addEventListener(name, listener);
    paint();

    return {
      paint,
      composing: () => composing,
      hasText: () => input.value.length > 0,
      commit,
      abandon: () => {
        if (!composing) return;
        composing = false;
        input.value = beforeComposition;
        paint();
      },
      dispose: () => {
        if (disposed) return;
        disposed = true;
        composing = false;
        for (const [name, listener] of listeners) input.removeEventListener(name, listener);
        area.remove();
      }
    };
  }

  function bindWriterPaint(root: HTMLElement) {
    stopWriterPaint?.();
    const empty = mountEmptyWriter(root);
    emptyWriter = empty;
    const down = () => { draggingHeading = true; };
    const up = () => {
      draggingHeading = false;
      leaveHeadingLine();
      leaveEmptiedHeadings();
    };
    const stop = () => {
      if (stopWriterPaint !== stop) return;
      stopWriterPaint = null;
      if (emptyWriter === empty) emptyWriter = null;
      empty.dispose();
      root.ownerDocument.removeEventListener("selectionchange", trackMovePaint);
      root.removeEventListener("focusout", clearMovePaint);
      root.removeEventListener("mousedown", down);
      window.removeEventListener("mouseup", up);
      pendingHeading = null;
      draggingHeading = false;
      headingCandidates.clear();
      forgetEmptiedHeadings();
      clearMovePaint();
    };
    stopWriterPaint = stop;
    root.ownerDocument.addEventListener("selectionchange", trackMovePaint);
    root.addEventListener("focusout", clearMovePaint);
    root.addEventListener("mousedown", down);
    window.addEventListener("mouseup", up);
    return {
      headingCandidate: (beat: string) => headingCandidates.has(beat),
      captureVisualSelection,
      leaveVisual: (cell: HTMLElement) => {
        if (typedTag.capturePeerDraft()?.cell !== cell) return;
        if (!stopped && !draft?.composing && document.activeElement === cell) typedTag.accept(cell);
        typedTag.cancel();
      },
      settle: () => !headingComposition && !empty.composing() && (!empty.hasText() || !empty.commit()) && (!draft?.cell.closest("#writer") || !finish()),
      finish: () => {
        if (!empty.commit(true) && !finish(undefined, true, true)) leaveHeadingLine(true);
        leaveEmptiedHeadings(true);
      },
      dispose: stop
    };
  }

  function narrationCell(beat: string, like: Element): HTMLElement | null {
    return narrationSurfaceOf(like).cell(beat);
  }

  function visualRange(beat: string, from: number, to = from): NativeTextRange | null {
    const start = native.visualCaret(beat, from, from !== to), end = to === from ? start : native.visualCaret(beat, to);
    if (!start || !end || start.beat !== end.beat) return null;
    const result = native.commands.anchorText({ beat: start.beat, cell: "visual" }, start.offset, end.offset);
    return result.kind === "anchored" ? result.range : null;
  }

  function shownVisualSelection(selection: NativeUndoSelection | null, beat: string) {
    if (!selection) return null;
    const anchor = native.visualPoint(selection.anchor.target.beat, selection.anchor.offset);
    const head = native.visualPoint(selection.head.target.beat, selection.head.offset);
    return anchor?.row === beat && head?.row === beat ? { from: anchor.offset, to: head.offset } : null;
  }

  function refuseCommand(reason: string): void {
    if (reason === "closed" || native.isClosingOrClosed()) return;
    if (reason === PENDING && draft?.composing) {
      if (compositionRefused) return;
      compositionRefused = true;
    }
    if (reason === "full") {
      if (fullRefused) return;
      fullRefused = true;
    }
    session.refuse(reason);
  }

  function stop(reason: string, quiet = false): string {
    clearTimeout(timer);
    timer = undefined;
    draft?.paint?.dispose();
    clearMovePaint();
    stopped = reason;
    dropEmptiedHeadings();
    if (!quiet) {
      if (reason === "full") refuseCommand(reason);
      else session.refuse(reason);
    }
    return reason;
  }

  function selectionMarks(cell: Element, from: number, to: number): Marks {
    const runs = scriptCellOf(cell.innerHTML), marks = typingMarks(runs, from + 1);
    const comments = firstReplacementMarks(sliceCell(runs, from, from + 1)[0])?.cmt;
    if (comments?.length) marks.cmt = comments;
    const link = linkThroughout(runs, from, to);
    if (link) marks.href = link;
    else delete marks.href;
    return marks;
  }

  function begin(cell: Element, selection: CellRange, composing: boolean, text: string, deletion: Draft["deletion"] = null, inputType = ""): Draft {
    if (cell instanceof HTMLInputElement) {
      return { beat: "", cell, surface: titleTextSurface, field: "title", selection, composing, composition: composing, text,
        units: Math.max(text.length, selection.to - selection.from), previewCaret: selection.from + text.length, range: null, deletion,
        before: null, after: null, endsGroup: false, paint: null, html: cell.value, marks: {} };
    }
    const beat = cell.getAttribute("data-id") ?? "";
    const { from, to } = selection;
    const visual = visualTextSurface.cellAt(cell) === cell;
    const visualMode = !visual ? undefined : cell.closest("#rows") ? "split" : "writer";
    const marks = !text && !composing ? {} : from !== to ? selectionMarks(cell, from, to)
      : (!visual && cell.closest("#writer-doc") && writerControls()?.writerFlowControl()?.takeTypingMarks(beat, from))
        || marksForTyping(cell, scriptCellOf(cell.innerHTML), from, visualMode);
    return { beat, cell, surface: visual ? visualTextSurface : narrationSurfaceOf(cell), field: visual ? "visualText" : "audioText",
      selection, composing, composition: composing, text,
      startsWord: inputType === "insertText" && from !== to,
      units: Math.max(text.length, selection.to - selection.from), previewCaret: selection.from + text.length, range: null, deletion,
      before: null, after: null, endsGroup: false, paint: null, html: cell.innerHTML, marks };
  }

  function anchor(next: Draft, backward = false, verifiedInput = false): Draft | string {
    const { beat, cell, selection, field } = next;
    if (field === "title") {
      const shownTitle = documentReader.current()?.title ?? "";
      const liveTitle = native.document().title;
      if (!(cell instanceof HTMLInputElement) || cell.value !== shownTitle || shownTitle !== liveTitle) return STALE;
      const target = { beat: "", cell: "title" } as const;
      const anchored = native.commands.anchorText(target, selection.from, selection.to);
      if (anchored.kind === "refused") return anchored.reason;
      const end = next.composition || selection.from !== selection.to ? native.commands.anchorText(target, selection.to) : null;
      const after = end?.kind === "anchored" ? end.range : null, { range } = anchored;
      const start = backward && after ? native.commands.anchorText(target, selection.from) : null;
      const before = next.deletion?.direction === -1 ? after
        : next.deletion?.direction === 1 ? { target: range.target, from: range.from, to: range.from }
        : start?.kind === "anchored" && after ? { anchor: after, head: start.range } : range;
      return { ...next, range, before, after, paint: native.trackTitlePaint() };
    }
    const shown = documentReader.read(doc => doc?.rows.find(row => row.id === beat));
    const visual = field === "visualText";
    const live = visual ? native.document().rows.find(row => row.id === beat)?.visualText : native.narrationHtml(beat);
    if (!shown || !verifiedInput && !next.surface.painted(cell, shown) || shown[field] !== live) {
      return STALE;
    }
    const at = visual ? native.visualCaret : native.narrationCaret;
    const from = at(beat, selection.from, selection.from !== selection.to);
    const to = selection.from === selection.to ? from : at(beat, selection.to);
    if (!from && !visual && selection.from === selection.to && crossesJoin(cell, selection, paintedJoinSeams(beat))) return UNSUPPORTED;
    if (!from || !to || from.beat !== to.beat) return visual ? UNSUPPORTED : STALE;
    const target = { beat: from.beat, cell: visual ? "visual" : "narration" } as const;
    const anchored = native.commands.anchorText(target, from.offset, to.offset,
      !visual && !next.composition && next.text && selection.from === selection.to ? "buffered-typing" : undefined);
    if (anchored.kind === "refused") return anchored.reason;
    const end = next.composition || selection.from !== selection.to ? native.commands.anchorText(target, to.offset) : null;
    const after = end?.kind === "anchored" ? end.range : null, { range } = anchored;
    const start = backward && after ? native.commands.anchorText(target, from.offset) : null;
    const before = next.deletion?.direction === -1 ? after
      : next.deletion?.direction === 1 ? { target: range.target, from: range.from, to: range.from }
      : start?.kind === "anchored" && after ? { anchor: after, head: start.range } : range;
    return { ...next, range, before, after, paint: visual ? null : native.trackNarrationPaint(beat) };
  }

  function admissionRefusal(): string | null {
    if (native.isClosingOrClosed()) return "closed";
    const admission = session.admit();
    if (admission?.kind === "failed") { report(admission.error); return UNSUPPORTED; }
    return admission?.reason ?? (editAllowed() ? null : UNSUPPORTED);
  }

  function commit(buffered: Draft, target: NativeInputPorts["native"], places?: NativeTextPlacement, recorded = false, visualCaret?: number) {
    const { range, text, selection, composition, marks, field } = buffered;
    if (!range) return null;
    const startsWord = recorded && buffered.startsWord && text.length > 0 && !composition;
    if (startsWord) target.endTypingGroup();
    const typing = !composition && selection.from === selection.to;
    if (field === "title") {
      if (!recorded) {
        if (typing) return target.commands.typeTitle(range, text, places);
        if (!text) return target.commands.deleteTitle(range, places);
        return target.commands.replaceTitle(range, text, places);
      }
      const { before, deletion } = buffered;
      const step = typing ? target.commands.typeTitle.withSelection(before, range, text, places)
        : deletion ? target.commands.deleteTitleInRun.withSelection(before, range, deletion.direction, deletion.at, places)
        : !text ? target.commands.deleteTitle.withSelection(before, range, places)
        : target.commands.replaceTitle.withSelection(before, range, text, places);
      if (step.result.kind === "written") step.recordAfter(typing ? undefined : buffered.after);
      return step.result;
    }
    const attribution = editAttribution();
    if (!recorded) {
      if (typing) return target.commands.typeText(range, text, marks, attribution, places);
      if (!text) return target.commands.deleteText(range, attribution, places);
      return target.commands.replaceText(range, [{ text, marks }], attribution, places);
    }
    const { before, deletion } = buffered;
    const step = typing || startsWord ? target.commands.typeText.withSelection(before, range, text, marks, attribution, places)
      : deletion ? target.commands.deleteTextInRun.withSelection(before, range, deletion.direction, deletion.at, attribution, places)
      : !text ? target.commands.deleteText.withSelection(before, range, attribution, places)
      : target.commands.replaceText.withSelection(before, range, [{ text, marks }], attribution, places);
    if (step.result.kind === "written") {
      const point = visualCaret === undefined ? null : target.visualPoint(range.target.beat, visualCaret);
      const visible = point && target.visualCaret(point.row, point.offset);
      const at = visible && target.commands.anchorText({ beat: visible.beat, cell: "visual" }, visible.offset);
      step.recordAfter(at?.kind === "anchored" ? at.range : typing ? undefined : buffered.after);
    }
    return step.result;
  }

  function markTypedCue(beat: string, point: RelativePoint): void {
    const offset = native.narrationOffset(beat, { from: point }, -1), html = native.narrationHtml(beat);
    if (offset === null || html == null) return;
    const live = document.createElement("div");
    live.innerHTML = html;
    const caretPoint = posToDom(live, offset);
    if (!cueShortcutHint(caretPoint.node, caretPoint.offset)) return;
    if (!cueShortcutRange(scriptCellOf(html), offset)) return;
    const at = native.narrationCaret(beat, offset);
    const caret = at && caretAnchor(at.beat, at.offset);
    if (!caret) return;
    // why: the first Undo takes off the cue mark and leaves the typed colon in place
    const step = native.commands.formatCue.withSelection(caret, beat, offset);
    if (step.result.kind === "refused") refuseCommand(step.result.reason);
    if (step.result.kind === "written") step.recordAfter(caret);
  }

  function narrationRange(beat: string, from: number, to: number): NativeTextRange | null {
    const start = native.narrationCaret(beat, from, from !== to), end = to === from ? start : native.narrationCaret(beat, to);
    if (!start || !end || start.beat !== end.beat) return null;
    const result = native.commands.anchorText({ beat: start.beat, cell: "narration" }, start.offset, end.offset);
    return result.kind === "anchored" ? result.range : null;
  }

  function endsTypedUrl(buffered: Draft): boolean {
    if (buffered.deletion || buffered.field === "title" || !/[\s\u00a0]$/.test(buffered.text)) return false;
    // why: a pending scene header refuses links, so linking here would stop Enter from making the header
    if (buffered.surface === writerNarration && buffered.cell.textContent?.startsWith(HEADING_MARKER)) return false;
    const caret = posToDom(buffered.cell, buffered.previewCaret);
    return linkShortcutHint(buffered.cell, caret.node, caret.offset);
  }

  function linkTypedUrl(beat: string, visual: boolean, point: RelativePoint): void {
    const html = visual ? native.document().rows.find(row => row.id === beat)?.visualText : native.narrationHtml(beat);
    const offset = visual
      ? shownVisualSelection(native.resolveTextSelection({ target: { beat, cell: "visual" }, from: point, to: point }), beat)?.to
      : native.narrationOffset(beat, { from: point }, -1);
    if (html == null || offset == null) return;
    const span = autoLinkBefore(scriptCellOf(html), offset);
    if (!span) return;
    const at = visual ? visualRange : narrationRange;
    const range = at(beat, span.from, span.to), caret = at(beat, offset, offset);
    if (!range || !caret) return;
    // why: the first Undo removes the automatic link and leaves the typed URL text in place
    const step = native.commands.formatText.withSelection(caret, range, { kind: "link", href: span.href });
    if (step.result.kind === "written") step.recordAfter(caret);
  }

  // why: a co-writer's split, join or undone join can hand the words beside waiting typing to another beat
  function followMovedText(waiting: Draft): Draft {
    const { beat, range, deletion } = waiting;
    if (paintIsCurrent() || range?.target.cell !== "narration") return waiting;
    // why: once the beat itself is gone, only words that are still alive show where its text went
    const gone = !native.readRow(beat) || !native.hasBeatMarker(range.target.beat);
    const start = native.narrationPlace(range.from, gone), end = range.to === range.from ? start : native.narrationPlace(range.to, gone);
    if (!start || !end || start.row === beat || end.row !== start.row || end.offset < start.offset) return waiting;
    const { row } = start, there = narrationRange(row, start.offset, end.offset);
    if (!there) return waiting;
    const after = waiting.after && narrationRange(row, end.offset, end.offset), head = narrationRange(row, start.offset, start.offset);
    const before = deletion ? deletion.direction === -1 ? after : head
      : waiting.before && "anchor" in waiting.before && after && head ? { anchor: after, head } : there;
    return { ...waiting, beat: row, moved: { focused: document.activeElement === waiting.cell }, range: there, before, after };
  }

  function finish(selection?: SelectionCapture, moveCaret = true, quiet = false, composed = false): string | null {
    const waiting = draft, revision = selection?.pasteRevision;
    // why: a late peer edit must leave the pending draft and its normal flush timer intact
    if (revision !== undefined && (admissionRefusal() || draft !== waiting || native.revision() !== revision)) return STALE;
    clearTimeout(timer);
    timer = undefined;
    if (stopped) return stopped;
    if (!waiting) {
      if (headingComposition || emptyWriter?.composing()) {
        if (!quiet) refuseCommand(PENDING);
        return PENDING;
      }
      if (emptyWriter?.hasText()) return emptyWriter.commit(quiet);
      return null;
    }
    if (waiting.composing) return PENDING;
    const refusal = revision === undefined ? admissionRefusal() : null;
    if (refusal) return stop(refusal, quiet);
    const buffered = draft = followMovedText(waiting);
    if (selection && buffered.moved) selection.moved = buffered.beat;
    let result;
    buffered.paint?.dispose();
    clearMovePaint();
    const at = now();
    let visualCaret: number | null = null;
    const typedUrl = endsTypedUrl(buffered);
    try {
      if (buffered.field === "visualText" && buffered.range) {
        const start = native.resolveTextSelection(buffered.range)?.anchor.offset;
        if (start !== undefined) visualCaret = start + buffered.text.length;
      }
      keyWaitingBroll(buffered.field === "visualText" ? buffered.beat : undefined);
      if (!buffered.deletion && lastWrite !== null && at - lastWrite >= GROUP_PAUSE_MS) native.endTypingGroup();
      result = commit(buffered, native, selection?.indices ?? [null, null], true, visualCaret ?? undefined);
    } catch (error) {
      uncertain = true;
      report(error);
      return stop(PENDING, quiet);
    }
    try {
      if (!result) return stop(STALE, quiet);
      if (result.kind !== "written" && result.kind !== "unchanged" && result.reason === "range") {
        draft = null;
        if (selection) selection.removed = "refused";
        restore(buffered);
        publish();
        session.refuse(NATIVE_SPLIT_TYPING);
        return null;
      }
      if (result.kind === "refused") return stop(result.reason, quiet);
      if (result.kind === "recovery") {
        const { range, composition } = buffered;
        if (result.reason !== "missing" || range?.target.cell !== "narration" ||
          composition || composed || native.hasBeatMarker(range.target.beat)) {
          return stop(result.reason, quiet);
        }
      }
      if (result.kind === "recovery" || result.kind === "written" && "stray" in result && result.stray) {
        const removed = result.kind === "recovery" ? "discarded" : "written";
        draft = null;
        if (selection) selection.removed = removed;
        native.endTypingGroup();
        restore(buffered);
        publish();
        if (removed === "discarded") session.refuse(NATIVE_REMOVED_TYPING);
        else if (selection && native.usesInlineJoins() && !native.hasBeatMarker(buffered.beat)) session.refuse(STALE);
        return null;
      }
      draft = null;
      if (buffered.endsGroup) native.endTypingGroup();
      if (result.kind === "unchanged") {
        restore(buffered);
        const place = moveCaret && buffered.moved && buffered.range ? native.narrationPlace(buffered.range.from) : null;
        if (place) placement = { buffered, caret: place.offset };
      }
      if (result.kind === "written") {
        lastWrite = at;
        if (buffered.field === "visualText" && focusMemory().promptMutedFor() === buffered.cell) {
          focusMemory().unmutePrompt();
          scheduleUntaggedScan();
        }
        const cuePoint = selection?.indices[2] ? result.selection?.[1] : null;
        if (cuePoint) markTypedCue(buffered.beat, cuePoint);
        if (typedUrl && result.caret) linkTypedUrl(buffered.beat, buffered.field === "visualText", result.caret);
        const caret = cuePoint ?? result.caret;
        const visual = visualCaret !== null && buffered.range && native.visualPoint(buffered.range.target.beat, visualCaret);
        if (moveCaret && caret) placement = { buffered, caret: visual ? visual.offset : caret };
        if (selection && result.selection) selection.inserted = result.selection;
      }
      const tagging = buffered.field === "visualText" && (currentPlainTags()?.isOpen(buffered.cell)
        || !sharedSession() && buffered.cell.closest("#rows") && native.readRow(buffered.beat)?.visualText !== htmlWithoutSpots(buffered.cell));
      if (!tagging || !moveCaret || !paintSoloTag(buffered.cell, buffered.surface, buffered.beat, buffered.previewCaret)) publish(buffered);
      if (result.kind === "written" && buffered.surface === writerNarration &&
          (composed || buffered.composition || buffered.selection.from < HEADING_MARKER.length && buffered.text) &&
          writerNarration.cell(buffered.beat)?.textContent?.startsWith(HEADING_MARKER)) {
        const row = documentReader.read(doc => doc && pendingHeadingRow(doc, buffered.beat));
        if (row) {
          headingCandidates.add(buffered.beat);
          pendingHeading = buffered.beat;
          writerNarration.cell(buffered.beat)?.classList.add("is-pending-heading");
        }
      }
    } catch (error) {
      report(error);
    } finally { placement = null; }
    return null;
  }

  function restore({ cell, selection, html, deletion }: Pick<Draft, "cell" | "selection" | "html"> & Partial<Pick<Draft, "deletion">>): void {
    // why: a press of Backspace or Delete had a caret, and selecting the letters it named would let the next key hit them
    const from = deletion?.direction === -1 ? selection.to : selection.from, to = deletion ? from : selection.to;
    if (cell instanceof HTMLInputElement) {
      cell.value = html;
      if (document.activeElement === cell) cell.setSelectionRange(from, to);
      return;
    }
    cell.innerHTML = html;
    if (document.activeElement === cell || cell.closest("#writer-doc") === document.activeElement) setCellSelection(cell, from, to);
  }

  function settleLeave(): string | null {
    if (stopped !== "missing" || !draft?.composition || draft.composing || uncertain || !draft.range || draft.field === "title") return finish();
    const { beat, field, selection: { from, to } } = draft;
    const range = draft.compositionCaret?.range() ?? draft.range;
    const visual = field === "visualText";
    if (range.target.beat !== beat || range.target.cell !== (visual ? "visual" : "narration")) return stopped;
    const original = documentReader.read(doc => doc?.rows.find(row => row.id === beat)?.[field]);
    const live = visual ? native.document().rows.find(row => row.id === beat)?.visualText : native.narrationHtml(beat);
    if (original == null || original !== live ||
      !(from === to ? draft.compositionCaret?.intact() : draft.compositionIdentity?.())) return stopped;
    const resolved = native.resolveTextSelection(range);
    const start = visual ? { beat, offset: from } : native.narrationCaret(beat, from, from !== to);
    const end = from === to ? start : visual ? { beat, offset: to } : native.narrationCaret(beat, to);
    if (!resolved || start?.beat !== beat || end?.beat !== beat || resolved.anchor.target.beat !== beat ||
      resolved.head.target.beat !== beat || resolved.anchor.target.cell !== range.target.cell ||
      resolved.head.target.cell !== range.target.cell || resolved.anchor.offset !== start.offset ||
      resolved.head.offset !== end.offset) return stopped;
    const buffered = draft;
    buffered.range = range;
    stopped = null;
    try {
      return finish(undefined, true, true);
    } finally {
      if (draft === buffered && !stopped) stopped = "missing";
      if (draft !== buffered) buffered.compositionCaret?.dispose();
    }
  }

  function joinSeams(cell: Element): NativeNarrationSeams | null {
    const beat = cell.getAttribute("data-id") ?? "";
    if (cell.getAttribute("data-field") !== "visualText") return paintedJoinSeams(beat);
    const seams = native.visualSeams(beat);
    return seams.length ? seams.map(({ start, end }) => [start, end]) : null;
  }

  function crossesJoin(cell: Element, { from, to }: CellRange, seams: NativeNarrationSeams | null): boolean {
    if (!seams?.length) return false;
    const buffered = draft?.cell === cell ? draft : null;
    if (buffered) {
      const start = buffered.selection.from, end = start + buffered.text.length;
      const beforePreview = (offset: number) => offset >= end ? offset + buffered.selection.to - end : Math.min(offset, start);
      from = beforePreview(from);
      to = beforePreview(to);
    }
    return seams.some(([start, end]) => from < end && to > start);
  }

  function refuseJoinedEdit(cell: Element): void {
    if (finish()) return;
    publish();
    if (cell.closest("#writer")) writerControls()?.renderWriter();
    else renderRow(cell.getAttribute("data-id"));
    session.refuse(UNSUPPORTED);
  }

  function acceptSoloInput(cell: Element, input: InputEvent): boolean {
    const deleting = /^deleteContent(Backward|Forward)$/.test(input.inputType);
    const inserting = input.inputType === "insertText" || input.inputType === "insertReplacementText";
    const text = deleting ? "" : input.data, selection = readCellSelection(cell);
    if ((!deleting && !inserting) || input.isComposing || !selection || selection.from !== selection.to) return false;
    const from = selection.from - (text?.length ?? 0), to = selection.from;
    const row = documentReader.current()?.rows.find(item => item.id === cell.getAttribute("data-id"));
    if (!row || from < 0) return false;
    // why: the browser leaves a lone break in a cell it emptied, which is a caret spot and not a typed line
    const emptied = deleting && cell.childNodes.length === 1 && cell.firstChild?.nodeName === "BR";
    const shown = emptied ? [] : scriptCellOf(textServices.storedHtmlFromDom(cell.innerHTML.replace(/\u200b/g, "")));
    const visual = visualTextSurface.cellAt(cell) === cell;
    const before = scriptCellOf(visual ? row.visualText : row.audioText);
    if (!text && sameCell(shown, before)) return true;
    const until = from + cellLength(before) + to - from - cellLength(shown);
    if (until < from || !deleting && !text || projection(shown).slice(from, to) !== text ||
      !sameCell(deleteRange(shown, from, to), deleteRange(before, from, until)) ||
      sliceCell(before, from, until).some(run => run.atom || run.marks.tag)) return false;
    const next = begin(cell, { from, to: until }, false, text ?? "");
    const anchored = anchor({ ...next, html: (visual ? row.visualText : row.audioText) ?? "", marks: sliceCell(shown, from, to)[0]?.marks ?? next.marks }, false, !!cell.closest("#writer"));
    if (typeof anchored === "string") return false;
    const plain = currentPlainTags();
    plain?.noteInput(cell);
    draft = anchored;
    if (plain?.isOpen(cell) || cell.closest("#rows") && cell.innerHTML.includes("\u200b")) {
      if (paintGuard().whileShown(() => finish(undefined, false))) return true;
      const updated = documentReader.current()?.rows.find(item => item.id === row.id);
      if (updated) noteFieldPainted(cell, anchored.field, updated);
    } else if (finish(undefined, false)) return true;
    keepCaretInView(cell);
    if (visual) updateVisualWhoList(row.id, input);
    if (maybeAutoTagShortcut(input, cell)) return true;
    plain?.maybeOpen(input, cell);
    plain?.refresh();
    updateTagGhost(cell);
    return true;
  }

  function restoreUnsupportedInput(cell: Element): void {
    if (cell instanceof HTMLInputElement) cell.value = documentReader.current()?.title ?? "";
    else if (cell.closest("#rows")) {
      const id = cell.getAttribute("data-id");
      const row = documentReader.current()?.rows.find(candidate => candidate.id === id);
      if (row) {
        const field = cell.getAttribute("data-field");
        if (field === "audioText" || field === "visualText") cell.innerHTML = row[field] ?? "";
        renderRow(id);
      }
    } else writerControls()?.restoreWriterPaint();
  }

  function draftEndpoint(buffered: Draft, offset: number, assoc: 0 | -1, coversDraftEdge: boolean) {
    const { from, to } = buffered.selection, end = from + buffered.text.length;
    if (offset >= from && offset <= end && (buffered.text.length || from !== to)) {
      return { point: null, index: offset - from, bound: false };
    }
    const original = offset > end ? offset - end + to : offset;
    const bound = coversDraftEdge && buffered.text.length > 0 && (assoc === 0 ? offset < from : offset > end);
    return { point: buffered.paint?.point(original, assoc) ?? null, index: bound ? (assoc === 0 ? 0 : buffered.text.length) : null, bound };
  }

  function resolveDraftEndpoint(beat: string, field: Draft["field"], endpoint: ReturnType<typeof draftEndpoint>, inserted: RelativePoint | null | undefined, assoc: 0 | -1) {
    const resolve = (point: RelativePoint) => field === "title" ? native.titleOffset({ from: point }, assoc) : native.narrationOffset(beat, { from: point }, assoc);
    if (!endpoint.bound) {
      const point = endpoint.point ?? inserted;
      return point ? resolve(point) : null;
    }
    const original = endpoint.point && resolve(endpoint.point), edge = inserted && resolve(inserted);
    if (original == null || edge == null) return null;
    return assoc === 0 ? Math.min(original, edge) : Math.max(original, edge);
  }

  function flushForInput(cell: Element, selection: CellRange, keepPreview = true, moveCaret = true, pasteRevision?: number): { cell: Element; selection: CellRange; stale?: true } | null {
    const buffered = draft;
    if (!buffered) return { cell, selection };
    const oldHtml = cell instanceof HTMLInputElement ? cell.value : cell.innerHTML;
    if (buffered.cell !== cell) {
      if (cell instanceof HTMLInputElement) {
        const shown = () => documentReader.current()?.title ?? "";
        const original = shown();
        if (buffered.composing) settleBlur(buffered);
        if (finish(undefined, moveCaret)) return null;
        const fresh = titleTextSurface.cell("");
        if (!fresh) { session.refuse(STALE); return null; }
        if (original === shown()) return { cell: fresh, selection };
        if (keepPreview && fresh instanceof HTMLInputElement) fresh.value = oldHtml;
        return { cell: fresh, selection, stale: true };
      }
      const beat = cell.getAttribute("data-id") ?? "";
      const visual = visualTextSurface.cellAt(cell) === cell;
      const shown = () => documentReader.read(doc => doc?.rows.find(row => row.id === beat)?.[visual ? "visualText" : "audioText"]);
      const original = shown();
      if (buffered.composing) settleBlur(buffered);
      if (finish(undefined, moveCaret)) return null;
      const fresh = visual ? visualTextSurface.cell(beat) : narrationCell(beat, cell);
      if (!fresh) { session.refuse(STALE); return null; }
      if (original === shown()) return { cell: fresh, selection };
      if (keepPreview) fresh.innerHTML = oldHtml;
      return { cell: fresh, selection, stale: true };
    }
    const start = draftEndpoint(buffered, selection.from, 0, selection.to >= buffered.selection.from);
    const end = draftEndpoint(buffered, selection.to, -1, selection.from <= buffered.selection.from + buffered.text.length);
    const capture: SelectionCapture = { indices: [start.index, end.index], pasteRevision };
    if (finish(capture, moveCaret) || capture.removed) return null;
    const beat = capture.moved ?? buffered.beat, fresh = buffered.surface.cell(beat);
    if (!fresh) { session.refuse(STALE); return null; }
    const from = resolveDraftEndpoint(beat, buffered.field, start, capture.inserted?.[0], 0);
    const to = resolveDraftEndpoint(beat, buffered.field, end, capture.inserted?.[1], -1);
    if (from != null && to != null && from <= to) return { cell: fresh, selection: { from, to } };
    if (keepPreview) {
      if (fresh instanceof HTMLInputElement) fresh.value = oldHtml;
      else fresh.innerHTML = oldHtml;
    }
    return { cell: fresh, selection, stale: true };
  }

  function atBatchBoundary(buffered: Draft): boolean {
    return buffered.units >= BATCH_UNITS || /\s$/.test(buffered.text);
  }

  function finishTypedCue(buffered: Draft): void {
    finish({ indices: [null, buffered.previewCaret - buffered.selection.from, true] });
  }

  function finishTypedDirection(buffered: Draft, text: string): boolean {
    if (buffered.field !== "audioText" || !text.endsWith(")")) return false;
    const typed = projection(scriptCellOf(buffered.cell.innerHTML)).slice(0, buffered.previewCaret);
    // why: the preview after a direction still shows that direction's mark, so only the written text can be judged
    if (!typed.endsWith("))") || !typed.includes("((")) return false;
    if (finish()) return true;
    const { surface, beat: id } = buffered, cell = surface.cell(id), selected = cell && readCellSelection(cell);
    if (!selected || selected.from !== selected.to) return true;
    const live = scriptCellOf(native.narrationHtml(id)), pos = selected.to;
    const at = directionShortcutAt(live, pos), converted = directionShortcut(live, pos);
    if (!at || !converted) return true;
    const space = (shown: boolean, offset: number) => shown ? [{ runs: sliceCell(converted.cell, offset, offset + 1) }] : [];
    // why: the first Undo takes off the direction and leaves the typed brackets in place
    editDirection(surface, id, { from: pos, to: pos }, { from: converted.end, to: converted.end }, {
      splices: [{ id, name: false, from: at.open, to: at.open + 2, insert: space(at.spaceBefore, at.open) },
        { id, name: false, from: pos - 2, to: pos, insert: space(at.spaceAfter, converted.end) }],
      marks: [{ id, from: at.from, to: at.to, mark: "dir", on: true }]
    });
    return true;
  }

  function editDirection(surface: NativeTextSurface, id: string, before: CellRange, after: CellRange,
    change: Pick<NativeWriterEdit, "splices" | "marks">): void {
    const selection = ({ from, to }: CellRange) => writerSelection({ anchor: beatPos(id, from), head: beatPos(id, to) });
    const step = native.commands.writerEdit.withSelection(selection(before), {
      ...change, create: [], order: [], paragraphs: [], removeBeats: [], removeHeadings: [], removeComments: [], stamped: [id]
    }, editAttribution());
    if (step.result.kind === "refused") { refuseCommand(step.result.reason); return; }
    if (step.result.kind === "unchanged") return;
    step.recordAfter(selection(after));
    publish();
    const fresh = surface.cell(id);
    if (fresh) surface.place(fresh, id, after.from, after.to, false);
  }

  function toggleDirection(surface: NativeTextSurface, id: string, from: number, to: number, backward: boolean): void {
    const cell = scriptCellOf(native.narrationHtml(id));
    const selected = backward ? { from: to, to: from } : { from, to };
    const span = from === to ? directionRangeAt(cell, from) : directionToggleRange(cell, from, to);
    if (!span) { notices.show(DIRECTION_HINT, "warn"); return; }
    if (span.from === span.to) return;
    const on = "off" in span && !span.off;
    const after = !on ? selected : backward ? { from: span.to, to: span.from } : { from: span.from, to: span.to };
    editDirection(surface, id, selected, after, { splices: [], marks: [{ id, from: span.from, to: span.to, mark: "dir", on }] });
  }

  function finishWriterMarkdown(buffered: Draft, text: string): boolean {
    if (buffered.surface !== writerNarration || !/[*~]$/.test(text)) return false;
    if (!inlineMarkdown(scriptCellOf(buffered.cell.innerHTML), buffered.previewCaret)) return false;
    if (finish()) return true;
    const control = writerControls()?.writerFlowControl(), range = control?.selection();
    if (!control || !range || !isCollapsed(range) || range.head.kind !== "beat" || range.head.rowId !== buffered.beat) return true;
    const { rowId: id, offset } = range.head;
    const converted = inlineMarkdown(scriptCellOf(native.narrationHtml(id)), offset);
    const before = writerSelection(range);
    if (!converted || !before) return true;
    const { open, size, mark, caret } = converted;
    const step = native.commands.writerEdit.withSelection(before, {
      splices: [{ id, name: false, from: open, to: open + size, insert: [] },
        { id, name: false, from: offset - size, to: offset, insert: [] }],
      marks: [{ id, from: open + size, to: offset - size, mark, on: true }],
      create: [], order: [], paragraphs: [], removeBeats: [], removeHeadings: [], removeComments: [], stamped: [id]
    }, editAttribution());
    if (step.result.kind === "refused") { refuseCommand(step.result.reason); return true; }
    const at = beatPos(id, caret), after = { anchor: at, head: at };
    step.recordAfter(writerSelection(after));
    publish();
    control.place(after);
    control.formatAtCaret(mark);
    return true;
  }

  function caretAnchor(beat: string, offset: number) {
    const target = { beat, cell: "narration" } as const;
    const anchored = native.commands.anchorText(target, offset);
    return anchored.kind === "anchored" ? anchored.range : null;
  }

  function pendingHeadingRow(doc: FlowDoc, beat: string) {
    const index = doc.rows.findIndex(row => row.id === beat);
    const row = doc.rows[index];
    return row && startsParagraph(doc, index) && projection(scriptCellOf(row.audioText)).startsWith(HEADING_MARKER) ? row : null;
  }

  function noteHeadingSelection(): void {
    if (!headingCandidates.size || stopped || draft?.composing || document.activeElement?.id !== "writer-doc") return;
    const focus = document.getSelection()?.focusNode;
    const element = focus instanceof Element ? focus : focus?.parentElement;
    const beat = element?.closest(".wr-beat")?.getAttribute("data-id");
    if (!beat || !headingCandidates.has(beat)) return;
    const head = writerControls()?.writerFlowControl()?.selection()?.head;
    if (head?.kind !== "beat" || head.rowId !== beat) return;
    const row = documentReader.read(doc => doc && pendingHeadingRow(doc, beat));
    if (!row) return;
    const newline = projection(scriptCellOf(row.audioText)).indexOf("\n");
    if (newline === -1 || head.offset <= newline) pendingHeading = beat;
  }

  function writerAnchor(point: FlowPos) {
    if (point.kind === "heading") {
      const anchored = native.commands.anchorText({ beat: point.sceneId, cell: "name" }, point.offset);
      return anchored.kind === "anchored" ? anchored.range : null;
    }
    const nativePoint = native.narrationCaret(point.rowId, point.offset);
    return nativePoint ? caretAnchor(nativePoint.beat, nativePoint.offset) : native.anchorProjectedCaret(point.rowId, false, point.offset);
  }

  function writerSelection(range: FlowRange | null): NativeUndoSelectionInput | null {
    if (!range) return null;
    const anchor = writerAnchor(range.anchor), head = writerAnchor(range.head);
    return anchor && head ? { anchor, head } : null;
  }

  function applyWriterFlow(range: FlowRange, operation: (doc: FlowDoc, ports: FlowPorts, shown: DocumentView) => FlowOutcome,
    beforeWrite?: (doc: DocumentView) => void): boolean | undefined {
    if (stopped || draft?.composing) { beforePress(); return; }
    const refusal = admissionRefusal();
    if (refusal) { refuseCommand(refusal); return; }
    const control = writerControls()?.writerFlowControl();
    if (!control || !control.selection() || finish(undefined, false)) { session.refuse(STALE); return; }
    const selection = control.selection();
    if (!selection || JSON.stringify(selection) !== JSON.stringify(range) || !paintIsCurrent()) { session.refuse(STALE); return; }
    const after = writeWriterFlow(range, operation, beforeWrite);
    if (after) control.place(after, true);
    return !!after;
  }

  function captureVisualSelection(range: FlowRange) {
    if (!withinOneBeat(range) || range.head.kind !== "beat" || beforePress()) return null;
    const { rowId } = range.head, backward = range.anchor.offset > range.head.offset;
    const from = native.narrationCaret(rowId, Math.min(range.anchor.offset, range.head.offset), true);
    const to = native.narrationCaret(rowId, Math.max(range.anchor.offset, range.head.offset));
    if (from && to && from.beat !== to.beat && paintIsCurrent()) {
      const a = range.anchor.offset, b = range.head.offset;
      const joined = native.captureJoinedRange(rowId, false, Math.min(a, b), Math.max(a, b), "assign-visual");
      if (joined) return (html: string) => {
        const refusal = admissionRefusal();
        if (refusal) { refuseCommand(refusal); return null; }
        const live = joined.locate();
        if (!live || !paintIsCurrent()) { session.refuse(STALE); return null; }
        const start = beatPos(rowId, live.start), end = beatPos(rowId, live.end);
        const selected = backward ? { anchor: end, head: start } : { anchor: start, head: end };
        return writeWriterFlow(selected, (doc, ports) => setVisualForRange(doc, selected, html, ports)) ?? null;
      };
    }
    const anchored = from && to && from.beat === to.beat && native.commands.anchorText({ beat: from.beat, cell: "narration" }, from.offset, to.offset);
    const intact = anchored && anchored.kind === "anchored" && native.captureTextIdentity(anchored.range);
    if (!anchored || anchored.kind !== "anchored" || !intact || !paintIsCurrent()) { session.refuse(STALE); return null; }
    return (html: string) => {
      const refusal = admissionRefusal();
      if (refusal) { refuseCommand(refusal); return null; }
      const live = intact() && native.resolveTextSelection(anchored.range);
      const a = live && rowPoint(live.anchor), b = live && rowPoint(live.head);
      if (!a || !b || a.row !== b.row || !paintIsCurrent()) { session.refuse(STALE); return null; }
      const start = beatPos(a.row, a.offset), end = beatPos(b.row, b.offset);
      const selected = backward ? { anchor: end, head: start } : { anchor: start, head: end };
      return writeWriterFlow(selected, (doc, ports) => setVisualForRange(doc, selected, html, ports)) ?? null;
    };
  }

  function writeWriterFlow(range: FlowRange, operation: (doc: FlowDoc, ports: FlowPorts, shown: DocumentView) => FlowOutcome,
    beforeWrite?: (doc: DocumentView) => void): FlowRange | undefined {
    const shown = documentReader.current();
    if (!shown) { session.refuse(STALE); return; }
    const attribution = editAttribution();
    const ports = { ...writerFlowPorts, operations: { id: randomIds.id("edit"), by: attribution.by } };
    const outcome = operation(shown as unknown as FlowDoc, ports, shown);
    if (!outcome) return;
    if ("refused" in outcome) { refuseCommand(outcome.refused); return; }
    if ("move" in outcome) return { anchor: outcome.move, head: outcome.move };
    const start = writerSelection(range);
    const plan = writerEditPlan(shown as unknown as FlowDoc, outcome, range, ports, !sharedSession());
    if (!start) { session.refuse(STALE); return; }
    if (!plan) { session.refuse(UNSUPPORTED); return; }
    const records = outcome.clipboard ? sharedPastedRecords(shown, outcome.clipboard) : undefined;
    if (records === null) { session.refuse(UNSUPPORTED); return; }
    if (keyWaitingBroll()) {
      publish();
      return writeWriterFlow(range, operation, beforeWrite);
    }
    beforeWrite?.(shown);
    const step = native.commands.writerEdit.withSelection(start, records ? { ...plan, ...records } : plan, attribution);
    if (step.result.kind === "refused") { refuseCommand(step.result.reason); return; }
    if (step.result.kind === "unchanged") return;
    step.recordAfter(writerSelection(outcome.selection));
    native.endTypingGroup();
    publish();
    if (outcome.notice) notices.show(outcome.notice, outcome.noticeTone);
    return outcome.selection;
  }

  function leaveHeadingLine(force = false, beforeEdit?: () => WriterHeadingTarget | null, visual = false):
    { readonly target: WriterHeadingTarget | null | undefined } | undefined {
    if (!pendingHeading || draggingHeading || stopped || draft?.composing || native.isClosingOrClosed()) return;
    const focus = document.activeElement?.id === "writer-doc";
    const control = writerControls()?.writerFlowControl();
    const range = control?.selection() ?? null;
    if (!force && (!range || !focus)) return;
    const beat = pendingHeading;
    const row = documentReader.read(doc => doc && pendingHeadingRow(doc, beat));
    if (!row) { pendingHeading = null; return; }
    const text = projection(scriptCellOf(row.audioText));
    const newline = text.indexOf("\n");
    const point = range?.head;
    if (!force && point?.kind === "beat" && (point.rowId === beat ? newline === -1 || point.offset <= newline
      : writerNarration.cell(beat)?.parentElement === writerNarration.cell(point.rowId)?.parentElement && newline === -1)) return;
    const target = beforeEdit?.();
    pendingHeading = null;
    try {
      const refusal = admissionRefusal();
      if (refusal) { refuseCommand(refusal); return; }
      const cell = writerNarration.cell(beat);
      if (!cell || finish(undefined, false, true)) return;
      const current = writerNarration.cell(beat);
      if (!current || !paintIsCurrent() || !shownWriterBeat(current, beat)) { refuseCommand(STALE); return; }
      // why: finishing a solo draft can restore the old typing caret over the selection that left the heading
      const keep = sharedSession() ? control?.selection() ?? range : range;
      const offset = keep?.head.kind === "beat" && keep.head.rowId === beat ? keep.head.offset : 0;
      if (visual) native.endTypingGroup();
      const before = writerSelection(keep);
      const step = native.commands.finalizeHeading.withSelection(before, beat, offset, false);
      if (step.result.kind === "refused") { refuseCommand(step.result.reason); return; }
      if (step.result.kind !== "written") return;
      const { heading, consumed, beat: landing, notice } = step.result;
      const remap = (point: FlowPos) => point.kind !== "beat" || point.rowId !== beat ? point
        : heading && (visual ? landing !== beat : point.offset < consumed)
          ? headingPos(heading, Math.min(storedSceneName(native.document(), heading)?.length ?? 0, Math.max(0, point.offset - HEADING_MARKER.length)))
          : beatPos(landing, Math.max(0, point.offset - consumed));
      const after = keep && { anchor: remap(keep.anchor), head: remap(keep.head) };
      step.recordAfter(writerSelection(after));
      native.endTypingGroup();
      publish();
      if (focus && after) control?.place(after, true);
      if (notice) notices.show(notice, "warn");
      // why: a range captured inside a surviving beat stays bounded when only its prefix is removed.
      return { target: target && target.beat === beat ? { beat, from: target.from - consumed, to: target.to - consumed } : target };
    } catch (error) {
      report(error);
      refuseCommand(UNSUPPORTED);
    }
  }

  function settleHeadingBeforeEdit(narration: Element | null, beforeEdit?: () => WriterHeadingTarget | null) {
    if (!pendingHeading) return;
    const first = narration?.parentElement?.firstElementChild;
    if (first?.getAttribute("data-id") === pendingHeading && !first.querySelector("br")) return;
    return leaveHeadingLine(false, beforeEdit);
  }

  function structureCaret(cell: Element, selected = false, tag = false, joined = false, heading = false) {
    const refusal = admissionRefusal();
    if (refusal) { refuseCommand(refusal); return null; }
    const directed = readSelection(cell, document.getSelection());
    if (!directed || !selected && directed.anchor !== directed.head) { session.refuse(UNSUPPORTED); return null; }
    const backward = directed.anchor > directed.head;
    const selection = { from: Math.min(directed.anchor, directed.head), to: Math.max(directed.anchor, directed.head) };
    if (!tag && touchesProtectedText(cell, selection, selected)) { session.refuse(UNSUPPORTED); return null; }
    const current = flushForInput(cell, selection, false, directed.anchor === directed.head);
    if (!current) return null;
    const beat = current.cell.getAttribute("data-id") ?? "";
    const row = documentReader.read(doc => doc?.rows.find(item => item.id === beat));
    const visual = visualTextSurface.cellAt(cell) === cell;
    const surface = visual ? visualTextSurface : narrationSurfaceOf(current.cell);
    const html = visual ? native.document().rows.find(item => item.id === beat)?.visualText : native.narrationHtml(beat);
    // why: typing follows its words into a joined beat, but a press meant for the beat that is gone is refused once
    const joinedAway = current.cell !== cell && !native.readRow(cell.getAttribute("data-id") ?? "");
    if (current.stale || joinedAway || !row || !surface.painted(current.cell, row) || row[visual ? "visualText" : "audioText"] !== html) {
      session.refuse(STALE);
      return null;
    }
    const { from: offset, to } = html && /[\uD800-\uDBFF]/.test(html)
      ? clampRange(scriptCellOf(html), current.selection.from, current.selection.to) : current.selection;
    const at = (at: number, right = false) => (visual ? native.visualCaret : native.narrationCaret)(beat, at, right);
    const anchor = (point: { beat: string; offset: number }) => {
      const result = native.commands.anchorText({ beat: point.beat, cell: visual ? "visual" : "narration" }, point.offset);
      return result.kind === "anchored" ? result.range : null;
    };
    if (joined && offset !== to) {
      const joined = native.captureJoinedRange(beat, visual, offset, to);
      if (joined) return { beat, offset, endOffset: to, before: joined.before.anchor, surface, html, range: null, backward: null,
        captured: joined, joined: backward ? { anchor: joined.before.head, head: joined.before.anchor } : joined.before };
    }
    const point = at(offset, offset !== to);
    if (heading && !point && offset === to && selection.from === selection.to && surface === writerNarration && headingCandidates.has(beat)
      && documentReader.read(doc => doc && pendingHeadingRow(doc, beat))) {
      const before = native.anchorProjectedCaret(beat, false, offset);
      if (before) return { beat, offset, endOffset: to, before, surface, html, range: null, backward: null };
    }
    const before = point && anchor(point);
    if (!point || !before) { session.refuse(STALE); return null; }
    if (offset === to) {
      if (selection.from !== selection.to) { session.refuse(STALE); return null; }
      return { beat, offset, endOffset: to, before, surface, html, range: null, backward: null };
    }
    const end = at(to);
    if (!end || point.beat !== end.beat) { session.refuse(UNSUPPORTED); return null; }
    const anchored = native.commands.anchorText(before.target, point.offset, end.offset);
    if (anchored.kind === "refused") { session.refuse(anchored.reason); return null; }
    const right = backward ? anchor(end) : null;
    if (backward && !right) { session.refuse(STALE); return null; }
    return { beat, offset, endOffset: to, before, surface, html, range: anchored.range, backward: right && { anchor: right, head: before } };
  }

  function insertWriterBeat(beat: string, side: "above" | "below", before: NativeTextRange, keep: boolean, transferParagraphStart = false): void {
    const step = native.commands.insertAdjacentBeat.withSelection(before, beat, side, editAttribution(), transferParagraphStart);
    if (step.result.kind === "refused") { refuseCommand(step.result.reason); return; }
    const landing = keep ? beat : step.result.created;
    step.recordAfter(caretAnchor(landing, 0));
    publish();
    const fresh = writerNarration.cell(landing);
    if (fresh) writerNarration.place(fresh, landing, 0, 0, true);
  }

  function refuseWriterEnter(beat: string, from: number, to: number, cell: "narration" | "name"): false {
    const key = JSON.stringify([native.revision(), cell, beat, from, to]);
    if (key !== lastWriterEnterRefusal) {
      lastWriterEnterRefusal = key;
      refuseCommand(UNSUPPORTED);
    }
    return false;
  }

  function writerSplit(caret: NonNullable<ReturnType<typeof structureCaret>>, shown: ReturnType<typeof documentReader.current>): boolean {
    const doc = native.document(), index = doc.rows.findIndex(row => row.id === caret.beat);
    const row = doc.rows[index];
    if (!row) return false;
    const at = (offset: number) => beatPos(caret.beat, offset);
    const plan = enterAt(doc as unknown as FlowDoc, { anchor: at(caret.offset), head: at(caret.endOffset) }, writerFlowPorts);
    if (!plan) return false;
    const refuse = () => refuseWriterEnter(caret.beat, caret.offset, caret.endOffset, "narration");
    if (!("rows" in plan)) return refuse();
    if (plan.rows.length === doc.rows.length + 1) {
      const above = plan.rows[index]?.id !== row.id;
      const fresh = plan.rows[index + (above ? 0 : 1)];
      if (fresh?.audioText && !above) return true;
      const side = above ? "above" : "below";
      if (!fresh || caret.range || !sameNativeInsertPlacement(shown, doc, row.id, side)) {
        return refuse();
      }
      keyWaitingBroll();
      insertWriterBeat(row.id, side, caret.before, above, fresh.paragraphStart === true);
      return false;
    }
    const planned = plan.rows[index];
    if (!caret.range && plan.rows.length === doc.rows.length - 1) {
      const range = { anchor: at(caret.offset), head: at(caret.endOffset) };
      applyWriterFlow(range, (current, ports) => enterAt(current, range, ports));
      return false;
    }
    if (plan.rows.length !== doc.rows.length || planned?.id !== row.id || planned.paragraphStart !== true) {
      return refuse();
    }
    if (caret.range) return row.paragraphStart === true ? refuse() : true;
    if (row.paragraphStart) return false;
    keyWaitingBroll();
    const step = native.commands.setField.withSelection(caret.before, { kind: "beat", id: row.id, field: "paragraphStart" }, true);
    if (step.result.kind === "refused") refuseCommand(step.result.reason);
    if (step.result.kind === "written") {
      step.recordAfter(caret.before);
      publish();
      show({ anchor: { target: caret.before.target, offset: caret.offset }, head: { target: caret.before.target, offset: caret.offset } });
    }
    return false;
  }

  function split(cell: Element, writer = false): void {
    if (draft?.composing) { refuseCommand(PENDING); return; }
    const shown = writer ? documentReader.current() : null;
    const visual = visualTextSurface.cellAt(cell) === cell;
    const caret = structureCaret(cell, true, visual, visual, writer);
    if (!caret) return;
    if (caret.surface === writerNarration && !caret.range && headingCandidates.has(caret.beat)) {
      if (!paintIsCurrent()) { refuseCommand(STALE); return; }
      keyWaitingBroll();
      const step = native.commands.finalizeHeading.withSelection(caret.before, caret.beat, caret.offset, true);
      if (step.result.kind === "refused") { refuseCommand(step.result.reason); return; }
      if (step.result.kind === "written") {
        const { beat, offset, notice } = step.result;
        if (pendingHeading === caret.beat) pendingHeading = null;
        step.recordAfter(native.anchorProjectedCaret(beat, false, offset));
        publish();
        const fresh = writerNarration.cell(beat);
        if (fresh) writerNarration.place(fresh, beat, offset, offset, true);
        if (notice) notices.show(notice, "warn");
        return;
      }
    }
    if (writer && !writerSplit(caret, shown)) return;
    if (keyWaitingBroll(visual ? caret.beat : undefined) && writer) publish();
    const step = visual ? native.commands.splitVisual.withSelection(caret.joined ?? caret.backward ?? caret.range ?? caret.before,
      caret.beat, caret.html ?? "", caret.offset, caret.endOffset, editAttribution())
      : caret.range ? native.commands.deleteAndSplit.withSelection(caret.backward ?? caret.range, caret.range)
      : native.commands.splitRow.withSelection(caret.before, caret.before);
    // why: after nested rejoins a member can span multiple text ranges. The single-span split refuses
    // before writing, but the Writer plan can split those ranges at the same validated selection.
    if (writer && !visual && caret.offset === caret.endOffset && step.result.kind === "refused" &&
        step.result.reason === "range" && native.usesInlineJoins() &&
        (native.readRow(caret.beat)?.members.length ?? 0) > 1) {
      const point = beatPos(caret.beat, caret.offset), range = { anchor: point, head: point };
      applyWriterFlow(range, (doc, ports) => enterAt(doc, range, ports));
      return;
    }
    if (step.result.kind === "refused") { refuseCommand(step.result.reason); return; }
    if (step.result.kind === "unchanged") return;
    const beat = step.result.created;
    step.recordAfter(native.anchorProjectedCaret(beat, visual, 0));
    publish();
    const fresh = caret.surface.cell(beat);
    if (fresh) caret.surface.place(fresh, beat, 0, 0, true);
  }

  function formatWriterSelection(mark: NativePlainMark): boolean {
    const range = writerControls()?.writerFlowControl()?.selection();
    if (!range || isCollapsed(range) || mark === "dir" || mark === "cue") return false;
    applyWriterFlow(range, (doc, ports) => setMarkAcross(doc, range, mark, ports));
    return true;
  }

  function format(cell: Element, mark: NativePlainMark): void {
    if (stopped || draft?.composing) { beforePress(); return; }
    if (cell.id === "writer-doc" && formatWriterSelection(mark)) return;
    const selected = structureCaret(cell, true, false, true);
    if (!selected) return;
    if (mark === "dir" && selected.surface !== visualTextSurface) {
      const backward = selected.joined ? selected.joined.anchor !== selected.before : !!selected.backward;
      toggleDirection(selected.surface, selected.beat, selected.offset, selected.endOffset, backward);
      return;
    }
    if (selected.joined) {
      const { surface, beat, offset, endOffset, joined } = selected;
      const step = native.commands.formatJoinedText.withSelection(joined, beat, surface === visualTextSurface, offset, endOffset, mark);
      if (step.result.kind === "refused") { refuseCommand(step.result.reason); return; }
      if (step.result.kind === "unchanged") return;
      step.recordAfter(joined);
      publish();
      const updated = surface.cell(beat), reverse = joined.anchor !== selected.before;
      if (updated) surface.place(updated, beat, reverse ? endOffset : offset, reverse ? offset : endOffset, false);
      return;
    }
    if (!selected.range) {
      const fresh = selected.surface.cell(selected.beat);
      if (selected.surface === writerNarration) writerControls()?.writerFlowControl()?.formatAtCaret(mark);
      else if (fresh && mark !== "dir" && mark !== "cue") {
        togglePendingMark(fresh, scriptCellOf(selected.html ?? ""), selected.offset, mark, fresh.matches(".wr-flow-visual-text"));
        updateToolbarState(fresh);
      } else session.refuse(UNSUPPORTED);
      return;
    }
    const { offset, endOffset } = selected;
    const on = !markThroughout(scriptCellOf(selected.html ?? ""), offset, endOffset, mark);
    const before = selected.backward ?? selected.range;
    const step = native.commands.formatText.withSelection(before, selected.range, { kind: "plain", mark, on });
    if (step.result.kind === "refused") { refuseCommand(step.result.reason); return; }
    if (step.result.kind === "unchanged") return;
    step.recordAfter(before);
    publish();
    const updated = selected.surface.cell(selected.beat);
    if (updated) selected.surface.place(updated, selected.beat, selected.backward ? endOffset : offset,
      selected.backward ? offset : endOffset, false);
  }

  function linkText(cell: Element, button: Element): void {
    const selected = structureCaret(cell, true, false, true);
    if (!selected) return;
    const { range, backward, surface, captured, joined, beat } = selected;
    if (!range && !captured) { notices.show("Select some text inside one cell, then add a link.", "warn"); return; }
    const wrap = button.closest(".writer-bar") ?? surface.cell(selected.beat)?.closest(".field-wrap");
    const popover = wrap?.querySelector<HTMLElement>(".link-popover");
    if (!popover) return;
    closeLink?.();
    const unchanged = range && native.captureTextIdentity(range);
    closeLink = openLinkPopover(popover, href => {
      closeLink = null;
      const refusal = admissionRefusal();
      if (refusal) { refuseCommand(refusal); return; }
      if (captured && joined) {
        const span = captured.locate();
        if (!span) { session.refuse(STALE); return; }
        const { start, end } = span;
        if (href) {
          const step = native.commands.formatJoinedText.withSelection(joined, beat, surface === visualTextSurface, start, end, "link", href);
          if (step.result.kind === "refused") { refuseCommand(step.result.reason); return; }
          if (step.result.kind === "written") {
            step.recordAfter(captured.before.head);
            publish();
          }
        }
        const fresh = surface.cell(beat);
        const reverse = joined !== captured.before;
        if (fresh) surface.place(fresh, beat, href || reverse ? end : start, href ? end : reverse ? start : end, false);
        if (fresh && href) caretOutOfLinkEnd(fresh);
        return;
      }
      if (!range) return;
      const live = native.resolveTextSelection(range);
      if (!live || !unchanged?.()) { session.refuse(STALE); return; }
      const offsets = range.target.cell === "visual" ? shownVisualSelection(live, beat) : {
        from: native.narrationOffset(beat, range),
        to: native.narrationOffset(beat, { from: range.to }, -1)
      };
      if (!offsets || offsets.from === null || offsets.to === null) { session.refuse(STALE); return; }
      if (href) {
        const step = native.commands.formatText.withSelection(backward ?? range, range, { kind: "link", href });
        if (step.result.kind === "refused") { refuseCommand(step.result.reason); return; }
        if (step.result.kind === "written") {
          step.recordAfter(native.anchorProjectedCaret(beat, range.target.cell === "visual", offsets.to));
          publish();
        }
      }
      const fresh = surface.cell(beat);
      if (fresh) surface.place(fresh, beat, href || backward ? offsets.to : offsets.from,
        !href && backward ? offsets.from : offsets.to, false);
      if (fresh && href) caretOutOfLinkEnd(fresh);
    });
  }

  function labelVisual(beat: string, from: number, to: number, label: NativeVisualLabel, landing: number, before: NativeUndoSelectionInput): boolean {
    const range = visualRange(beat, from, to);
    if (!range) { refuseCommand(UNSUPPORTED); return false; }
    const step = native.commands.labelVisual.withSelection(before, range, label);
    if (step.result.kind === "refused") { refuseCommand(step.result.reason); return false; }
    const after = visualRange(beat, landing);
    if (after) step.recordAfter(after);
    publish();
    const updated = visualTextSurface.cell(beat);
    if (updated) visualTextSurface.place(updated, beat, landing, landing, false);
    return true;
  }

  function closeTagField(restore: boolean): void {
    const open = tagField;
    if (!open) return;
    tagField = null;
    open.handle.close(false);
    showTagFieldOpen(visualTextSurface.cell(open.beat) ?? open.cell, null);
    if (restore) open.restore();
  }

  function shownRange(cell: Element, from: number, to: number): Range {
    const start = posToDom(cell, from), end = posToDom(cell, to), range = document.createRange();
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
    return range;
  }

  function otherMentions(model: readonly Run[], words: string, from: number, to: number): number {
    const media = holdsMedia(model);
    const counted = tagOccurrences(model, words).some(span => span.from >= from && span.to <= to && (media || span.from === from));
    return Math.max(0, (native.captureTagMentions(native.document().rows, words)?.hits ?? 0) - (counted ? 1 : 0));
  }

  // why: a ruled label's words are its name and names stop at 80 characters, so a cut would drop the rest
  function nameTooLong(cat: TagFieldPick["cat"], words: string, shown: string): boolean {
    if (!isRuledTagCategory(cat) || Array.from(words).length <= 80 || tagPickOutcome(cappedText(words, 80), cat, shown) === "rewrite") return false;
    notices.show("That is too long to be a tag's name.", "warn");
    return true;
  }

  function applyEverywhere(pick: TagFieldPick, name: string, words: string, beat: string, at: number | null): boolean {
    const shown = registryEntryOf(native.document(), pick.cat, name)?.name || name;
    if (nameTooLong(pick.cat, words, shown)) return false;
    closeTagField(false);
    let after = at;
    const hits = tagEveryMention(words, pick.cat, name, at === null ? undefined : {
      rowId: beat, field: "visualText", before: at,
      after: (cell, before) => {
        after = endAfterTaggingAll(cell, words, before, pick.cat, shown);
        return after;
      }
    });
    const fresh = visualTextSurface.cell(beat), caret = hits ? after : at;
    if (fresh && caret !== null) visualTextSurface.place(fresh, beat, caret, caret, false);
    return true;
  }

  function pickVisualTag(cell: HTMLElement): void {
    closeTagField(false);
    typedTag.cancel();
    if (stopped || draft?.composing) { beforePress(); return; }
    const change = currentPlainTags()?.openSharedChange(cell);
    if (change !== undefined) {
      if (change) notices.show(TAG_REFUSAL_NOTICE[change], "warn");
      return;
    }
    const caret = structureCaret(cell, true, true, true);
    if (!caret) return;
    let selected = caret;
    const collapsed = caret.offset === caret.endOffset;
    if (collapsed) {
      const word = tagWordAtCaret(scriptCellOf(caret.html ?? ""), caret.offset);
      if (word === "link") { notices.show(TAG_REFUSAL_NOTICE.link, "warn"); return; }
      if (!word || word === "tagged") { session.refuse(UNSUPPORTED); return; }
      setCellSelection(cell, word.from, word.to);
      const picked = structureCaret(cell, true, true, true);
      if (!picked?.range && !picked?.joined) {
        const fresh = visualTextSurface.cell(caret.beat);
        if (fresh) visualTextSurface.place(fresh, caret.beat, caret.offset, caret.offset, false);
        return;
      }
      selected = picked;
    }
    const { beat, offset, endOffset, html, range, backward } = selected;
    // why: words across joined members are tagged as one through the joined-range write, as Tag all mentions does
    const across = !range && selected.joined ? native.captureJoinedRange(beat, true, offset, endOffset) : null;
    if (!range && !across) { session.refuse(UNSUPPORTED); return; }
    const model = scriptCellOf(html ?? "");
    const phrase = plainTagPhrase(projection(model).slice(offset, endOffset));
    if (!phrase || sliceCell(model, offset, endOffset).some(run => run.atom || run.marks.href)) {
      session.refuse(UNSUPPORTED);
      return;
    }
    const unchanged = range && native.captureTextIdentity(range);
    const liveSelection = () => {
      const at = across?.locate();
      if (across) return at ? { from: at.start, to: at.end } : null;
      return range && unchanged?.() ? shownVisualSelection(native.resolveTextSelection(range), beat) : null;
    };
    const back = collapsed ? caret.before : null;
    const from = offset + phrase.lead, to = endOffset - phrase.trail;
    if (sliceCell(model, from, to).some(run => run.marks.tag)) { notices.show(TAG_REFUSAL_NOTICE["tag-selection"], "warn"); return; }
    const runs = new Map<string, string>();
    const wordsFor = (name: string): string => {
      const known = runs.get(name);
      if (known !== undefined) return known;
      const run = nameRunAround(model, from, to, name);
      const shown = run ? projection(model).slice(run.from, run.to) : phrase.text;
      runs.set(name, shown);
      return shown;
    };
    const marked = () => {
      const fresh = visualTextSurface.cell(beat), live = liveSelection();
      return fresh && live ? shownRange(fresh, Math.min(live.from, live.to), Math.max(live.from, live.to)) : null;
    };
    const saved = shownRange(cell, offset, endOffset);
    const caretAtWords = (): void => {
      const fresh = visualTextSurface.cell(beat), at = range && shownVisualSelection(native.resolveTextSelection(range), beat);
      const end = at ? Math.max(at.from, at.to) : endOffset;
      if (fresh) visualTextSurface.place(fresh, beat, end, end, false);
    };
    const restore = (): void => {
      const fresh = visualTextSurface.cell(beat);
      if (!fresh) return;
      if (back) {
        const point = shownVisualSelection(native.resolveTextSelection(back), beat);
        if (point) visualTextSurface.place(fresh, beat, point.from, point.from, false);
        return;
      }
      const live = liveSelection();
      if (live) visualTextSurface.place(fresh, beat, backward ? live.to : live.from, backward ? live.from : live.to, false);
      else caretAtWords();
    };
    const apply = (pick: TagFieldPick, all: boolean): boolean => {
      const name = cappedText(pick.name, 80);
      if (isBlankTagName(name)) { notices.show("Give the label a name first.", "warn"); return false; }
      const refusal = admissionRefusal();
      if (refusal) { closeTagField(false); refuseCommand(refusal); return false; }
      const live = liveSelection();
      if (all) return applyEverywhere(pick, name, phrase.text, beat, live && Math.max(live.from, live.to) - phrase.trail);
      const shownHtml = native.document().rows.find(row => row.id === beat)?.visualText;
      const current = shownHtml === undefined ? null : scriptCellOf(shownHtml);
      const start = live ? Math.min(live.from, live.to) + phrase.lead : 0, end = live ? Math.max(live.from, live.to) - phrase.trail : 0;
      if (!live || !current || projection(current).slice(start, end) !== phrase.text || sliceCell(current, start, end).some(run => run.marks.tag)) {
        closeTagField(false);
        caretAtWords();
        notices.show("Those words changed. Select them again.", "warn");
        return false;
      }
      const shown = registryEntryOf(native.document(), pick.cat, name)?.name || name;
      const run = nameRunAround(current, start, end, shown);
      const labelFrom = run ? run.from : start, labelTo = run ? run.to : end;
      const words = projection(current).slice(labelFrom, labelTo);
      const outcome = tagPickOutcome(words, pick.cat, shown);
      if (nameTooLong(pick.cat, words, shown)) return false;
      closeTagField(false);
      const completion = outcome === "rewrite" ? shown : null;
      const landing = labelFrom + (completion ?? words).length;
      if (range) {
        labelVisual(beat, labelFrom, labelTo, { cat: pick.cat, name: shown, words, completion }, landing, visualRange(beat, labelTo) ?? range);
        return true;
      }
      if (tagOneOccurrence({ rowId: beat, field: "visualText", words, cellText: projection(current), from: labelFrom, to: labelTo }, pick.cat, name)) {
        const fresh = visualTextSurface.cell(beat), after = native.document().rows.find(row => row.id === beat)?.visualText;
        const end = projection(scriptCellOf(after ?? "")).length;
        if (fresh) visualTextSurface.place(fresh, beat, Math.min(landing, end), Math.min(landing, end), false);
      }
      return true;
    };
    const viewedEntries = productionOwner().entries as (doc: ReturnType<typeof documentReader.current>) => ReturnType<ProductionIndexOwner["entries"]>;
    const handle = openTagField(document, {
      items: () => viewedEntries(documentReader.current()).filter(entry => !isTagPlaceName(entry.name)).map(entry => ({ cat: entry.cat.id, name: entry.name, mentions: entry.mentions.length })),
      apply,
      close: restoreSelection => { if (tagField?.handle === handle) closeTagField(restoreSelection); },
      memory: tagPickMemory(),
      clock: now
    }, {
      words: phrase.text, others: otherMentions(model, phrase.text, from, to), wordsFor,
      anchor: () => (saved.startContainer.isConnected ? saved : marked())?.getBoundingClientRect() ?? null
    });
    if (!handle) return;
    tagField = { beat, cell, handle, restore, repaint: () => {
      const fresh = visualTextSurface.cell(beat);
      if (fresh) showTagFieldOpen(fresh, marked(), true);
      handle.refresh();
    } };
    showTagFieldOpen(cell, saved);
  }

  function paintSoloTag(cell: Element, surface: NativeTextSurface, beat: string, landing: number): boolean {
    if (sharedSession() || !(cell instanceof HTMLElement) || !cell.closest("#rows, .wr-flow-visual-box")) return false;
    const row = native.document().rows.find(item => item.id === beat);
    if (!row) return false;
    const column = surface === visualTextSurface ? "visualText" : "audioText";
    const restore = currentPlainTags()?.beforeWrite(cell);
    cell.innerHTML = row[column] ?? "";
    ensureCaretSpots(cell);
    noteFieldPainted(cell, column, row);
    paintGuard().whileShown(() => publish());
    surface.place(cell, beat, landing, landing, false);
    restore?.({ from: landing, to: landing });
    return true;
  }

  function completeBeatTag(cell: Element, pick: TypedTagPick): boolean {
    if (stopped || draft?.composing) { beforePress(); return false; }
    const visual = visualTextSurface.cellAt(cell) === cell;
    const surface = visual ? visualTextSurface : narrationSurfaceOf(cell);
    if (surface.cellAt(cell) !== cell || (surface === writerNarration ? sharedSession() && document.activeElement?.id !== "writer-doc" : document.activeElement !== cell)) return false;
    const caret = structureCaret(cell);
    if (!caret) return false;
    const { beat, offset, before } = caret;
    const from = offset - pick.typed.length;
    const field = visual ? "visual" : "narration";
    const step = native.commands.completeTypedTag.withSelection(before, beat, field, from, offset,
      { cat: pick.cat, name: pick.name, words: pick.typed });
    if (step.result.kind === "refused") { refuseCommand(step.result.reason); return false; }
    if (step.result.kind !== "written") return false;
    const landing = from + (pick.cat === "who" ? 1 : pick.name.length);
    const point = native.projectedCaret(beat, landing, visual);
    const after = point && native.commands.anchorText({ beat: point.beat, cell: field }, point.offset);
    if (after?.kind === "anchored") step.recordAfter(after.range);
    if (paintSoloTag(cell, surface, beat, landing)) return true;
    publish();
    const fresh = surface.cell(beat);
    if (fresh) surface.place(fresh, beat, landing, landing, false);
    return true;
  }

  function changeTag(cell: HTMLElement, change: SharedTagChange): SharedTagChangeResult {
    const beat = cell.getAttribute("data-id") ?? "", visual = visualTextSurface.cellAt(cell) === cell;
    const surface = visual ? visualTextSurface : narrationSurfaceOf(cell);
    if (stopped || draft?.composing) { beforePress(); return "refused"; }
    const refusal = admissionRefusal();
    if (refusal) { refuseCommand(refusal); return "refused"; }
    if (finish()) return "refused";
    const row = documentReader.read(doc => doc?.rows.find(item => item.id === beat));
    const html = visual ? native.document().rows.find(item => item.id === beat)?.visualText : native.narrationHtml(beat);
    if (!row || html == null || row[visual ? "visualText" : "audioText"] !== html || projection(scriptCellOf(html)) !== change.text) return "stale";
    const { from, to, id, depth } = change.span, words = change.text.slice(from, to), cellOf = visual ? "visual" : "narration";
    const at = visual ? native.visualCaret : native.narrationCaret;
    const anchor = (offset: number) => {
      const point = at(beat, offset), anchored = point && native.commands.anchorText({ beat: point.beat, cell: cellOf }, point.offset);
      return anchored?.kind === "anchored" ? anchored.range : null;
    };
    const step = native.commands.changeTag.withSelection(anchor(to), { beat, cell: cellOf },
      { id, start: from, end: to, depth, cat: change.cat, name: change.name, words, completion: change.completion });
    if (step.result.kind === "refused") {
      if (step.result.reason === "range") return "stale";
      refuseCommand(step.result.reason);
      return "refused";
    }
    if (step.result.kind !== "written") return "stale";
    const landing = from + (change.completion ?? words).length;
    const point = at(beat, landing);
    const after = point && native.commands.anchorText({ beat: point.beat, cell: cellOf }, point.offset);
    if (after?.kind === "anchored") step.recordAfter(after.range);
    publish();
    const fresh = surface.cell(beat);
    if (fresh) surface.place(fresh, beat, landing, landing, false);
    return "written";
  }

  let visualListCaret: NativeTextRange | null = null;
  let audioListCaret: RelativePoint | null = null;

  function previewNarrationTags(input: InputEvent, cell: Element): boolean {
    audioListCaret = null;
    if (maybeAutoTagShortcut(input, cell)) {
      if (draft) finish();
      return true;
    }
    updateTagGhost(cell);
    return false;
  }

  function refreshVisualList(beat: string, previous?: typeof tagGhost, input?: InputEvent): void {
    visualListCaret = null;
    const cell = visualTextSurface.cell(beat);
    if (cell && cell === document.activeElement && !typedTag.isOpen() && !currentWhoList()?.isOpen(cell)) {
      if (input && !sharedSession()) keepCaretInView(cell);
      if (input && maybeAutoTagShortcut(input, cell)) return;
      updateTagGhost(cell, previous && { ...previous, cellEl: cell });
      const caret = tagGhost?.cellEl === cell && readCellSelection(cell);
      if (caret) visualListCaret = visualRange(beat, caret.to);
    } else hideTagGhost();
  }

  function beforePeerTagPaint() {
    const field = tagField, opened = typedTag.capturePeerDraft();
    const list = tagGhost, selection = list && document.getSelection();
    const surface = list && splitNarration.cellAt(list.cellEl) ? splitNarration : visualTextSurface;
    const beat = !placement && list && selection?.isCollapsed && selection.anchorNode === list.node && selection.anchorOffset === list.offset
      && surface.cellAt(list.cellEl)?.getAttribute("data-id");
    const caret = beat ? surface === splitNarration
      ? audioListCaret && native.narrationOffset(beat, { from: audioListCaret }, -1)
      : visualListCaret && shownVisualSelection(native.resolveTextSelection(visualListCaret), beat)?.to : null;
    const active = document.activeElement;
    return (doc: ReturnType<typeof native.document>) => {
      repaintTagFieldTrigger();
      if (field && tagField === field) field.repaint();
      if (opened) typedTag.restorePeerPaint(opened, active, doc);
      if (beat && list?.cellEl === active) {
        const cell = surface.cell(beat);
        if (caret != null && cell && surface.mayRestore(active, cell)) {
          surface.place(cell, beat, caret, caret, false);
          if (surface === splitNarration) updateTagGhost(cell, { ...list, cellEl: cell });
          else refreshVisualList(beat, list);
        } else hideTagGhost();
      }
    };
  }

  function beatPasteTarget(cell: Element): Element | null {
    if (!draft) return canPasteBeats() ? cell : null;
    const buffered = draft;
    if (buffered.cell !== cell || buffered.composing || stopped || !paintIsCurrent()) return null;
    const { surface, beat } = buffered, revision = native.revision();
    if (admissionRefusal() || draft !== buffered || native.revision() !== revision) return null;
    const directed = readSelection(cell, document.getSelection());
    if (!directed) return null;
    const backward = directed.anchor > directed.head;
    const range = { from: Math.min(directed.anchor, directed.head), to: Math.max(directed.anchor, directed.head) };
    const settled = flushForInput(cell, range, false, false, revision);
    if (!settled || settled.stale || !(settled.cell instanceof HTMLElement) || !canPasteBeats()) return null;
    const { from, to } = settled.selection;
    surface.place(settled.cell, beat, backward ? to : from, backward ? from : to, false);
    return settled.cell;
  }

  function canPasteBeats(): boolean {
    return !draft && !stopped && paintIsCurrent();
  }

  let active = true;

  async function pastePictureCaption(cell: Element, files: readonly File[], text: string, html: string): Promise<void> {
    const target = beatPasteTarget(cell);
    const selection = target && readSelection(target, document.getSelection());
    if (!target || !selection || !preparePictures || document.activeElement !== target) { refuseCommand(UNSUPPORTED); return; }
    const revision = native.revision();
    const refusal = admissionRefusal();
    if (refusal) { refuseCommand(refusal); return; }
    const video = !sharedSession() && files.length && files.every(file => file.type.startsWith("video/"));
    const prepared = video
      ? { refs: undefined, videoFiles: (await readScriptMedia(files, html)).attach.filter(item => item.kind === "videoFile") }
      : await preparePictures(files, html);
    if (!prepared) return;
    if (!active || native.isClosingOrClosed()) {
      notices.show("The picture finished loading after the script changed, so it was not added.", "warn");
      return;
    }
    const current = readSelection(target, document.getSelection());
    if (!canPasteBeats() || native.revision() !== revision || document.activeElement !== target ||
        current?.anchor !== selection.anchor || current.head !== selection.head) { refuseCommand(STALE); return; }
    inlineText(target, { kind: "paste", text, html, pictures: prepared.refs, videoFiles: "videoFiles" in prepared ? prepared.videoFiles : undefined, revision, videoLinks: true });
  }

  function inlineText(cell: Element, edit: { kind: "line" } | { kind: "cut"; data: DataTransfer } |
    { kind: "paste"; text: string; html: string; pictures?: NativeWriterEdit["pastedPictures"]; videoFiles?: NativeWriterEdit["pastedVideoFiles"]; revision?: number; videoLinks?: boolean; drop?: boolean }): void {
    const line = edit.kind === "line";
    const plain = edit.kind === "paste" && edit.videoLinks && !edit.html ? videoLinksInText(edit.text) : null;
    const text = line ? "\n" : edit.kind === "paste" ? plain?.text ?? edit.text : "";
    let videos = plain?.links.length ? plain.links : undefined;
    if (stopped || draft?.composing) { beforePress(); return; }
    if (edit.kind === "cut" && document.getSelection()?.isCollapsed) return;
    if (!line && cleanText(text) !== text) { refuseCommand(UNSUPPORTED); return; }
    const selected = structureCaret(cell, true, !line, true);
    if (!selected) return;
    const { beat, offset, endOffset, range, before, backward, surface, html } = selected;
    const pictures = edit.kind === "paste" ? edit.pictures : undefined;
    const videoFiles = edit.kind === "paste" ? edit.videoFiles : undefined;
    if (edit.kind === "paste" && (pictures || videoFiles) && native.revision() !== edit.revision) {
      refuseCommand(STALE);
      return;
    }
    const model = scriptCellOf(html ?? "");
    let arm: { nonce: string | null } | false = false;
    let consume = false, tags: readonly DocumentTag[] | undefined, brought: ReadonlySet<string> | undefined, untagged: string | null = null;
    if (edit.kind === "cut") {
      if (!range && !selected.joined) return;
      if (surface === writerNarration) {
        const doc = documentReader.current();
        if (!doc) return;
        writeSharedWriterCut(edit.data, doc, beat, offset, endOffset, writerFlowPorts);
      } else {
        arm = writeSharedTextCut(edit.data, sliceCell(model, offset, endOffset));
        if (!arm) { refuseCommand(UNSUPPORTED); return; }
      }
    }
    let insert: readonly Run[] = text ? [{ text, marks: {} }] : [];
    let landing = offset + text.length;
    if (edit.kind === "paste" && edit.html && surface !== writerNarration) {
      const got = readSharedCellPaste(edit.html, text, cell, offset, endOffset, deleteRange(model, offset, endOffset),
        before.target.cell === "visual" ? "visualText" : "audioText", beat, native.document, cutNonce,
        { pictures: !!pictures, videoLinks: !!edit.videoLinks, drop: !!edit.drop });
      if (!got) { refuseCommand(UNSUPPORTED); return; }
      if (pictures?.length === 0 && !got.runs.length && !got.videos.length) return;
      insert = got.runs;
      brought = got.brought;
      untagged = got.untagged;
      landing = got.end;
      consume = got.fromCut;
      if (got.videos.length) videos = got.videos;
    } else if (edit.kind !== "cut" && (line ? surface !== writerNarration || !(range || selected.joined) : !cell.closest("#writer"))) {
      const broken = line ? breakLine(model, offset, endOffset) : null;
      const next = broken?.cell ?? replaceText(model, offset, endOffset, text);
      const added = cellLength(next) - cellLength(deleteRange(model, offset, endOffset));
      insert = sliceCell(next, offset, offset + added);
      if (!line && offset < endOffset) {
        const kept = tagsKeptAround(model, offset, endOffset);
        insert = insert.map(run => run.atom ? run : { ...run, marks: withTagStack(run.marks, kept) });
      }
      landing = broken?.pos ?? offset + added;
    }
    if (edit.kind === "paste" && !edit.html && insert.length) {
      insert = autoLinkCell(insert);
      if (!edit.drop && !cell.closest("#writer")) insert = portText.cleanPastedCell(insert);
    }
    // why: replacing identical runs would give them new identities and undo a peer's concurrent deletion.
    if (edit.kind === "paste" && !pictures && !videos && !videoFiles && !consume && offset < endOffset &&
      cellLength(insert) === endOffset - offset && sameCell(sliceCell(model, offset, endOffset), insert)) {
      native.endTypingGroup();
      const fresh = surface.cell(beat);
      if (fresh) surface.place(fresh, beat, landing, landing, false);
      return;
    }
    if (edit.kind === "paste" && !consume && insert.length) {
      const placed = separatePastedPlaces(native.document(), deleteRange(model, offset, endOffset), offset, insert, brought);
      if (placed) { insert = placed.runs; tags = placed.tags; }
    }
    let shots: DocumentShot[] | undefined;
    if (!sharedSession() && edit.kind === "paste" && before.target.cell === "visual" && insert.some(run => run.atom === "broll")) {
      const doc = native.document(), known = new Set(doc.brollShots.map(shot => shot.id));
      const seed = brollSeedOf(doc.rows.find(row => row.id === beat), portText);
      shots = brollInCell(insert).filter(shot => shot.id && shot.name && !known.has(shot.id))
        .map(shot => newBrollShot(shot.id, { name: shot.name, desc: shot.desc, ...seed }));
    }
    if (selected.joined || shots?.length || tags || pictures || videos || videoFiles || !sharedSession() && edit.kind === "paste" && insert.some(run => run.marks.tag)) {
      const field = before.target.cell === "visual" ? "visualText" : "audioText";
      const original = selected.joined ?? backward ?? range ?? before;
      const reverse = selected.joined ? selected.joined.anchor !== before : !!backward;
      if (commitRowSplice({ beat, field, surface }, { from: offset, to: endOffset }, original, insert, landing, { pictures, videos, videoFiles, reverse, tags, shots })) {
        if (arm) cutNonce = arm.nonce;
        if (consume) cutNonce = null;
        if (untagged) notices.show(untagged, "warn");
      }
      if (videos && !sharedSession()) thumbnailsAfterPaste(beat, videos, null);
      return;
    }
    const nativeStart = native.resolveTextSelection(range ?? before)?.anchor.offset ?? offset;
    const step = native.commands.replaceText.withSelection(backward ?? range ?? before, range ?? before,
      insert, editAttribution());
    if (step.result.kind === "recovery") { refuseCommand(step.result.reason); return; }
    if (step.result.kind === "unchanged") return;
    if (arm) cutNonce = arm.nonce;
    if (consume) cutNonce = null;
    if (untagged) notices.show(untagged, "warn");
    if (!line && surface === writerNarration && offset < HEADING_MARKER.length) {
      headingCandidates.delete(beat);
      if (pendingHeading === beat) pendingHeading = null;
    }
    const visual = before.target.cell === "visual";
    const point = visual ? { beat: before.target.beat, offset: nativeStart + landing - offset } : native.narrationCaret(beat, landing);
    const after = point && native.commands.anchorText({ ...before.target, beat: point.beat }, point.offset);
    if (visual && point) landing = native.visualPoint(point.beat, point.offset)?.offset ?? landing;
    if (after?.kind === "anchored") step.recordAfter(after.range);
    if (currentPlainTags()?.isOpen(cell) && paintSoloTag(cell, surface, beat, landing)) return;
    publish();
    const fresh = surface.cell(beat);
    if (fresh) surface.place(fresh, beat, landing, landing, false);
    if (before.target.cell === "visual" && fresh && currentWhoList()?.isOpen()) {
      updateVisualWhoList(beat);
    }
  }

  function joinDirection(event: Event, cell: Element, words = false): -1 | 1 | null {
    const key = event.type === "keydown" ? event as KeyboardEvent : null;
    const input = event.type === "beforeinput" ? event as InputEvent : null;
    if (key && (!words && (key.ctrlKey || key.metaKey) || key.altKey || key.shiftKey)) return null;
    if (input && (!input.cancelable || input.isComposing)) return null;
    const intent = key?.key ?? input?.inputType;
    const direction = intent === "Backspace" || intent === "deleteContentBackward" || words && intent === "deleteWordBackward" ? -1
      : intent === "Delete" || intent === "deleteContentForward" || words && intent === "deleteWordForward" ? 1 : null;
    if (!direction) return null;
    const selected = cellSelection(cell);
    if (!selected || selected.from !== selected.to) return null;
    const boundary = direction === -1 ? 0 : cellLength(scriptCellOf(cell.innerHTML));
    return selected.from === boundary ? direction : null;
  }

  function join(cell: Element, direction: -1 | 1, word: boolean): void {
    const caret = structureCaret(cell);
    if (!caret) return;
    const doc = native.document();
    const at = doc.rows.findIndex(row => row.id === caret.beat);
    const lower = doc.rows[at + (direction === 1 ? 1 : 0)];
    const upper = doc.rows[at + (direction === -1 ? -1 : 0)];
    const scene = lower && sceneBeforeBeat(doc, lower.id);
    if (scene && caret.surface === writerNarration) {
      const own = direction === -1 ? lower : upper;
      if (!own || caret.offset !== (direction === -1 ? 0 : cellLength(scriptCellOf(own.audioText)))) { session.refuse(STALE); return; }
      const point = headingPos(scene.id, direction === -1 ? scene.name.length : 0);
      writerControls()?.writerFlowControl()?.place({ anchor: point, head: point });
      return;
    }
    if (!upper || !lower || scene) { session.refuse(UNSUPPORTED); return; }
    const a = scriptCellOf(upper.audioText), b = scriptCellOf(lower.audioText);
    const length = cellLength(a);
    if (caret.offset !== (direction === -1 ? 0 : length)) { session.refuse(STALE); return; }
    if (caret.surface === writerNarration && (lower.paragraphStart || !sharedSession())) {
      const at = beatPos(caret.beat, caret.offset);
      if (!lower.paragraphStart && !isBlankBeat(doc, lower, { cellOf: scriptCellOf }) && !isBlankBeat(doc, upper, { cellOf: scriptCellOf })) {
        const adjacent = direction === -1 ? upper : lower;
        const text = projection(direction === -1 ? a : b);
        const edge = direction === -1 ? length : 0;
        const span = graphemeRange(text, edge, direction);
        const end = word ? stepWord(text, edge, direction) : direction === -1 ? span.from : span.to;
        if (end !== edge && (word || Math.abs(edge - end) > 1)) {
          const whole = wholeTags(direction === -1 ? a : b, Math.min(edge, end), Math.max(edge, end));
          const range = { anchor: beatPos(adjacent.id, edge), head: beatPos(adjacent.id, direction === -1 ? whole.from : whole.to) };
          applyWriterFlow({ anchor: at, head: at }, (current, ports) => replaceRange(current, range, [], ports));
          return;
        }
      }
      applyWriterFlow({ anchor: at, head: at }, (doc, ports) => direction === -1
        ? backspaceAt(doc, at, ports, { tick: "delete" })
        : deleteForwardAt(doc, at, ports));
      return;
    }
    const blank = [direction === -1 ? lower : upper, direction === -1 ? upper : lower]
      .find(row => isBlankBeat(doc, row, { cellOf: scriptCellOf }));
    if (blank) {
      const next = blank === upper ? lower : upper, offset = blank === lower ? length : 0;
      keyWaitingBroll();
      const step = native.commands.removeRows.withSelection(caret.before, [blank.id]);
      if (step.result.kind === "refused") { refuseCommand(step.result.reason); return; }
      if (step.result.kind === "unchanged") return;
      const point = native.narrationCaret(next.id, offset);
      step.recordAfter(point && caretAnchor(point.beat, point.offset));
      publish();
      const fresh = caret.surface.cell(next.id);
      if (fresh) caret.surface.place(fresh, next.id, offset, offset, true);
      return;
    }
    const point = native.narrationCaret(upper.id, length);
    if (!point) { session.refuse(STALE); return; }
    const glue = length && cellLength(b) && !/\s$/.test(projection(a)) ? " " : "";
    const seam = length + glue.length;
    const solo = joinWithPrevious(doc as unknown as FlowDoc, lower.id, writerFlowPorts);
    const notice = solo && "rows" in solo ? solo.notice : undefined;
    keyWaitingBroll();
    const step = native.commands.joinRow.withSelection(caret.before, lower.id, point.beat, glue);
    if (step.result.kind === "refused") { refuseCommand(step.result.reason); return; }
    if (step.result.kind === "unchanged") return;
    const after = cellLength(b) ? native.narrationCaret(upper.id, seam, true) : point;
    step.recordAfter(after && caretAnchor(after.beat, after.offset));
    publish();
    const fresh = caret.surface.cell(upper.id);
    if (fresh) caret.surface.place(fresh, upper.id, seam, seam, true);
    if (notice) notices.show(notice, "ok");
  }

  function headingAt(cell: Element | null): Element | null {
    if (cell?.id !== "writer-doc") return null;
    const node = document.getSelection()?.focusNode;
    const heading = (node instanceof Element ? node : node?.parentElement)?.closest(".wr-heading");
    return heading && cell.contains(heading) ? heading : null;
  }

  function writerRangeGesture(event: Event, range: FlowRange, narration: Element | null, split: boolean, line: boolean): boolean {
    const selected = !isCollapsed(range);
    const spansBlocks = selected && !withinOneBeat(range) && !(range.anchor.kind === "heading" &&
      range.head.kind === "heading" && range.anchor.sceneId === range.head.sceneId);
    if (split && selected && narration && withinOneBeat(range)) {
      const from = Math.min(range.anchor.offset, range.head.offset), to = Math.max(range.anchor.offset, range.head.offset);
      const end = domToPos(narration, narration, narration.childNodes.length);
      // why: interior splits remap the painted selection when buffered typing settles around peer edits
      if (from > 0 && end !== null && to < end) return false;
    }
    if (split && selected || line && spansBlocks) {
      applyWriterFlow(range, (doc, ports) => line ? lineBreakAt(doc, range, ports) : enterAt(doc, range, ports));
      return true;
    }
    if (event.type === "paste") {
      const data = (event as ClipboardEvent).clipboardData;
      if (!data || data.files?.length) return false;
      const text = clipboardText(data);
      const structured = hasFlowClipboardData(data);
      if (structured && !paintIsCurrent()) { session.refuse(STALE); return true; }
      if (!structured && !spansBlocks && !text.includes("\n")) return false;
      let commitPaste: (() => void) | undefined;
      const applied = applyWriterFlow(range, (doc, ports, shown) => {
        if (structured) {
          const pasted = readSharedWriterPaste(shown, range, data, ports, save => { commitPaste = save; }, id => native.hasBeatMarker(id));
          if (pasted !== undefined) return pasted;
        }
        return cleanText(text) ? pasteText(doc, range, text.split(/\n+/).map(cleanText), ports) : { refused: UNSUPPORTED };
      });
      if (applied) commitPaste?.();
      return true;
    }
    if (!spansBlocks) return false;
    if (event.type === "cut") {
      const data = (event as ClipboardEvent).clipboardData;
      if (!data) return false;
      applyWriterFlow(range, (doc, ports) => replaceRange(doc, range, [], ports),
        doc => copyFlowClipboard(doc, range, data, writerFlowPorts, randomHexBytes(16), migrateRows));
      return true;
    }
    if (event.type !== "beforeinput" || !event.cancelable) return false;
    const input = event as InputEvent;
    if (input.isComposing) return false;
    if (/^delete(?:Content|Word|SoftLine|HardLine)(?:Backward|Forward)$/.test(input.inputType)) {
      applyWriterFlow(range, (doc, ports) => replaceRange(doc, range, [], ports));
      return true;
    }
    if (input.inputType !== "insertText" && input.inputType !== "insertReplacementText") return false;
    const text = input.data ?? input.dataTransfer?.getData("text/plain") ?? "";
    if (!text || cleanText(text) !== text) { refuseCommand(UNSUPPORTED); return true; }
    applyWriterFlow(range, (doc, ports) => {
      const { from } = orderedRange(doc, range);
      const row = from.kind === "beat" ? doc.rows.find(row => row.id === from.rowId) : null;
      const marks: Marks = row ? typingMarks(ports.cells(row.audioText), from.offset) : {};
      // why: a selection across beats never lies wholly inside one link, so the typed text stays outside it
      delete marks.href;
      return replaceRange(doc, range, [{ text, marks }], ports, true);
    });
    return true;
  }

  function headingGesture(event: Event, heading: Element, line: boolean, enter: boolean): void {
    const range = writerControls()?.writerFlowControl()?.selection();
    const id = heading.getAttribute("data-scene");
    if (!range || !id || range.anchor.kind !== "heading" || range.head.kind !== "heading" ||
      range.anchor.sceneId !== id || range.head.sceneId !== id) { session.refuse(STALE); return; }
    if (enter && !line && isCollapsed(range) && emptiedEntry(id)) {
      removeEmptiedHeading(id, "below");
      return;
    }
    if (line || enter) {
      applyWriterFlow(range, (doc, ports) => line ? lineBreakAt(doc, range, ports)
        : isCollapsed(range) ? enterInHeading(doc, range.head, ports) : enterAt(doc, range, ports));
      return;
    }
    const data = (event as ClipboardEvent).clipboardData;
    if (!data) { session.refuse(UNSUPPORTED); return; }
    const emptied = event.type === "paste" ? emptiedEntry(id) : null;
    if (emptied) { pasteIntoEmptied(id, emptied, range, data.getData("text/plain")); return; }
    if (event.type === "cut") {
      if (isCollapsed(range)) return;
      applyWriterFlow(range, (doc, ports, shown) => {
        const name = storedSceneName(doc, id);
        if (name === null || name !== heading.textContent) return { refused: STALE };
        const { anchor, head } = range;
        if (Math.min(anchor.offset, head.offset) === 0 && Math.max(anchor.offset, head.offset) === name.length) {
          copyFlowClipboard(shown, range, data, writerFlowPorts, randomHexBytes(16), migrateRows);
        } else data.setData("text/plain", name.slice(Math.min(anchor.offset, head.offset), Math.max(anchor.offset, head.offset)));
        return replaceRange(doc, range, [], ports);
      });
      return;
    }
    const text = data.getData("text/plain").replace(/\r\n?/g, "\n");
    if (text) applyWriterFlow(range, (doc, ports) => pasteText(doc, range, text.split(/\n+/), ports));
  }

  function startHeadingComposition(heading: Element): void {
    const refused = admissionRefusal();
    if (refused) { refuseCommand(refused); return; }
    if (beforePress()) return;
    const id = heading.getAttribute("data-scene"), selection = readSelection(heading, document.getSelection());
    const emptied = id && emptiedEntry(id);
    if (id && selection && emptied && emptied.shown === heading.textContent) {
      headingComposition = { id, range: emptied.range, before: emptied.range, emptyRange: {
        anchor: headingPos(id, selection.anchor), head: headingPos(id, selection.head) } };
      return;
    }
    if (!id || !selection || storedSceneName(native.document(), id) !== heading.textContent) { session.refuse(STALE); return; }
    const { anchor, head } = selection, target = { beat: id, cell: "name" } as const;
    const range = native.commands.anchorText(target, Math.min(anchor, head), Math.max(anchor, head));
    if (range.kind === "refused") { refuseCommand(range.reason); return; }
    let before: NativeUndoSelectionInput = range.range;
    if (anchor > head) {
      const start = native.commands.anchorText(target, anchor), end = native.commands.anchorText(target, head);
      if (start.kind !== "anchored" || end.kind !== "anchored") { session.refuse(STALE); return; }
      before = { anchor: start.range, head: end.range };
    }
    headingComposition = { id, range: range.range, before };
  }

  function finishHeadingComposition(text: string): void {
    const composition = headingComposition;
    if (!composition || stopped) return;
    headingComposition = null;
    if (composition.emptyRange) {
      const emptied = emptiedEntry(composition.id);
      if (emptied && text) pasteIntoEmptied(composition.id, emptied, composition.emptyRange, text);
      else writerControls()?.restoreWriterPaint();
      return;
    }
    const live = native.resolveTextSelection(composition.range);
    const name = storedSceneName(native.document(), composition.id);
    let landing = live?.anchor.offset;
    if (text && live && name !== null) {
      const refusal = admissionRefusal();
      const next = name.slice(0, live.anchor.offset) + text + name.slice(live.head.offset);
      const tooLong = [...next].length > SCENE_NAME_MAX;
      if (refusal || !next.trim() || tooLong || cleanText(text) !== text || /[\r\n]/.test(text)) {
        refuseCommand(refusal ?? (tooLong ? FLOW_REFUSALS.sceneName : UNSUPPORTED));
      } else {
        const step = native.commands.renameHeading.withSelection(composition.before, composition.range, text);
        if (step.result.kind === "refused") refuseCommand(step.result.reason);
        else {
          landing = live.anchor.offset + text.length;
          const after = native.commands.anchorText(composition.range.target, landing);
          if (step.result.kind === "written" && after.kind === "anchored") step.recordAfter(after.range);
        }
      }
    } else if (text) refuseCommand(STALE);
    publish();
    writerControls()?.restoreWriterPaint();
    if (landing !== undefined && name !== null) {
      const anchor = headingPos(composition.id, landing), head = !text && live ? headingPos(composition.id, live.head.offset) : anchor;
      writerControls()?.writerFlowControl()?.place({ anchor, head });
    }
  }

  function emptiedEntry(id: string) {
    const entry = emptiedHeadings.get(id), shown = writerControls()?.writerFlowControl()?.heldEmptyHeadings().get(id);
    if (entry && shown !== undefined) return { ...entry, shown };
    if (entry) emptiedHeadings.delete(id);
    return null;
  }

  function emptiedStillShown(doc: SceneDocument, id: string, entry: { readonly stored: string; readonly first: string; readonly above: string | null }) {
    const scene = scenesInOrder(doc)?.find(item => item.id === id);
    const index = scene ? doc.rows.findIndex(row => row.id === scene.firstSceneId) : -1;
    return !!scene && scene.name === entry.stored && scene.firstSceneId === entry.first && (doc.rows[index - 1]?.id ?? null) === entry.above;
  }

  function forgetEmptiedHeadings(): boolean {
    if (!emptiedHeadings.size) return false;
    const control = writerControls()?.writerFlowControl();
    for (const id of emptiedHeadings.keys()) control?.holdEmptyHeading(id, null);
    emptiedHeadings.clear();
    return true;
  }

  function dropEmptiedHeadings(): void {
    if (forgetEmptiedHeadings()) writerControls()?.restoreWriterPaint();
  }

  function settleEmptiedHeadings(): void {
    if (!emptiedHeadings.size) return;
    const doc = native.document(), control = writerControls()?.writerFlowControl();
    for (const [id, entry] of [...emptiedHeadings]) {
      if (emptiedEntry(id) && emptiedStillShown(doc, id, entry)) continue;
      emptiedHeadings.delete(id);
      const range = control?.selection();
      control?.holdEmptyHeading(id, null);
      writerControls()?.restoreWriterPaint();
      const live = native.resolveTextSelection(entry.range);
      if (range?.head.kind !== "heading" || range.head.sceneId !== id || !live || storedSceneName(doc, id) === null) continue;
      const at = headingPos(id, live.head.offset);
      control?.place({ anchor: at, head: at });
    }
  }

  function emptiedDelete(heading: Element): string | null {
    const id = heading.getAttribute("data-scene") ?? "", entry = emptiedEntry(id);
    if (!entry) return null;
    const selected = cellSelection(heading);
    return selected && selected.from === selected.to && selected.to >= entry.shown.length ? id : null;
  }

  function removeEmptiedIn(target: NativeInputPorts["native"]): void {
    const doc = target.document();
    for (const [id, entry] of emptiedHeadings) {
      if (emptiedStillShown(doc, id, entry)) target.commands.removeHeading(id);
    }
  }

  function removeEmptiedHeading(id: string, landing: "above" | "below" | "keep"): void {
    const control = writerControls()?.writerFlowControl();
    const range = control?.selection() ?? null;
    emptiedHeadings.delete(id);
    control?.holdEmptyHeading(id, null);
    const refusal = admissionRefusal();
    if (refusal) { refuseCommand(refusal); writerControls()?.restoreWriterPaint(); return; }
    const doc = native.document(), scene = scenesInOrder(doc)?.find(item => item.id === id);
    const before = native.commands.anchorText({ beat: id, cell: "name" }, 0);
    if (!scene || before.kind === "refused") { writerControls()?.restoreWriterPaint(); return; }
    const previous = doc.rows[doc.rows.findIndex(row => row.id === scene.firstSceneId) - 1];
    const keep = landing === "keep" && range && [range.anchor, range.head].every(pos => pos.kind !== "heading" || pos.sceneId !== id);
    const point = landing === "above" && previous ? beatPos(previous.id, cellLength(scriptCellOf(previous.audioText))) : beatPos(scene.firstSceneId, 0);
    const after = keep && range ? range : { anchor: point, head: point };
    const step = native.commands.removeHeading.withSelection(before.range, id);
    if (step.result.kind === "refused") { refuseCommand(step.result.reason); writerControls()?.restoreWriterPaint(); return; }
    if (step.result.kind === "unchanged") return;
    step.recordAfter(writerSelection(after));
    native.endTypingGroup();
    publish();
    if (document.activeElement?.id === "writer-doc") control?.place(after, true);
  }

  function leaveEmptiedHeadings(force = false): void {
    if (!emptiedHeadings.size) return;
    const control = writerControls()?.writerFlowControl();
    if (!control || stopped || native.isClosingOrClosed()) { dropEmptiedHeadings(); return; }
    if (draggingHeading || draft?.composing) return;
    const range = control.selection();
    if (!force && (!range || document.activeElement?.id !== "writer-doc")) return;
    for (const id of [...emptiedHeadings.keys()]) {
      if (!emptiedEntry(id) || !force && range?.head.kind === "heading" && range.head.sceneId === id) continue;
      removeEmptiedHeading(id, "keep");
    }
  }

  function headingInput(event: Event, heading: Element, remove: boolean): void {
    const refusal = admissionRefusal();
    if (refusal) { refuseCommand(refusal); return; }
    if (beforePress()) return;
    const id = heading.getAttribute("data-scene") ?? "";
    const control = writerControls()?.writerFlowControl(), emptied = emptiedEntry(id);
    const doc = native.document(), scene = scenesInOrder(doc)?.find(item => item.id === id), previousName = storedSceneName(doc, id);
    const selection = readSelection(heading, document.getSelection());
    if (!scene || !selection || !heading.isConnected || previousName === null || heading.textContent !== (emptied?.shown ?? previousName)) {
      session.refuse(STALE);
      return;
    }
    if (emptied && remove) { removeEmptiedHeading(id, "above"); return; }
    if (remove && !sharedSession()) {
      const at = headingPos(id, 0);
      applyWriterFlow({ anchor: at, head: at }, (current, ports) => backspaceAt(current, at, ports, { tick: "delete" }));
      return;
    }
    const target = { beat: id, cell: "name" } as const;
    const anchor = emptied ? 0 : selection.anchor, head = emptied ? 0 : selection.head;
    let before: NativeUndoSelectionInput;
    if (anchor > head) {
      const directed = writerSelection({ anchor: headingPos(id, anchor), head: headingPos(id, head) });
      if (!directed) { session.refuse(STALE); return; }
      before = directed;
    } else {
      const range = native.commands.anchorText(target, anchor, head);
      if (range.kind === "refused") { session.refuse(range.reason); return; }
      before = range.range;
    }
    if (remove) {
      const index = doc.rows.findIndex(row => row.id === scene.firstSceneId);
      const previous = doc.rows[index - 1];
      const beat = previous?.id ?? scene.firstSceneId, offset = previous ? cellLength(scriptCellOf(previous.audioText)) : 0;
      const point = native.narrationCaret(beat, offset);
      const step = native.commands.removeHeading.withSelection(before, id);
      if (step.result.kind === "refused") { refuseCommand(step.result.reason); return; }
      if (step.result.kind === "unchanged") return;
      step.recordAfter(point && caretAnchor(point.beat, point.offset));
      publish();
      const fresh = shownNarrationSurface().cell(beat);
      if (fresh) shownNarrationSurface().place(fresh, beat, offset, offset, true);
      return;
    }
    const input = event as InputEvent;
    const range = inputRange(input, heading);
    const text = input.inputType === "insertText" || input.inputType === "insertReplacementText" ? input.data ?? input.dataTransfer?.getData("text/plain") ?? ""
      : /^delete(?:Content|Word|SoftLine|HardLine)(?:Backward|Forward)$/.test(input.inputType) ? "" : null;
    if (!range || text === null || input.isComposing || /[\r\n]/.test(text)) { session.refuse(UNSUPPORTED); return; }
    const painted = emptied?.shown ?? previousName, name = painted.slice(0, range.from) + text + painted.slice(range.to);
    const offset = range.from + text.length, at = headingPos(id, offset);
    if ([...name].length > SCENE_NAME_MAX) { session.refuse(FLOW_REFUSALS.sceneName); return; }
    if (!name.trim() && !control) { session.refuse(UNSUPPORTED); return; }
    if (!name.trim()) {
      if (!emptied) {
        const whole = native.commands.anchorText(target, 0, previousName.length);
        if (whole.kind === "refused") { session.refuse(whole.reason); return; }
        const above = doc.rows[doc.rows.findIndex(row => row.id === scene.firstSceneId) - 1]?.id ?? null;
        emptiedHeadings.set(id, { stored: previousName, first: scene.firstSceneId, above, range: whole.range });
      }
      control?.holdEmptyHeading(id, name);
      writerControls()?.restoreWriterPaint();
      control?.place({ anchor: at, head: at });
      return;
    }
    if (emptied) { nameEmptiedHeading(id, emptied.range, name, offset, previousName.length); return; }
    const edit = native.commands.anchorText(target, range.from, range.to);
    if (edit.kind === "refused") { session.refuse(edit.reason); return; }
    const step = native.commands.renameHeading.withSelection(before, edit.range, text);
    if (step.result.kind === "refused") { refuseCommand(step.result.reason); return; }
    if (step.result.kind === "unchanged") return;
    const after = native.commands.anchorText(target, offset);
    if (after.kind === "anchored") step.recordAfter(after.range);
    publish();
    writerControls()?.writerFlowControl()?.place({ anchor: at, head: at });
  }

  function pasteIntoEmptied(id: string, emptied: { readonly shown: string; readonly range: NativeTextRange }, range: FlowRange, text: string): void {
    const refusal = admissionRefusal();
    if (refusal) { refuseCommand(refusal); return; }
    const stored = storedSceneName(native.document(), id);
    const from = Math.min(range.anchor.offset, range.head.offset), to = Math.max(range.anchor.offset, range.head.offset);
    const name = emptied.shown.slice(0, from) + text + emptied.shown.slice(to), at = headingPos(id, from + text.length);
    if (!text) return;
    if ([...name].length > SCENE_NAME_MAX) { session.refuse(FLOW_REFUSALS.sceneName); return; }
    if (stored === null || /[\r\n]/.test(text) || cleanText(text) !== text) { session.refuse(UNSUPPORTED); return; }
    if (name.trim()) { nameEmptiedHeading(id, emptied.range, name, from + text.length, stored.length); return; }
    writerControls()?.writerFlowControl()?.holdEmptyHeading(id, name);
    writerControls()?.restoreWriterPaint();
    writerControls()?.writerFlowControl()?.place({ anchor: at, head: at });
  }

  function nameEmptiedHeading(id: string, emptied: NativeTextRange, name: string, offset: number, stored: number): void {
    const target = { beat: id, cell: "name" } as const, at = headingPos(id, offset);
    const typed = native.commands.anchorText(target, Math.min(offset, stored));
    if (typed.kind === "refused") { session.refuse(typed.reason); return; }
    const step = native.commands.renameHeading.withSelection(typed.range, emptied, name);
    if (step.result.kind === "refused") { refuseCommand(step.result.reason); return; }
    const written = step.result.kind === "written";
    if (written) {
      const after = native.commands.anchorText(target, offset);
      if (after.kind === "anchored") step.recordAfter(after.range);
    }
    emptiedHeadings.delete(id);
    writerControls()?.writerFlowControl()?.holdEmptyHeading(id, null);
    if (written) publish();
    else writerControls()?.restoreWriterPaint();
    writerControls()?.writerFlowControl()?.place({ anchor: at, head: at });
  }

  function writeAcrossJoin(cell: Element, selection: CellRange, text: string, backward: boolean, gesture: Draft["deletion"], inputType: string): void {
    const current = flushForInput(cell, selection, false, false);
    if (!current || current.stale) { if (current) refuseJoinedEdit(current.cell); return; }
    const { from, to } = current.selection, beat = current.cell.getAttribute("data-id") ?? "";
    const next = begin(current.cell, current.selection, false, text, gesture, inputType);
    const visual = next.field === "visualText";
    const row = documentReader.read(doc => doc?.rows.find(row => row.id === beat));
    const live = visual ? native.document().rows.find(row => row.id === beat)?.visualText : native.narrationHtml(beat);
    const range = row && next.surface.painted(current.cell, row) && (visual ? row.visualText : row.audioText) === live
      && native.captureJoinedRange(beat, visual, from, to);
    if (!range) { refuseJoinedEdit(current.cell); return; }
    const { anchor: left, head: right } = range.before;
    const before = gesture ? gesture.direction === -1 ? right : left
      : backward ? { anchor: right, head: left } : range.before;
    commitRowSplice(next, { from, to }, before, text ? [{ text, marks: next.marks }] : [], from + text.length);
  }

  function mediaIn(beat: string) {
    const row = native.document().rows.find(row => row.id === beat);
    return { pictures: new Set(rowSlots(row).flatMap(slot => slot.ref?.sha256 ?? [])), videos: row ? rowVideoLinks(row).length : 0 };
  }

  function announceMedia(beat: string, before: ReturnType<typeof mediaIn>,
    media: { videoFiles?: NativeWriterEdit["pastedVideoFiles"]; pictures?: NativeWriterEdit["pastedPictures"]; videos?: NativeWriterEdit["pastedVideos"] } | undefined, entry: number | null): void {
    const pictures = new Set(media?.pictures?.map(({ ref }) => ref.sha256)), links = new Set(media?.videos).size + (media?.videoFiles?.length ?? 0);
    const added = { pictures: [...pictures].filter(sha => !before.pictures.has(sha)).length, videos: mediaIn(beat).videos - before.videos };
    const said = galleryAddedText(documentReader.numbering().beats[beat]?.full ?? "", added,
      { pictures: pictures.size - added.pictures, videos: links - added.videos });
    if (!said) return;
    if (said.added && entry !== null) offerGalleryUndo(said.text, entry);
    else notices.show(said.text, "ok");
  }

  function commitRowSplice(next: Pick<Draft, "beat" | "field" | "surface">, { from, to }: CellRange, before: NativeUndoSelectionInput,
    runs: readonly Run[], offset: number, media?: {
      videoFiles: NativeWriterEdit["pastedVideoFiles"]; pictures: NativeWriterEdit["pastedPictures"]; videos: NativeWriterEdit["pastedVideos"]; reverse: boolean;
      tags?: readonly DocumentTag[] | undefined;
      shots?: readonly DocumentShot[] | undefined;
    }): boolean {
    const { beat } = next, visual = next.field === "visualText";
    const gallery = media?.pictures || media?.videos || media?.videoFiles ? mediaIn(beat) : null;
    const keepSelection = !!media && !!gallery && !runs.length;
    const step = native.commands.writerEdit.withSelection(before, {
      ...(media?.videoFiles && { pastedVideoFiles: media.videoFiles }),
      ...(media?.pictures && { pastedPictures: media.pictures }),
      ...(media?.videos && { pastedVideos: media.videos }),
      ...((media?.tags || media?.shots?.length) && { pastedProduction: { people: [], tags: media.tags ?? [], shots: media.shots ?? [] } }),
      splices: keepSelection ? [] : [{ id: beat, name: false, visual, from, to, insert: runs.length ? [{ runs }] : [] }],
      marks: [], create: [], order: [], paragraphs: [], removeBeats: [], removeHeadings: [], removeComments: [], stamped: [beat]
    }, editAttribution());
    if (step.result.kind === "refused") {
      if (step.result.reason === "gallery-full") {
        const number = documentReader.numbering().beats[beat]?.full ?? "";
        notices.show(galleryFullText(number, documentReader.current()?.rows.find(row => row.id === beat)), "warn");
      } else refuseCommand(step.result.reason);
      return false;
    }
    if (step.result.kind === "unchanged") { if (gallery) announceMedia(beat, gallery, media, null); return false; }
    if (gallery) announceMedia(beat, gallery, media, native.latestUndoEntry());
    if (keepSelection) {
      step.recordAfter(before);
      publish();
      const fresh = next.surface.cell(beat);
      if (fresh) next.surface.place(fresh, beat, media.reverse ? to : from, media.reverse ? from : to, false);
      return true;
    }
    step.recordAfter(native.anchorProjectedCaret(beat, visual, offset));
    publish();
    const fresh = next.surface.cell(beat);
    if (fresh) next.surface.place(fresh, beat, offset, offset, false);
    return true;
  }

  function deletesPastVisualEdge(input: InputEvent, cell: Element): boolean {
    if (visualTextSurface.cellAt(cell) !== cell) return false;
    const caret = cellSelection(cell);
    if (!caret || caret.from !== caret.to) return false;
    return caret.from === (input.inputType.endsWith("Backward") ? 0 : cellLength(scriptCellOf(cell.innerHTML)));
  }

  function write(input: InputEvent, cell: Element, remappedTarget?: WriterHeadingTarget | null): void {
    const deletion = /^delete(Content|Word|SoftLine|HardLine)(Backward|Forward)$/.test(input.inputType);
    let text = input.data ?? (input.inputType === "insertReplacementText" ? input.dataTransfer?.getData("text/plain") : "") ?? "";
    const isTitle = cell instanceof HTMLInputElement;
    const insertAllowed = (input.inputType === "insertText" || input.inputType === "insertReplacementText")
      && text && cleanText(text) === text && (!isTitle || !/[\r\n]/.test(text));
    if (input.isComposing || !(deletion || insertAllowed)) { refuseCommand(UNSUPPORTED); return; }
    const refusal = admissionRefusal();
    if (refusal) { refuseCommand(refusal); return; }
    let ranged: CellRange | "boundary" | null;
    if (remappedTarget === undefined) {
      ranged = isTitle ? titleInputRange(input, cell) : inputRange(input, cell);
    } else {
      if (!remappedTarget || remappedTarget.beat !== cell.getAttribute("data-id")) return;
      const from = Math.max(0, remappedTarget.from), to = remappedTarget.to;
      if (from > to || deletion && from === to) return;
      ranged = { from, to };
    }
    if (ranged === "boundary") return;
    const selection = ranged;
    if (!selection || deletion && selection.from === selection.to) {
      if (deletion && deletesPastVisualEdge(input, cell)) return;
      session.refuse(deletion ? UNSUPPORTED : STALE);
      return;
    }
    if (cell instanceof HTMLInputElement && !deletion) {
      text = titleInsertion(cell.value, selection.from, selection.to, text);
      if (!text) return;
    }
    const buffered = draft;
    const correction = !isTitle && input.inputType === "insertReplacementText" && selection.from !== selection.to;
    if (!correction && buffered && !buffered.deletion && insideDraft(buffered, cell, selection)) {
      reviseDraft(buffered, selection, text);
      preview(cell, selection, text);
      if (finishWriterMarkdown(buffered, text) || finishTypedDirection(buffered, text)) return;
      if (buffered.field === "audioText" && previewNarrationTags(input, cell)) return;
      if (text.endsWith(":") && buffered.field === "audioText") finishTypedCue(buffered);
      else if (atBatchBoundary(buffered)) finish();
      return;
    }
    if (!isTitle && touchesProtectedText(cell, selection, true)) { session.refuse(UNSUPPORTED); return; }
    const shown = deletion ? readCellSelection(cell) : null;
    const directed = !isTitle && readSelection(cell, document.getSelection());
    const backward = !!directed && directed.anchor === selection.to && directed.head === selection.from && selection.from !== selection.to;
    const gesture = shown && shown.from === shown.to ? { direction: input.inputType.endsWith("Backward") ? -1 : 1, at: now() } as const : null;
    // why: a separator has no text anchor, so the draft flush would mistake this caret for a stale edit.
    if (buffered?.cell === cell && buffered.field === "audioText" && selection.from === selection.to &&
      crossesJoin(cell, selection, paintedJoinSeams(buffered.beat))) {
      if (!finish(undefined, false)) session.refuse(UNSUPPORTED);
      return;
    }
    const seams = isTitle || selection.from === selection.to ? null : joinSeams(cell);
    if (crossesJoin(cell, selection, seams)) { writeAcrossJoin(cell, selection, text, backward, gesture, input.inputType); return; }
    const joinedDeletion = deletion && seams !== null;
    const current = flushForInput(cell, selection, !joinedDeletion);
    if (!current) return;
    const next = begin(current.cell, current.selection, false, text, gesture, input.inputType);
    let anchored: Draft | string;
    try { anchored = current.stale ? STALE : anchor(next, backward); }
    catch (error) { report(error); anchored = PENDING; }
    if (joinedDeletion && anchored === STALE) { refuseJoinedEdit(current.cell); return; }
    if (anchored === UNSUPPORTED) { session.refuse(anchored); return; }
    preview(current.cell, current.selection, text);
    if (typeof anchored === "string") { draft = next; stop(anchored); return; }
    if (!sharedSession() && currentPlainTags()?.isOpen(current.cell)) {
      currentPlainTags()?.noteInput(current.cell);
      const prior = typingMarks(scriptCellOf(next.html), current.selection.from);
      anchored.endsGroup = prior.b !== next.marks.b || prior.i !== next.marks.i || prior.u !== next.marks.u;
    }
    draft = anchored;
    if (finishWriterMarkdown(anchored, text) || finishTypedDirection(anchored, text)) return;
    if (anchored.field === "audioText" && previewNarrationTags(input, current.cell)) return;
    if (text.endsWith(":") && anchored.field === "audioText") { finishTypedCue(anchored); return; }
    if (correction || anchored.field === "visualText" || anchored.marks.cmt?.length || atBatchBoundary(anchored)) {
      const reason = finish();
      if (!reason && anchored.field === "visualText") {
        updateVisualWhoList(anchored.beat, input);
        if (input.data?.endsWith(":")) {
          if (sharedSession()) typedTag.start(anchored.beat);
          else {
            const fresh = visualTextSurface.cell(anchored.beat);
            if (fresh) currentPlainTags()?.maybeOpen(input, fresh);
          }
        }
        typedTag.refresh(anchored.beat);
      }
      if (!reason && anchored.field === "visualText") refreshVisualList(anchored.beat, undefined, input);
    }
    else timer = setTimeout(() => {
      const shown = readCellSelection(anchored.cell);
      finish(undefined, shown?.from === anchored.previewCaret && shown.to === anchored.previewCaret || !anchored.cell.isConnected);
    }, BATCH_MS);
  }

  function transferTitle(input: HTMLInputElement, text: string, cutData?: DataTransfer | null): void {
    if (stopped || draft?.composing) { beforePress(); return; }
    if (text && (/[\r\n]/.test(text) || cleanText(text) !== text)) { refuseCommand(UNSUPPORTED); return; }
    const refusal = admissionRefusal();
    if (refusal) { refuseCommand(refusal); return; }
    const selection = titleSelection(input);
    if (!selection) { session.refuse(STALE); return; }
    if (cutData && selection.from === selection.to) return;
    const backward = input.selectionDirection === "backward";
    const current = flushForInput(input, selection, false);
    if (!current || !(current.cell instanceof HTMLInputElement)) return;
    const liveEl = current.cell;
    const shownTitle = documentReader.current()?.title ?? "";
    const liveTitle = native.document().title;
    if (current.stale || liveEl.value !== shownTitle || shownTitle !== liveTitle) { session.refuse(STALE); return; }
    const { from, to } = current.selection;
    const inserted = text && titleInsertion(liveTitle, from, to, text);
    if (text && !inserted) return;
    if (cutData) {
      if (from === to) return;
      cutData.setData("text/plain", liveTitle.slice(from, to));
    }
    const target = { beat: "", cell: "title" } as const;
    const anchored = native.commands.anchorText(target, from, to);
    if (anchored.kind === "refused") { session.refuse(anchored.reason); return; }
    const start = native.commands.anchorText(target, from), end = from === to ? start : native.commands.anchorText(target, to);
    if (start.kind === "refused" || end.kind === "refused") { session.refuse(STALE); return; }
    const before = backward && from !== to ? { anchor: end.range, head: start.range } : anchored.range;
    const step = inserted ? native.commands.replaceTitle.withSelection(before, anchored.range, inserted)
      : native.commands.deleteTitle.withSelection(before, anchored.range);
    if (step.result.kind === "refused") { refuseCommand(step.result.reason); return; }
    if (step.result.kind === "unchanged") return;
    const landing = from + inserted.length;
    const after = native.commands.anchorText(target, landing);
    if (after.kind === "anchored") step.recordAfter(after.range);
    publish();
    const fresh = titleTextSurface.cell("");
    if (fresh) titleTextSurface.place(fresh, "", landing, landing, false);
  }

  function composition(event: CompositionEvent, cell: Element): void {
    const isTitle = cell instanceof HTMLInputElement;
    if (event.type === "compositionstart") {
      const refusal = admissionRefusal();
      if (refusal) { refuseCommand(refusal); event.preventDefault(); return; }
      const selection = readCellSelection(cell);
      if (!selection || !isTitle && touchesProtectedText(cell, selection)) { session.refuse(STALE); event.preventDefault(); return; }
      if (draft?.composing) { event.preventDefault(); return; }
      if (!isTitle && selection.from !== selection.to && crossesJoin(cell, selection, joinSeams(cell))) {
        const directed = readSelection(cell, document.getSelection());
        const next = !draft && paintIsCurrent() ? begin(cell, selection, true, "") : null;
        const shown = next && documentReader.read(doc => doc?.rows.find(row => row.id === next.beat));
        const joinedComposition = next && shown && next.surface.painted(cell, shown)
          && native.captureJoinedRange(next.beat, next.field === "visualText", selection.from, selection.to);
        if (next && joinedComposition) {
          const { anchor, head } = joinedComposition.before;
          const before = directed && directed.anchor > directed.head ? { anchor: head, head: anchor } : joinedComposition.before;
          composingText = "";
          compositionRefused = false;
          draft = { ...next, before, joinedComposition };
          return;
        }
        refusedJoinComposition = { cell, selection, html: cell.innerHTML, revision: !draft && paintIsCurrent() ? native.revision() : null };
        refuseJoinedEdit(cell);
        event.preventDefault();
        return;
      }
      composingText = "";
      compositionRefused = false;
      if (draft && !draft.deletion && insideDraft(draft, cell, selection)) {
        clearTimeout(timer);
        composingInside = { cell, selection, html: isTitle ? cell.value : cell.innerHTML };
        draft.composing = true;
        return;
      }
      const buffered = draft?.cell === cell && draft.field !== "visualText" ? draft : null;
      const directed = !isTitle && readSelection(cell, document.getSelection());
      const backward = isTitle ? cell.selectionDirection === "backward" : !!directed && directed.anchor > directed.head;
      let current = selection;
      if (buffered) {
        const selected = compositionSelection(cell, selection);
        const settled = flushForInput(cell, selection, false, false);
        native.endDeletionGroup();
        if (!settled) { event.preventDefault(); return; }
        if (settled.stale || settled.cell !== cell || !(cell instanceof HTMLElement) || !cell.isConnected ||
          !buffered.surface.mayRestore(cell, cell) || !isTitle && touchesProtectedText(cell, settled.selection) ||
          !sameCell(selected, compositionSelection(cell, settled.selection))) {
          session.refuse(STALE);
          event.preventDefault();
          return;
        }
        current = settled.selection;
        buffered.surface.place(cell, buffered.beat, backward ? current.to : current.from, backward ? current.from : current.to, false);
      } else {
        const reason = finish();
        native.endDeletionGroup();
        if (reason || !cell.isConnected) { session.refuse(STALE); event.preventDefault(); return; }
      }
      const anchored = anchor(begin(cell, current, true, ""), backward);
      if (typeof anchored === "string") { session.refuse(anchored); event.preventDefault(); return; }
      if (anchored.range) {
        if (current.from === current.to) {
          if (!isTitle) anchored.compositionCaret = native.captureCompositionCaret(anchored.range);
        } else anchored.compositionIdentity = native.captureTextIdentity(anchored.range);
      }
      draft = anchored;
      return;
    }
    if (!draft?.composing || draft.cell !== cell) return;
    if (event.type === "compositionupdate") { composingText = event.data; return; }
    endComposition(draft, event.data);
  }

  function endComposition(buffered: Draft, committed: string): void {
    const paste = buffered.queuedPaste;
    const original = composingInside ?? buffered;
    const from = original.selection.from + committed.length;
    const to = committed ? from : original.selection.to;
    const completed = completeComposition(buffered, committed);
    if (!completed || !paste || stopped || document.activeElement?.id !== "writer-doc") return;
    const current = writerNarration.cell(buffered.beat);
    const range = writerControls()?.writerFlowControl()?.selection();
    if (!current || !range || ![range.anchor, range.head].every(point => point.kind === "beat" && point.rowId === buffered.beat)
      || Math.min(range.anchor.offset, range.head.offset) !== from || Math.max(range.anchor.offset, range.head.offset) !== to) {
      session.refuse(STALE);
      return;
    }
    inlineText(current, { kind: "paste", text: paste, html: "" });
  }

  function completeComposition(buffered: Draft, committed: string): boolean {
    const cell = buffered.cell;
    const nested = composingInside;
    const original = nested ?? buffered;
    const text = buffered.field === "title"
      ? titleInsertion(original.html, original.selection.from, original.selection.to, committed)
      : committed;
    composingInside = null;
    buffered.composing = false;
    if (nested) {
      restore(nested);
      if (text) {
        reviseDraft(buffered, nested.selection, text);
        preview(cell, nested.selection, text);
      }
      return !finish(undefined, true, false, !!text);
    }
    if (!text) {
      restore(buffered);
      buffered.paint?.dispose();
      buffered.compositionCaret?.dispose();
      draft = null;
      clearMovePaint();
      publish();
      if (buffered.field === "visualText") updateVisualWhoList(buffered.beat);
      return true;
    }
    if (buffered.joinedComposition && buffered.before) {
      draft = null;
      restore(buffered);
      const current = buffered.joinedComposition.locate();
      if (!current) { refuseJoinedEdit(cell); return false; }
      return commitRowSplice(buffered, { from: current.start, to: current.end }, buffered.before, [{ text, marks: buffered.marks }], current.start + text.length);
    }
    buffered.text = text;
    restore(buffered);
    preview(cell, buffered.selection, text);
    const reason = finish();
    if (draft !== buffered) buffered.compositionCaret?.dispose();
    if (!reason && buffered.field === "visualText") {
      updateVisualWhoList(buffered.beat);
      typedTag.refresh(buffered.beat);
    }
    if (!reason && buffered.field === "visualText") refreshVisualList(buffered.beat);
    return !reason;
  }

  function intercept(event: Event, remappedTarget?: WriterHeadingTarget | null): void {
    if (!active) return;
    const target = event.target instanceof Element ? event.target : null;
    if (event.type === "click" && target?.closest("#wr-visual") && !sharedSession()) leaveHeadingLine(true, undefined, true);
    if (event.type === "paste" && draft?.composing && draft.surface === writerNarration && !sharedSession() && target?.closest("#writer-doc")) {
      const data = (event as ClipboardEvent).clipboardData;
      if (data && !hasFlowClipboardData(data) && !data.files.length && !data.getData("text/html") && data.getData("text/plain")) {
        event.preventDefault();
        event.stopImmediatePropagation();
        draft.queuedPaste = (draft.queuedPaste ?? "") + data.getData("text/plain");
        return;
      }
    }
    if (event.type === "drop" && target?.closest("#rows .row")) {
      if (rowDrag().dragging()) return;
      const files = (event as DragEvent).dataTransfer?.files;
      if (!sharedSession() && files?.length && Array.from(files).some(file => !file.type.startsWith("image/"))
        && target.closest(".visual-cell, .audio-cell .cell-editable") && !stopped && !draft?.composing) return;
    }
    if (event.type === "paste" && target?.closest("#rows .cell-editable") && !sharedSession() && !stopped && !draft?.composing) {
      const data = (event as ClipboardEvent).clipboardData;
      if (data?.files?.length && !data.getData("text/plain") && !data.getData("text/html") &&
          Array.from(data.files).some(file => !file.type.startsWith("image/")) && hasMediaFiles(data.files)) return;
    }
    const button = event.type === "click" ? target?.closest("#rows .mini-toolbar button[data-cmd], #writer .wr-fmt[data-cmd]") ?? null : null;
    const cell = target?.closest(EDITABLE) ?? button?.closest(".field-wrap")?.querySelector(".cell-editable") ?? null;
    if (cell && currentPlainTags()?.draftingOccurrence(cell)) return;
    const narration = button?.closest("#writer") ? shownNarrationSurface().cellAt(document.querySelector("#writer-doc") ?? button)
      : target && cell ? narrationAt(target, cell) : null;
    const visual = cell && visualTextSurface.cellAt(cell);
    if (visual?.hasAttribute("data-visual-selection")) return;
    const titleInput = titleInputOf(cell);
    const editableText = narration ?? visual;
    const bufferedTarget = editableText ?? titleInput;
    const heading = headingAt(cell ?? null);
    const removeHeading = heading && joinDirection(event, heading) === -1;
    const joining = narration && joinDirection(event, narration, cell?.id === "writer-doc" && !sharedSession());
    const key = event.type === "keydown" ? event as KeyboardEvent : null;
    const adding = key?.key === "Enter" && (key.ctrlKey || key.metaKey) && !!editableText?.closest("#rows");
    const mark = formattingMark(event, button, key);
    const input = event.type === "beforeinput" ? event as InputEvent : null;
    const inputType = input?.inputType;
    const commandInput = input?.cancelable && !input.isComposing;
    const writer = cell?.id === "writer-doc";
    if (writer && event.type === "copy") {
      const buffered = draft, data = (event as ClipboardEvent).clipboardData;
      if (!buffered || buffered.surface !== writerNarration || !data) return;
      const range = writerControls()?.writerFlowControl()?.selection(), shown = documentReader.current();
      if (!shown || !range || isCollapsed(range)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      try {
        const audioText = textServices.storedHtmlFromDom(buffered.cell.innerHTML);
        const rows = shown.rows.map(row => row.id === buffered.beat ? { ...row, audioText } : row);
        copyFlowClipboard({ ...shown, rows }, range, data, writerFlowPorts, null, migrateRows);
      } catch (error) { report(error); session.refuse(UNSUPPORTED); }
      return;
    }
    const modified = key && (key.ctrlKey || key.metaKey);
    const enter = key?.key === "Enter" && (writer || !modified);
    const line = key ? key.key === "Enter" && (visual?.matches(".wr-flow-visual-text") || !modified && !key.altKey && (key.shiftKey || !writer))
      : commandInput && (inputType === "insertLineBreak" || inputType === "insertParagraph" && !writer);
    const moving = key && moveDirection(key);
    if (moving && !writer && !sharedSession() && !draft?.composing && !stopped) { finish(); return; }
    const splitting = key ? enter && (writer ? !key.altKey && (!key.shiftKey || modified) : key.altKey) : writer && commandInput && inputType === "insertParagraph";
    if (headingComposition && writer) {
      if (event.type === "compositionend") {
        event.stopImmediatePropagation();
        finishHeadingComposition((event as CompositionEvent).data);
        return;
      }
      if (event.type === "compositionupdate" || event.type === "input" || input?.isComposing || key?.isComposing) {
        event.stopImmediatePropagation();
        return;
      }
      if (event.type !== "focusout" && event.type !== "focusin") {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
    }
    if (heading && event.type === "compositionstart") {
      event.stopImmediatePropagation();
      startHeadingComposition(heading);
      if (!headingComposition) event.preventDefault();
      return;
    }
    if (refusedJoinComposition && cell) {
      const change = event.type === "input" ? event as InputEvent : input;
      if (event.type === "compositionupdate" || event.type === "compositionend" || change?.isComposing || change?.inputType?.includes("Composition")) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.type === "input") {
          publish();
          if (refusedJoinComposition.cell.isConnected && refusedJoinComposition.revision === native.revision()) restore(refusedJoinComposition);
          else restoreUnsupportedInput(cell);
        }
        return;
      }
      if (event.type === "compositionstart" || input) refusedJoinComposition = null;
    }
    if (event.type === "focusin") {
      if (titleInput) syncTitleTrack(titleInput);
      return;
    }
    if (event.type === "focusout") {
      if (titleInput && titleTrack?.input === titleInput) clearTitleTrack();
      if (imeTarget === cell) imeTarget = null;
      const next = (event as FocusEvent).relatedTarget;
      if (typedTag.isOpen() && visual && next instanceof Element && next !== document.body && visualTextSurface.cellAt(next) !== visual) typedTag.cancel();
      if (cell && next instanceof Element && next.closest(ROW_MENU_BUTTON)) {
        insertMenuSelection = captureInsertMenuSelection(cell) ?? insertMenuSelection;
      }
      if (writer) {
        lastWriterEnterRefusal = null;
        if (next && next !== document.body) {
          leaveHeadingLine(true);
          leaveEmptiedHeadings(true);
        }
      }
      if (cell) leaveTextCell(cell, next);
      return;
    }
    if (event.type === "pointerdown") {
      if (typedTag.isOpen() && target?.closest("#tag-open-hint")) {
        typedTag.acceptHint();
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      const opened = typedTag.capturePeerDraft();
      if (!opened?.cell.matches(".wr-flow-visual-text") || opened.cell !== document.activeElement ||
        target?.closest(".wr-flow-visual-box")) typedTag.cancel();
      imeTarget = null;
      lastWriterEnterRefusal = null;
      if (!draft?.composing && !stopped) {
        const control = pendingHeading && !sharedSession() && target?.closest("#wr-visual") ? writerControls()?.writerFlowControl() : null;
        const range = control?.selection();
        if (!finish() && range) control?.place(range, true);
        native.endDeletionGroup();
      }
      if (target?.closest(ROW_MENU_BUTTON)) insertMenuSelection = captureInsertMenuSelection();
      else if (!target?.closest("#rows .row-menu")) insertMenuSelection = null;
      return;
    }
    if (event.type === "click") {
      if (target?.closest(ROW_MENU_BUTTON)) insertMenuSelection = captureInsertMenuSelection() ?? insertMenuSelection;
      else if (!target?.closest("#rows .row-menu")) insertMenuSelection = null;
      if (!button) return;
      // why: Tag on narration opens the standalone tag field, which writes through the shared records once typing is in
      if (button.getAttribute("data-cmd") === "tag" && (narration || !sharedSession())) {
        if (beforePress()) { event.preventDefault(); event.stopImmediatePropagation(); }
        return;
      }
    } else if (!cell && !(event.type === "drop" && target?.closest("#rows .visual-cell"))) return;
    if (key) {
      const imeKey = key.isComposing || key.keyCode === 229, undoing = undoGesture(key);
      imeTarget = imeKey ? cell : null;
      if (key.key === "Enter" && key.altKey && cell?.id === "writer-doc") {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if ((bufferedTarget || heading || cell?.id === "writer-doc") && (draft?.composing || imeKey)) {
        event.stopImmediatePropagation();
        if (undoing || adding || draft?.composing && (splitting || joining || removeHeading || moving || mark || line)) {
          event.preventDefault();
          if (!stopped && (undoing || !imeKey)) refuseCommand(PENDING);
        }
        return;
      }
      if (editableText && typedTagListKeydown(key, tagGhost?.cellEl === editableText, tagGhostKeys)) {
        event.stopImmediatePropagation();
        return;
      }
      if (undoing && (visual?.closest("#writer") || titleInput)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!stepWriterHistory(undoing)) sharedUndoRoute()?.replay?.(undoing);
        return;
      }
      if (undoing && cell?.matches(UNDO_SURFACES)) { typedTag.cancel(); return; }
      if (titleInput) {
        if (key.key === "Enter" || movesSelection(key)) {
          finish();
          native.endDeletionGroup();
        }
        return;
      }
      if (typedTag.isOpen() && visual) {
        if (key.key === "Tab" && !modified && !key.altKey && !key.shiftKey && typedTag.accept(visual)) {
          event.preventDefault();
          event.stopImmediatePropagation();
          return;
        }
        if (key.key === "Escape") {
          typedTag.dismiss();
          event.preventDefault();
          event.stopImmediatePropagation();
          return;
        }
        if (enter || key.key.startsWith("Arrow") || key.key === "Home" || key.key === "End") typedTag.cancel();
      }
      if (visual?.closest("#rows") && !sharedSession() && key.key === "Backspace" && !modified && !key.altKey && !key.shiftKey) {
        const caret = cellSelection(visual);
        if (caret && caret.from === caret.to && caret.from > 0) {
          const chip = Array.from(visual.querySelectorAll(".who-anchor")).find(item => {
            const parent = item.parentNode;
            return parent && domToPos(visual, parent, Array.prototype.indexOf.call(parent.childNodes, item) + 1) === caret.from;
          });
          if (chip) {
            key.preventDefault();
            key.stopImmediatePropagation();
            setCellSelection(visual, caret.from - 1, caret.from);
            return;
          }
        }
      }
      if (visual && currentWhoList()?.keydown(key, visual)) {
        event.stopImmediatePropagation();
        return;
      }
      if (!editingKey(key) && !joining && !removeHeading) {
        if (movesSelection(key)) {
          finish();
          native.endDeletionGroup();
          // why: the browser counts a caret spot as a character, so the press would seem to do nothing
          if (key.key === "ArrowLeft" || key.key === "ArrowRight") passCaretSpot(document.getSelection(), key.key === "ArrowRight", key.shiftKey);
        }
        return;
      }
    }
    if (input || event.type.startsWith("composition")) {
      const followsImeKey = imeTarget !== null && imeTarget === cell;
      imeTarget = null;
      if (followsImeKey && !draft?.composing && commandInput && (inputType === "insertParagraph" || inputType === "insertLineBreak")) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!stopped) refuseCommand(UNSUPPORTED);
        return;
      }
    }
    if (bufferedTarget && !stopped) {
      if (event.type.startsWith("composition")) {
        if (writer && event.type === "compositionstart" && settleHeadingBeforeEdit(narration)) {
          intercept(event);
          return;
        }
        event.stopImmediatePropagation();
        try { composition(event as CompositionEvent, bufferedTarget); }
        catch (error) { report(error); stop(PENDING); }
        return;
      }
      if (draft?.composing && draft.cell === bufferedTarget && (event.type === "beforeinput" || event.type === "input")) {
        const change = event as InputEvent;
        if (event.type === "beforeinput" && !change.isComposing && !change.inputType.includes("Composition")) {
          event.preventDefault();
          refuseCommand(PENDING);
        }
        if (event.type === "input" && (change.isComposing || change.inputType.includes("Composition"))) {
          if (change.data !== null) composingText = change.data;
          else if (change.inputType === "deleteCompositionText") composingText = "";
          if (visual && currentWhoList()?.isOpen(visual)) currentWhoList()?.refresh();
        }
        event.stopImmediatePropagation();
        return;
      }
      if (event.type === "input" && draft?.cell === bufferedTarget) {
        event.stopImmediatePropagation();
        uncertain = true;
        stop(PENDING);
        return;
      }
    }
    if (inputType && (cell?.matches(UNDO_SURFACES) || titleInput) && HISTORY.test(inputType)) {
      typedTag.cancel();
      if (visual?.closest("#writer") || titleInput) {
        event.preventDefault();
        event.stopImmediatePropagation();
        const direction = inputType === "historyUndo" ? "undo" : "redo";
        if (!stepWriterHistory(direction)) sharedUndoRoute()?.replay?.(direction);
      }
      return;
    }
    event.preventDefault();
    if (event.type === "keydown") event.stopPropagation();
    else event.stopImmediatePropagation();
    try {
      if (native.isClosingOrClosed()) return;
      if (stopped && (bufferedTarget || heading || writer)) {
        if (stopped !== "full" && (narration || titleInput) && !splitting && !joining && !moving && !mark && !line && !adding
          && event.type !== "paste" && !inputType?.startsWith("delete")) session.refuse(stopped);
        return;
      }
      if (pendingHeading && (writer || narration?.closest("#writer-doc"))) {
        const paste = event.type === "paste" ? (event as ClipboardEvent).clipboardData : null;
        const text = clipboardText(paste);
        const edits = moving || joining || splitting || line || removeHeading ||
          mark && !document.getSelection()?.isCollapsed ||
          text || event.type === "cut" && !document.getSelection()?.isCollapsed ||
          commandInput && (inputType === "insertText" || inputType?.startsWith("delete") || !!heading);
        // why: the browser's target nodes may detach when heading conversion repaints the beat.
        const rememberTarget = input && narration && !heading ? () => {
          const beat = narration.getAttribute("data-id");
          const target = inputRange(input, narration);
          return beat && target ? { beat, ...target } : null;
        } : undefined;
        const departure = edits && settleHeadingBeforeEdit(narration, rememberTarget);
        if (departure) {
          intercept(event, departure.target);
          return;
        }
      }
      if (titleInput) {
        if (event.type === "paste") {
          const data = (event as ClipboardEvent).clipboardData;
          const text = data?.getData("text/plain") ?? "";
          if (text && !/[\r\n]/.test(text) && cleanText(text) === text) {
            transferTitle(titleInput, text);
            return;
          }
        }
        if (event.type === "cut") {
          const data = (event as ClipboardEvent).clipboardData;
          if (data) {
            transferTitle(titleInput, "", data);
            return;
          }
        }
        if (event.type === "beforeinput" && event.cancelable) { write(event as InputEvent, titleInput); return; }
        if (event.type === "input") {
          if (!sharedSession() && !draft && !input?.isComposing) {
            const result = session.run(titleCommand(titleInput.value));
            if (result.kind === "applied" || result.kind === "noop") return;
          }
          restoreUnsupportedInput(titleInput);
        }
        session.refuse(UNSUPPORTED);
        return;
      }
      if (adding && editableText) {
        const id = editableText.getAttribute("data-id");
        if (id) {
          const command = addBeatCommand(id, randomIds.id("r"), sessionStamps);
          const outcome = session.run({ ...command, structure: { kind: "insert-beat", id, focus: visual ? "visual" : "narration" } });
          if (outcome.kind === "failed") report(outcome.error);
        }
        return;
      }
      if (moving) {
        const source = narration ?? (target && writerSelectionCells(target, document.getSelection())?.head);
        const id = source?.getAttribute("data-id");
        if (id) {
          const outcome = session.run(swapBeatsCommand(id, moving));
          if (outcome.kind === "failed") report(outcome.error);
          return;
        }
      }
      const deletedInto = heading && inputType === "deleteContentForward" && commandInput && emptiedDelete(heading);
      if (deletedInto) { removeEmptiedHeading(deletedInto, "below"); return; }
      if (writer && input && commandInput && !draft && !sharedSession() && input.getTargetRanges?.().length &&
        (mark || /^delete(Content|Word)(Backward|Forward)$/.test(input.inputType))) {
        const control = writerControls()?.writerFlowControl();
        const range = control?.selection(), target = control?.inputTarget(input);
        if (range && target && !isCollapsed(target) && target.anchor.kind === "beat" && target.head.kind === "beat") {
          if (mark && mark !== "dir" && mark !== "cue") {
            applyWriterFlow(range, (doc, ports) => {
              const selected = orderedRange(doc, range), intended = orderedRange(doc, target);
              const same = comparePos(doc, selected.from, intended.from) === 0 && comparePos(doc, selected.to, intended.to) === 0;
              return setMarkAcross(doc, same ? range : target, mark, ports);
            });
            return;
          }
          if (!mark && isCollapsed(range) && (!withinOneBeat(target) || range.head.kind === "beat" && target.head.rowId !== range.head.rowId)) {
            applyWriterFlow(range, (doc, ports) => replaceRange(doc, target, [], ports));
            return;
          }
        }
      }
      if (writer && (splitting || event.type === "paste" || !narration && (line || event.type === "cut" || commandInput && !mark))) {
        const range = writerControls()?.writerFlowControl()?.selection();
        if (range && writerRangeGesture(event, range, narration, !!splitting, !!line)) return;
      }
      if (narration && joining) {
        join(narration, joining, !!modified || inputType === "deleteWordBackward" || inputType === "deleteWordForward");
        return;
      }
      if (heading && (splitting || line || event.type === "cut" || event.type === "paste")) {
        headingGesture(event, heading, !!line, !!splitting);
        return;
      }
      if (heading && (removeHeading || event.type === "beforeinput" && event.cancelable)) {
        headingInput(event, heading, !!removeHeading);
        return;
      }
      if (splitting && (narration || visual?.closest("#rows")) && editableText) {
        split(editableText, writer);
        return;
      }
      if (button?.getAttribute("data-cmd") === "tag" && visual instanceof HTMLElement && visual.closest("#rows")) {
        pickVisualTag(visual);
        return;
      }
      if (button?.getAttribute("data-cmd") === "link" && editableText) { linkText(editableText, button); return; }
      if (editableText && mark) { format(editableText, mark); return; }
      // why: a Writer selection spanning beats has no single editable cell.
      if (mark && (writer || button?.closest("#writer")) && native.usesInlineJoins() && formatWriterSelection(mark)) return;
      if (editableText && line) { inlineText(editableText, { kind: "line" }); return; }
      if (editableText && event.type === "copy") {
        const data = (event as ClipboardEvent).clipboardData;
        const selected = structureCaret(editableText, true, true, true);
        if (data && (selected?.range || selected?.joined)) {
          if (!writeSharedTextCopy(data, sliceCell(scriptCellOf(selected.html ?? ""), selected.offset, selected.endOffset))) {
            refuseCommand(UNSUPPORTED);
          }
        }
        return;
      }
      if (editableText && event.type === "cut" && !draft?.composing) {
        const data = (event as ClipboardEvent).clipboardData;
        if (data) { inlineText(editableText, { kind: "cut", data }); return; }
      }
      const drop = event.type === "drop" && !!editableText?.closest("#rows");
      if (editableText && (event.type === "paste" || drop)) {
        if (drop) {
          const drag = event as DragEvent;
          const refusal = admissionRefusal();
          if (refusal) { refuseCommand(refusal); return; }
          if (draft?.composing || !textTransfer(drag.dataTransfer) || !placeDropCaret(editableText, drag)) {
            session.refuse(UNSUPPORTED);
            return;
          }
        }
        const data = drop ? (event as DragEvent).dataTransfer : (event as ClipboardEvent).clipboardData;
        let target = editableText;
        if (!drop && target.closest("#rows") && data?.files?.length && !data.types.includes("application/x-splitpage-scenes")) {
          const files = Array.from(data.files);
          const html = data.getData("text/html"), text = data.getData("text/plain").replace(/\r\n?/g, "\n");
          if (!sharedSession() && !hasMediaFiles(files)) {
            notices.show(notAttachableText(files.map(file => file.name)), "warn");
            if (text || html) inlineText(target, { kind: "paste", text: cleanText(text), html });
            return;
          }
          if ((html || text) && (files.every(file => file.type.startsWith("image/")) ||
              !sharedSession() && !html && files.every(file => file.type.startsWith("video/")))) {
            void pastePictureCaption(target, files, text, html).catch(error => { report(error); refuseCommand(UNSUPPORTED); });
            return;
          }
        }
        if (!drop && !writer && data && !data.files?.length && hasFlowClipboardData(data)) {
          const settled = beatPasteTarget(editableText);
          if (!settled) { session.refuse(UNSUPPORTED); return; }
          target = settled;
          if (pasteBeatsAt(data, target)) return;
        }
        const raw = clipboardText(data);
        const text = drop ? raw : cleanText(raw);
        const rich = textTransfer(data) && data.types.includes("text/html");
        if ((text || rich && !writer) && !(draft?.composing && rich)) {
          const html = rich && !writer ? data.getData("text/html") : "";
          const videoLinks = !writer && !data?.files?.length && !!target.closest("#rows");
          if (videoLinks && (!drop || !sharedSession()) && /<img\b/i.test(html)) {
            void pastePictureCaption(target, [], text, html).catch(error => { report(error); refuseCommand(UNSUPPORTED); });
            return;
          }
          inlineText(target, { kind: "paste", text, html, videoLinks, drop });
          return;
        }
      }
      if (event.type === "beforeinput" && editableText && event.cancelable) { write(event as InputEvent, editableText, remappedTarget); return; }
      if (event.type === "input" && editableText && !sharedSession() && !draft && acceptSoloInput(editableText, event as InputEvent)) return;
      if (event.type === "input" && cell) restoreUnsupportedInput(cell);
      session.refuse(UNSUPPORTED);
    } catch (error) {
      report(error);
      session.refuse(UNSUPPORTED);
    }
  }
  function leaveTextCell(cell: Element, next: EventTarget | null): void {
    const buffered = draft && cell.contains(draft.cell) ? draft : null;
    const settle = () => { if (buffered && draft === buffered) settleBlur(buffered); };
    const beat = cell.getAttribute("data-id");
    const field = cell.getAttribute("data-field");
    const selector = cell.matches(".wr-flow-visual-text") ? ".wr-flow-visual-text" : "#rows .cell-editable";
    const sameCell = (target: EventTarget | null) => target instanceof Node && (cell.contains(target)
      || !!beat && target instanceof Element && target.matches(selector) && target.getAttribute("data-id") === beat
      && target.getAttribute("data-field") === field);
    const wrap = cell.closest(".field-wrap");
    const visual = beat && field === "visualText" && visualTextSurface.cellAt(cell) === cell ? scriptCellOf(cell.innerHTML) : null;
    const closeBroll = visual && beat && (sharedSession() || !brollAnchoring.declined(beat)) && (brollMarkerLines(visual).some(({ marker }) => !sharedSession() || !marker.key || native.brollClaimState(marker.id) === "unnamed")
      || brollNameJoins(visual, () => true).size > 0);
    function finishBroll(): void {
      if (!closeBroll || !beat || stopped || draft?.cell === cell || admissionRefusal()) return;
      // why: a new step clears the redo steps, so the shot waits for an edit
      const waits = native.undoMarks.redoEntries().length > 0;
      if (keyBroll(beat, waits)) publish();
      if (waits) heldBroll.add(beat);
    }
    if (next && next !== document.body) {
      const departed = !sameCell(next);
      if (departed) {
        if (buffered?.deletion) buffered.endsGroup = true;
        else native.endDeletionGroup();
      }
      if (buffered || closeBroll && departed) queueMicrotask(() => {
        settle();
        if (departed && !(next instanceof Node && wrap?.contains(next))) finishBroll();
      });
      return;
    }
    // why: replacing a focused cell can blur it before the publication restores focus to its successor
    queueMicrotask(() => {
      const departed = !sameCell(document.activeElement);
      settle();
      if (departed) {
        native.endDeletionGroup();
        finishBroll();
      }
    });
  }

  function keyBroll(beat: string, keepsRedo = false, requested?: Parameters<typeof native.commands.closeBroll>[3]): boolean {
    if (!requested) heldBroll.delete(beat);
    try {
      const before = native.latestUndoEntry();
      const result = native.commands.closeBroll(beat, editAttribution(), keepsRedo, requested);
      const step = native.latestUndoEntry();
      if (step !== null && step !== before) brollSteps.set(step, beat);
      if (result.kind === "refused") refuseCommand(result.reason);
      return result.kind === "written";
    } catch (error) {
      report(error);
      return false;
    }
  }

  function keyWaitingBroll(except?: string): boolean {
    if (!heldBroll.size || !active || stopped || admissionRefusal()) return false;
    let keyed = false;
    for (const beat of heldBroll) if (beat !== except) keyed = keyBroll(beat) || keyed;
    return keyed;
  }

  function settleBlur(buffered: Draft): void {
    if (stopped) return;
    if (buffered.composing) endComposition(buffered, composingText);
    else finish();
  }

  function rowPoint(point: NativeUndoPoint): { readonly row: string; readonly offset: number } | null {
    if (point.target.cell !== "narration") return null;
    if (point.separator) return point.separator;
    const anchored = native.commands.anchorText(point.target, point.offset);
    if (anchored.kind !== "anchored") return null;
    const rows = documentReader.read(doc => doc?.rows.map(row => row.id) ?? []);
    for (const row of [point.target.beat, ...rows]) {
      const offset = native.narrationOffset(row, { from: anchored.range.from }, 0);
      if (offset !== null) return { row, offset };
    }
    return null;
  }

  function writerPoint(point: NativeUndoPoint): FlowPos | null {
    if (point.target.cell === "name") return headingPos(point.target.beat, point.offset);
    const row = rowPoint(point);
    return row && beatPos(row.row, row.offset);
  }

  function show(selection: NativeUndoSelection): void {
    if (selection.head.target.cell === "title") {
      const fresh = titleTextSurface.cell("");
      if (!fresh) return;
      const anchor = selection.anchor.target.cell === "title" ? selection.anchor.offset : selection.head.offset;
      titleTextSurface.place(fresh, "", anchor, selection.head.offset, false);
      syncTitleTrack(fresh);
      return;
    }
    if (selection.head.target.cell === "visual") {
      const head = selection.head.separator ?? native.visualPoint(selection.head.target.beat, selection.head.offset);
      if (!head) return;
      const beat = head.row;
      if (document.activeElement?.id === "writer-doc" && document.querySelector(".wr-flow-visual-box[hidden]")) {
        const flow = writerControls()?.writerFlowControl();
        const range = flow?.selection();
        // why: placing Visual's caret in a hidden box leaves Writer focus with selection outside its editing host
        if (flow && range) flow.place(range);
        return;
      }
      let cell = visualTextSurface.cell(beat);
      if (!cell) {
        writerControls()?.writerFlowControl()?.openVisual(beat);
        cell = visualTextSurface.cell(beat);
      }
      if (!cell) return;
      const anchor = selection.anchor.target.cell === "visual" && (selection.anchor.separator ?? native.visualPoint(selection.anchor.target.beat, selection.anchor.offset));
      visualTextSurface.place(cell, beat, anchor && anchor.row === beat ? anchor.offset : head.offset, head.offset, false);
      return;
    }
    if (selection.head.target.cell === "name" || selection.anchor.target.cell === "name" && shownNarrationSurface() === writerNarration) {
      const head = writerPoint(selection.head);
      if (head) writerControls()?.writerFlowControl()?.place({ anchor: writerPoint(selection.anchor) ?? head, head }, true);
      return;
    }
    const head = rowPoint(selection.head), anchor = selection.anchor === selection.head ? head : rowPoint(selection.anchor);
    if (!head) return;
    const surface = shownNarrationSurface(), cell = surface.cell(head.row);
    if (surface === writerNarration && anchor && anchor.row !== head.row) {
      writerControls()?.writerFlowControl()?.place({ anchor: beatPos(anchor.row, anchor.offset), head: beatPos(head.row, head.offset) }, true);
      noteHeadingSelection();
      return;
    }
    if (cell) surface.place(cell, head.row, anchor?.row === head.row ? anchor.offset : head.offset, head.offset, true);
    if (surface === writerNarration) noteHeadingSelection();
  }

  function beforePress(): string | null {
    if (native.isClosingOrClosed()) return "closed";
    if (stopped) return stopped;
    if (!draft) {
      if (headingComposition || emptyWriter?.composing()) {
        refuseCommand(PENDING);
        return PENDING;
      }
      return emptyWriter?.hasText() ? emptyWriter.commit(true) : null;
    }
    if (!draft.composing) {
      const selection: SelectionCapture = { indices: [null, null] };
      return finish(selection, true, true) ?? (selection.removed === "discarded" ? NATIVE_REMOVED_TYPING : selection.removed === "refused" ? NATIVE_SPLIT_TYPING : null);
    }
    refuseCommand(PENDING);
    return PENDING;
  }

  function visualSelection(beat: string, active = document.activeElement) {
    const cell = active && visualTextSurface.cellAt(active);
    if (cell?.getAttribute("data-id") !== beat) return null;
    const selection = readSelection(cell, document.getSelection());
    if (!selection) return null;
    const at = (offset: number) => {
      const point = native.visualCaret(beat, offset);
      return point && native.commands.anchorText({ beat: point.beat, cell: "visual" }, point.offset);
    };
    const anchor = at(selection.anchor), head = at(selection.head);
    return anchor?.kind === "anchored" && head?.kind === "anchored" ? { anchor: anchor.range, head: head.range } : null;
  }

  function currentCaret() {
    const active = document.activeElement;
    const cell = active && shownNarrationSurface().cellAt(active);
    if (!cell) return null;
    const selection = cellSelection(cell);
    const row = cell.getAttribute("data-id");
    if (!row || !selection || selection.from !== selection.to) return null;
    const point = native.narrationCaret(row, selection.from);
    return point && { row, range: caretAnchor(point.beat, point.offset) };
  }

  function captureInsertMenuSelection(active = document.activeElement) {
    if (!active?.closest("#rows .cell-editable")) return null;
    const narration = captureMoveSelection(active);
    const visual = visualSelection(active.getAttribute("data-id") ?? "", active);
    return narration || visual ? { narration, visual } : null;
  }

  function takeInsertMenuSelection() {
    const selection = insertMenuSelection;
    insertMenuSelection = null;
    return selection;
  }

  function captureMoveSelection(active = document.activeElement) {
    if (!active) return null;
    const live = document.getSelection(), cells = writerSelectionCells(active, live);
    if (cells && cells.anchor !== cells.head && live?.anchorNode && live.focusNode) {
      const anchor = domToPos(cells.anchor, live.anchorNode, live.anchorOffset);
      const head = domToPos(cells.head, live.focusNode, live.focusOffset);
      if (anchor === null || head === null) return null;
      const backward = !!(cells.head.compareDocumentPosition(cells.anchor) & Node.DOCUMENT_POSITION_FOLLOWING);
      return { kind: "across", anchor: { cell: cells.anchor, offset: anchor }, head: { cell: cells.head, offset: head }, backward } as const;
    }
    const cell = shownNarrationSurface().cellAt(active);
    const selection = cell && readSelection(cell, live);
    return cell && selection ? { kind: "within", cell, selection } as const : null;
  }

  function moveSelection(a: ReturnType<typeof native.narrationCaret>, b: ReturnType<typeof native.narrationCaret>, backward: boolean) {
    if (!a || !b) return null;
    const left = caretAnchor(a.beat, a.offset), right = b === a ? left : caretAnchor(b.beat, b.offset);
    if (!left || !right) return null;
    const point = ({ beat, offset }: NonNullable<typeof a>): NativeUndoPoint => ({ target: { beat, cell: "narration" }, offset });
    const start = point(a), end = a === b ? start : point(b);
    return { kind: "ready", range: { anchor: backward ? right : left, head: backward ? left : right },
      selection: { anchor: backward ? end : start, head: backward ? start : end } } as const;
  }

  function acrossMoveSelection({ anchor, head, backward }: Extract<NonNullable<ReturnType<typeof captureMoveSelection>>, { kind: "across" }>) {
    const buffered = draft;
    const current = paintIsCurrent();
    function capture({ cell, offset }: MoveEndpoint, assoc: 0 | -1) {
      const beat = cell.getAttribute("data-id") ?? "";
      if (buffered?.cell === cell) return { beat, offset, preview: draftEndpoint(buffered, offset, assoc, true) };
      if (!shownWriterBeat(cell, beat)) return null;
      if (current) return { beat, offset };
      const point = movePaint.get(cell)?.point(offset, assoc);
      return point && native.narrationOffset(beat, { from: point }, assoc) !== null ? { beat, point } : null;
    }
    const start = capture(backward ? head : anchor, 0), end = capture(backward ? anchor : head, -1);
    if (!start || !end) return null;
    const selection: SelectionCapture = { indices: [start.preview?.index ?? null, end.preview?.index ?? null] };
    const reason = finish(selection, false);
    if (reason) return { kind: "refused", reason } as const;
    if (selection.removed) return { kind: "refused", reason: selection.removed === "discarded" ? NATIVE_REMOVED_TYPING : selection.removed === "refused" ? NATIVE_SPLIT_TYPING : "missing" } as const;
    if (!buffered) publish();
    function resolve(point: NonNullable<typeof start>, index: 0 | 1, assoc: 0 | -1) {
      const { beat, preview } = point, html = native.narrationHtml(beat);
      const cell = writerNarration.cell(beat), row = documentReader.read(doc => doc?.rows.find(item => item.id === beat));
      if (!cell || !row || !writerNarration.painted(cell, row) || row.audioText !== html) return null;
      const rebased = preview ? resolveDraftEndpoint(beat, "audioText", preview, selection.inserted?.[index], assoc)
        : point.point ? native.narrationOffset(beat, { from: point.point }, assoc) : point.offset ?? null;
      return rebased === null ? null : native.narrationCaret(beat, rebased, assoc === 0);
    }
    return moveSelection(resolve(start, 0, 0), resolve(end, 1, -1), backward);
  }

  function withinMoveSelection(cell: Element, anchor: number, head: number) {
    const backward = anchor > head;
    const rebased = flushForInput(cell, { from: Math.min(anchor, head), to: Math.max(anchor, head) }, false, false);
    if (!rebased) return { kind: "refused", reason: stopped ?? STALE } as const;
    const beat = rebased.cell.getAttribute("data-id") ?? "";
    const row = documentReader.read(doc => doc?.rows.find(item => item.id === beat));
    if (!rebased.stale && row && narrationSurfaceOf(rebased.cell).painted(rebased.cell, row) && row.audioText === native.narrationHtml(beat)) {
      const { from, to } = rebased.selection;
      const a = native.narrationCaret(beat, from, from !== to), b = from === to ? a : native.narrationCaret(beat, to);
      return moveSelection(a, b, backward);
    }
    return null;
  }

  function settleMoveSelection(captured: NonNullable<ReturnType<typeof captureMoveSelection>>) {
    if (stopped || draft?.composing) {
      return { kind: "refused", reason: beforePress() ?? PENDING } as const;
    }
    const settled = captured.kind === "across" ? acrossMoveSelection(captured)
      : withinMoveSelection(captured.cell, captured.selection.anchor, captured.selection.head);
    if (settled) return settled;
    session.refuse(STALE);
    return { kind: "refused", reason: STALE } as const;
  }

  const pageHide = (): void => { finish(); };
  const visibility = (): void => { if (document.visibilityState === "hidden") pageHide(); };
  const rows = document.getElementById("rows");
  let stopUnload: (() => void) | undefined;
  const dispose = (): void => {
    active = false;
    let firstError: unknown;
    let hasError = false;
    const run = (step: () => void): void => {
      try { step(); } catch (error) {
        if (!hasError) { firstError = error; hasError = true; }
      }
    };
    const dirty = draft;
    draft = null;
    const steps: (() => void)[] = [
      () => { clearTimeout(timer); },
      () => { clearTitleTrack(); },
      () => {
        if (!dirty?.cell) return;
        if (dirty.field === "title" && dirty.cell instanceof HTMLInputElement) {
          dirty.cell.value = native.isClosingOrClosed() ? "" : native.document().title;
        } else if (dirty.field !== "title") {
          invalidateRowPaint(dirty.cell);
        }
      },
      () => { dirty?.compositionCaret?.dispose(); },
      () => { dirty?.paint?.dispose(); },
      () => { forgetEmptiedHeadings(); },
      () => { stopWriterPaint?.(); },
      () => { if (currentWhoList()?.isOpen()) currentWhoList()?.cancel(); },
      () => { typedTag.cancel(); },
      () => { if (tagGhost && visualTextSurface.cellAt(tagGhost.cellEl)) hideTagGhost(); },
      () => { closeTagField(false); },
      () => { closeLink?.(); },
      () => { stopPaint(); },
      () => { restingSelection.dispose(); },
      () => { stopSize(); },
      () => { stopUnload?.(); },
      () => { window.removeEventListener("pagehide", pageHide); },
      () => { document.removeEventListener("visibilitychange", visibility); },
      ...EVENTS.map(type => () => { window.removeEventListener(type, intercept, true); }),
      () => { rows?.removeAttribute("data-native-shared-input"); }
    ];
    for (const step of steps) run(step);
    if (hasError) throw firstError;
  };
  try {
    stopUnload = guardUnload(window, () => !!finish());
    window.addEventListener("pagehide", pageHide);
    document.addEventListener("visibilitychange", visibility);
    for (const type of EVENTS) window.addEventListener(type, intercept, true);
    rows?.setAttribute("data-native-shared-input", "");
  } catch (error) {
    dispose();
    throw error;
  }
  return {
    finish,
    keyWaitingBroll,
    keyShotLine: (beat: string, requested: NonNullable<Parameters<typeof keyBroll>[2]>) => keyBroll(beat, false, requested),
    beforePeerTagPaint,
    completeBeatTag,
    tagVisual: (cell: Element): boolean => {
      if (!(cell instanceof HTMLElement) || visualTextSurface.cellAt(cell) !== cell) return false;
      pickVisualTag(cell);
      return true;
    },
    changeTag,
    settleLeave,
    settle: (explicitLeave: boolean): string | null => {
      const refusal = explicitLeave ? settleLeave() : finish();
      if (!refusal) leaveEmptiedHeadings(true);
      return refusal;
    },
    canPasteBeats,
    beforePress: (): string | null => {
      const refusal = beforePress();
      if (!refusal) dropEmptiedHeadings();
      return refusal;
    },
    settleEmptiedHeadings,
    emptied: () => emptiedHeadings.size > 0,
    refuseCommand,
    currentCaret,
    visualSelection,
    takeInsertMenuSelection,
    bindWriterPaint,
    clearMovePaint,
    captureMoveSelection,
    settleMoveSelection,
    show,
    endGroup: (): void => {
      if (draft) draft.endsGroup = true;
      else native.endTypingGroup();
    },
    buffered: () => draft !== null || headingComposition !== null || (emptyWriter?.composing() ?? false),
    composing: () => !!(draft?.composing || headingComposition || emptyWriter?.composing()),
    bufferedIn: (beat: string, field: "audioText" | "visualText") => draft?.beat === beat && draft.field === field,
    abandonComposition: () => {
      if (headingComposition) finishHeadingComposition("");
      emptyWriter?.abandon();
      if (draft?.composing && !stopped) endComposition(draft, "");
    },
    hasWriterPreview: (beat: string) => draft?.surface === writerNarration && draft.beat === beat,
    stop: () => { if (!stopped) stop(PENDING); },
    recover: (reopened: ReturnType<typeof openNativeSession>): Uint8Array | null => {
      if (draft || headingComposition || emptyWriter?.composing()) {
        if (!draft || draft.composing || uncertain || !draft.range) return null;
        const result = commit(draft, reopened);
        if (!result || result.kind === "recovery" || result.kind === "refused") return null;
        draft.paint?.dispose();
        draft.compositionCaret?.dispose();
        draft = null;
        clearMovePaint();
        stopped = null;
      }
      removeEmptiedIn(reopened);
      forgetEmptiedHeadings();
      return reopened.encodeState();
    },
    dispose
  };
}

export function keepNativeFieldPaint(buffered: Pick<Draft, "cell" | "beat" | "field">, row: Parameters<typeof noteFieldPainted>[2] | undefined): void {
  if (buffered.field === "title" || !row || !buffered.cell.closest("#rows") || row[buffered.field] !== htmlWithoutSpots(buffered.cell)) return;
  ensureCaretSpots(buffered.cell);
  noteFieldPainted(buffered.cell, buffered.field, row);
}
