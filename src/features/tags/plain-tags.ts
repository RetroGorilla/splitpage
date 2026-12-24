import { fillCellToolbar } from "../common/editable-cell.ts";
import { tagCategory } from "../../core/production/looks.ts";
import { domToPos, posToDom } from "../common/cell-dom.ts";
import { cellSelection, setCellSelection } from "../common/cell-selection.ts";
import { cssAttr, isInsideTagOrLink } from "../common/dom.ts";
import { insertText, marksAt, replaceText, setMark, sliceCell, typingMarks } from "../../core/text/edits.ts";
import { toHtml } from "../../core/text/html.ts";
import { holdsMedia, namedTagId, projection, tagNameOf } from "../../core/text/runs.ts";
import { registryEntryOf } from "../../core/production/records.ts";
import { isBlankTagName, tagOccurrences } from "../../core/production/tags.ts";
import { tagChangeOutcome, tagPickOutcome } from "../../core/production/tag-field.ts";
import { changeTaggedSpan, endAfterTaggingAll, nameRunAround, tagChangeBlock, taggedSpanAt, taggedSpanCovering, tagWordAtCaret } from "../../core/production/tag-word.ts";
import type { TagChangeBlock, TaggedSpan } from "../../core/production/tag-word.ts";
import { cappedText } from "../../core/document/text-policy.ts";
import type { Marks, Run } from "../../core/text/runs.ts";
import { isRuledTagCategory, isTagPlaceName } from "../../core/document/tags.ts";
import { isPlaceCategory } from "../../core/production/places.ts";
import type { TagCategoryId } from "../../core/document/tags.ts";
import type { PlainTagMount, PlainTagPorts, TagCaretRefusal } from "./ports.ts";
import { setTagsOpen } from "./open-mark.ts";
import { showToolbarTagPicker } from "./toolbar-picker.ts";
import { createTagFieldMemory, openTagField } from "./tag-field.ts";
import { storedSelection } from "../common/stored-selection.ts";
import type { TagFieldHandle, TagFieldMemory } from "./tag-field.ts";
import type { ProductionIndexOwner } from "../../core/production/index.ts";
import { editableHost } from "./occurrence-dom.ts";
import { createTagOccurrenceEditor, occurrenceBoxes } from "./occurrence-editor.ts";
import { editOccurrenceClipboard, openOccurrenceDraft } from "./occurrence-draft.ts";
import type { CellRange } from "../../application/editing/cell-editing.ts";
import { hintEl, hintPlaceAt, writeHint } from "./plain-tag-hint.ts";
import { applyPlainTag, existingPlainTagEnd, matchPlainTagKeyword, PLAIN_TAG_KEYWORDS, plainTagKeywordAtCaret, plainTagPhrase, ZWSP, ZWSP_RE } from "./plain-tag-text.ts";
import { createTagDraft } from "./tag-draft.ts";

interface PlainTagState {
  cellEl: Element;
  span: HTMLSpanElement;
  tail: Text;
  cat: TagCategoryId;
  keyword: string;
  silent: SilentTag | null;
}

interface SilentTag {
  marks: Marks;
  wrappers: Node[];
  pending: boolean;
  initialHtml: string;
}

let ports: PlainTagPorts | null = null;
const draft = createTagDraft<PlainTagState>({
  candidates: () => ports?.document.current() ?? null,
  resetDismissalOnChange: true,
  onEnd: (open, reason) => {
    clearPaint();
    if (open && reason === "cancel") unwrap(open);
  }
});
type OpenPlainTag = NonNullable<ReturnType<typeof draft.current>>;
const keywordText = () => tagPorts().text;
let occurrence: ReturnType<typeof createTagOccurrenceEditor> | null = null;
const HL_PREFIX = "splitpage-open-tag-";

function tagPorts(): PlainTagPorts {
  if (!ports) throw new TypeError("Plain tags are not mounted");
  return ports;
}
interface TagCaretSnapshot {
  cellEl: HTMLElement;
  range: Range;
  node: Node;
  offset: number;
  html: string;
  marks: Marks;
}

let categoryCaret: TagCaretSnapshot | null = null;
let closeCategoryPicker: (() => void) | null = null;

function tagCaret(cellEl: Element): Range | TagCaretRefusal {
  const field = cellEl.getAttribute("data-field");
  if (field === "audioText" && window.getSelection()?.isCollapsed !== false) return "audio";
  if ((field !== "visualText" && field !== "audioText") || !cellEl.closest("#rows, .wr-flow-visual-box")) return "elsewhere";
  if (plainTagOpen()) return "open";
  const sel = window.getSelection();
  if (!sel?.rangeCount) return "elsewhere";
  const range = sel.getRangeAt(0);
  const node = range.startContainer;
  if (!cellEl.contains(node) || !cellEl.contains(range.endContainer)) return "elsewhere";
  const element = node.nodeType === 1 ? node as Element : node.parentElement;
  if (element?.closest("[data-tag-editing]")) return "tag-editing";
  if (isInsideTagOrLink(element) && !element?.closest("a")) return "tag";
  if (element?.closest("a")) return "link";
  if (!range.collapsed) return "elsewhere";
  return domToPos(cellEl, node, range.startOffset) === null ? "elsewhere" : range;
}

interface OpenTagField {
  readonly cellEl: HTMLElement;
  readonly stored: { readonly text: string; readonly from: number; readonly to: number } | null;
  readonly range: Range;
  readonly back: Range | null;
  readonly html: string;
  readonly cell: readonly Run[];
  readonly text: string;
  readonly from: number;
  readonly to: number;
  readonly words: string;
  readonly handle: TagFieldHandle;
  readonly follow?: ReturnType<PlainTagPorts["occurrence"]["follow"]>;
  readonly change?: TaggedSpan;
}

const TAGGING_HL = "splitpage-tagging";
let tagField: OpenTagField | null = null;
let tagFieldMemory = createTagFieldMemory();

export function tagPickMemory(): TagFieldMemory {
  return tagFieldMemory;
}

function fieldToolbar(cellEl: Element): HTMLElement | null {
  return cellEl.closest(".field-wrap, .wr-flow-visual-box")?.querySelector<HTMLElement>(".mini-toolbar") ?? null;
}

export function showTagFieldOpen(cellEl: Element, range: Range | null, open = !!range): void {
  if (open) fillCellToolbar(cellEl);
  const toolbar = fieldToolbar(cellEl);
  cellEl.closest(".field-wrap")?.classList.toggle("is-tagging", open);
  if (toolbar) setTagsOpen(toolbar, open);
  toolbar?.querySelector(".tb-tag")?.setAttribute("aria-expanded", String(open));
  if (!highlightApiOk()) return;
  try {
    if (range) CSS.highlights.set(TAGGING_HL, new Highlight(range));
    else CSS.highlights.delete(TAGGING_HL);
  } catch (e) { }
}

function currentFieldCell(cell: HTMLElement): HTMLElement {
  if (cell.isConnected || !cell.dataset.id || !cell.dataset.field) return cell;
  if (cell.matches(".wr-beat")) return document.querySelector<HTMLElement>('#writer-doc .wr-beat[data-id="' + cssAttr(cell.dataset.id) + '"]') ?? cell;
  if (!cell.closest(".field-wrap")) return cell;
  return document.querySelector<HTMLElement>('#rows .cell-editable[data-id="' + cssAttr(cell.dataset.id) +
    '"][data-field="' + cssAttr(cell.dataset.field) + '"]') ?? cell;
}

export function repaintTagFieldTrigger(): void {
  if (!tagField) return;
  const fresh = currentFieldCell(tagField.cellEl);
  if (fresh !== tagField.cellEl) showTagFieldOpen(fresh, null, true);
}

function followedField(open: OpenTagField): OpenTagField {
  const at = open.follow?.(), given = tagPorts();
  const row = at && given.document.current()?.rows.find(item => item.id === open.cellEl.getAttribute("data-id"));
  if (!at || !row) return open;
  const cell = given.text.fromHtml(row[open.cellEl.getAttribute("data-field") === "audioText" ? "audioText" : "visualText"], { media: true });
  const text = projection(cell);
  if (text === open.text || text.slice(at.from, at.to) !== open.text.slice(open.from, open.to)) return open;
  return { ...open, cellEl: currentFieldCell(open.cellEl), cell, text, from: at.from, to: at.to, stored: open.stored && { text, from: at.from, to: at.to } };
}

function closeTagField(restore: boolean): void {
  const open = tagField;
  if (!open) return;
  tagField = null;
  open.handle.close(false);
  showTagFieldOpen(currentFieldCell(open.cellEl), null);
  const followed = restore ? followedField(open) : open;
  if (followed !== open && followed.cellEl.isConnected) {
    editableHost(followed.cellEl).focus({ preventScroll: true });
    setCellSelection(followed.cellEl, followed.change ? followed.to : followed.from, followed.to);
    return;
  }
  if (!restore || !open.cellEl.isConnected || open.cellEl.innerHTML !== open.html) return;
  editableHost(open.cellEl).focus({ preventScroll: true });
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(open.back ?? open.range);
}


function openTagFieldAt(cellEl: HTMLElement): TagCaretRefusal | null {
  const given = tagPorts();
  const change = sharedTagChange(cellEl);
  if (change !== undefined) return change;
  if (given.shared() && !occurrence?.drafting(cellEl) && given.openShared(cellEl)) return null;
  const field = cellEl.getAttribute("data-field");
  const beat = cellEl.matches("#writer-doc .wr-beat");
  if ((field !== "visualText" && field !== "audioText") || (!beat && !cellEl.closest("#rows, .wr-flow-visual-box"))) return "elsewhere";
  const sel = window.getSelection();
  if (!sel?.rangeCount || sel.isCollapsed) return "elsewhere";
  const range = sel.getRangeAt(0);
  if (!cellEl.contains(range.startContainer) || !cellEl.contains(range.endContainer)) return "box";
  if (plainTagOpen()) return "open";
  const node = range.startContainer;
  const element = node.nodeType === 1 ? node as Element : node.parentElement;
  if (element?.closest("a") || Array.from(cellEl.querySelectorAll("a")).some(link => range.intersectsNode(link))) return "link";
  const cell = given.text.fromHtml(given.text.storedHtmlFromDom(cellEl.innerHTML), { media: true });
  const text = projection(cell);
  if (cellEl.querySelector("[data-tag-editing]")?.contains(range.commonAncestorContainer)) return "tag-editing";
  const wholeTag = wholeTagSelected(cellEl, text, cell);
  if (wholeTag) return openTagChange(cellEl, cell, wholeTag, range.cloneRange());
  const marked = cellSelection(cellEl);
  if (!marked) return "elsewhere";
  if (isInsideTagOrLink(element) || sliceCell(cell, marked.from, marked.to).some(run => run.marks.tag)) return "tag-selection";
  // why: Audio and beats keep stored positions; the live cell's text can differ from what is saved there.
  const route = beat || holdsMedia(cell) || field === "audioText";
  const selection = route ? null : marked;
  const selected = selection ? text.slice(selection.from, selection.to) : range.toString();
  if (selected.indexOf("\n") !== -1) return "line";
  const phrase = plainTagPhrase(selected);
  if (!phrase) return "elsewhere";
  const stored = route ? storedSelection(given.text, cellEl, range) : null;
  const from = selection ? selection.from + phrase.lead : stored?.from ?? 0;
  const to = selection ? selection.to - phrase.trail : stored?.to ?? 0;
  const sharedRoute = given.shared() && field === "audioText" && !!stored &&
    !sliceCell(cell, from, to).some(run => run.atom || run.marks.href);
  if (!sharedRoute && given.sharedCommands.refuseUnsupported()) return null;
  cancelCategory(false);
  closeTagField(false);
  const words = phrase.text;
  const items = suggestedItems(given);
  const total = given.labels.count(words);
  const counted = tagOccurrences(cell, words).some(span => span.from >= from && span.to <= to && (stored !== null || span.from === from));
  const others = Math.max(0, total - (counted ? 1 : 0));
  const saved = range.cloneRange();
  const runs = new Map<string, string>();
  const handle = openTagField(document, {
    items: () => items,
    apply: (pick, all) => applyTagField(pick, all),
    close: restore => { if (tagField?.handle === handle) closeTagField(restore); },
    memory: tagFieldMemory,
    clock: () => Date.now()
  }, {
    words, others, anchor: () => saved.getBoundingClientRect(),
    wordsFor: name => {
      const known = runs.get(name);
      if (known !== undefined) return known;
      const run = nameRunAround(cell, from, to, name);
      const shown = run ? text.slice(run.from, run.to) : words;
      runs.set(name, shown);
      return shown;
    }
  });
  if (!handle) return "elsewhere";
  const follow = stored && from < to ? given.occurrence.follow(cellEl.getAttribute("data-id") ?? "", field, from, to) : null;
  tagField = { cellEl, stored, range: saved, back: null, html: cellEl.innerHTML, cell, text, from, to, words, handle, follow };
  showTagFieldOpen(cellEl, saved);
  return null;
}

function insertedLength(before: readonly Run[], after: readonly Run[], from: number, to: number): number {
  return projection(after).length - (projection(before).length - (to - from));
}

function returnToTag(cell: HTMLElement, end: number): void {
  const fresh = currentFieldCell(cell);
  if (!fresh.isConnected) return;
  editableHost(fresh).focus({ preventScroll: true });
  setCellSelection(fresh, end, end);
}

function applyTagField(pick: { cat: TagCategoryId; name: string }, all: boolean): boolean {
  const open = tagField && followedField(tagField);
  if (!open) return false;
  const given = tagPorts();
  const notices = given.occurrence.notices;
  const name = cappedText(pick.name, 80);
  if (isBlankTagName(name)) { notices.show("Give the label a name first.", "warn"); return false; }
  const shown = registryEntryOf(given.document.current(), pick.cat, name)?.name || name;
  const run = all ? null : nameRunAround(open.cell, open.from, open.to, shown);
  const words = run ? open.text.slice(run.from, run.to) : open.words;
  const from = run ? run.from : open.from, to = run ? run.to : open.to;
  const outcome = tagPickOutcome(words, pick.cat, shown);
  // why: a ruled label's words are its name and names stop at 80 characters, so a cut would drop the rest
  if (isRuledTagCategory(pick.cat) && Array.from(words).length > 80 && tagPickOutcome(cappedText(words, 80), pick.cat, shown) !== "rewrite") {
    notices.show("That is too long to be a tag's name.", "warn");
    return false;
  }
  if (all) {
    closeTagField(false);
    // why: Escape restores the whole selection, but typing after tagging belongs before a double-click's trailing space
    const before = open.follow ? open.from + open.text.slice(open.from, open.to).trimEnd().length : open.to;
    let end: number | undefined;
    const hits = given.labels.everywhere(open.words, pick.cat, name, {
      rowId: open.cellEl.getAttribute("data-id") ?? "", field: open.cellEl.getAttribute("data-field") ?? "", before,
      after: (cell, at) => {
        end = endAfterTaggingAll(cell, open.words, at, pick.cat, shown);
        return end;
      }
    });
    returnToTag(open.cellEl, hits ? end ?? endAfterTaggingAll(open.cell, open.words, before, pick.cat, shown) : open.to);
    return true;
  }
  if (open.stored) {
    closeTagField(false);
    const start = run ? from : open.stored.from;
    const tagged = given.labels.occurrence({
      rowId: open.cellEl.getAttribute("data-id") ?? "", field: open.cellEl.getAttribute("data-field") ?? "",
      words, cellText: open.stored.text, from: start, to: run ? to : open.stored.to
    }, pick.cat, name);
    const end = open.stored.text.indexOf(words, start) + (outcome === "rewrite" ? shown : words).length;
    returnToTag(open.cellEl, tagged ? end : open.to);
    return true;
  }
  if (!open.cellEl.isConnected || projection(given.text.fromHtml(given.text.storedHtmlFromDom(open.cellEl.innerHTML), { media: true })) !== open.text) {
    closeTagField(false);
    notices.show("Those words changed. Select them again.", "warn");
    return false;
  }
  closeTagField(false);
  const cellEl = open.cellEl;
  editableHost(cellEl).focus({ preventScroll: true });
  setCellSelection(cellEl, from, to);
  given.undo.breakCoalescing();
  const done = given.cells.edit(cellEl, function (cell) {
    if (projection(cell) !== open.text) return null;
    const id = namedTagId(pick.cat, shown);
    let next: Run[], end = to;
    if (outcome === "rewrite") {
      const filled = replaceText(cell, from, to, shown);
      end = from + insertedLength(cell, filled, from, to);
      next = setMark(filled, from, end, "tag", id);
    } else next = setMark(cell, from, to, "tag", id);
    return { cell: next, sel: { from: end, to: end }, records: { tags: [{ cat: pick.cat, name: shown }] } };
  });
  given.undo.breakCoalescing();
  if (!done) { notices.show("Could not find that text any more.", "warn"); return true; }
  if (!occurrence?.drafting(cellEl)) plainTaggedListeners.slice().forEach(listener => { listener(); });
  return true;
}

function wholeTagSelected(cellEl: HTMLElement, text: string, cell: readonly Run[]): TaggedSpan | null {
  const selection = cellSelection(cellEl);
  if (!selection) return null;
  let from = selection.from, to = selection.to;
  while (from < to && /\s/.test(text.charAt(from))) from++;
  while (to > from && /\s/.test(text.charAt(to - 1))) to--;
  return from < to ? taggedSpanCovering(cell, from, to) : null;
}

function tagRange(cellEl: HTMLElement, from: number, to: number): Range {
  const start = posToDom(cellEl, from), end = posToDom(cellEl, to), range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  return range;
}

function blockText(block: TagChangeBlock): string {
  if (!("id" in block)) {
    if (block.reason === "media") return "would split the tag at the picture or video";
    return block.reason === "stale" ? "no longer matches the script" : "would make the words differ from the item's name";
  }
  const label = tagCategory(tagNameOf(block.id)?.cat)?.label ?? "";
  if (block.reason === "same-item") return "would put it inside the same " + label + " item";
  if (block.reason === "joins") return "would join the " + label + " tag next to it";
  return "would change the " + label + (block.reason === "around" ? " around it" : " inside it");
}

function changeTarget(cat: TagCategoryId, name: string, words: string, current: { cat: string; name: string }): { id: string; shown: string; outcome: ReturnType<typeof tagChangeOutcome> } {
  const shown = registryEntryOf(tagPorts().document.current(), cat, name)?.name || name;
  return { id: namedTagId(cat, shown), shown, outcome: tagChangeOutcome(words, current, cat, shown) };
}

function sharedTagChange(cellEl: HTMLElement): TagCaretRefusal | null | undefined {
  const given = tagPorts();
  if (!given.shared() || occurrence?.drafting(cellEl)) return undefined;
  const sel = window.getSelection();
  const range = sel?.rangeCount ? sel.getRangeAt(0) : null;
  if (!range || !cellEl.contains(range.startContainer)) return undefined;
  const cell = given.text.fromHtml(given.text.storedHtmlFromDom(cellEl.innerHTML), { media: true });
  if (!range.collapsed) {
    const whole = wholeTagSelected(cellEl, projection(cell), cell);
    return whole ? openTagChange(cellEl, cell, whole, range.cloneRange()) : undefined;
  }
  const node = range.startContainer;
  const element = node.nodeType === 1 ? node as Element : node.parentElement;
  const at = domToPos(cellEl, node, range.startOffset);
  if (at === null || element?.closest("a")) return undefined;
  const word = tagWordAtCaret(cell, at);
  if (word && typeof word !== "string" || word === "link") return undefined;
  const span = word === "tagged" || isInsideTagOrLink(element) ? taggedSpanAt(cell, at) : null;
  return span ? openTagChange(cellEl, cell, span, range.cloneRange()) : undefined;
}

function suggestedItems(given: PlainTagPorts) {
  const entries = given.production().entries as (doc: ReturnType<PlainTagPorts["document"]["current"]>) => ReturnType<ProductionIndexOwner["entries"]>;
  return entries(given.document.current()).filter(entry => !isTagPlaceName(entry.name))
    .map(entry => ({ cat: entry.cat.id, name: entry.name, mentions: entry.mentions.length }));
}

function openTagChange(cellEl: HTMLElement, cell: readonly Run[], span: TaggedSpan, back: Range): TagCaretRefusal | null {
  const given = tagPorts();
  if (cellEl.querySelector("[data-tag-editing]")) return "tag-editing";
  if (plainTagOpen()) return "open";
  const tag = tagNameOf(span.id);
  const cat = tagCategory(tag?.cat)?.id;
  if (!tag || !cat) return "elsewhere";
  cancelCategory(false);
  closeTagField(false);
  const text = projection(cell);
  const words = text.slice(span.from, span.to);
  const name = registryEntryOf(given.document.current(), cat, tag.name)?.name || tag.name;
  const items = suggestedItems(given);
  const saved = tagRange(cellEl, span.from, span.to);
  const handle = openTagField(document, {
    items: () => items,
    apply: pick => applyTagChange(pick),
    close: restore => { if (tagField?.handle === handle) closeTagField(restore); },
    memory: tagFieldMemory,
    clock: () => Date.now()
  }, {
    words, others: 0, anchor: () => saved.getBoundingClientRect(),
    current: { cat, name: isPlaceCategory(cat) ? cappedText(words, 80) : name },
    refuses: pick => {
      const target = changeTarget(pick.cat, cappedText(pick.name, 80), words, { cat, name });
      if (target.outcome === "unchanged") return null;
      const block = tagChangeBlock(cell, span, target.id, target.outcome === "rewrite" ? target.shown : null);
      return block ? blockText(block) : null;
    }
  });
  if (!handle) return "elsewhere";
  const follow = given.occurrence.follow(cellEl.getAttribute("data-id") ?? "", cellEl.getAttribute("data-field") === "audioText" ? "audioText" : "visualText", span.from, span.to);
  tagField = { cellEl, stored: null, range: saved, back, html: cellEl.innerHTML, cell, text, from: span.from, to: span.to, words, handle, follow, change: span };
  showTagFieldOpen(cellEl, saved);
  return null;
}

function applyTagChange(pick: { cat: TagCategoryId; name: string }): boolean {
  const open = tagField;
  const span = open?.change;
  const before = tagNameOf(span?.id);
  if (!open || !span || !before) return false;
  const given = tagPorts();
  const notices = given.occurrence.notices;
  const name = cappedText(pick.name, 80);
  if (isBlankTagName(name)) { notices.show("Give the label a name first.", "warn"); return false; }
  const { id, shown, outcome } = changeTarget(pick.cat, name, open.words, before);
  if (outcome === "unchanged") { closeTagField(true); return false; }
  // why: a ruled label's words are its name and names stop at 80 characters, so a cut would drop the rest
  if (isRuledTagCategory(pick.cat) && Array.from(open.words).length > 80 && tagPickOutcome(cappedText(open.words, 80), pick.cat, shown) !== "rewrite") {
    notices.show("That is too long to be a tag's name.", "warn");
    return false;
  }
  const rewrite = outcome === "rewrite" ? shown : null;
  const now = open.cellEl.isConnected ? given.text.fromHtml(given.text.storedHtmlFromDom(open.cellEl.innerHTML), { media: true }) : null;
  const block = now && projection(now) === open.text ? tagChangeBlock(now, span, id, rewrite) : { reason: "stale" as const };
  if (block) {
    closeTagField(false);
    returnToTag(open.cellEl, followedField(open).to);
    notices.show(block.reason === "stale" ? "That tag changed. Click in it and press Tag again." : "That tag can't change: it " + blockText(block) + ".", "warn");
    return false;
  }
  closeTagField(false);
  const cellEl = open.cellEl;
  editableHost(cellEl).focus({ preventScroll: true });
  if (given.nativeChange?.() ?? given.shared()) {
    const result = given.changeShared(cellEl, { text: open.text, span, cat: pick.cat, name: shown, completion: rewrite });
    if (result === "stale") notices.show("That tag changed. Click in it and press Tag again.", "warn");
    if (result !== "written") return false;
    plainTaggedListeners.slice().forEach(listener => { listener(); });
    return true;
  }
  // why: the Writer paints its beats from the document, and the cell edit leaves out a box's pictures and videos,
  // so both change the stored field, which keeps the media where it is
  if (cellEl.matches("#writer-doc .wr-beat") || holdsMedia(open.cell)) {
    const changed = given.labels.change({ rowId: cellEl.getAttribute("data-id") ?? "", field: cellEl.getAttribute("data-field") ?? "",
      text: open.text, span, cat: pick.cat, name: shown, completion: rewrite });
    if (!changed) { notices.show("Could not change that tag.", "warn"); return false; }
    const words = rewrite ?? open.words, end = span.from + words.length;
    const shownNow = projection(given.text.fromHtml(given.text.storedHtmlFromDom(cellEl.innerHTML), { media: true }));
    if (cellEl.isConnected && shownNow.slice(span.from, end) === words) setCellSelection(cellEl, end, end);
    plainTaggedListeners.slice().forEach(listener => { listener(); });
    return true;
  }
  given.undo.breakCoalescing();
  const done = given.cells.edit(cellEl, function (cell) {
    if (projection(cell) !== open.text) return null;
    const next = changeTaggedSpan(cell, span, id, rewrite);
    if (!next) return null;
    const end = span.to + projection(next).length - open.text.length;
    return { cell: next, sel: { from: end, to: end }, records: { tags: [{ cat: pick.cat, name: shown }] } };
  });
  given.undo.breakCoalescing();
  if (!done) { notices.show("Could not change that tag.", "warn"); return false; }
  plainTaggedListeners.slice().forEach(listener => { listener(); });
  return true;
}

export const TAG_REFUSAL_NOTICE: Readonly<Record<TagCaretRefusal, string>> = {
  audio: "Tags go in the Visual column. Put the cursor there, or select words to label.",
  link: "A tag can't start inside a link. Move the cursor outside the link first.",
  tag: "Select the tag and choose Edit tag first.",
  "tag-selection": "That selection touches an existing tag. Select only untagged words, or click in the tag and press Tag to change it.",
  open: "A tag is already open. Type its name and press Tab, or Esc to cancel.",
  line: "A tag can't cross a line break. Select words on one line.",
  box: "A tag stays inside one box.",
  word: "Put the cursor in a word, or select the words you want to tag.",
  "tag-editing": "Finish editing the open tag first, then click in a tag and press Tag to change it.",
  elsewhere: "Select the words you want to label first."
};

function openCategoryAtCaret(cellEl: HTMLElement, marks: Marks): TagCaretRefusal | null {
  if (categoryCaret?.cellEl === cellEl) { cancelCategory(); return null; }
  cancelCategory(false);
  closeTagField(false);
  const range = tagCaret(cellEl);
  if (typeof range === "string") return range;
  if (!ports) return "elsewhere";
  categoryCaret = { cellEl, range: range.cloneRange(), node: range.startContainer, offset: range.startOffset, html: cellEl.innerHTML, marks };
  closeCategoryPicker = showToolbarTagPicker(cellEl, chooseCategory, cancelCategory);
  if (!closeCategoryPicker) { categoryCaret = null; return "elsewhere"; }
  return null;
}

function categoryCaretStillThere(saved: TagCaretSnapshot): boolean {
  return saved.cellEl.isConnected && saved.cellEl.innerHTML === saved.html && saved.cellEl.contains(saved.node) &&
    saved.range.startContainer === saved.node && saved.range.startOffset === saved.offset;
}

function cancelCategory(restore = true): boolean {
  const saved = categoryCaret;
  if (!saved) return false;
  categoryCaret = null;
  closeCategoryPicker?.();
  closeCategoryPicker = null;
  if (restore && categoryCaretStillThere(saved)) {
    saved.cellEl.focus();
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(saved.range);
  }
  return true;
}

function afterOrInsideWord(saved: TagCaretSnapshot): boolean {
  if (!ports) return false;
  const pos = domToPos(saved.cellEl, saved.node, saved.offset);
  if (pos === null) return false;
  const html = ports.text.storedHtmlFromDom(saved.cellEl.innerHTML.replace(ZWSP_RE, ""));
  return !matchPlainTagKeyword(projection(ports.text.fromHtml(html)).slice(0, pos) + "prop:");
}

function sameMarks(a: Marks, b: Marks): boolean {
  const key = (m: Marks) => JSON.stringify(Object.entries(m).sort(([x], [y]) => x < y ? -1 : 1));
  return key(a) === key(b);
}

function openSilentTag(saved: TagCaretSnapshot, cat: TagCategoryId, keyword: string): void {
  if (!ports || !ports.cells.open(saved.cellEl, false) || !categoryCaretStillThere(saved)) return;
  const { node, offset, cellEl } = saved;
  const pos = domToPos(cellEl, node, offset);
  if (pos === null) return;
  const sel = window.getSelection();
  if (!sel) return;
  const current = ports.text.fromHtml(ports.text.storedHtmlFromDom(cellEl.innerHTML.replace(ZWSP_RE, "")));
  const rest = node.nodeType === 3
    ? (node as Text).splitText(offset)
    : node.insertBefore(document.createTextNode(""), node.childNodes[offset] ?? null) as Text;
  const span = document.createElement("span");
  span.className = "plain-tag-keyword";
  span.setAttribute("contenteditable", "false");
  let tail = rest;
  let wrappers: Node[] = [];
  const parent = rest.parentNode as Node;
  if (sameMarks(typingMarks(current, pos), saved.marks)) {
    parent.insertBefore(span, rest);
  } else {
    const holder = document.createElement("template");
    holder.innerHTML = toHtml(insertText([], 0, "x", saved.marks));
    wrappers = Array.from(holder.content.childNodes);
    let inner: Node | null = wrappers[wrappers.length - 1] ?? null;
    while (inner?.lastChild) inner = inner.lastChild;
    if (!inner || inner.nodeType !== 3) { cellEl.normalize(); return; }
    tail = inner as Text;
    tail.data = "";
    (tail.parentNode as Node).insertBefore(span, tail);
    parent.insertBefore(holder.content, rest);
  }
  tail.insertData(0, ZWSP);
  const caret = document.createRange();
  caret.setStart(tail, 1);
  caret.collapse(true);
  sel.removeAllRanges();
  sel.addRange(caret);
  paint(draft.start({ cellEl: cellEl, span: span, tail: tail, cat: cat, keyword: keyword,
    silent: { marks: saved.marks, wrappers: wrappers, pending: true, initialHtml: toHtml(current) } }));
}


function openAtCaret(cellEl: HTMLElement, marks: Marks): TagCaretRefusal | null {
  if (categoryCaret?.cellEl === cellEl) { cancelCategory(); return null; }
  const change = sharedTagChange(cellEl);
  if (change !== undefined) return change;
  if (tagPorts().shared() && cellEl.getAttribute("data-field") !== "audioText") return openCategoryAtCaret(cellEl, marks);
  const refusal = openWordAtCaret(cellEl);
  const strip = cellEl.getAttribute("data-field") === "visualText" && !cellEl.matches("#writer-doc .wr-beat");
  return refusal === "word" && strip ? openCategoryAtCaret(cellEl, marks) : refusal;
}

function openWordAtCaret(cellEl: HTMLElement): TagCaretRefusal | null {
  const given = tagPorts();
  const change = sharedTagChange(cellEl);
  if (change !== undefined) return change;
  if (given.shared() && cellEl.getAttribute("data-field") !== "audioText") {
    return !occurrence?.drafting(cellEl) && given.openShared(cellEl) ? null : "elsewhere";
  }
  if (plainTagOpen()) return "open";
  const sel = window.getSelection();
  const caret = sel?.rangeCount ? sel.getRangeAt(0) : null;
  if (!sel || !caret || !caret.collapsed || !cellEl.contains(caret.startContainer)) return "elsewhere";
  const node = caret.startContainer;
  const element = node.nodeType === 1 ? node as Element : node.parentElement;
  const at = domToPos(cellEl, node, caret.startOffset);
  if (at === null) return "elsewhere";
  const cell = given.text.fromHtml(given.text.storedHtmlFromDom(cellEl.innerHTML), { media: true });
  const word = tagWordAtCaret(cell, at);
  if (!word || typeof word === "string") {
    if (word === "link" || element?.closest("a")) return "link";
    const span = word === "tagged" || isInsideTagOrLink(element) ? taggedSpanAt(cell, at) : null;
    return span ? openTagChange(cellEl, cell, span, caret.cloneRange()) : "word";
  }
  const back = caret.cloneRange();
  cancelCategory(false);
  setCellSelection(cellEl, word.from, word.to);
  const refusal = openTagFieldAt(cellEl);
  if (refusal || !tagField) {
    sel.removeAllRanges();
    sel.addRange(back);
    return refusal;
  }
  tagField = { ...tagField, back };
  return null;
}


function chooseCategory(cat: string | null): boolean {
  const saved = categoryCaret;
  if (!saved) return false;
  cancelCategory();
  const look = tagCategory(cat);
  if (!categoryCaretStillThere(saved) || !look) return true;
  if (typeof tagCaret(saved.cellEl) === "string" || !ports || !saved.range.collapsed) return true;
  const keyword = (cat === "sound" ? "sfx" : cat) + ":";
  if (afterOrInsideWord(saved)) {
    openSilentTag(saved, look.id, keyword);
    return true;
  }
  const cellEl = ports.cells.edit(saved.cellEl, function (cell, selection) {
    if (!selection || selection.from !== selection.to) return null;
    const end = selection.from + keyword.length;
    return { cell: insertText(cell, selection.from, keyword, saved.marks), sel: { from: end, to: end } };
  });
  if (cellEl) maybeOpenPlainTag({ inputType: "insertText", data: ":" }, cellEl);
  return true;
}
function highlightApiOk() {
  return !!(window.CSS && CSS.highlights && window.Highlight);
}

function ghostEl() { return document.getElementById("tag-open-ghost"); }

function starterEl() { return document.getElementById("tag-open-starter"); }

function caretRange(): Range | null {
  const sel = window.getSelection();
  return sel && sel.rangeCount ? sel.getRangeAt(0) : null;
}

function typedInOpen(o: OpenPlainTag, caret: Range): string {
  const range = document.createRange();
  range.setStartAfter(o.span);
  range.setEnd(caret.startContainer, caret.startOffset);
  return range.toString().replace(ZWSP_RE, "");
}

function dismissSuggestion(): boolean {
  const o = draft.current();
  const caret = caretRange();
  if (!o || !o.suggestion || !caret || !stillThere(o)) return false;
  draft.dismiss(o, typedInOpen(o, caret));
  paint(o);
  return true;
}

export function plainTagOpen(cellEl?: Element | null) {
  const open = draft.current();
  if (!open || !stillThere(open)) return false;
  return !cellEl || open.cellEl === cellEl;
}

function stillThere(o: OpenPlainTag) {
  return o.cellEl.isConnected && o.span.isConnected && o.cellEl.contains(o.span);
}

function caretInOpen(o: OpenPlainTag) {
  if (document.activeElement !== o.cellEl && !o.cellEl.contains(document.activeElement)) return null;
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !sel.isCollapsed) return null;
  const r = sel.getRangeAt(0);
  const start = domToPos(o.cellEl, o.span, o.span.childNodes.length);
  const end = domToPos(o.cellEl, r.startContainer, r.startOffset);
  if (start === null || end === null || end < start) return null;
  return end - start + 1;
}

function notePlainTagInput(cellEl: Element): void {
  const o = draft.current();
  if (!o || o.cellEl !== cellEl || !o.silent?.pending || !stillThere(o)) return;
  const html = tagPorts().text.storedHtmlFromDom(cellEl.innerHTML.replace(ZWSP_RE, ""));
  if (toHtml(tagPorts().text.fromHtml(html)) === o.silent.initialHtml) return;
  o.silent.pending = false;
  if (!occurrence?.drafting(cellEl)) tagPorts().undo.breakCoalescing();
}

function restorePlainTag(cellEl: Element): (() => void) | null {
  const o = draft.current();
  if (!o || o.cellEl !== cellEl || !stillThere(o) || caretInOpen(o) === null) return null;
  const from = domToPos(cellEl, o.span, 0);
  if (from === null) return null;
  const width = o.silent ? 0 : o.keyword.length;
  return function () {
    if (draft.current() !== o) return;
    const sel = cellSelection(cellEl);
    const cell = tagPorts().text.fromHtml(tagPorts().text.storedHtmlFromDom(cellEl.innerHTML));
    const start = from + width;
    if (!sel || sel.from !== sel.to || sel.from < start || existingPlainTagEnd(cell, start, true) < sel.to ||
      (!o.silent && projection(cell).slice(from, start) !== o.keyword)) {
      cancelPlainTag();
      return;
    }
    const a = posToDom(cellEl, from), b = posToDom(cellEl, start);
    const range = document.createRange();
    range.setStart(a.node, a.offset);
    range.setEnd(b.node, b.offset);
    range.deleteContents();
    range.insertNode(o.span);
    o.tail = document.createTextNode(ZWSP);
    o.span.after(o.tail);
    if (o.silent) { o.silent.pending = false; o.silent.wrappers = []; }
    setCellSelection(cellEl, sel.from, sel.to);
    paint(o);
  };
}

function beforePlainTagWrite(cellEl: Element): ((selection?: CellRange | null) => void) | null {
  const restoreOccurrence = occurrence?.beforeWrite(cellEl);
  const restoreDraft = restorePlainTag(cellEl);
  if (!restoreOccurrence && !restoreDraft) return null;
  const drafting = occurrence?.drafting(cellEl);
  return selection => {
    restoreOccurrence?.();
    if (selection && !drafting) setCellSelection(cellEl, selection.from, selection.to);
    restoreDraft?.();
  };
}

function clearPaint() {
  if (highlightApiOk()) {
    try {
      Object.keys(PLAIN_TAG_KEYWORDS).forEach(function (k) { CSS.highlights.delete(HL_PREFIX + PLAIN_TAG_KEYWORDS[k]); });
    } catch (e) { }
  }
  const el = hintEl();
  if (el) el.classList.remove("is-visible");
  const ghost = ghostEl();
  if (ghost) ghost.classList.remove("is-visible");
  starterEl()?.classList.remove("is-visible");
}

function paint(o: OpenPlainTag) {
  const caret = caretRange();
  const typed = caret ? typedInOpen(o, caret) : "";
  if (highlightApiOk()) {
    try {
      const range = document.createRange();
      range.setStartAfter(o.span);
      const end = window.getSelection()?.getRangeAt(0);
      if (!end) return;
      range.setEnd(end.startContainer, end.startOffset);
      const leading = (typed.match(/^\s*/) || [""])[0].length;
      const start = domToPos(o.cellEl, o.span, o.span.childNodes.length);
      if (leading && start !== null) {
        const point = posToDom(o.cellEl, start + leading);
        range.setStart(point.node, point.offset);
      }
      CSS.highlights.set(HL_PREFIX + o.cat, new Highlight(range));
    } catch (e) { }
  }
  const starter = starterEl();
  const starterRect = starter && caret && !typed.trim() ? caret.getClientRects()[0] : undefined;
  const starterFont = starterRect ? window.getComputedStyle(o.cellEl).font : "";
  const suggestion = draft.update(o, caret && !completedInnerTag(o, caret) ? typed : null);
  const el = hintEl();
  const ghost = ghostEl();
  if (el) writeHint(el, o.cat, suggestion ? suggestion.name : "");
  const caretRect = ghost && suggestion && caret ? caret.getClientRects()[0] : undefined;
  const cs = caretRect ? getComputedStyle(o.cellEl) : null;
  const hintAt = el ? hintPlace(o, el) : null;
  if (starter && starterRect) {
    starter.style.font = starterFont;
    starter.style.left = starterRect.left + "px";
    starter.style.top = (starterRect.bottom + 2) + "px";
    starter.setAttribute("data-cat", o.cat);
    if (!starter.classList.contains("is-visible")) starter.classList.add("is-visible");
  } else if (starter?.classList.contains("is-visible")) starter.classList.remove("is-visible");
  if (el && hintAt) {
    el.style.left = hintAt.left + "px";
    el.style.top = hintAt.top + "px";
  }
  if (!ghost) return;
  if (!suggestion || !caretRect || !cs) { ghost.classList.remove("is-visible"); return; }
  ghost.style.font = cs.font;
  ghost.style.lineHeight = cs.lineHeight;
  ghost.style.left = caretRect.right + "px";
  ghost.style.top = caretRect.top + "px";
  ghost.textContent = suggestion.rest;
  ghost.classList.add("is-visible");
}

function hintPlace(o: OpenPlainTag, el: HTMLElement) {
  const at = document.createRange();
  at.setStartAfter(o.span);
  at.collapse(true);
  return hintPlaceAt(o.cellEl, el, at);
}

function dropSilent(o: PlainTagState, silent: SilentTag) {
  const cellEl = o.cellEl;
  const sel = cellEl.isConnected ? cellSelection(cellEl) : null;
  if (o.tail.isConnected && o.tail.data.charAt(0) === ZWSP) o.tail.deleteData(0, 1);
  o.span.remove();
  silent.wrappers.forEach(function (n) { if (n.isConnected && !n.textContent) n.parentNode?.removeChild(n); });
  cellEl.normalize();
  if (sel && document.activeElement === cellEl) setCellSelection(cellEl, sel.from, sel.to);
}
function unwrap(o: PlainTagState) {
  if (!o.span.isConnected) return;
  if (o.silent) { dropSilent(o, o.silent); return; }
  const sel = o.cellEl.isConnected ? cellSelection(o.cellEl) : null;
  const parent = o.span.parentNode as ParentNode;
  if (o.tail.isConnected && o.tail.previousSibling === o.span && o.tail.data.charAt(0) === ZWSP) {
    o.tail.deleteData(0, 1);
  }
  while (o.span.firstChild) parent.insertBefore(o.span.firstChild, o.span);
  parent.removeChild(o.span);
  parent.normalize();
  if (sel && document.activeElement === o.cellEl) setCellSelection(o.cellEl, sel.from, sel.to);
}

export function cancelPlainTag() {
  draft.end();
}

export function refreshPlainTag() {
  occurrence?.refresh();
  const o = draft.current();
  if (!o) return;
  if (!stillThere(o)) { draft.end("detach"); return; }
  const at = caretInOpen(o);
  if (at === null) { cancelPlainTag(); return; }
  paint(o);
}

function cancelOnBackspace(): boolean {
  const silent = !!draft.current()?.silent;
  cancelPlainTag();
  return silent;
}

function plainTagEmptyAtCaret() {
  const o = draft.current();
  if (!o || !stillThere(o)) return false;
  const at = caretInOpen(o);
  return at === 1;
}

export function maybeOpenPlainTag(e: { inputType?: string; data?: string | null }, cellEl: Element) {
  if (e.inputType !== "insertText" || !e.data || e.data.charAt(e.data.length - 1) !== ":") return;
  if (cellEl.getAttribute("data-field") !== "visualText" || !cellEl.closest("#rows, .wr-flow-visual-box")) return;
  if (plainTagOpen()) return;
  if (draft.current()) draft.end("detach");
  const at = plainTagKeywordAtCaret(cellEl, keywordText);
  if (!at) return;
  const { node, offset, kwStart, kw } = at;
  const sel = window.getSelection() as Selection;

  const rest = node.splitText(offset);
  const kwNode = node.splitText(kwStart);
  const span = document.createElement("span");
  span.className = "plain-tag-keyword";
  span.setAttribute("contenteditable", "false");
  (kwNode.parentNode as ParentNode).insertBefore(span, kwNode);
  span.appendChild(kwNode);
  rest.insertData(0, ZWSP);
  const r = document.createRange();
  r.setStart(rest, 1);
  r.collapse(true);
  sel.removeAllRanges();
  sel.addRange(r);
  paint(draft.start({ cellEl: cellEl, span: span, tail: rest, cat: kw.cat, keyword: kwNode.data, silent: null }));
}

const plainTaggedListeners: (() => void)[] = [];

function onPlainTagged(listener: () => void) {
  plainTaggedListeners.push(listener);
  return function () {
    const at = plainTaggedListeners.indexOf(listener);
    if (at !== -1) plainTaggedListeners.splice(at, 1);
  };
}

function completedInnerTag(o: OpenPlainTag, caret: Range): boolean {
  const range = document.createRange();
  range.setStartAfter(o.span);
  range.setEnd(caret.startContainer, caret.startOffset);
  return Array.from(o.cellEl.querySelectorAll(".tag-anchor")).some(tag => range.intersectsNode(tag) && !tag.contains(o.span));
}

export function closePlainTag() {
  const o = draft.current();
  if (!o || !stillThere(o)) { draft.end("detach"); return false; }
  const at = caretInOpen(o);
  const start = domToPos(o.cellEl, o.span, o.span.childNodes.length);
  let to = at === null || start === null ? null : start + at - 1;
  const html = tagPorts().text.storedHtmlFromDom(o.cellEl.innerHTML.replace(ZWSP_RE, ""));
  const current = tagPorts().text.fromHtml(html, { media: true });
  if (start !== null && to !== null && existingPlainTagEnd(current, start, true) < to) {
    cancelPlainTag();
    return true;
  }
  let typed = to === null || start === null ? "" : projection(current).slice(start, to);
  if (at === 1 && to !== null) {
    const end = existingPlainTagEnd(current, to);
    typed = projection(current).slice(to, end);
    to = end;
  }
  const phrase = at === null ? null : plainTagPhrase(typed);
  if (!phrase) { cancelPlainTag(); return true; }
  if (start !== null && to !== null && sliceCell(current, start, to).some(run => run.marks.tag)) {
    cancelPlainTag();
    tagPorts().occurrence.notices.show("A tag can't go around another tag.", "warn");
    return true;
  }
  draft.accept(o, {
    typed,
    fallbackName: phrase.name,
    shown: o.suggestion,
    readRegistry: () => tagPorts().document.current(),
    refreshStale: () => paint(o),
    commit: (name, accepted) => commitPlainTag(o, to, typed, phrase.lead, name, accepted)
  });
  return true;
}

function commitPlainTag(o: OpenPlainTag, to: number | null, typed: string, lead: number, name: string, accepted: string | null) {
  const done = tagPorts().cells.edit(o.cellEl, function (cell) {
    const from = domToPos(o.cellEl, o.silent ? o.span : o.span.firstChild as Node, 0);
    if (from === null || to === null) return null;
    const written = typed.replace(ZWSP_RE, "");
    if (projection(cell).slice(from, to) !== (o.silent ? "" : o.keyword) + written) return null;
    const base = o.silent
      ? insertText(cell, from, o.keyword, written ? typingMarks(cell, from + 1) : o.silent.marks)
      : cell;
    const end = o.silent ? to + o.keyword.length : to;
    const typedFrom = from + o.keyword.length + lead;
    const filled = accepted ? replaceText(base, typedFrom, end, accepted) : base;
    const res = applyPlainTag(filled, from, accepted ? typedFrom + accepted.length : end, o.cat, name);
    if (!res) return null;
    return { cell: res.cell, sel: { from: res.caret, to: res.caret }, records: { tags: [{ cat: o.cat, name: res.name }] } };
  });
  if (!done) { unwrap(o); return; }
  if (occurrence?.drafting(o.cellEl)) return;
  plainTaggedListeners.slice().forEach(function (listener) { listener(); });
}

export function startPlainTags(given: PlainTagPorts): PlainTagMount {
  ports = given;
  tagFieldMemory = createTagFieldMemory();
  let disposed = false;
  return {
    boxes: occurrenceBoxes(() => occurrence),
    mountEditing: () => {
      occurrence?.dispose();
      const editor = createTagOccurrenceEditor({
        choose: cell => {
          const selected = window.getSelection()?.isCollapsed === false;
          const selection = selected ? null : cellSelection(cell);
          const marks = selection ? marksAt(given.text.fromHtml(given.text.storedHtmlFromDom(cell.innerHTML)), selection.from) : {};
          const refusal = selected ? openTagFieldAt(cell) : openAtCaret(cell, marks);
          if (refusal) given.occurrence.notices.show(TAG_REFUSAL_NOTICE[refusal], "warn");
        },
        settle: cell => { if (plainTagOpen(cell)) closePlainTag(); given.undo.breakCoalescing(); },
        prepare: () => {
          given.undo.breakCoalescing();
          given.panels.closeIfOverlayingScript("production-panel");
        },
        shared: given.nativeChange ?? given.shared,
        draft: (cell, tag) => openOccurrenceDraft(given, cell, tag),
        clipboard: (cell, data, kind) => { editOccurrenceClipboard(given, cell, data, kind); },
        composed: given.occurrence.composed
      });
      occurrence = editor;
      return () => {
        cancelCategory(false);
        closeTagField(false);
        cancelPlainTag();
        editor.dispose();
        if (occurrence === editor) occurrence = null;
      };
    },
    openAtCaret,
    openCategoryAtCaret,
    openWordAtCaret,
    openField: openTagFieldAt,
    openSharedChange: sharedTagChange,
    chooseCategory,
    cancelCategory,
    maybeOpen: maybeOpenPlainTag,
    refresh: refreshPlainTag,
    beforeWrite: beforePlainTagWrite,
    finishEditing: (cell, cancel) => {
      if (cell && !occurrence?.drafting(cell)) return false;
      const finished = occurrence?.finish(cancel) ?? false;
      if (finished) given.undo.breakCoalescing();
      return finished;
    },
    finishOccurrenceDraft: () => { occurrence?.finishDraft(); },
    draftingOccurrence: cell => occurrence?.drafting(cell) ?? false,
    heldBeat: () => occurrence?.heldBeat() ?? null,
    whilePainting: paint => occurrence?.whilePainting(paint) ?? false,
    composingOccurrence: () => occurrence?.composing() ?? false,
    noteInput: notePlainTagInput,
    cancel: cancelPlainTag,
    close: closePlainTag,
    isOpen: plainTagOpen,
    emptyAtCaret: plainTagEmptyAtCaret,
    cancelOnBackspace,
    dismissSuggestion,
    onTagged: onPlainTagged,
    dispose: function () {
      if (disposed) return;
      disposed = true;
      cancelCategory();
      closeTagField(false);
      cancelPlainTag();
      occurrence?.dispose();
      occurrence = null;
      ports = null;
    }
  };
}
