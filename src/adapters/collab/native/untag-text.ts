import { normalizeTagName } from "../../../core/document/tags.ts";
import type { TagName } from "../../../core/document/tags.ts";
import { cappedName } from "../../../core/document/text-policy.ts";
import { editCues } from "../../../core/text/cues.ts";
import { explode } from "../../../core/text/edits.ts";
import { tagIds, tagNameOf } from "../../../core/text/runs.ts";
import type { Run } from "../../../core/text/runs.ts";
import { nativeCellView, nativeItemLength, nativeMarkKeys } from "./inline.ts";
import type { NativeDeltaItem } from "./inline.ts";
import type { NativeEditingScript } from "./script.ts";
import { nativeBeatCells } from "./text-commands.ts";

export interface NativeUntagText {
  readonly writes: readonly (() => void)[];
  readonly rows: readonly string[];
}

function itemTest(tags: readonly TagName[]): (id: string) => boolean {
  const wanted = new Set(tags.map(tag => tag.cat + "\u0000" + normalizeTagName(tag.name)));
  return id => {
    const tag = tagNameOf(id);
    return !!tag && wanted.has(tag.cat + "\u0000" + normalizeTagName(tag.name));
  };
}

function keyStretches(items: readonly NativeDeltaItem[], held: (id: string) => boolean): Map<string, [number, number][]> {
  const out = new Map<string, [number, number][]>();
  let offset = 0;
  for (const item of items) {
    const start = offset, end = offset + nativeItemLength(item);
    offset = end;
    const keys = Object.entries(item.attributes ?? {}).flatMap(([key, value]) => value === true && key.startsWith("t:") ? [key] : []);
    for (const key of keys.length ? nativeMarkKeys(new Set(keys), name => held(name.slice(2))) : []) {
      const parts = out.get(key) ?? [], last = parts.at(-1);
      if (last && last[1] === start) last[1] = end; else parts.push([start, end]);
      out.set(key, parts);
    }
  }
  return out;
}

function clearedCues(items: readonly NativeDeltaItem[], sounds: readonly string[]): [number, number][] {
  if (!sounds.length || !items.some(item => item.attributes?.cue)) return [];
  const view = nativeCellView(items);
  let after: readonly Run[] = view.runs;
  for (const target of sounds) after = editCues(after, name => normalizeTagName(cappedName(name, 80)) === target, null);
  const before = explode(view.runs), now = explode(after), out: [number, number][] = [];
  if (before.length !== view.length || now.length !== view.length) return [];
  for (let at = 0; at < before.length; at++) {
    if (!before[at]?.marks?.cue || now[at]?.marks?.cue) continue;
    const stored = (view.ends[at] ?? 0) - 1, last = out.at(-1);
    if (last && last[1] === stored) last[1] = stored + 1; else out.push([stored, stored + 1]);
  }
  return out;
}

// why: as removing a tag in an unshared script, every application of the named items is cleared where the row holds
// one, and a Music/SFX item's cue lines lose their cue in either column; no other tag's application is written
export function planNativeUntagText(script: NativeEditingScript, tags: readonly TagName[], cuesOnly = false): NativeUntagText {
  const held = itemTest(tags), writes: (() => void)[] = [], rows = new Set<string>();
  const sounds = tags.filter(tag => tag.cat === "sound").map(tag => normalizeTagName(tag.name));
  for (const row of script.reader.rows()) {
    for (const visual of [true, false]) {
      const tagged = !cuesOnly && tagIds(visual ? row.visual : row.narration).some(held);
      for (const member of script.reader.rowMembers(row.id)) {
        for (const cell of nativeBeatCells(script, member.id, visual)) {
          for (const [key, parts] of tagged ? keyStretches(cell.items, held) : []) {
            for (const [from, to] of parts) writes.push(() => cell.text.format(cell.start + from, to - from, { [key]: null }));
            rows.add(row.id);
          }
          for (const [from, to] of clearedCues(cell.items, sounds)) {
            writes.push(() => cell.text.format(cell.start + from, to - from, { cue: null }));
            rows.add(row.id);
          }
        }
      }
    }
  }
  return { writes, rows: [...rows] };
}
