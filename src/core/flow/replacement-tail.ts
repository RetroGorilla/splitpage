import { clampRange, explode, sliceCell } from "../text/edits.ts";
import { cleanText, projection } from "../text/runs.ts";
import type { Run } from "../text/runs.ts";

export function endsInWord(text: string): boolean {
  return /\S$/.test(text);
}

// why: a tag or B-roll key belongs to its beat, so text attached to one stays there too
export function attachedLength(cell: readonly Run[]): number | null {
  const chars = explode(cell);
  const end = chars.findIndex(char => char.atom || char.marks.tag || /\s/.test(char.ch));
  if (end < 0) return chars.length;
  const stop = chars[end];
  return stop?.atom || stop?.marks.tag ? null : end;
}

export function withoutCueMarks(runs: readonly Run[]): Run[] {
  return runs.map(run => {
    const marks = { ...run.marks };
    delete marks.cue;
    return { ...run, marks };
  });
}

// why: beats show a space between touching words, so text left behind would no longer touch the replacement
export function replacementTail(first: readonly Run[], from: number, last: readonly Run[], to: number, text: string): { runs: Run[]; end: number } {
  const start = clampRange(last, 0, to).to;
  const length = endsInWord(cleanText(text) || projection(first).slice(0, from)) ? attachedLength(sliceCell(last, start)) : 0;
  return length ? { runs: withoutCueMarks(sliceCell(last, start, start + length)), end: start + length } : { runs: [], end: to };
}
