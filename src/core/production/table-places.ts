import { explode, implode, setMark } from "../text/edits.ts";
import { projection, tagNameOf, tagStack, withTagStack } from "../text/runs.ts";
import type { Run } from "../text/runs.ts";
import { mergeDiffOps } from "../text/token-diff.ts";
import { isPlaceCategory } from "./places.ts";
import { foldCaseKeepLength, isTagWordChar } from "./tags.ts";

interface TagSpan {
  readonly id: string;
  readonly from: number;
  to: number;
}

export interface LostPlace {
  readonly id: string;
  readonly words: string;
}

export interface ChangedCell {
  readonly was: readonly Run[];
  readonly now: readonly Run[];
}

const TOKEN_RE = /[\p{L}\p{N}]+|\s+|[^\p{L}\p{N}\s]/gu;

function tokensOf(text: string): string[] {
  return text.match(TOKEN_RE) ?? [];
}

// why: a table cell holds only words, so which words of it are the old ones is read by comparing both texts
function keptPositions(was: string, now: string): number[] {
  const before = tokensOf(was), after = tokensOf(now), most = Math.min(before.length, after.length);
  let head = 0, tail = 0;
  while (head < most && before[head] === after[head]) head++;
  while (tail < most - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
  const middle = { before: before.slice(head, before.length - tail), after: after.slice(head, after.length - tail) };
  const same = (text: string) => ({ op: "same", text });
  const ops = [...before.slice(0, head).map(same),
    ...mergeDiffOps(middle.before, middle.after) ?? [...middle.before.map(text => ({ op: "del", text })), ...middle.after.map(text => ({ op: "add", text }))],
    ...before.slice(before.length - tail).map(same)];
  const out: number[] = [];
  let at = 0;
  for (const { op, text } of ops) {
    if (op !== "add") for (let i = 0; i < text.length; i++) out.push(op === "same" ? at + i : -1);
    if (op !== "del") at += text.length;
  }
  return out;
}

function tagSpans(cell: readonly Run[]): TagSpan[] {
  const out: TagSpan[] = [];
  let open: TagSpan[] = [];
  explode(cell).forEach((char, at) => {
    const ids = char.atom ? [] : tagStack(char.marks);
    let shared = 0;
    while (shared < ids.length && open[shared]?.id === ids[shared]) shared++;
    const fresh = ids.slice(shared).map(id => ({ id, from: at, to: at }));
    out.push(...fresh);
    open = [...open.slice(0, shared), ...fresh];
    for (const span of open) span.to = at + 1;
  });
  return out;
}

export function keepTags({ was, now }: ChangedCell): { readonly cell: readonly Run[]; readonly lost: readonly LostPlace[] } {
  const spans = tagSpans(was), text = projection(was), kept = keptPositions(text, projection(now)), lost: LostPlace[] = [];
  const stacks: string[][] = explode(now).map(() => []);
  for (const { id, from, to } of spans) {
    const held = kept.slice(from, to), first = held[0], last = held.at(-1);
    if (first !== undefined && last !== undefined && !held.includes(-1)) stacks.slice(first, last + 1).forEach(stack => { stack.push(id); });
    else if (isPlaceCategory(tagNameOf(id)?.cat ?? "")) lost.push({ id, words: text.slice(from, to) });
  }
  const chars = explode(now).map((char, at) => {
    const ids = stacks[at] ?? [];
    return char.atom || !ids.length ? char : { ...char, marks: withTagStack(char.marks, ids) };
  });
  return { cell: implode(chars), lost };
}

export function lostPlaces(cell: readonly Run[]): readonly LostPlace[] {
  return keepTags({ was: cell, now: [] }).lost;
}

function addedSpans({ was, now }: ChangedCell, words: string): { readonly from: number; readonly to: number }[] {
  const text = projection(now), kept = new Set(keptPositions(projection(was), text)), out: { from: number; to: number }[] = [];
  const hay = foldCaseKeepLength(text), wanted = foldCaseKeepLength(words.trim());
  for (let from = wanted ? hay.indexOf(wanted) : -1; from >= 0; from = hay.indexOf(wanted, from + 1)) {
    const to = from + wanted.length, inWord = isTagWordChar(hay.charAt(from - 1)) || isTagWordChar(hay.charAt(to));
    if (!inWord && !Array.from({ length: wanted.length }, (_, i) => from + i).some(at => kept.has(at) && hay.charAt(at).trim())) out.push({ from, to });
  }
  return out;
}

// why: an effect whose words left its cell follows them only into the one changed cell that gained those words
export function moveLostPlaces(lost: readonly LostPlace[], changed: readonly ChangedCell[]): readonly (readonly Run[])[] {
  const cells = changed.map(({ now }) => now), taken = new Set<string>();
  for (const { id, words } of lost) {
    const found = changed.flatMap((cell, index) => {
      const span = addedSpans(cell, words).find(({ from }) => !taken.has(JSON.stringify([index, from])));
      return span ? [{ index, span }] : [];
    });
    const [to, other] = found;
    if (!to || other) continue;
    taken.add(JSON.stringify([to.index, to.span.from]));
    cells[to.index] = setMark(cells[to.index] as Run[], to.span.from, to.span.to, "tag", id);
  }
  return cells;
}
