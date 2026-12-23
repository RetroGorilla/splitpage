import type { CellRange } from "../../application/editing/cell-editing.ts";
import { domKeys, domToPos } from "../../features/common/cell-dom.ts";
import { cellSelection } from "../../features/common/cell-selection.ts";

export function titleSelection(input: HTMLInputElement): CellRange | null {
  return input.selectionStart !== null && input.selectionEnd !== null
    ? { from: input.selectionStart, to: input.selectionEnd } : null;
}

export function titleLine(text: string): string {
  return text.replace(/^[\r\n]+|[\r\n]+$/g, "").replace(/[\r\n]+/g, " ");
}

export function readCellContent(cell: Element): string {
  return cell instanceof HTMLInputElement ? cell.value : cell.innerHTML;
}

export function readCellSelection(cell: Element): CellRange | null {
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

export function graphemeRange(value: string, at: number, dir: -1 | 1): CellRange {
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

export function stepWord(value: string, at: number, dir: -1 | 1): number {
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

export function titleInputRange(input: InputEvent, el: HTMLInputElement): CellRange | "boundary" | null {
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

export function inputRange(input: InputEvent, cell: Element): CellRange | null {
  const selection = cellSelection(cell);
  if (!selection) return null;
  const range = input.getTargetRanges?.()[0];
  if (!range) return input.inputType.startsWith("delete") && selection.from === selection.to ? null : selection;
  const from = domToPos(cell, range.startContainer, range.startOffset), to = domToPos(cell, range.endContainer, range.endOffset);
  const last = cell.lastChild?.textContent === "\u200b" ? cell.lastChild.previousSibling : cell.lastChild;
  const closing = last?.nodeName === "BR" ? domToPos(cell, cell, Array.prototype.indexOf.call(cell.childNodes, last)) : null;
  // why: a caret left past a closing break shows before it, where the browser's own range says the key lands
  if (closing !== null && selection.from === closing + 1 && selection.to === selection.from && from !== null && to === closing) return { from, to };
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

export function touchesProtectedText(cell: Element, { from, to }: CellRange, replacing = false): boolean {
  return protectedRanges(cell).some(({ from: start, to: end }) => from < end && to > start && !(replacing && from <= start && to >= end));
}
