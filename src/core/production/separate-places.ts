import { archivedBeats } from "../document/archive.ts";
import { cappedName } from "../document/text-policy.ts";
import { mintTagId, registryKey, tagCategoryId, tagRepeatName } from "../document/tags.ts";
import type { DocumentTag } from "../document/validated.ts";
import { cuesInCell } from "../text/cues.ts";
import { explode, implode } from "../text/edits.ts";
import type { Char } from "../text/edits.ts";
import { replaceTagAnchorLabels } from "../text/html.ts";
import { namedTagId, tagIds, tagNameOf, tagStack, withTagStack } from "../text/runs.ts";
import type { Run } from "../text/runs.ts";
import { isPlaceCategory } from "./places.ts";
import { registryEntry } from "./tags.ts";
import type { RegistryList } from "./tags.ts";

type PlaceSpan = { readonly from: number; readonly to: number };
type CarriedDetails = Pick<DocumentTag, "owner" | "notes" | "path">;

export interface PastedPiece extends PlaceSpan {
  readonly keys: ReadonlySet<string>;
}

export interface SeparatePlaces {
  readonly separate: (before: readonly Run[], after: readonly Run[], pasted?: PastedPiece) => readonly Run[];
  readonly tags: () => readonly DocumentTag[];
}

function keyOf(id: string): string | null {
  const tag = tagNameOf(id);
  return tag && registryKey(tag.cat, tag.name);
}

export function mentionedTagKeys(cells: readonly (readonly Run[])[]): Set<string> {
  return new Set(cells.flatMap(cell => [...tagIds(cell).flatMap(id => keyOf(id) ?? []),
    ...cuesInCell(cell).map(cue => registryKey("sound", cappedName(cue.name, 80)))]));
}

// why: an archived beat can come back, so its effects still use their items
export function archivedTagKeys(document: Parameters<typeof archivedBeats>[0]): string[] {
  const keys: string[] = [];
  for (const { visualText, audioText } of archivedBeats(document)) for (const html of [visualText, audioText]) {
    replaceTagAnchorLabels(html ?? "", (cat, name) => { keys.push(registryKey(cat, name)); return null; });
  }
  return keys;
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

// why: a copy pasted against the words it came from joins them into one span, though it is a place of its own
function pastedBeside(spans: readonly PlaceSpan[], pasted: PlaceSpan): PlaceSpan[] {
  return spans.flatMap(span => {
    const from = Math.max(span.from, pasted.from), to = Math.min(span.to, pasted.to);
    return from < to && (span.from < from) !== (to < span.to) ? [{ from, to }] : [];
  });
}

// why: words that keep their length were labelled where they stand, so a repeat already between two new ones is not new
function newSpans(was: readonly Char[], now: readonly Char[], key: string, spans: readonly PlaceSpan[], changed: PlaceSpan, inPlace: boolean): PlaceSpan[] {
  if (spans.length <= spansOf(was, key).length) return [];
  return spans.filter(({ from, to }) => from >= changed.from && to <= changed.to &&
    !(inPlace && was.length === now.length && was.slice(from, to).some(char => keysOf(char).includes(key))));
}

// why: an effect is done once per beat, so each repeat has its own item from the start; while two people work at
// once, no change to one can then show on another
export function separatePlaces(registry: RegistryList, mentioned: () => ReadonlySet<string>, seed: () => string,
  carried?: (key: string) => CarriedDetails | null): SeparatePlaces {
  const made: DocumentTag[] = [], first = new Set<string>();
  let used: ReadonlySet<string> | null = null;
  function nameFor(cat: string, key: string, name: string): string | null {
    const source = registryEntry(registry, cat, name), kind = tagCategoryId(cat), given = carried?.(key) ?? null;
    used ??= mentioned();
    // why: another script's effect of this name has its own details, which the one already here must not replace
    const other = !!source && !!given && (["owner", "notes", "path"] as const).some(field => (given[field] ?? "") !== (source[field] ?? ""));
    if (!kind || !other && !used.has(key) && !first.has(key)) { first.add(key); return null; }
    const next = tagRepeatName(cat, source?.name ?? name, seed()), details = given ?? source;
    made.push({ id: mintTagId(cat, next, [...registry, ...made]), cat: kind, name: next, owner: details?.owner ?? "", notes: details?.notes ?? "",
      status: "needed", ...(details?.path ? { path: details.path } : {}) });
    return next;
  }
  return {
    separate(before, after, pasted) {
      const wanted = new Map(after.flatMap(run => tagStack(run.marks)).flatMap(id => {
        const tag = tagNameOf(id);
        return tag && isPlaceCategory(tag.cat) ? [[registryKey(tag.cat, tag.name), tag] as const] : [];
      }));
      if (!wanted.size) return after;
      const was = explode(before), changed = pasted ?? changedSpan(was, explode(after));
      let chars: Char[] = explode(after), moved = false;
      for (const [key, tag] of wanted) {
        const spans = spansOf(chars, key), whole = newSpans(was, chars, key, spans, changed, !pasted);
        for (const { from, to } of pasted?.keys.has(key) ? [...whole, ...pastedBeside(spans, pasted)] : whole) {
          const name = nameFor(tag.cat, key, tag.name);
          if (name === null) continue;
          moved = true;
          chars = chars.map((char, at) => char.atom || at < from || at >= to ? char
            : { ...char, marks: withTagStack(char.marks, tagStack(char.marks).map(id => keyOf(id) === key ? namedTagId(tag.cat, name) : id)) });
        }
      }
      return moved ? implode(chars) : after;
    },
    tags: () => made
  };
}
