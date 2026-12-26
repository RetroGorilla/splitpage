import { explode, implode } from "../../core/text/edits.ts";
import { projection } from "../../core/text/runs.ts";
import type { Run } from "../../core/text/runs.ts";

export interface PastedParagraph {
  readonly text: string;
  readonly runs: readonly Run[];
}

interface Span { from: number; to: number }

const LIST_MARKER = /^(?:[•‣⁃∙·▪▫■□●○◦*§o]|[-–—]|[0-9A-Za-z]{1,8}[.)])[^\S\n]+(?!\s)/;
const BLANK_ITEM = /^\s*(?:•|(?:-?[0-9]+|[a-z]|[ivxlcdm]{1,8})\.)\s*$/i;
const SPACE = /\s/;

function afterSpace(words: string, at: number): number {
  while (at < words.length && SPACE.test(words.charAt(at))) at++;
  return at;
}

function afterMarker(words: string, at: number): number {
  return at + (LIST_MARKER.exec(words.slice(at, at + 40))?.[0].length ?? 0);
}

function blankItem(words: string, at: number): Span | null {
  const from = afterSpace(words, at), end = words.indexOf("\n", from), to = end === -1 ? words.length : end;
  const startsLine = at === 0 || words.slice(at, from).includes("\n");
  return startsLine && BLANK_ITEM.test(words.slice(from, Math.min(to, from + 40))) ? { from, to } : null;
}

function endOfWords(words: string, at: number, wanted: string): number | null {
  for (const char of wanted.replace(/\s+/g, "").split("")) {
    at = afterSpace(words, at);
    if (words.charAt(at) !== char) return null;
    at++;
  }
  return at;
}

function spanOf(words: string, at: number, paragraph: string): Span | null {
  const from = afterSpace(words, at), startsLine = at === 0 || words.slice(at, from).includes("\n");
  const bare = paragraph.trimStart(), unmarked = bare.slice(afterMarker(bare, 0)), marked = startsLine ? afterMarker(words, from) : from;
  const to = endOfWords(words, from, paragraph) ?? endOfWords(words, marked, paragraph)
    ?? (unmarked ? endOfWords(words, marked, unmarked) ?? endOfWords(words, from, unmarked) : null);
  return to === null ? null : { from, to };
}

function spansOf(words: string, paragraphs: readonly string[]): (Span | null)[] | null {
  const spans: (Span | null)[] = [];
  let at = 0;
  for (const paragraph of paragraphs) {
    let blank = blankItem(words, at), span = paragraph.trim() ? spanOf(words, at, paragraph) : blank;
    while (!span && blank && paragraph.trim()) {
      at = blank.to;
      span = spanOf(words, at, paragraph);
      blank = blankItem(words, at);
    }
    if (!span && paragraph.trim()) return null;
    spans.push(span);
    if (span) at = span.to;
  }
  for (let blank = blankItem(words, at); blank; blank = blankItem(words, at)) at = blank.to;
  return afterSpace(words, at) === words.length ? spans : null;
}

function keepOuterSpace(words: string, spans: readonly (Span | null)[]): void {
  let previous: Span | null = null;
  spans.forEach((span, index) => {
    if (!span) return;
    const start = previous?.to ?? 0, gap = words.slice(start, span.from);
    const first = gap.indexOf("\n"), last = gap.lastIndexOf("\n");
    if (previous && first !== -1) previous.to = start + first;
    if (index === 0 && !gap.trim()) span.from = 0;
    else if (last !== -1) span.from = start + last + 1;
    previous = span;
  });
  const end = spans.at(-1);
  if (!end) return;
  const rest = words.slice(end.to), line = rest.indexOf("\n");
  end.to = rest.trim() && line !== -1 ? end.to + line : words.length;
}

function comparable(text: string): string {
  return text.normalize("NFKC").replace(/[\p{P}\p{Cf}\uFE0E\uFE0F]/gu, "").toUpperCase();
}

export function lacksWords(pasted: string, plain: string): boolean {
  const lines = plain.replace(/<(?:https?|mailto):[^>\s]*>/gi, " ").split("\n").map(line => line.trimStart().replace(LIST_MARKER, ""));
  const words = comparable(pasted).match(/\S+/g) ?? [];
  const wanted = comparable(lines.join("\n")).match(/\S+/g) ?? [];
  let at = 0;
  for (const word of words) {
    if (word === wanted[at]) at++;
  }
  // why: adjacent table cells can lose their separator, so compare the complete text before dropping formatting
  return at < wanted.length && words.join("") !== wanted.join("");
}

// why: the plain text decides where beats split, so a formatted paste splits as the same words pasted plain do
export function pastedParagraphs(cell: readonly Run[], plain: readonly string[]): PastedParagraph[] {
  const words = projection(cell), spans = spansOf(words, plain), chars = explode(cell);
  if (spans) {
    keepOuterSpace(words, spans);
    return spans.map((span, index) => {
      const text = plain[index] ?? "";
      return { text, runs: span ? implode(chars.slice(span.from, span.to)) : text ? [{ text, marks: {} }] : [] };
    });
  }
  const lines: Span[] = Array.from(words.matchAll(/[^\n]+/g), line => ({ from: line.index, to: line.index + line[0].length }));
  const first = lines[0], last = lines.at(-1);
  if (!first || !last) return [{ text: "", runs: cell }];
  const texts = lines.map(({ from, to }) => words.slice(from, to));
  first.from = 0;
  last.to = chars.length;
  return lines.map(({ from, to }, index) => ({ text: texts[index] ?? "", runs: implode(chars.slice(from, to)) }));
}
