import { sliceCell } from "../../core/text/edits.ts";
import { cellLength, projection } from "../../core/text/runs.ts";
import type { Run } from "../../core/text/runs.ts";

export interface PastedParagraph {
  readonly text: string;
  readonly runs: readonly Run[];
}

interface Span { from: number; to: number }

const LIST_MARKER = /^(?:[•‣⁃∙·▪▫■□●○◦*§o]|[-–—]|[0-9A-Za-z]{1,8}[.)])\s+/;
const SPACE = /\s/;

function afterSpace(words: string, at: number): number {
  while (at < words.length && SPACE.test(words.charAt(at))) at++;
  return at;
}

function afterMarker(words: string, at: number): number {
  return at + (LIST_MARKER.exec(words.slice(at, at + 40))?.[0].length ?? 0);
}

function endOfWords(words: string, at: number, wanted: string): number | null {
  for (const char of wanted.replace(/\s+/g, "").split("")) {
    at = afterSpace(words, at);
    if (words.charAt(at) !== char) return null;
    at++;
  }
  return at;
}

function spansOf(words: string, paragraphs: readonly string[]): (Span | null)[] | null {
  const spans: (Span | null)[] = [];
  let at = 0;
  for (const paragraph of paragraphs) {
    if (!paragraph.trim()) { spans.push(null); continue; }
    const from = afterSpace(words, at), startsLine = at === 0 || words.slice(at, from).includes("\n");
    const bare = paragraph.trimStart(), unmarked = bare.slice(afterMarker(bare, 0)), marked = startsLine ? afterMarker(words, from) : from;
    const to = endOfWords(words, from, paragraph) ?? endOfWords(words, marked, paragraph)
      ?? (unmarked ? endOfWords(words, marked, unmarked) ?? endOfWords(words, from, unmarked) : null);
    if (to === null) return null;
    spans.push({ from, to });
    at = to;
  }
  return afterSpace(words, at) === words.length ? spans : null;
}

function keepOuterSpace(words: string, spans: readonly (Span | null)[]): void {
  let previous: Span | null = null;
  spans.forEach((span, index) => {
    if (!span) return;
    const start = previous?.to ?? 0, gap = words.slice(start, span.from);
    const first = gap.indexOf("\n"), last = gap.lastIndexOf("\n");
    if (previous && first !== -1) previous.to = start + first;
    if (index === 0) span.from = 0;
    else if (last !== -1) span.from = start + last + 1;
    previous = span;
  });
  const end = spans.at(-1);
  if (end) end.to = words.length;
}

// why: the plain text decides where beats split, so a formatted paste splits as the same words pasted plain do
export function pastedParagraphs(cell: readonly Run[], plain: readonly string[]): PastedParagraph[] {
  const words = projection(cell), spans = spansOf(words, plain);
  if (spans) {
    keepOuterSpace(words, spans);
    return spans.map((span, index) => {
      const text = plain[index] ?? "";
      return { text, runs: span ? sliceCell(cell, span.from, span.to) : text ? [{ text, marks: {} }] : [] };
    });
  }
  const lines: Span[] = Array.from(words.matchAll(/[^\n]+/g), line => ({ from: line.index, to: line.index + line[0].length }));
  const first = lines[0], last = lines.at(-1);
  if (!first || !last) return [{ text: "", runs: cell }];
  const texts = lines.map(({ from, to }) => words.slice(from, to));
  first.from = 0;
  last.to = cellLength(cell);
  return lines.map(({ from, to }, index) => ({ text: texts[index] ?? "", runs: sliceCell(cell, from, to) }));
}
