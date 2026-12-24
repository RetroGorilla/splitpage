import * as Y from "yjs";
import { brollInCell } from "../../../core/production/broll.ts";
import { planBrollNameFields, SHOT_NAME_ORIGIN, stored } from "./registry-commands.ts";
import { transactNativeCommand } from "./script.ts";
import type { NativeEditingScript, StrandEditingScript } from "./script.ts";

export function followNativeShotNames<Step extends object>(script: NativeEditingScript, namedAt: Map<string, Step>, steps: readonly Step[]): void {
  const writes: (() => void)[] = [], seen = new Set<string>(), latest = steps.at(-1);
  for (const { visual } of script.reader.rows()) for (const { id, name, desc } of brollInCell(visual)) {
    const record = script.roots.shots.get(id);
    if (seen.has(id) || !(record instanceof Y.Map) || record.get("removed") === true) continue;
    const kept = !!stored(record, "name"), step = namedAt.get(id), undone = !!step && !steps.includes(step);
    // why: a name deleted by hand keeps its shot's details, so only Undo of the typing that gave the name empties it
    if (name ? !kept && !step : !kept || !undone) continue;
    if (name && undone && latest) namedAt.set(id, latest);
    seen.add(id);
    planBrollNameFields(writes, record, { name, desc });
  }
  if (writes.length) script.doc.transact(() => { for (const write of writes) write(); }, SHOT_NAME_ORIGIN);
}

export function updateShotNamesAfterReplace(script: StrandEditingScript, beats: readonly string[]): void {
  const rows = new Set(beats.map(beat => script.reader.visualPoint(beat, 0)?.row ?? beat));
  const writes: (() => void)[] = [];
  for (const row of rows) {
    const visual = script.reader.row(row)?.visual;
    if (!visual?.some(run => run.atom === "broll")) continue;
    for (const shot of brollInCell(visual)) {
      const record = script.roots.shots.get(shot.id);
      if (shot.name && record instanceof Y.Map && record.get("removed") !== true) planBrollNameFields(writes, record, shot);
    }
  }
  // why: the registry write uses the replacement's open capture group so one Undo restores the words and the record
  if (writes.length) transactNativeCommand(script, () => { for (const write of writes) write(); });
}
