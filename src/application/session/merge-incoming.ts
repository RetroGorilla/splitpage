import { separateMergeSides } from "../../core/repeated-ids.ts";
import type { ValidatedDocument } from "../../core/document/validated.ts";
import type { MergedStates, MergeStatesPorts } from "../../core/merge-states.ts";
import { alignLineShots } from "../../core/production/broll.ts";
import type { LineShotIds } from "../../core/production/broll.ts";
import type { Run } from "../../core/text/runs.ts";

export interface MergeIncomingPorts {
  readonly entry: (raw: unknown, lines: LineShotIds) => ValidatedDocument;
  readonly cells: (html: string) => readonly Run[];
  readonly merge: (base: ValidatedDocument | null, mine: ValidatedDocument, theirs: ValidatedDocument,
    commentMerge?: MergeStatesPorts["commentMerge"]) => MergedStates;
}

export interface MergeInput {
  readonly base: unknown;
  readonly mine: unknown;
  readonly theirs: unknown;
  readonly commentMerge?: MergeStatesPorts["commentMerge"];
}

export function mergeIncoming(input: MergeInput, isDocument: (raw: unknown) => boolean, ports: MergeIncomingPorts): MergedStates {
  const lines: LineShotIds = { held: new Map(), drawn: new Map() };
  const theirs = ports.entry(input.theirs, lines);
  const mine = ports.entry(input.mine, lines);
  const base = isDocument(input.base) ? ports.entry(input.base, lines) : null;
  const sides = separateMergeSides(base, mine, theirs, ports.cells);
  alignLineShots(sides.base ? [sides.theirs, sides.mine, sides.base] : [sides.theirs, sides.mine], lines);
  return ports.merge(sides.base, sides.mine, sides.theirs, input.commentMerge);
}
