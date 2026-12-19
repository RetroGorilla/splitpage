import { registryKey } from "../../../core/document/tags.ts";
import type { DocumentTag } from "../../../core/document/validated.ts";
import { cappedName } from "../../../core/document/text-policy.ts";
import { mentionedTagKeys } from "../../../core/production/separate-places.ts";
import { cueEditPairs } from "../../../core/production/tags.ts";
import { cuesInCell } from "../../../core/text/cues.ts";
import type { Run } from "../../../core/text/runs.ts";
import { nativeRunsOf } from "../native/inline.ts";
import type { NativeReadRow } from "../native/reader.ts";
import { runs } from "./reader.ts";
import { readRegistryRecords, updateTagRecord } from "./records.ts";
import type { Format4Session } from "./session.ts";

const TYPING_PAUSE_MS = 2000;

const soundKey = (name: string) => registryKey("sound", cappedName(name, 80));
const cueNames = (cell: readonly Run[]) => cuesInCell(cell).map(cue => cue.name);

// why: a cue's item is named by its words, so the edit that changes them renames it, and one Undo reverts both
export function cueItems(engine: Format4Session, rows: () => readonly NativeReadRow[]) {
  let passing: { readonly beat: string; readonly key: string; readonly at: number; readonly items: readonly DocumentTag[] } | null = null;
  const narration = (beat: string) => nativeRunsOf(runs(engine, beat));

  return (beats: readonly string[]): (() => void) | undefined => {
    const before = [...new Set(beats)].map(beat => [beat, cueNames(narration(beat))] as const).filter(([, names]) => names.length);
    if (!before.length) return undefined;
    return () => {
      engine.spans.reread(beats);
      const changed = before.map(([beat, names]) => [beat, cueEditPairs(names, cueNames(narration(beat)))] as const).filter(([, pairs]) => pairs.length);
      if (!changed.length) return;
      const edited = new Set(beats);
      let mentioned: ReadonlySet<string> | undefined;
      const isMentioned = (key: string) => (mentioned ??= mentionedTagKeys(rows().flatMap(row =>
        [row.visual, edited.has(row.id) ? narration(row.id) : row.narration]))).has(key);
      for (const [beat, pairs] of changed) for (const [from, to] of pairs) {
        const oldKey = soundKey(from), name = cappedName(to, 80), key = soundKey(to), now = Date.now();
        const registered = readRegistryRecords(engine.roots).productionTags;
        const named = (wanted: string) => registered.filter((tag): tag is DocumentTag => !!tag?.name && registryKey(tag.cat, tag.name) === wanted);
        const held = passing?.beat === beat && passing.key === oldKey && now - passing.at < TYPING_PAUSE_MS ? passing.items : null;
        const own = held ?? named(oldKey), items = own.length && (held || !isMentioned(oldKey)) ? own : [];
        passing = null;
        // why: words typed on the way to a longer name can match another item, which must not be renamed with them
        if (!name || named(key).length) passing = { beat, key, at: now, items };
        else for (const item of items) updateTagRecord(engine.roots, { ...item, name });
      }
    };
  };
}
