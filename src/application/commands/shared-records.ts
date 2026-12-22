import type { Command, CommandOutcome } from "../session/document-session.ts";
import type { DocumentEdits } from "../session/document-edits.ts";

export interface SharedRecordCommands {
  readonly refused: (outcome: CommandOutcome) => void;
}

export interface RecordCommandRun {
  readonly changed: boolean;
  readonly held: boolean;
}

export const NOTHING_RAN: RecordCommandRun = Object.freeze({ changed: false, held: false });
export const RECORD_REFUSED: RecordCommandRun = Object.freeze({ changed: false, held: true });
export const RECORD_CHANGED: RecordCommandRun = Object.freeze({ changed: true, held: false });

export function recordCommandRun(edits: Pick<DocumentEdits, "edit">, command: Command): RecordCommandRun {
  return { changed: edits.edit(command), held: false };
}
