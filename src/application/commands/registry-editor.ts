import type { Run } from "../../core/text/runs.ts";
import type { ShotFields } from "./broll-records.ts";
import type { OwnerChoice, TagChange, TagRef } from "./production-records.ts";
import type { RecordCommandRun, SharedRecordCommands } from "./shared-records.ts";
import type { TagRenameOccurrence } from "./tag-rewrites.ts";
import type { BrollUnmergedEdit } from "../../core/document/broll.ts";
import type { BrollEntry } from "../../core/production/broll.ts";
import type { TagRenameBlock, TagRenameStep } from "../../core/production/tag-rename.ts";

export interface TagPlaceRef extends TagRef {
  readonly rowId: string;
  readonly field: "visualText" | "audioText";
  readonly ordinal: number;
}

export interface TagCaretMove {
  readonly rowId: string;
  readonly field: string;
  readonly before: number;
  readonly after: (cell: readonly Run[], before: number) => number;
}

export interface RegistryEditor {
  readonly addPerson: (name: string) => RegistryCreation;
  readonly removePerson: (id: string) => RecordCommandRun;
  readonly registerTag: (cat: string, name: unknown) => RecordCommandRun;
  readonly canonicalTagId: (id: string) => string;
  readonly updateTags: (tags: readonly (TagRef & { readonly id: string | null })[], change: TagChange, saveNow?: boolean) => RecordCommandRun;
  readonly updatePlaces: (places: readonly TagPlaceRef[], tags: readonly TagRef[], change: TagChange, saveNow?: boolean) => RecordCommandRun;
  readonly untagPlace: (place: TagPlaceRef) => RecordCommandRun;
  readonly renameTag: (id: string | null, name: string, occurrence?: TagRenameOccurrence) => SharedTagRenameRun;
  readonly keepTagOccurrence: (tag: TagRef, occurrence: TagRenameOccurrence) => RecordCommandRun;
  readonly removeTags: (ids: readonly string[]) => RecordCommandRun;
  readonly tagMentions: (tag: TagRef) => RegistryTagging;
  readonly untaggedMentionCount: (name: string) => number;
  readonly tagPhraseMentions: (phrase: string, tag: TagRef, caret?: TagCaretMove) => RegistryTagging;
  readonly tagOccurrence: (occurrence: {
    readonly rowId: string; readonly field: string; readonly words: string; readonly cellText: string; readonly from: number; readonly to: number;
  }, tag: TagRef) => RegistryTagging;
  readonly untagMentions: (tags: readonly TagRef[], removed: readonly string[], cuesOnly?: true) => RecordCommandRun;
  readonly gear: (raw: string) => RecordCommandRun;
  readonly addShot: (name: string) => RegistryCreation;
  readonly shotUnmergedEdits: (id: string) => readonly BrollUnmergedEdit[];
  readonly showBrollLine: (id: string) => boolean;
  readonly brollShotSource: (id: string) => string | undefined;
  readonly brollLineSources: (rowId: string, html: string | null | undefined) => readonly (string | undefined)[];
  readonly renameScriptShot: (entry: Pick<BrollEntry, "id" | "name" | "rowId" | "markerless" | "ordinal">, name: string) => RecordCommandRun;
  readonly setShots: (ids: readonly string[], fields: ShotFields, owner?: OwnerChoice) => RecordCommandRun;
  readonly removeShot: (id: string) => RecordCommandRun;
  readonly addShotProp: (id: string, prop: string) => RecordCommandRun;
  readonly removeShotProp: (id: string, prop: string) => RecordCommandRun;
}

export interface SharedTagRenameRun extends RecordCommandRun {
  readonly updated?: number;
  readonly blocked?: TagRenameBlock;
  readonly cascade?: readonly TagRenameStep[];
}

interface RegistryTagging {
  readonly run: RecordCommandRun;
  readonly hits: number;
}

interface RegistryCreation {
  readonly run: RecordCommandRun;
  readonly id: string;
}

export interface EditorRegistryCommands extends SharedRecordCommands {
  readonly standalone?: () => boolean;
  readonly native?: () => RegistryEditor | null;
}
