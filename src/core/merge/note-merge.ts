import { mergeCells } from "./cells.ts";
import { mergeDiffOps } from "../text/token-diff.ts";

export interface MergedNote {
  readonly text: string;
  readonly theirsKept: string | null;
  readonly place: (at: number) => number;
}

const unix = (text: string): string => text.replace(/\r\n?/g, "\n");
const run = (text: string) => [{ text, marks: {} }];

function bothVersions(mine: string, theirs: string): { text: string; theirsKept: string | null } {
  const a = mine.split("\n"), b = theirs.split("\n"), most = Math.min(a.length, b.length);
  let head = 0, tail = 0;
  while (head < most && a[head] === b[head]) head++;
  while (tail < most - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const my = a.slice(head, a.length - tail).join("\n"), their = b.slice(head, b.length - tail).join("\n");
  const middle = [my, their].filter(part => part.trim()).join("\n\n");
  return {
    text: [...a.slice(0, head), ...middle ? [middle] : [], ...a.slice(a.length - tail)].join("\n"),
    theirsKept: their.trim() ? their.trimEnd() : null
  };
}

// why: stays right after the last of the writer's own characters, so a co-writer's words never come between
function caret(mine: string, merged: string): (at: number) => number {
  const words = (text: string): string[] => text.split(/(\s)/).filter(Boolean);
  const from = words(mine), to = words(merged), ops = mergeDiffOps(from, to, from.length + to.length) ?? [];
  return at => {
    let read = 0, written = 0;
    for (const { op, text } of ops) {
      if (read >= at) break;
      if (op !== "del") written += text.length;
      if (op === "add") continue;
      if (op === "same" && read + text.length >= at) return written - (read + text.length - at);
      read += text.length;
    }
    return written;
  };
}

// why: lines only added around the base mean the other writer's version of it can go where it stood
function around(longer: string, base: string, other: string): string | null {
  for (let at = longer.indexOf(base); base && at !== -1; at = longer.indexOf(base, at + 1)) {
    const end = at + base.length;
    if ((!at || longer[at - 1] === "\n") && (end === longer.length || longer[end] === "\n")) {
      const text = longer.slice(0, at) + other + longer.slice(end);
      return other.trim() ? text : text.replace(/^\n+|\n+$/g, "");
    }
  }
  return null;
}

export function mergeNote(base: string, mine: string, theirs: string): MergedNote {
  const [from, own, other] = [unix(base), unix(mine), unix(theirs)];
  const done = (text: string, theirsKept: string | null = null): MergedNote => ({ text, theirsKept, place: caret(own, text) });
  if (own.trim() === other.trim() || other.trim() === from.trim()) return done(own);
  if (own.trim() === from.trim()) return done(other);
  const theirsAround = around(other, from, own), mineAround = around(own, from, other);
  // why: where both only added around it, one side's lines would come in twice
  if (theirsAround === null && mineAround !== null) return done(mineAround);
  if (mineAround === null && theirsAround !== null) return done(theirsAround);
  const merged = mergeCells(run(from), run(own), run(other));
  if (!merged.conflict) return done(merged.cell.map(part => "text" in part ? part.text : "").join(""));
  const both = bothVersions(own, other);
  return done(both.text, both.theirsKept);
}
