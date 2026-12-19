import { normalizeTagName, registryKey } from "../../../core/document/tags.ts";
import { cappedName } from "../../../core/document/text-policy.ts";
import { mentionedTagKeys } from "../../../core/production/separate-places.ts";
import { cueEditPairs } from "../../../core/production/tags.ts";
import { cuesInCell } from "../../../core/text/cues.ts";
import { nativeRunsOf } from "../native/inline.ts";
import type { NativeReadRow } from "../native/reader.ts";
import { runs } from "./reader.ts";
import { readRegistryRecords, updateTagRecord } from "./records.ts";
import type { Format4Session } from "./session.ts";

const TYPING_PAUSE_MS = 2000;

const soundKey = (name: string) => registryKey("sound", cappedName(name, 80));

function editedCues(before: readonly string[], after: readonly string[]): readonly (readonly [string, string])[] {
  const changed = before.length === after.length ? before.flatMap((from, at) => {
    const to = after[at] ?? "";
    return normalizeTagName(from) === normalizeTagName(to) ? [] : [[from, to] as const];
  }) : [];
  return changed.length === 1 ? changed : cueEditPairs(before, after);
}

// why: a cue's item is named by its words, so the edit that changes them renames it, and one Undo reverts both
export function cueItems(engine: Format4Session, rows: () => readonly NativeReadRow[]) {
  const passing = new Map<string, { readonly at: number; readonly ids: readonly string[] }>();
  const rowKeys = new WeakMap<NativeReadRow, ReadonlySet<string>>();
  const narration = (beat: string) => nativeRunsOf(runs(engine, beat));
  const cueNames = (beat: string) => cuesInCell(narration(beat)).map(cue => cue.name);
  function keysOf(row: NativeReadRow): ReadonlySet<string> {
    const keys = rowKeys.get(row) ?? mentionedTagKeys([row.visual, row.narration]);
    rowKeys.set(row, keys);
    return keys;
  }

  return (beats: readonly string[], removed: readonly string[] = []): (() => void) | undefined => {
    const before = [...new Set(beats)].map(beat => [beat, cueNames(beat)] as const).filter(([, names]) => names.length);
    if (!before.length) return undefined;
    return () => {
      engine.spans.reread(beats);
      const changed = before.map(([beat, names]) => [beat, editedCues(names, cueNames(beat))] as const).filter(([, pairs]) => pairs.length);
      if (!changed.length) return;
      const now = Date.now(), gone = new Set(removed), edited = new Map<string, ReadonlySet<string>>();
      for (const [place, { at }] of passing) if (now - at >= TYPING_PAUSE_MS) passing.delete(place);
      for (const { id, visual } of rows()) if (beats.includes(id)) edited.set(id, mentionedTagKeys([visual, narration(id)]));
      const isMentioned = (key: string) => rows().some(row => !gone.has(row.id) && (edited.get(row.id) ?? keysOf(row)).has(key));
      for (const [beat, pairs] of changed) for (const [from, to] of pairs) {
        const oldKey = soundKey(from), name = cappedName(to, 80), key = soundKey(to);
        if (oldKey === key) continue;
        const registered = readRegistryRecords(engine.roots).productionTags.flatMap(tag =>
          tag?.id && tag.name ? [{ tag, id: tag.id, key: registryKey(tag.cat, tag.name) }] : []);
        const held = passing.get(JSON.stringify([beat, oldKey]));
        const own = registered.filter(item => (held ? held.ids.includes(item.id) : item.key === oldKey) && !isMentioned(item.key));
        // why: words typed on the way to a longer name can match another item, which must not be renamed with them
        if (!name || registered.some(item => item.key === key)) passing.set(JSON.stringify([beat, key]), { at: now, ids: own.map(item => item.id) });
        else for (const { tag } of own) updateTagRecord(engine.roots, { ...tag, name });
      }
    };
  };
}
