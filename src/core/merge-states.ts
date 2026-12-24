import { noFreeze } from "./document/freeze.ts";
import type { ValidatedDocument } from "./document/validated.ts";
import { mergeStateFields } from "./merge/states.ts";
import type { MergeDoc, MergePorts, StateMerge } from "./merge/states.ts";
import type { MergeDecoder } from "./merge/text-field.ts";
import { migrateRows } from "./migrate.ts";
import type { MigratePorts } from "./migrate.ts";
import { shotsNamedInRows } from "./production/broll.ts";
import type { BrollState } from "./production/broll.ts";
import { createProductionReaders } from "./production/readers.ts";
import type { Run } from "./text/runs.ts";

export interface MergeStatesPorts extends Omit<MergePorts, "shotsInBeats"> {
  migrate: Omit<MigratePorts, "fields">;
}

export interface MergedStates extends StateMerge {
  merged: ValidatedDocument;
}

function shotsInBeats(side: MergeDoc, decode: MergeDecoder): ReadonlySet<string> {
  const readers = createProductionReaders(function (html) { return noFreeze(decode(html, {}) as Run[]); }, noFreeze);
  return shotsNamedInRows({ rows: side.rows, brollShots: side["brollShots"] || [] } as unknown as Pick<BrollState, "rows" | "brollShots">, readers);
}

export function mergeStates(
  base: ValidatedDocument | null | undefined,
  mine: ValidatedDocument,
  theirs: ValidatedDocument,
  given: MergeStatesPorts
): MergedStates {
  const ports = { ...given, shotsInBeats: function (side: MergeDoc) { return shotsInBeats(side, given.decode); } };
  const r = mergeStateFields(base, mine, theirs, ports);
  const migrate: MigratePorts = Object.assign({}, ports.migrate, { fields: ports.fields });
  return {
    merged: migrateRows(r.merged, migrate, false),
    conflicts: r.conflicts,
    stats: r.stats
  };
}
