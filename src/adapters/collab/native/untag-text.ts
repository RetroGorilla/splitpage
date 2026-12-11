import { normalizeTagName } from "../../../core/document/tags.ts";
import type { TagName } from "../../../core/document/tags.ts";
import { cappedName } from "../../../core/document/text-policy.ts";
import { editCues } from "../../../core/text/cues.ts";
import { explode } from "../../../core/text/edits.ts";
import { tagIds, tagNameOf } from "../../../core/text/runs.ts";
import type { Run } from "../../../core/text/runs.ts";
import { nativeItemLength, nativeMarkName } from "./inline.ts";
import type { NativeDeltaItem } from "./inline.ts";
import type { NativeScript } from "./script.ts";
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
    for (const [key, value] of Object.entries(item.attributes ?? {})) {
      if (value !== true || !key.startsWith("t:") || !held(nativeMarkName(key).slice(2))) continue;
      const parts = out.get(key) ?? [], last = parts.at(-1);
      if (last && last[1] === start) last[1] = end; else parts.push([start, end]);
      out.set(key, parts);
    }
  }
  return out;
}

function clearedCues(runs: readonly Run[], tags: readonly TagName[]): [number, number][] {
  let after: readonly Run[] = runs;
  for (const tag of tags) {
    if (tag.cat !== "sound") continue;
    const target = normalizeTagName(tag.name);
    after = editCues(after, name => normalizeTagName(cappedName(name, 80)) === target, null);
  }
  if (after === runs) return [];
  const before = explode(runs), now = explode(after), out: [number, number][] = [];
  for (let at = 0; at < before.length; at++) {
    if (!before[at]?.marks?.cue || now[at]?.marks?.cue) continue;
    const last = out.at(-1);
    if (last && last[1] === at) last[1] = at + 1; else out.push([at, at + 1]);
  }
  return out;
}

// why: as removing a tag in an unshared script, every application of the named items is cleared where the row holds
// one, and a Music/SFX item's cue lines lose their cue there too; no other tag's application is written
export function planNativeUntagText(script: NativeScript, tags: readonly TagName[]): NativeUntagText {
  const held = itemTest(tags), writes: (() => void)[] = [], rows = new Set<string>();
  for (const row of script.reader.rows()) {
    for (const visual of [true, false]) {
      const runs = visual ? row.visual : row.narration;
      if (!tagIds(runs).some(held)) continue;
      for (const member of script.reader.rowMembers(row.id)) {
        for (const cell of nativeBeatCells(script, member.id, visual)) {
          for (const [key, parts] of keyStretches(cell.items, held)) {
            for (const [from, to] of parts) writes.push(() => cell.text.format(cell.start + from, to - from, { [key]: null }));
            rows.add(row.id);
          }
        }
      }
      if (visual) continue;
      for (const [from, to] of clearedCues(runs, tags)) {
        for (const piece of script.reader.narrationPieces(row.id, from, to)) {
          if (piece.until > piece.from) writes.push(() => piece.text.format(piece.from, piece.until - piece.from, { cue: null }));
          rows.add(row.id);
        }
      }
    }
  }
  return { writes, rows: [...rows] };
}
