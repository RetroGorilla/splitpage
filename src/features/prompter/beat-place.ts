import { flowOf } from "../../core/flow/flow.ts";
import type { FlowDoc } from "../../core/flow/flow.ts";

export interface PrompterWordPlace {
  readonly rowIds: readonly string[];
  readonly from: number;
  readonly offset: number;
  readonly words: readonly string[];
  readonly word: number;
}

export interface PrompterLineBreaks {
  readonly ids: readonly string[];
  readonly sentenceBreakAt: readonly boolean[];
  readonly lineBreakAt: readonly boolean[];
}

export function paragraphMembership(doc: Pick<FlowDoc, "rows" | "sections">): Map<string, number> {
  const membership = new Map<string, number>();
  flowOf({ ...doc, comments: [] }).forEach((block, index) => {
    if (block.kind === "paragraph") for (const beat of block.beats) membership.set(beat.id, index);
  });
  return membership;
}

export function lineBreaksChanged(doc: Pick<FlowDoc, "rows" | "sections">, breaks: PrompterLineBreaks): boolean {
  if (breaks.ids.length < 2) return false;
  const membership = paragraphMembership(doc);
  for (let i = 1; i < breaks.ids.length; i++) {
    const startsParagraph = membership.get(breaks.ids[i] as string) !== membership.get(breaks.ids[i - 1] as string);
    if ((breaks.sentenceBreakAt[i] || startsParagraph) !== breaks.lineBreakAt[i]) return true;
  }
  return false;
}

export function indexBeatRows(rowIds: readonly string[]): Map<string, number> {
  const index = new Map<string, number>();
  for (let i = 0; i < rowIds.length; i++) {
    const id = rowIds[i] as string;
    if (!index.has(id)) index.set(id, i);
  }
  return index;
}

export function firstSurvivingBeat(
  rowIds: readonly string[],
  index: ReadonlyMap<string, number>,
  from = 0
): number {
  for (let i = from; i < rowIds.length; i++) {
    const beat = index.get(rowIds[i] as string);
    if (beat !== undefined) return beat;
  }
  return -1;
}

export function keptBeat(
  rowIds: readonly string[],
  from: number,
  index: ReadonlyMap<string, number>,
  nonEmptyBeat: (from: number, dir: number) => number,
  last: number
): number {
  const kept = firstSurvivingBeat(rowIds, index, from);
  const beat = kept === -1 ? -1 : nonEmptyBeat(kept, 1);
  return beat !== -1 ? beat : nonEmptyBeat(kept === -1 ? last : kept, -1);
}

// why: a co-writer's split or join changes no word and reorders no surviving beat, so each word keeps its index
export function onlyRegrouped(
  rowIds: readonly string[],
  rowIdsNow: readonly string[],
  words: readonly { readonly el: Node }[],
  wordsNow: readonly { readonly el: Node }[]
): boolean {
  const ids = new Set(rowIds), idsNow = new Set(rowIdsNow);
  if (rowIds.length === rowIdsNow.length && rowIdsNow.every((id) => ids.has(id))) return false;
  const stayed = rowIds.filter((id) => idsNow.has(id)), stayedNow = rowIdsNow.filter((id) => ids.has(id));
  if (stayed.some((id, i) => id !== stayedNow[i])) return false;
  return words.length === wordsNow.length && words.every((word, i) => word.el.textContent === wordsNow[i]?.el.textContent);
}

export function offsetAfterEdit(
  place: Pick<PrompterWordPlace, "offset" | "words">,
  words: readonly string[]
): number {
  const { offset, words: before } = place;
  const shared = Math.min(before.length, words.length);
  let suffix = 0;
  while (suffix < shared && before[before.length - 1 - suffix] === words[words.length - 1 - suffix]) suffix++;
  if (offset >= before.length - suffix) return offset + words.length - before.length;
  let prefix = 0;
  while (prefix < shared - suffix && before[prefix] === words[prefix]) prefix++;
  if (offset < prefix) return offset;

  let best = Math.min(offset, words.length - 1);
  let bestScore = -1;
  for (let i = prefix; i < words.length - suffix; i++) {
    if (words[i] !== before[offset]) continue;
    let score = 0;
    if (offset > 0 && words[i - 1] === before[offset - 1]) score++;
    if (offset + 1 < before.length && words[i + 1] === before[offset + 1]) score++;
    if (score > bestScore || (score === bestScore && Math.abs(i - offset) < Math.abs(best - offset))) {
      best = i;
      bestScore = score;
    }
  }
  return best;
}

export function resolveWordAtPlace(
  place: PrompterWordPlace,
  index: ReadonlyMap<string, number>,
  beatWordStart: readonly number[],
  beatWordEnd: readonly number[],
  wordCount: number,
  wordsInBeat: (start: number, end: number) => readonly string[],
  regrouped = false
): number {
  if (!wordCount) return -1;
  if (regrouped) {
    const beat = index.get(place.rowIds[place.from] as string);
    const now = beat === undefined ? [] : wordsInBeat(beatWordStart[beat] as number, beatWordEnd[beat] as number);
    if (now.length !== place.words.length || now.some((word, i) => word !== place.words[i])) return place.word;
  }
  for (let i = place.from; i < place.rowIds.length; i++) {
    const beat = index.get(place.rowIds[i] as string);
    if (beat === undefined) continue;
    const start = beatWordStart[beat] as number, end = beatWordEnd[beat] as number;
    const word = i === place.from && end > start ? start + offsetAfterEdit(place, wordsInBeat(start, end)) : start;
    return Math.min(word, wordCount - 1);
  }
  return wordCount - 1;
}
