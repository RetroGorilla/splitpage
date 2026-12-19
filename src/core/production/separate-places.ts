import { mintTagId, registryKey, tagCategoryId, tagPlaceName } from "../document/tags.ts";
import type { DocumentTag } from "../document/validated.ts";
import { explode, implode } from "../text/edits.ts";
import type { Char } from "../text/edits.ts";
import { namedTagId, tagIds, tagNameOf, tagStack, withTagStack } from "../text/runs.ts";
import type { Run } from "../text/runs.ts";
import { isPlaceCategory } from "./places.ts";
import { registryEntry } from "./tags.ts";
import type { RegistryList } from "./tags.ts";

export interface SeparatePlaces {
  readonly separate: (before: readonly Run[], after: readonly Run[]) => readonly Run[];
  readonly tags: () => readonly DocumentTag[];
}

type PlaceSpan = { readonly from: number; readonly to: number };

function keyOf(id: string): string | null {
  const tag = tagNameOf(id);
  return tag && registryKey(tag.cat, tag.name);
}

export function mentionedTagKeys(cells: readonly (readonly Run[])[]): Set<string> {
  return new Set(cells.flatMap(cell => tagIds(cell).flatMap(id => keyOf(id) ?? [])));
}

function keysOf(char: Char): (string | null)[] {
  return char.atom ? [] : tagStack(char.marks).map(keyOf);
}

function spansOf(chars: readonly Char[], key: string): PlaceSpan[] {
  const out: PlaceSpan[] = [];
  chars.forEach((char, at) => {
    if (!keysOf(char).includes(key)) return;
    const last = out.at(-1);
    if (last?.to === at) out[out.length - 1] = { from: last.from, to: at + 1 };
    else out.push({ from: at, to: at + 1 });
  });
  return out;
}

function changedSpan(before: readonly Char[], after: readonly Char[]): PlaceSpan {
  const same = (a: Char | undefined, b: Char | undefined) => JSON.stringify(a) === JSON.stringify(b);
  const most = Math.min(before.length, after.length);
  let from = 0, kept = 0;
  while (from < most && same(before[from], after[from])) from++;
  while (kept < most - from && same(before[before.length - 1 - kept], after[after.length - 1 - kept])) kept++;
  return { from, to: after.length - kept };
}

// why: an effect is done once per beat, so a new mention of one already under way starts as its own, still needed
export function separatePlaces(registry: RegistryList, mentioned: () => ReadonlySet<string>, seed: () => string): SeparatePlaces {
  const made: DocumentTag[] = [], names = new Map<string, string | null>();
  let used: ReadonlySet<string> | null = null;
  function nameFor(cat: string, key: string, name: string): string | null {
    const known = names.get(key);
    if (known !== undefined) return known;
    const source = registryEntry(registry, cat, name), kind = tagCategoryId(cat);
    used ??= mentioned();
    if (!source || !kind || (source.status ?? "needed") === "needed" || !used.has(key)) { names.set(key, null); return null; }
    const next = tagPlaceName(cat, source.name, seed());
    made.push({ id: mintTagId(cat, next, [...registry, ...made]), cat: kind, name: next, owner: source.owner ?? "", notes: source.notes ?? "",
      status: "needed", ...(source.path ? { path: source.path } : {}) });
    names.set(key, next);
    return next;
  }
  return {
    separate(before, after) {
      const wanted = new Map(after.flatMap(run => tagStack(run.marks)).flatMap(id => {
        const tag = tagNameOf(id);
        return tag && isPlaceCategory(tag.cat) ? [[registryKey(tag.cat, tag.name), tag] as const] : [];
      }));
      if (!wanted.size) return after;
      const was = explode(before), changed = changedSpan(was, explode(after));
      let chars: Char[] = explode(after), moved = false;
      for (const [key, tag] of wanted) {
        const spans = spansOf(chars, key);
        const fresh = spans.length > spansOf(was, key).length ? spans.filter(span => span.from >= changed.from && span.to <= changed.to) : [];
        const name = fresh.length ? nameFor(tag.cat, key, tag.name) : null;
        if (name === null) continue;
        moved = true;
        chars = chars.map((char, at) => char.atom || !fresh.some(span => at >= span.from && at < span.to) ? char
          : { ...char, marks: withTagStack(char.marks, tagStack(char.marks).map(id => keyOf(id) === key ? namedTagId(tag.cat, name) : id)) });
      }
      return moved ? implode(chars) : after;
    },
    tags: () => made
  };
}
