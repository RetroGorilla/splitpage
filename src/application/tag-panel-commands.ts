import type { RecordCommandRun } from "./commands/shared-records.ts";

export interface TagPanelCommands {
  readonly renderProduction: () => void;
  readonly saveTagRename: (key: string, value: string) => string | null;
  readonly addPersonForTag: (key: string, value: string) => RecordCommandRun;
  readonly setTagOwner: (key: string, personId: string) => void;
  readonly setTagNotes: (key: string, text: string, resubmit?: boolean, box?: HTMLTextAreaElement) => void;
}

let commands: TagPanelCommands | null = null;

function current(): TagPanelCommands {
  if (!commands) throw new Error("The tag panel commands are not installed yet");
  return commands;
}

export function installTagPanelCommands(next: TagPanelCommands): () => void {
  commands = next;
  return () => { if (commands === next) commands = null; };
}

export function renderProduction(): void { current().renderProduction(); }
export function saveTagRename(key: string, value: string): string | null { return current().saveTagRename(key, value); }
export function addPersonForTag(key: string, value: string): RecordCommandRun { return current().addPersonForTag(key, value); }
export function setTagOwner(key: string, personId: string): void { current().setTagOwner(key, personId); }
export function setTagNotes(key: string, text: string, resubmit?: boolean, box?: HTMLTextAreaElement): void {
  current().setTagNotes(key, text, resubmit, box);
}
