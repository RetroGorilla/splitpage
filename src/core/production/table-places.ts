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
  readonly lead: string;
  readonly trail: string;
  readonly at: number;
  readonly inner: LostPlace[];
}

export interface ChangedCell {
  readonly was: readonly Run[];
  readonly now: readonly Run[];
}

const TOKEN_CAP = 3000;
const TOKEN_RE = /[\p{L}\p{N}]+|\s+|[^\p{L}\p{N}\s]/gu;

function tokensOf(text: string): string[] {
  return text.match(TOKEN_RE) ?? [];
}

interface ComparedText {
  readonly kept: readonly number[];
  readonly added: readonly boolean[];
}

// why: a table cell holds only words, so which words of it are the old ones is read by comparing both texts
function compareTexts(was: string, now: string): ComparedText {
  const before = tokensOf(was), after = tokensOf(now), most = Math.min(before.length, after.length);
  let head = 0, tail = 0;
  while (head < most && before[head] === after[head]) head++;
  while (tail < most - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
  const middle = { before: before.slice(head, before.length - tail), after: after.slice(head, after.length - tail) };
  const same = (text: string) => ({ op: "same", text });
  // why: text too long to compare is neither kept nor added, so no label lands on words that were there before
  const compared = mergeDiffOps(middle.before, middle.after, TOKEN_CAP) ??
    [...middle.before.map(text => ({ op: "del", text })), ...middle.after.map(text => ({ op: "unknown", text }))];
  const kept: number[] = [], added: boolean[] = [];
  for (const { op, text } of [...before.slice(0, head).map(same), ...compared, ...before.slice(before.length - tail).map(same)]) {
    for (let i = 0; i < text.length; i++) {
      if (op === "same" || op === "del") kept.push(op === "same" ? added.length : -1);
      if (op !== "del") added.push(op === "add");
    }
  }
  return { kept, added };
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

function wordCharsAt(text: string, at: number, step: 1 | -1): string {
  let to = at;
  while (isTagWordChar(text.charAt(step > 0 ? to : to - 1))) to += step;
  return step > 0 ? text.slice(at, to) : text.slice(to, at);
}

// why: labels inside a lost one belong to its words, so they move with it instead of being looked for alone
function addLost(lost: LostPlace[], place: LostPlace): void {
  const outer = lost.find(({ at, words }) => place.at >= at && place.at + place.words.length <= at + words.length);
  if (outer) addLost(outer.inner, { ...place, at: place.at - outer.at });
  else lost.push(place);
}

export function keepTags({ was, now }: ChangedCell): { readonly cell: readonly Run[]; readonly lost: readonly LostPlace[] } {
  const spans = tagSpans(was), text = projection(was), { kept } = compareTexts(text, projection(now)), lost: LostPlace[] = [];
  const stacks: string[][] = explode(now).map(() => []);
  for (const { id, from, to } of spans) {
    const held = kept.slice(from, to), first = held[0], last = held.at(-1);
    if (first !== undefined && last !== undefined && !held.includes(-1)) stacks.slice(first, last + 1).forEach(stack => { stack.push(id); });
    else if (isPlaceCategory(tagNameOf(id)?.cat ?? "")) {
      addLost(lost, { id, words: text.slice(from, to), lead: wordCharsAt(text, from, -1), trail: wordCharsAt(text, to, 1), at: from, inner: [] });
    }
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

function addedSpans({ was, now }: ChangedCell, { words, lead, trail }: LostPlace): { readonly from: number; readonly to: number }[] {
  const text = projection(now), { added } = compareTexts(projection(was), text), out: { from: number; to: number }[] = [];
  const hay = foldCaseKeepLength(text), wanted = foldCaseKeepLength(words.trim());
  for (let from = wanted ? hay.indexOf(wanted) : -1; from >= 0; from = hay.indexOf(wanted, from + 1)) {
    const to = from + wanted.length;
    const around = wordCharsAt(hay, from, -1) === foldCaseKeepLength(/^\s/.test(words) ? "" : lead) && wordCharsAt(hay, to, 1) === foldCaseKeepLength(/\s$/.test(words) ? "" : trail);
    if (around && added.slice(from, to).every((fresh, i) => fresh || !wanted.charAt(i).trim())) out.push({ from, to });
  }
  return out;
}

// why: an effect whose words left its cell follows them only into the one changed cell that gained those words
export function moveLostPlaces(lost: readonly LostPlace[], changed: readonly ChangedCell[]): readonly (readonly Run[])[] {
  const cells = changed.map(({ now }) => now), taken = changed.map(() => new Set<number>());
  const label = (index: number, { id, words, inner }: LostPlace, from: number, to: number) => {
    if (from >= to) return;
    cells[index] = setMark(cells[index] as Run[], from, to, "tag", id);
    const start = from - (words.length - words.trimStart().length);
    for (const place of inner) label(index, place, Math.max(from, start + place.at), Math.min(to, start + place.at + place.words.length));
  };
  const follow = (place: LostPlace) => {
    const found = changed.flatMap((cell, index) => {
      const span = addedSpans(cell, place).find(({ from, to }) => ![...taken[index] ?? []].some(at => at >= from && at < to));
      return span ? [{ index, span }] : [];
    });
    const [to, other] = found;
    if (!to || other) { place.inner.forEach(follow); return; }
    for (let at = to.span.from; at < to.span.to; at++) taken[to.index]?.add(at);
    label(to.index, place, to.span.from, to.span.to);
  };
  [...lost].sort((a, b) => b.words.length - a.words.length).forEach(follow);
  return cells;
}
