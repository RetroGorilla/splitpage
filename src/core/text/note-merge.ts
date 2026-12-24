import { mergeDiffOps } from "./token-diff.ts";

interface Line {
  readonly text: string;
  readonly gap: string;
  readonly at: number;
}

interface Side {
  readonly kept: readonly (Line | null)[];
  readonly added: readonly (readonly Line[])[];
}

export interface MergedNote {
  readonly text: string;
  readonly theirsKept: readonly string[];
  readonly place: (at: number) => number;
}

const unix = (text: string): string => text.replace(/\r\n?/g, "\n");

function lines(text: string): Line[] {
  return [...text.matchAll(/[^\n]*\S[^\n]*/g)].map((match, i, all) => {
    const before = i ? (all[i - 1] as RegExpExecArray) : null;
    return { text: match[0].trimEnd(), gap: text.slice(before ? before.index + before[0].trimEnd().length : 0, match.index), at: match.index };
  });
}

const compare = (a: readonly Line[], b: readonly Line[]) =>
  mergeDiffOps(a.map(line => line.text), b.map(line => line.text), a.length + b.length) ?? [];

function side(base: readonly Line[], next: readonly Line[]): Side {
  const kept: (Line | null)[] = [], added: Line[][] = [[]];
  let at = 0;
  for (const { op } of compare(base, next)) {
    if (op === "add") (added[kept.length] as Line[]).push(next[at++] as Line);
    else { kept.push(op === "same" ? next[at++] as Line : null); added.push([]); }
  }
  return { kept, added };
}

// why: each writer's changes since the text they both started from are applied, so neither is appended whole again.
// A rewritten line is one taken out and one put in, so a line both rewrote comes out twice, mine first
export function mergeNote(base: string, mine: string, theirs: string): MergedNote {
  const [from, own, other] = [unix(base), unix(mine), unix(theirs)];
  const whole = (text: string): MergedNote => ({ text, theirsKept: [], place: at => Math.min(at, text.length) });
  if (own.trim() === other.trim() || other.trim() === from.trim()) return whole(own);
  if (own.trim() === from.trim()) return whole(other);
  const start = lines(from), a = side(start, lines(own)), b = side(start, lines(other));
  const theirsKept: string[] = [], spots: { at: number; end: number; to: number }[] = [];
  const last = lines(own).at(-1), tail = own.slice(last ? last.at + last.text.length : 0);
  let text = "";
  function put(line: Line, gap: string, ownLine: Line | null): void {
    if (text) text += gap || "\n\n";
    if (ownLine) spots.push({ at: ownLine.at, end: ownLine.at + ownLine.text.length, to: text.length });
    text += line.text;
    if (ownLine && ownLine.at === last?.at) text += tail;
  }
  for (let i = 0; i <= start.length; i++) {
    const before = i ? start[i - 1] as Line : null;
    if (before) {
      const my = a.kept[i - 1], their = b.kept[i - 1];
      if (my && their) put(my, my.gap !== before.gap ? my.gap : their.gap, my);
    }
    const my = a.added[i] as readonly Line[], their = b.added[i] as readonly Line[];
    const both = my.length > 0 && their.length > 0 && (!start.length || !!before && !a.kept[i - 1] && !b.kept[i - 1]);
    let m = 0, t = 0, mineLast = false;
    for (const { op } of compare(my, their)) {
      const line = op === "add" ? their[t++] as Line : my[m++] as Line;
      if (op === "same") t++;
      if (op === "add" && both) theirsKept.push(line.text);
      put(line, op === "add" && mineLast ? "\n\n" : line.gap, op === "add" ? null : line);
      mineLast = op === "del";
    }
  }
  function place(at: number): number {
    const spot = spots.find(found => at <= found.end) ?? spots.at(-1);
    if (!spot) return Math.min(at, text.length);
    return Math.max(0, Math.min(text.length, spot.to + at - spot.at));
  }
  return { text, theirsKept, place };
}
