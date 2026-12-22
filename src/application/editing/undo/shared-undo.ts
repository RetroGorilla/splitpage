export type SharedUndoOutcome =
  | { readonly ok: true; readonly effective: true; readonly label: string; readonly selection: null; readonly passedUsedUp?: true }
  | { readonly ok: true; readonly effective: false; readonly label: string; readonly selection: null; readonly reason: "used-up" }
  | { readonly ok: false; readonly empty: true }
  | { readonly ok: false; readonly reason: string; readonly skipped?: true };

export interface SharedUndoActions {
  readonly undo: () => SharedUndoOutcome;
  readonly redo: () => SharedUndoOutcome;
}

export function continuesSharedTypingWord(endsInSpace: boolean, typed: string): boolean {
  return !(endsInSpace && /\S/.test(typed));
}
