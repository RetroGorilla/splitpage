import { isRuledTagCategory, normalizeTagName } from "../document/tags.ts";
import { foldedName } from "./tags.ts";

export interface TagSuggestionStanding {
  readonly name: string;
  readonly mentions: number;
  readonly recent?: number;
}

export type TagMatchGroup = "same" | "word" | "inside" | "near";

export interface RankedTagSuggestion<T extends TagSuggestionStanding> {
  readonly item: T;
  readonly group: TagMatchGroup;
}

export type TagPickOutcome = "same" | "case-only" | "rewrite" | "free";

export type TypedTagRow<T extends TagSuggestionStanding> =
  | ({ readonly kind: "item" } & RankedTagSuggestion<T>)
  | { readonly kind: "new"; readonly name: string };

export interface TypedTagChoices<T extends TagSuggestionStanding> {
  readonly rows: readonly TypedTagRow<T>[];
  readonly hi: number;
}

const GROUP_ORDER: readonly TagMatchGroup[] = ["same", "word", "inside", "near"];
const WORD_BREAK = /[\s\-']+/;
const NEAR_WORD_MIN = 3;
const INSIDE_MIN = 3;

export function compareTagSuggestions(a: TagSuggestionStanding, b: TagSuggestionStanding): number {
  if ((a.mentions > 0) !== (b.mentions > 0)) return a.mentions > 0 ? -1 : 1;
  const recentA = a.recent ?? 0, recentB = b.recent ?? 0;
  if (recentA !== recentB) return recentB - recentA;
  if (a.mentions !== b.mentions) return b.mentions - a.mentions;
  if (a.name.length !== b.name.length) return a.name.length - b.name.length;
  return a.name.localeCompare(b.name);
}

export function tagMatchGroup(name: string, query: string): TagMatchGroup | null {
  const q = normalizeTagName(query);
  const n = normalizeTagName(name);
  if (!q) return null;
  if (n === q) return "same";
  const words = n.split(WORD_BREAK);
  if (n.startsWith(q) || words.some(word => word.startsWith(q))) return "word";
  if (Array.from(q).length >= INSIDE_MIN && n.includes(q)) return "inside";
  const typedWords = q.split(" ");
  if (words.some(word => word.length >= NEAR_WORD_MIN && typedWords.some(typed => typed.startsWith(word)))) return "near";
  return null;
}

export function rankTagSuggestions<T extends TagSuggestionStanding>(items: readonly T[], query: string, limit: number): RankedTagSuggestion<T>[] {
  const ranked: RankedTagSuggestion<T>[] = [];
  items.forEach(item => {
    const group = tagMatchGroup(item.name, query);
    if (group) ranked.push({ item, group });
  });
  ranked.sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) || compareTagSuggestions(a.item, b.item));
  return ranked.slice(0, limit);
}

export function typedTagList<T extends TagSuggestionStanding>(items: readonly T[], typed: string, limit: number): TypedTagChoices<T> {
  const name = typed.trim();
  if (!name) return { rows: [], hi: -1 };
  const rows: TypedTagRow<T>[] = rankTagSuggestions(items, name, limit).map(ranked => ({ kind: "item" as const, ...ranked }));
  const same = rows.findIndex(row => row.kind === "item" && row.group === "same");
  if (same === -1) {
    const near = rows.findIndex(row => row.kind === "item" && row.group === "near");
    rows.splice(near === -1 ? rows.length : near, 0, { kind: "new", name });
  }
  return { rows, hi: Math.max(same, 0) };
}

export function tagPickOutcome(words: string, cat: string, name: string): TagPickOutcome {
  if (!isRuledTagCategory(cat)) return "free";
  if (foldedName(name) !== foldedName(words)) return "rewrite";
  return name.trim().replace(/\s+/g, " ") === words.trim().replace(/\s+/g, " ") ? "same" : "case-only";
}

export type TagChangeOutcome = "unchanged" | "keep-words" | "rewrite";

export function tagChangeOutcome(words: string, current: { readonly cat: string; readonly name: string }, cat: string, name: string): TagChangeOutcome {
  if (current.cat === cat && normalizeTagName(current.name) === normalizeTagName(name)) return "unchanged";
  return tagPickOutcome(words, cat, name) === "rewrite" ? "rewrite" : "keep-words";
}
