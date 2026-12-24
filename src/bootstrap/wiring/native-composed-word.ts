import type { NativeTextRange } from "../../adapters/collab/native/text-commands.ts";
import type { CellRange } from "../../application/editing/cell-editing.ts";
import { cleanText } from "../../core/text/runs.ts";
import { domKeys, domToPos, posToDom } from "../../features/common/cell-dom.ts";
import { readCellSelection } from "./native-input-range.ts";
import { followNativeWords } from "./native-tag-follow.ts";

type WordSession = Parameters<typeof followNativeWords>[0] & { readonly revision: () => number };
type FollowedText = { readonly row: string; readonly field: "audioText" | "visualText" } | { readonly target: NativeTextRange["target"] };

export interface ComposedWord {
  readonly shown: string;
  readonly spans: readonly CellRange[];
  readonly from: number;
  readonly live: (() => CellRange | null) | null;
  readonly overtaken: () => boolean;
}

export interface ComposedChange {
  readonly at: CellRange;
  readonly text: string;
  readonly live: CellRange | null;
  readonly caret: number;
  readonly selection: CellRange | null;
  readonly elsewhere: number | null;
  readonly paste: number;
  readonly lost: boolean;
}

const spaced = (text: string): string => text.replace(/\u200b/g, "").replace(/\u00a0/g, " ");

function shownText(cell: Element): string {
  return spaced(cell instanceof HTMLInputElement ? cell.value : domKeys(cell).map(key => key.length === 1 ? key : "\ufffc").join(""));
}

function followText(native: WordSession, target: NativeTextRange["target"], from: number, to: number): ComposedWord["live"] {
  const anchored = native.commands.anchorText(target, from, to);
  const intact = anchored.kind === "anchored" ? native.captureTextIdentity(anchored.range) : null;
  return anchored.kind === "anchored" && intact ? () => {
    const live = intact() ? native.resolveTextSelection(anchored.range) : null;
    return live && { from: live.anchor.offset, to: live.head.offset };
  } : null;
}

// why: a phone keyboard takes the word at the caret back into a composition, and only its first update names that word
export function composedWord(native: WordSession, cell: Element, caret: number, data: string, followed: FollowedText | null): ComposedWord | null {
  const word = spaced(data), shown = shownText(cell), spans: CellRange[] = [];
  if (!word) return null;
  for (let from = Math.max(0, caret - word.length); from <= caret; from++) {
    if (shown.startsWith(word, from)) spans.push({ from, to: from + word.length });
  }
  const first = spans[0], last = spans.at(-1);
  if (!first || !last) return null;
  const live = !followed ? null : "target" in followed ? followText(native, followed.target, first.from, last.to)
    : followNativeWords(native, followed.row, followed.field, first.from, last.to);
  const revision = native.revision();
  return { shown, spans, from: first.from, live, overtaken: () => native.revision() !== revision };
}

function changedPart(before: string, after: string): { readonly from: number; readonly to: number; readonly text: string } {
  const most = Math.min(before.length, after.length);
  let start = 0, end = 0;
  while (start < most && before[start] === after[start]) start++;
  if (/[\ud800-\udbff]/.test(before.charAt(start - 1))) start--;
  while (end < most - start && before.at(-1 - end) === after.at(-1 - end)) end++;
  if (/[\udc00-\udfff]/.test(before.charAt(before.length - end))) end--;
  return { from: start, to: before.length - end, text: after.slice(start, after.length - end) };
}

export function composedChange(word: ComposedWord | null | undefined, cell: Element, committed: string): ComposedChange | null {
  if (!word) return null;
  const now = shownText(cell), text = spaced(committed);
  const span = word.spans.find(({ from, to }) => {
    const expected = word.shown.slice(0, from) + text + word.shown.slice(to);
    // why: the browser leaves a break in a cell whose last word was deleted
    return now === expected || !text && now === expected + "\n";
  });
  if (!span) return null;
  const change = changedPart(word.shown.slice(span.from, span.to), text);
  const at = { from: span.from + change.from, to: span.from + change.to }, start = word.live?.()?.from;
  const end = span.from + text.length, selection = readCellSelection(cell);
  const shownAt = (offset: number) => cell instanceof HTMLInputElement ? spaced(cell.value.slice(0, offset)).length : offset;
  const caret = selection ? shownAt(selection.to) : end;
  const elsewhere = caret < span.from ? caret : caret > end ? caret - text.length + span.to - span.from : null;
  const paste = elsewhere === null && selection?.from === selection?.to ? caret : end;
  // why: the page still shows the characters a script does not store, so places after them move back
  const stored = (offset: number) => {
    const typed = change.text.slice(0, Math.max(0, offset - at.from));
    return offset - typed.length + cleanText(typed).length;
  };
  return { at, text: cleanText(change.text), caret: stored(caret), selection: selection && { from: stored(shownAt(selection.from)), to: stored(caret) }, elsewhere, paste: stored(paste), lost: start === undefined && word.overtaken(), live: start === undefined ? null : { from: start + at.from - word.from, to: start + at.to - word.from } };
}

export function isUnchanged({ at, text }: ComposedChange): boolean {
  return !text && at.from === at.to;
}

function caretBeyond(cell: Element): Selection | null {
  const selection = document.getSelection(), writer = cell.closest("#writer-doc");
  if (!selection?.anchorNode || !selection.focusNode || !writer || document.activeElement !== writer) return null;
  const { anchorNode, focusNode } = selection;
  if (!writer.contains(anchorNode) || !writer.contains(focusNode)) return null;
  return cell.contains(anchorNode) && cell.contains(focusNode) ? null : selection;
}

export function caretHasLeft(cell: Element): boolean {
  return !!caretBeyond(cell);
}

function keepPoint(cell: Element, node: Node | null, offset: number): () => { readonly node: Node; readonly offset: number } | null {
  const at = node && cell.contains(node) ? domToPos(cell, node, offset) : null;
  return () => at !== null ? posToDom(cell, at) : node && { node, offset };
}

// why: a tap can move the caret to another beat first, and finishing the word must not pull it back
export function besideCaret(cell: Element, write: (inside: boolean) => void): boolean {
  const selection = caretBeyond(cell);
  const anchor = selection && keepPoint(cell, selection.anchorNode, selection.anchorOffset);
  const focus = selection && keepPoint(cell, selection.focusNode, selection.focusOffset);
  write(!selection);
  const start = anchor?.(), end = focus?.();
  if (!selection || !start || !end) return true;
  selection.setBaseAndExtent(start.node, start.offset, end.node, end.offset);
  return false;
}
