import type { ProductionTagPorts, TagOccurrenceChange, TagOccurrenceTarget } from "./ports.ts";
import type { TagCategoryLook } from "../../core/production/looks.ts";
import type { PresentedProductionEntry, TagRecordsPlan } from "../../core/production/index.ts";
import type { FieldHtml, ProductionRow, FieldTag } from "../../core/production/ports.ts";
import type { Run, TextRun } from "../../core/text/runs.ts";
import type { TextSpan } from "../../core/text/edits.ts";
import type { DeepReadonly, DocumentView, Stamp } from "../../application/session/document-session.ts";
import type { CellRewrite } from "../../application/commands/document-edit.ts";

type TagCompletion = Pick<PresentedProductionEntry, "name" | "mentions" | "cat">;
type TagListItem = { name: string; mentions: number; recent: number };
type TagGhostState = {
  cellEl: Element; node: Text; openAt: number; offset: number; phrase: string;
  cat: TagCategoryId; rows: readonly TypedTagRow<TagListItem>[]; hi: number; caret: DOMRect
};
type UntaggedMention = { cellEl: Element; range: Range; entry: TagCompletion; text: string };
type UntaggedIndex = { re: RegExp; byName: Record<string, TagCompletion>; boundedInPattern: boolean };
type TagProductionOwner = ReturnType<ProductionTagPorts["production"]>;
type TagReadonlyArgs<A extends readonly unknown[]> = { [K in keyof A]: DeepReadonly<A[K]> };
type TagProductionRead<K extends "entries" | "current" | "recordsPlan"> =
  (...args: TagReadonlyArgs<Parameters<TagProductionOwner[K]>>) => ReturnType<TagProductionOwner[K]>;
import { plainTagOpen, tagPickMemory } from "./plain-tags.ts";
import { tagListItemHtml, tagListMentions, tagListNameHtml, tagListNewHtml } from "./tag-field.ts";
import { TAG_SHORTCUTS } from "./category-mark.ts";
import type { TagShortcut } from "./category-mark.ts";
import type { TypedTagListKeys } from "../common/tag-completion-keys.ts";
import type { TypedTagRow } from "../../core/production/tag-field.ts";
import type { TagCategoryId } from "../../core/document/tags.ts";
import { isInsideProtectedTagOrLink, isInsideTagOrLink } from "../common/dom.ts";
import { exposeTestHook } from "../common/test-hooks.ts";
import { domToPos } from "../common/cell-dom.ts";
import { rowIndexOf } from "../../core/document/rows.ts";
import { domRangeFor } from "../common/find-dom.ts";
import { escapeHtml, safeId as safeIdFrom } from "../../core/document/text-policy.ts";
import { TAG_CATEGORIES, tagCategory } from "../../core/production/looks.ts";
import { isRuledTagCategory, isTagPlaceName, registryKey } from "../../core/document/tags.ts";
import { compareTagSuggestions, typedTagList } from "../../core/production/tag-field.ts";
import {
  bulkTagCell as bulkTagCellWith,
  collectTagsFromRows as collectTagGroups,
  isBlankTagName,
  registryEntry,
  tagFieldOccurrences as tagFieldOccurrencesWith,
  tagOccurrences
} from "../../core/production/tags.ts";
import { deleteRange, replaceText, replaceWithTag, setMark } from "../../core/text/edits.ts";
import { namedTagId, projection } from "../../core/text/runs.ts";
import { toHtml } from "../../core/text/html.ts";
import { changeTaggedSpan } from "../../core/production/tag-word.ts";
import { changeSet } from "../../application/session/change-set.ts";
import { addPersonCommand, registerTagCommand, tagCellsCommand } from "../../application/commands/production-records.ts";
import { runRecordCommand } from "../../application/commands/shared-records.ts";
import type { SharedRecordBuild } from "../../application/commands/shared-records.ts";
import { personNamed, registryEntryById as registryEntryByIdIn } from "../../core/production/records.ts";

let currentDocument: ProductionTagPorts["document"]["current"] | null;
let sharedCommands: ProductionTagPorts["sharedCommands"] | null;
let readSession: ProductionTagPorts["document"]["read"] | null;
let requestRefresh: ProductionTagPorts["refresh"]["request"] | null;
let runDocumentEdit: ProductionTagPorts["edits"]["edit"] | null;
let sessionStamps: ProductionTagPorts["edits"]["stamps"] | null;
let stampDocument: ProductionTagPorts["stamping"]["stamp"] | null;
let cellOf: ProductionTagPorts["text"]["cellOf"] | null;
let inertBody: ProductionTagPorts["text"]["inertBody"] | null;
let sanitizeHtml: ProductionTagPorts["text"]["sanitizeHtml"] | null;
let productionReaders: ProductionTagPorts["text"]["productionReaders"] | null;
let tagReaders: Parameters<typeof bulkTagCellWith>[6] | null;
let productionIndex: ProductionTagPorts["production"] | null;
let cellEditing: ProductionTagPorts["editing"]["cells"] | null;
let focusMemory: ProductionTagPorts["editing"]["focus"] | null;
let breakUndoCoalescing: ProductionTagPorts["undo"]["breakCoalescing"] | null;
let viewFlags: ProductionTagPorts["view"] | null;
let showToast: ProductionTagPorts["notices"]["show"] | null;
let randomIds: ProductionTagPorts["ids"] | null;
let recordEdits: Pick<ProductionTagPorts, "edits" | "shared" | "completeSharedBeat"> | null;

function editRecords(build: SharedRecordBuild) {
  const use = recordEdits as NonNullable<typeof recordEdits>;
  return runRecordCommand(use.edits, use.shared, build);
}

function safeId(id: unknown, prefix: string) { return safeIdFrom(id, prefix, (randomIds as NonNullable<typeof randomIds>)); }

let TAG_SHORTCUT_CHARS: string | null;


export function tagIconSvg(cat: Pick<TagCategoryLook, "icon">) {
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="2.2" ' +
    'stroke-linecap="round" stroke-linejoin="round">' + cat.icon + '</svg>';
}

export function tagIconCss() {
  return TAG_CATEGORIES.map(function (c) {
    return '[data-tag-cat="' + c.id + '"]{--tag-icon:url("data:image/svg+xml,' + encodeURIComponent(tagIconSvg(c)) + '")}';
  }).join("\n");
}


const TAG_SHORTCUT_BY_CLOSE = new Map(TAG_SHORTCUTS.map(r => [r.close, r]));
const TAG_SHORTCUT_BY_OPEN = new Map(TAG_SHORTCUTS.map(r => [r.open, r]));

const WORD_CHAR = /[\p{L}\p{N}]/u;
const SPACE_CHAR = /\s/;

const INLINE_FORMAT = new Set(["A", "B", "CODE", "DEL", "EM", "I", "MARK", "S", "STRIKE", "STRONG", "SUB", "SUP", "U"]);

// why: only plain formatting joins text into one word; a tag, chip, card, picture, cue or break
// is a boundary, so a wrap typed beside one starts fresh, as on main
function crossesFormattingOnly(cellEl: Element, node: Node) {
  for (let el = node.nodeType === 3 ? node.parentElement : node as Element; el && el !== cellEl; el = el.parentElement) {
    if (el.getAttribute("contenteditable") === "false" || el.classList.contains("video-embed-card")) return false;
    const plainSpan = el.tagName === "SPAN" && Array.prototype.every.call(el.classList, function (c: string) { return c === "cmt-anchor"; });
    if (!plainSpan && !INLINE_FORMAT.has(el.tagName)) return false;
  }
  return true;
}

const COMBINING = /\p{M}/u;
const fromCode = String.fromCodePoint;
const ZERO_WIDTH_SPACE = fromCode(0x200B);
// why: joiners, variation selectors, skin tones and emoji tags only decorate the character before them,
// so the word test reads that base character, and an emoji-style sequence never counts as a word
const DECORATION_RANGES: readonly (readonly [number, number])[] =
  [[0x200C, 0x200D], [0xFE00, 0xFE0F], [0xE0100, 0xE01EF], [0x1F3FB, 0x1F3FF], [0xE0020, 0xE007F]];
const EMOJI_STYLE = new Set([fromCode(0xFE0F), fromCode(0x20E3)]);

function isDecoration(ch: string) {
  const code = ch.codePointAt(0) as number;
  return COMBINING.test(ch) || DECORATION_RANGES.some(function (range) { return code >= range[0] && code <= range[1]; });
}

function lastCodePoint(text: string) {
  const last = text.charCodeAt(text.length - 1);
  return last >= 0xDC00 && last <= 0xDFFF && text.length > 1 ? text.slice(-2) : text.slice(-1);
}

// why: | and ^ are common in prose (x^2, a|b|c), so a wrap does not open when its symbol is glued
// to a letter or digit before it
function gluedToWord(cellEl: Element, node: Text, at: number) {
  const walker = document.createTreeWalker(cellEl, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  walker.currentNode = node;
  let text = node.data.slice(0, at), emoji = false;
  for (;;) {
    text = text.split(ZERO_WIDTH_SPACE).join("");
    while (text) {
      const ch = lastCodePoint(text);
      if (!isDecoration(ch)) return !emoji && WORD_CHAR.test(ch);
      if (EMOJI_STYLE.has(ch)) emoji = true;
      text = text.slice(0, -ch.length);
    }
    const prev = walker.previousNode();
    if (!prev || prev === cellEl || !crossesFormattingOnly(cellEl, prev)) return false;
    if (prev.nodeType === 3) text = (prev as Text).data;
  }
}

function baseIsSpace(chars: readonly string[]) {
  for (const ch of chars) if (!isDecoration(ch)) return SPACE_CHAR.test(ch);
  return false;
}

// why: | and ^ are common in prose (INT | DAY), so they wrap only words they touch on both sides
function touchesWords(phrase: string) {
  const chars = Array.from(phrase);
  return !baseIsSpace(chars) && !baseIsSpace(chars.reverse());
}

function insideOpenWrap(data: string, before: number, offset: number) {
  const stop = Math.max(0, offset - AUTO_TAG_MAX_LEN - 1);
  for (let i = before; i >= stop; i--) {
    const c = data.charAt(i);
    if ((TAG_SHORTCUT_CHARS as NonNullable<typeof TAG_SHORTCUT_CHARS>).indexOf(c) === -1) continue;
    const rule = TAG_SHORTCUT_BY_OPEN.get(c);
    return !!rule && !(rule.open === rule.close && data.charAt(i - 1) === c);
  }
  return false;
}

function hasShortcutChar(s: string) {
  for (let i = 0; i < s.length; i++) {
    if ((TAG_SHORTCUT_CHARS as NonNullable<typeof TAG_SHORTCUT_CHARS>).indexOf(s.charAt(i)) !== -1) return true;
  }
  return false;
}


export let tagsInField: ProductionTagPorts["text"]["productionReaders"]["tagsInField"] | null;

export function collectTagsFromRows(rows: readonly ProductionRow[] | null | undefined) {
  return collectTagGroups(rows, (productionReaders as NonNullable<typeof productionReaders>)).map(function (g) {
    return { key: g.key, cat: tagCategory(g.catId), name: g.name, mentions: g.mentions };
  });
}

export function registerProductionTag(cat: string, name: unknown) {
  const native = recordEdits?.shared.native?.();
  if (native) return native.registerTag(cat, name).changed;
  return editRecords(shared => registerTagCommand({ cat: cat, name: String(name == null ? "" : name) }, shared));
}

export function registryEntryById(id: string) {
  return (readSession as NonNullable<typeof readSession>)(function (doc) { return registryEntryByIdIn(doc, id); });
}

export function findOrAddPerson(name: string) {
  const native = recordEdits?.shared.native?.();
  if (native) return native.addPerson(name).id;
  editRecords(shared => addPersonCommand(name, (randomIds as NonNullable<typeof randomIds>), shared));
  const person = (readSession as NonNullable<typeof readSession>)(function (doc) { return personNamed(doc, name); });
  return person ? person.id : "";
}


function productionEntries() {
  return ((productionIndex as NonNullable<typeof productionIndex>)().entries as TagProductionRead<"entries">)((currentDocument as NonNullable<typeof currentDocument>)());
}

function currentProductionIndex() {
  return ((productionIndex as NonNullable<typeof productionIndex>)().current as TagProductionRead<"current">)((currentDocument as NonNullable<typeof currentDocument>)());
}

function tagRecordsPlan(doc: DocumentView | null) {
  return ((productionIndex as NonNullable<typeof productionIndex>)().recordsPlan as TagProductionRead<"recordsPlan">)(doc, (currentDocument as NonNullable<typeof currentDocument>)());
}

const REGISTRY_CHANGE = changeSet({ docFields: ["productionTags"] });

function registryHealingStamp(plan: TagRecordsPlan, counted: (count: number) => void): Stamp {
  return {
    name: "stamp-tag-registry",
    plan: function () {
      return { changes: REGISTRY_CHANGE, apply: function (live) { counted((plan.apply as NonNullable<typeof plan.apply>)(live)); } };
    }
  };
}

export function healTagRegistry() {
  const plan = tagRecordsPlan((currentDocument as NonNullable<typeof currentDocument>)());
  if (!plan) return 0;
  let count = 0;
  const outcome = plan.apply ? (stampDocument as NonNullable<typeof stampDocument>)(registryHealingStamp(plan, function (n) { count = n; })) : null;
  if (!outcome || outcome.kind === "applied") plan.commit();
  return count;
}

export function productionIndexStats() {
  return { derived: (productionIndex as NonNullable<typeof productionIndex>)().derived(), flushes: idleFlushes };
}

export function resetProductionIndexStats() {
  (productionIndex as NonNullable<typeof productionIndex>)().resetDerived();
  idleFlushes = 0;
}

let idleFlushes = 0;

export function scheduleIdleRefresh(job: string) {
  (requestRefresh as NonNullable<typeof requestRefresh>)(job);
}

export function runIdleRefresh(jobs: ReadonlySet<string>) {
  if (!(currentDocument as NonNullable<typeof currentDocument>)()) return;
  idleFlushes++;
  if (jobs.has("untagged")) scanUntaggedMentions();
}

let taggedListeners: (() => void)[] = [];

export function onTagged(listener: () => void) {
  const listeners = taggedListeners;
  listeners.push(listener);
  return function () {
    const at = listeners.indexOf(listener);
    if (at !== -1) listeners.splice(at, 1);
  };
}

export function announceTagged() {
  taggedListeners.slice().forEach(function (listener) { listener(); });
}

export function scheduleProductionRefresh() {
  scheduleIdleRefresh("production");
}

const AUTO_TAG_MAX_LEN = 60;

export function maybeAutoTagShortcut(e: { inputType?: string; data?: string | null }, cellEl: Element): true | undefined {
  if (e.inputType !== "insertText" || !e.data) return;
  const rule = TAG_SHORTCUT_BY_CLOSE.get(e.data.charAt(e.data.length - 1));
  if (!rule) return;
  const sel = (window.getSelection() as Selection);
  if (!sel.rangeCount || !sel.isCollapsed) return;
  const range = sel.getRangeAt(0);
  const node = range.startContainer as Text;
  const offset = range.startOffset;
  if (node.nodeType !== 3 || offset < 2 || node.data[offset - 1] !== rule.close) return;
  if (isInsideProtectedTagOrLink(node.parentNode as Element | null)) return;

  const openAt = node.data.lastIndexOf(rule.open, offset - 2);
  if (openAt === -1) return;
  if (rule.open === rule.close && node.data.charAt(openAt - 1) === rule.open) return;
  if (rule.inner && insideOpenWrap(node.data, openAt - 1, offset)) return;
  if (rule.inner && (gluedToWord(cellEl, node, openAt) || !touchesWords(node.data.slice(openAt + 1, offset - 1)))) return;
  const phrase = node.data.slice(openAt + 1, offset - 1);
  const trimmed = phrase.trim();
  if (isBlankTagName(trimmed) || phrase.length > AUTO_TAG_MAX_LEN || hasShortcutChar(phrase)) return;

  if (sharedTypingCell(cellEl)) {
    hideTagGhost();
    if (recordEdits?.completeSharedBeat?.(cellEl, { cat: rule.cat, name: trimmed, typed: node.data.slice(openAt, offset) })) announceTagged();
    return true;
  }
  tagTextRange(cellEl, node, openAt, offset, trimmed, rule.cat, trimmed);
  const opened = cellEl.querySelector<HTMLElement>("[data-tag-editing]");
  if (!isRuledTagCategory(opened?.dataset.tagCat)) announceTagged();
}

function tagTextRange(cellEl: Element, node: Text, a: number, b: number, text: string, cat: string, name: string) {
  (cellEditing as NonNullable<typeof cellEditing>)().edit(cellEl, function (cell) {
    const from = domToPos(cellEl, node, a), to = domToPos(cellEl, node, b);
    if (from === null || to === null) return null;
    if (projection(cell).slice(from, to) !== node.data.slice(a, b).replace(/\u200B/g, "")) return null;
    const id = namedTagId(cat, name);
    const reopened = (node.parentElement as Element | null)?.closest("[data-tag-editing]");
    const filled = reopened ? replaceText(cell, from + 1, to, text) : null;
    const r = filled ? {
      cell: deleteRange(setMark(filled, from + 1, from + 1 + text.length, "tag", id), from, from + 1),
      end: from + text.length
    } : replaceWithTag(cell, from, to, text, id);
    return { cell: r.cell, sel: { from: r.end, to: r.end }, records: { tags: [{ cat: cat, name: name }] } };
  });
}

export let tagGhost: TagGhostState | null = null;
let dismissedWrap: { cellEl: Element; openAt: number; before: string } | null = null;

const TYPED_LIST_LIMIT = 6;

function tagGhostEl() { return document.getElementById("tag-ghost"); }

export function hideTagGhost() {
  tagGhost = null;
  const el = tagGhostEl();
  if (el) el.classList.remove("is-visible");
}

function scrollMovesCell(scrolled: EventTarget | null, cellEl: Element) {
  const scroller = scrolled && (scrolled as Node).nodeType === 1 ? scrolled as Element : null;
  if (scroller && !scroller.contains(cellEl)) return false;
  for (let at: Element | null = cellEl; at && at !== scroller; at = at.parentElement) {
    if (getComputedStyle(at).position === "fixed") return false;
  }
  return true;
}

export function hideTagGhostForScroll(scrolled: EventTarget | null) {
  const g = tagGhost;
  // why: a scroll that cannot carry the caret, like the table behind the fixed Writer, leaves the list where it belongs
  if (!g || !scrollMovesCell(scrolled, g.cellEl)) return;
  if (scrolled === g.cellEl && document.activeElement === g.cellEl && revealTypedCaret(g)) return;
  hideTagGhost();
}

function revealTypedCaret(g: TagGhostState): boolean {
  // why: after input the browser can scroll a newly wrapped caret into the Visual box before the next paint
  const box = g.cellEl.getBoundingClientRect();
  if (g.caret.top >= box.top && g.caret.bottom <= box.bottom) return false;
  const selection = window.getSelection(), el = tagGhostEl();
  if (!el || !selection?.isCollapsed || selection.anchorNode !== g.node || selection.anchorOffset !== g.offset) return false;
  const caret = selection.getRangeAt(0).getClientRects()[0];
  if (!caret || caret.top < box.top || caret.bottom > box.bottom) return false;
  g.caret = caret;
  placeTypedList(el, caret);
  return true;
}

export function dismissTagGhost() {
  const g = tagGhost;
  if (g) dismissedWrap = { cellEl: g.cellEl, openAt: g.openAt, before: g.node.data.slice(0, g.openAt + 1) };
  hideTagGhost();
}

// why: the Writer repaints a beat while typing, so a dismissed wrap is found again by its place, not its nodes
function isDismissedWrap(cellEl: Element, node: Text, openAt: number) {
  const d = dismissedWrap;
  if (!d || d.openAt !== openAt || d.before !== node.data.slice(0, openAt + 1)) return false;
  const id = cellEl.getAttribute("data-id");
  return d.cellEl === cellEl ||
    (id !== null && d.cellEl.getAttribute("data-id") === id && d.cellEl.getAttribute("data-field") === cellEl.getAttribute("data-field"));
}

function tagCompletionBeats(a: TagCompletion, b: TagCompletion | null | undefined) {
  return !b || compareTagSuggestions({ name: a.name, mentions: a.mentions.length }, { name: b.name, mentions: b.mentions.length }) < 0;
}

function typedListItems(cat: TagCategoryId): TagListItem[] {
  const recent = tagPickMemory().recent;
  return productionEntries().filter(function (t) { return t.cat.id === cat && !isTagPlaceName(t.name); }).map(function (t) {
    return { name: t.name, mentions: t.mentions.length, recent: recent.get(registryKey(cat, t.name)) ?? 0 };
  });
}

function typedListHtml(g: TagGhostState) {
  const rows = g.rows.map(function (row, i) {
    return row.kind === "item"
      ? tagListItemHtml(i, i === g.hi, g.cat, tagListNameHtml(g.cat, row.item.name, g.phrase), tagListMentions(row.item.mentions))
      : tagListNewHtml(i, i === g.hi, g.cat, row.name);
  }).join("");
  const on = g.rows[g.hi];
  const close = (TAG_SHORTCUTS.find(function (r) { return r.cat === g.cat; }) as TagShortcut).close;
  const keys = ["<kbd>↑</kbd><kbd>↓</kbd> choose", on?.kind === "item" ? "<kbd>Enter</kbd> or <kbd>Tab</kbd> tag" : "<kbd>Enter</kbd> tag",
    "<kbd>" + escapeHtml(close) + "</kbd> keep what you typed", "<kbd>Esc</kbd> close the list"];
  return '<ul class="tag-field-list" role="listbox">' + rows + '</ul><div class="tag-field-foot"><div class="tag-field-keys">' +
    keys.map(function (k) { return "<span>" + k + "</span>"; }).join("") + "</div></div>";
}

function placeTypedList(el: HTMLElement, caret: DOMRect) {
  const width = el.offsetWidth, height = el.offsetHeight;
  el.style.left = Math.max(8, Math.min(caret.left - 10, window.innerWidth - width - 8)) + "px";
  let top = caret.bottom + 4;
  if (top + height > window.innerHeight - 8 && caret.top - height - 4 > 8) top = caret.top - height - 4;
  el.style.top = Math.max(8, top) + "px";
  el.toggleAttribute("data-above", top < caret.top);
}

export function updateTagGhost(cellEl: Element, previous = tagGhost) {
  hideTagGhost();
  const sel = (window.getSelection() as Selection);
  if (!sel.rangeCount || !sel.isCollapsed) return;
  const range = sel.getRangeAt(0);
  const node = range.startContainer as Text;
  const offset = range.startOffset;
  if (node.nodeType !== 3 || !cellEl.contains(node)) return;
  if (isInsideProtectedTagOrLink(node.parentNode as Element | null)) return;

  let rule: TagShortcut | undefined, openAt = offset - 1;
  // why: an opener further back than the longest name can never offer a completion
  const stop = Math.max(0, offset - AUTO_TAG_MAX_LEN - 1);
  for (; openAt >= stop; openAt--) {
    rule = TAG_SHORTCUT_BY_OPEN.get(node.data.charAt(openAt));
    if (rule?.inner && (insideOpenWrap(node.data, openAt - 1, offset) || gluedToWord(cellEl, node, openAt) ||
      baseIsSpace(Array.from(node.data.slice(openAt + 1, offset))))) rule = undefined;
    if (rule) break;
  }
  if (!rule || !isDismissedWrap(cellEl, node, openAt)) dismissedWrap = null;
  if (!rule || dismissedWrap) return;
  const phrase = node.data.slice(openAt + 1, offset);
  if (!phrase || phrase.length > AUTO_TAG_MAX_LEN || hasShortcutChar(phrase) || !WORD_CHAR.test(Array.from(phrase)[0] as string)) return;

  const list = typedTagList(typedListItems(rule.cat), phrase, TYPED_LIST_LIMIT);
  const rect = range.getClientRects()[0];
  const el = tagGhostEl();
  if (!list.rows.length || !rect || !el) return;
  let hi = list.hi;
  if (previous?.cellEl === cellEl && previous.cat === rule.cat && previous.phrase === phrase &&
    (previous.node === node ? previous.offset === offset : !cellEl.contains(previous.node))) {
    const chosen = previous.rows[previous.hi];
    const kept = list.rows.findIndex(row => row.kind === "item"
      ? chosen?.kind === "item" && row.item.name === chosen.item.name
      : chosen?.kind === "new" && row.name === chosen.name);
    if (kept >= 0) hi = kept;
  }
  tagGhost = { cellEl: cellEl, node: node, openAt: openAt, offset: offset, phrase: phrase, cat: rule.cat, rows: list.rows, hi, caret: rect };
  el.innerHTML = typedListHtml(tagGhost);
  el.classList.add("is-visible");
  placeTypedList(el, rect);
}

export function moveTagGhost(step: number) {
  const g = tagGhost, el = tagGhostEl();
  if (!g || !el || !g.rows.length) return;
  g.hi = (g.hi + step + g.rows.length) % g.rows.length;
  el.innerHTML = typedListHtml(g);
  placeTypedList(el, g.caret);
}

function sharedTypingCell(cell: Element) {
  return recordEdits?.shared.native?.() && cell.matches("#writer-doc .wr-beat, .wr-flow-visual-text, #rows [data-field=visualText], #rows [data-field=audioText]");
}

export function acceptTagGhost(index?: number) {
  const g = tagGhost;
  if (!g) return false;
  const sel = (window.getSelection() as Selection);
  if (!sel.rangeCount || !sel.isCollapsed) { hideTagGhost(); return false; }
  const r = sel.getRangeAt(0);
  const typed = g.node.data.slice(g.openAt, g.offset);
  if (r.startContainer !== g.node || r.startOffset !== g.offset || typed.slice(1) !== g.phrase ||
    TAG_SHORTCUT_BY_OPEN.get(typed.charAt(0))?.cat !== g.cat) { hideTagGhost(); return false; }
  const row = g.rows[index ?? g.hi];
  if (!row) return false;

  hideTagGhost();
  const name = row.kind === "item" ? row.item.name : row.name;
  if (sharedTypingCell(g.cellEl)) {
    if (!recordEdits?.completeSharedBeat?.(g.cellEl, { cat: g.cat, name, typed })) return true;
  } else tagTextRange(g.cellEl, g.node, g.openAt, g.offset, name, g.cat, name);
  const memory = tagPickMemory();
  memory.lastCat = g.cat;
  memory.recent.set(registryKey(g.cat, name), Date.now());
  announceTagged();
  return true;
}

export const tagGhostKeys: TypedTagListKeys = {
  move: moveTagGhost,
  accept: function () { return acceptTagGhost(); },
  dismiss: dismissTagGhost,
  highlightsItem: function () { return tagGhost?.rows[tagGhost.hi]?.kind === "item"; },
  close: hideTagGhost
};

const UNTAGGED_HL = "splitpage-untagged";
let untaggedList: UntaggedMention[] = [];
export let untaggedSuggestion: UntaggedMention | null = null;

function highlightApiOk() {
  return !!(window.CSS && CSS.highlights && window.Highlight);
}

function buildUntaggedIndex(entries: readonly TagCompletion[]): UntaggedIndex | null {
  const names: string[] = [], byName: Record<string, TagCompletion> = Object.create(null);
  entries.forEach(function (e) {
    const n = (e.name || "").trim();
    if (!n || isTagPlaceName(n)) return;
    const k = n.toLowerCase();
    if (byName[k]) {
      if (tagCompletionBeats(e, byName[k])) byName[k] = e;
      return;
    }
    names.push(n);
    byName[k] = e;
  });
  if (!names.length) return null;
  const alt = names.sort(function (a, b) { return b.length - a.length; })
    .map(function (n) { return n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); })
    .join("|");

  try {
    return {
      re: new RegExp("(?<![\\p{L}\\p{N}])(" + alt + ")(?![\\p{L}\\p{N}])", "giu"),
      byName: byName,
      boundedInPattern: true
    };
  } catch (e) {
    return { re: new RegExp("(" + alt + ")", "gi"), byName: byName, boundedInPattern: false };
  }
}

function eachPlainTextNode(root: Node, fn: (node: Text) => void) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: function (node) {
      return isInsideTagOrLink(node.parentNode as Element | null)
        ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
    }
  });
  let node;
  while ((node = walker.nextNode())) fn(node as Text);
}

function collectUntaggedInCell(cellEl: Element, index: UntaggedIndex, out: UntaggedMention[]) {
  eachPlainTextNode(cellEl, function (node) {
    const text = node.nodeValue || "";
    if (!text) return;
    index.re.lastIndex = 0;
    let m;
    while ((m = index.re.exec(text))) {
      const start = m.index, len = m[0].length;
      if (!index.boundedInPattern) {
        const before = start === 0 ? "" : text.charAt(start - 1);
        const after = text.charAt(start + len);
        if (/[A-Za-z0-9]/.test(before) || /[A-Za-z0-9]/.test(after)) continue;
      }
      const entry = index.byName[m[0].toLowerCase()];
      if (!entry) continue;
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + len);
      out.push({ cellEl: cellEl, range: range, entry: entry, text: m[0] });
    }
  });
}

function paintUntagged() {
  if (!highlightApiOk()) return;
  try {
    if (!untaggedList.length) { CSS.highlights.delete(UNTAGGED_HL); return; }
    const hl = new Highlight();
    untaggedList.forEach(function (item) { hl.add(item.range); });
    CSS.highlights.set(UNTAGGED_HL, hl);
  } catch (e) { }
}

function scanUntaggedMentions(entries?: readonly TagCompletion[]) {
  if (!(currentDocument as NonNullable<typeof currentDocument>)()) return;
  untaggedList = [];
  const index = (viewFlags as NonNullable<typeof viewFlags>)().writerOpen() ? null : buildUntaggedIndex(entries || productionEntries());
  if (index) {
    const cells = document.querySelectorAll('#rows .visual-cell .cell-editable');
    Array.prototype.forEach.call(cells, function (cellEl: Element) {
      collectUntaggedInCell(cellEl, index, untaggedList);
    });
  }
  paintUntagged();
  updateUntaggedPrompt();
}

export function scheduleUntaggedScan() {
  scheduleIdleRefresh("untagged");
}

export function hideUntaggedPromptForScroll(scrolled: EventTarget | null) {
  if (untaggedSuggestion && scrollMovesCell(scrolled, untaggedSuggestion.cellEl)) hideUntaggedPrompt();
}

export function hideUntaggedPrompt() {
  untaggedSuggestion = null;
  const el = document.getElementById("tag-suggest");
  if (el) el.classList.remove("is-visible");
}

export function updateUntaggedPrompt() {
  const el = document.getElementById("tag-suggest");
  if (!el) return;
  const active = document.activeElement;
  const cellEl = (active && active.classList && active.classList.contains("cell-editable") &&
    active.getAttribute("data-field") === "visualText" && active.closest("#rows")) ? active : null;
  if (!cellEl || (focusMemory as NonNullable<typeof focusMemory>)().promptMutedFor() === cellEl) { hideUntaggedPrompt(); return; }
  if (plainTagOpen(cellEl)) { hideUntaggedPrompt(); return; }

  const here = untaggedList.filter(function (i) { return i.cellEl === cellEl; });
  if (!here.length) { hideUntaggedPrompt(); return; }

  let pick = (here[0] as UntaggedMention);
  const sel = (window.getSelection() as Selection);
  if (sel.rangeCount && sel.isCollapsed) {
    const caret = sel.getRangeAt(0);
    for (let i = 0; i < here.length; i++) {
      try {
        if ((here[i] as UntaggedMention).range.compareBoundaryPoints(Range.START_TO_START, caret) <= 0) pick = (here[i] as UntaggedMention);
      } catch (e) { }
    }
  }

  const rect = pick.range.getClientRects()[0] || pick.range.getBoundingClientRect();
  if (!rect || (!rect.width && !rect.height)) { hideUntaggedPrompt(); return; }

  el.innerHTML = 'Tag <b>' + escapeHtml(pick.text) + '</b>' +
    '<span class="tag-suggest-cat">' + escapeHtml(pick.entry.cat.label) + '</span>' +
    '<kbd>Tab</kbd>';
  el.classList.add("is-visible");
  const w = el.offsetWidth, h = el.offsetHeight;
  const cellRect = cellEl.getBoundingClientRect();
  let top = cellRect.bottom + 6;
  if (top + h > window.innerHeight - 8) top = Math.max(8, cellRect.top - h - 6);
  el.style.left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - w - 8)) + "px";
  el.style.top = top + "px";
  untaggedSuggestion = pick;
}

export function acceptUntaggedMention() {
  const s = untaggedSuggestion;
  if (!s || !s.cellEl.isConnected) { hideUntaggedPrompt(); return false; }
  if (String(s.range) !== s.text) {
    hideUntaggedPrompt();
    scheduleUntaggedScan();
    return false;
  }
  const node = s.range.startContainer as Text;
  if (node.nodeType !== 3 || s.range.endContainer !== node) { hideUntaggedPrompt(); return false; }

  hideUntaggedPrompt();
  tagTextRange(s.cellEl, node, s.range.startOffset, s.range.endOffset, s.text, s.entry.cat.id, s.entry.name);
  announceTagged();
  scanUntaggedMentions();
  return true;
}

function wrapTagInHtml(html: string, cell: readonly Run[], found: readonly TextSpan[], cat: string, name: string) {
  const body = (inertBody as NonNullable<typeof inertBody>)(html);
  const doc = body.ownerDocument;
  const expect = projection(cell);
  for (let i = found.length - 1; i >= 0; i--) {
    const range = domRangeFor(body, (found[i] as TextSpan).from, (found[i] as TextSpan).to, expect);
    if (!range) return null;
    const span = doc.createElement("span");
    span.className = "tag-anchor";
    span.setAttribute("data-tag-cat", cat);
    span.setAttribute("data-tag-name", name);
    span.appendChild(range.extractContents());
    range.insertNode(span);
  }
  Array.prototype.forEach.call(body.querySelectorAll("strong, em, u, s, mark"), function (el: Element) {
    if (el.parentNode && !el.textContent && !el.querySelector("img, br")) el.parentNode.removeChild(el);
  });
  return (sanitizeHtml as NonNullable<typeof sanitizeHtml>)(body.innerHTML);
}

export function tagFieldOccurrences(html: FieldHtml, phrase: unknown, cat: string, name: unknown, countOnly: unknown, onlyWithin?: TextSpan) {
  return tagFieldOccurrencesWith(html, phrase, cat, name, countOnly, onlyWithin, (tagReaders as NonNullable<typeof tagReaders>), wrapTagInHtml);
}

export function bulkTagCell(html: FieldHtml, phrase: unknown, cat: string, name: unknown, matchCase: unknown, countOnly: unknown) {
  return bulkTagCellWith(html, phrase, cat, name, matchCase, countOnly, (tagReaders as NonNullable<typeof tagReaders>), wrapTagInHtml);
}

function itemSpelling(doc: DocumentView | null, cat: string, name: string): string {
  return doc && isRuledTagCategory(cat) ? registryEntry(doc.productionTags, cat, name)?.name ?? name : name;
}

function allOccurrencesTagged(doc: DocumentView | null, phrase: unknown, cat: string, name: string) {
  const needle = String(phrase || "").trim();
  const out: { hits: number; rewrites: CellRewrite[] } = { hits: 0, rewrites: [] };
  if (!needle || !doc) return out;
  const spelling = itemSpelling(doc, cat, name);
  doc.rows.forEach(function (row) {
    ["visualText", "audioText"].forEach(function (field) {
      const res = tagFieldOccurrences(row[field] as FieldHtml, needle, cat, spelling, false);
      if (!res.hits) return;
      out.hits += res.hits;
      out.rewrites.push({ rowId: row.id, field: field, html: res.html as string });
    });
  });
  return out;
}

export function countPhraseMatches(phrase: unknown) {
  const needle = String(phrase || "").trim();
  if (!needle || !(currentDocument as NonNullable<typeof currentDocument>)()) return 0;
  let total = 0;
  ((currentDocument as NonNullable<typeof currentDocument>)() as DocumentView).rows.forEach(function (row) {
    ["visualText", "audioText"].forEach(function (field) {
      total += tagOccurrences((cellOf as NonNullable<typeof cellOf>)(row[field] as FieldHtml), needle).length;
    });
  });
  return total;
}

function occurrenceCell(target: Pick<TagOccurrenceTarget, "rowId" | "field">): Element | null {
  const flow = document.getElementById("writer")?.hidden === false;
  return flow ? document.querySelector('#writer-doc .wr-beat[data-id="' + safeId(target.rowId, "r") + '"]')
    : document.querySelector('#rows .row[data-id="' + safeId(target.rowId, "r") +
      '"] .' + (target.field === "visualText" ? "visual" : "audio") + '-cell .cell-editable');
}

function occurrenceFieldHtml(doc: DocumentView | null, target: Pick<TagOccurrenceTarget, "rowId" | "field">): string | undefined {
  const row = doc && target.rowId && target.field ? doc.rows[rowIndexOf(doc, target.rowId)] : undefined;
  return row ? String(row[target.field] ?? "") : undefined;
}

export function tagEveryMention(phrase: string, cat: string, name: string): number {
  const native = recordEdits?.shared.native?.();
  if (native) {
    const spelling = (readSession as NonNullable<typeof readSession>)(function (doc) { return itemSpelling(doc, cat, name); });
    return native.tagPhraseMentions(String(phrase || "").trim(), { cat: cat, name: spelling }).hits;
  }
  if ((sharedCommands as NonNullable<typeof sharedCommands>).refuseUnsupported()) return 0;
  (breakUndoCoalescing as NonNullable<typeof breakUndoCoalescing>)();
  const n = (readSession as NonNullable<typeof readSession>)(function (doc) { return allOccurrencesTagged(doc, phrase, cat, name).hits; });
  (runDocumentEdit as NonNullable<typeof runDocumentEdit>)(tagCellsCommand("tag-all-occurrences", function (doc) {
    return allOccurrencesTagged(doc, phrase, cat, name).rewrites;
  }, { cat: cat, name: name }, (sessionStamps as NonNullable<typeof sessionStamps>), true));
  (breakUndoCoalescing as NonNullable<typeof breakUndoCoalescing>)();
  return n;
}

export function tagOneOccurrence(target: TagOccurrenceTarget, cat: string, name: string): boolean {
  const native = recordEdits?.shared.native?.();
  if (native) {
    const spelling = (readSession as NonNullable<typeof readSession>)(function (doc) { return itemSpelling(doc, cat, name); });
    const tagged = native.tagOccurrence(target, { cat: cat, name: spelling });
    if (!tagged.hits && !tagged.run.held) (showToast as NonNullable<typeof showToast>)("Could not find that text any more.", "warn");
    return tagged.hits > 0;
  }
  if ((sharedCommands as NonNullable<typeof sharedCommands>).refuseUnsupported()) return false;
  const cellEl = occurrenceCell(target);
  if (!cellEl) { (showToast as NonNullable<typeof showToast>)("That beat is no longer here.", "warn"); return false; }
  const idx = (readSession as NonNullable<typeof readSession>)(function (doc) { return rowIndexOf(doc, target.rowId); });
  if (idx === -1) return false;
  (cellEditing as NonNullable<typeof cellEditing>)().leave(cellEl);
  (breakUndoCoalescing as NonNullable<typeof breakUndoCoalescing>)();
  function tagged(doc: DocumentView | null): CellRewrite[] {
    const html = occurrenceFieldHtml(doc, target);
    if (html === undefined || projection((tagReaders as NonNullable<typeof tagReaders>).scriptCellOf(html)) !== target.cellText) return [];
    const res = tagFieldOccurrences(html, target.words, cat, itemSpelling(doc, cat, name), false, { from: target.from, to: target.to });
    return res.hits ? [{ rowId: target.rowId, field: target.field, html: res.html as string }] : [];
  }
  if (!(readSession as NonNullable<typeof readSession>)(tagged).length) {
    (showToast as NonNullable<typeof showToast>)("Could not find that text any more.", "warn");
    return false;
  }
  (runDocumentEdit as NonNullable<typeof runDocumentEdit>)(tagCellsCommand("tag-occurrence", tagged, { cat: cat, name: name }, (sessionStamps as NonNullable<typeof sessionStamps>), true));
  (breakUndoCoalescing as NonNullable<typeof breakUndoCoalescing>)();
  return true;
}

export function changeTagOccurrence(change: TagOccurrenceChange): boolean {
  const cellEl = occurrenceCell(change);
  if (!cellEl) return false;
  (cellEditing as NonNullable<typeof cellEditing>)().leave(cellEl);
  const id = namedTagId(change.cat, change.name);
  function changed(doc: DocumentView | null): CellRewrite[] {
    const html = occurrenceFieldHtml(doc, change);
    const cell = html === undefined ? null : (tagReaders as NonNullable<typeof tagReaders>).scriptCellOf(html);
    const next = cell && projection(cell) === change.text ? changeTaggedSpan(cell, change.span, id, change.completion) : null;
    return next ? [{ rowId: change.rowId, field: change.field, html: toHtml(next) }] : [];
  }
  if (!(readSession as NonNullable<typeof readSession>)(changed).length) return false;
  (breakUndoCoalescing as NonNullable<typeof breakUndoCoalescing>)();
  const done = (runDocumentEdit as NonNullable<typeof runDocumentEdit>)(tagCellsCommand("tag-change", changed, { cat: change.cat, name: change.name },
    (sessionStamps as NonNullable<typeof sessionStamps>), true));
  (breakUndoCoalescing as NonNullable<typeof breakUndoCoalescing>)();
  return done;
}

export function startProductionTags(ports: ProductionTagPorts) {
  sharedCommands = ports.sharedCommands;
  let cancelRefresh: ProductionTagPorts["refresh"]["cancel"] | null = ports.refresh.cancel;
  currentDocument = ports.document.current;
  readSession = ports.document.read;
  requestRefresh = ports.refresh.request;
  runDocumentEdit = ports.edits.edit;
  sessionStamps = ports.edits.stamps;
  stampDocument = ports.stamping.stamp;
  cellOf = ports.text.cellOf;
  inertBody = ports.text.inertBody;
  sanitizeHtml = ports.text.sanitizeHtml;
  productionReaders = ports.text.productionReaders;
  tagReaders = { cellOf: productionReaders.cellOf, scriptCellOf: ports.text.scriptCellOf };
  tagsInField = (productionReaders as NonNullable<typeof productionReaders>).tagsInField;
  productionIndex = ports.production;
  cellEditing = ports.editing.cells;
  focusMemory = ports.editing.focus;
  breakUndoCoalescing = ports.undo.breakCoalescing;
  viewFlags = ports.view;
  showToast = ports.notices.show;
  randomIds = ports.ids;
  recordEdits = ports;
  TAG_SHORTCUT_CHARS = (function () {
    let s = "";
    TAG_SHORTCUTS.forEach(function (r) {
      if (r.inner) return;
      if (s.indexOf(r.open) === -1) s += r.open;
      if (s.indexOf(r.close) === -1) s += r.close;
    });
    return s;
  })();

  const iconStyle = document.createElement("style");
  iconStyle.id = "tag-icon-style";
  iconStyle.textContent = tagIconCss();
  document.head.appendChild(iconStyle);

  let disposed = false;
  let withdrawHook: (() => void) | null = null;
  exposeTestHook("__cacheTest", function () { return {
    index: function () { return disposed ? null : currentProductionIndex(); },
    frozen: function () {
      if (disposed) return [];
      const html = "Put the " + '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="kettle">kettle</span> on.';
      return [(cellOf as NonNullable<typeof cellOf>)(html), (productionReaders as NonNullable<typeof productionReaders>).tagsInField(html), (productionReaders as NonNullable<typeof productionReaders>).cueNamesInField(html), currentProductionIndex()]
        .map(function (v) { return !!v && Object.isFrozen(v); });
    },
    writes: function () {
      if (disposed) return [];
      const html = '<strong>Probe</strong> the <span class="tag-anchor" data-tag-cat="prop" data-tag-name="probe lamp">lamp</span>.';
      const cell = (cellOf as NonNullable<typeof cellOf>)(html), tags = (productionReaders as NonNullable<typeof productionReaders>).tagsInField(html);
      return [
        function () { (cell[0] as TextRun).text = "x"; },
        function () { delete ((cell[0] as Run).marks as TextRun["marks"]).b; },
        function () { (cell as Run[]).length = 0; },
        function () { (tags[0] as FieldTag).name = "x"; },
        function () { Object.defineProperty(tags[0], "text", { value: "x" }); }
      ].map(function (write) {
        try { write(); return false; } catch (e) { return e instanceof TypeError; }
      });
    }
  }; }, function (withdraw) { withdrawHook = withdraw; });

  return {
    onTagged: function (listener: () => void) { return disposed ? function () {} : onTagged(listener); },
    refresh: function (jobs: ReadonlySet<string>) { if (!disposed) runIdleRefresh(jobs); },
    dispose: function () {
      if (disposed) return;
      disposed = true;
      try {
        (cancelRefresh as NonNullable<typeof cancelRefresh>)(["untagged", "production"]);
      } finally {
        iconStyle.remove();
        hideTagGhost();
        dismissedWrap = null;
        hideUntaggedPrompt();
        taggedListeners = [];
        untaggedList = [];
        idleFlushes = 0;
        if (window.CSS && window.CSS.highlights) window.CSS.highlights.delete(UNTAGGED_HL);
        if (withdrawHook) withdrawHook();
        currentDocument = readSession = requestRefresh = runDocumentEdit = sessionStamps = stampDocument = null;
        sharedCommands = null;
        cellOf = inertBody = sanitizeHtml = productionReaders = tagReaders = null;
        productionIndex = cellEditing = focusMemory = breakUndoCoalescing = viewFlags = showToast = randomIds = recordEdits = null;
        tagsInField = TAG_SHORTCUT_CHARS = cancelRefresh = null;
      }
    }
  };
}
