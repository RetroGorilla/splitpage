import type { DocumentShape, DocumentShot, DocumentTag } from "../../core/document/validated.ts";
import type { Run } from "../../core/text/runs.ts";

export interface OfflineBeatReading {
  readonly row: string;
  readonly narration: readonly Run[];
  readonly visual: readonly Run[];
  readonly fields: Readonly<Record<string, unknown>>;
  readonly joined: Readonly<{ into: string; glue: string }> | null;
}

export interface SavedBeatRecords {
  readonly people: readonly Pick<DocumentShape["people"][number], "id" | "name">[];
  readonly tags: readonly DocumentTag[];
  readonly shots: readonly { readonly shot: DocumentShot; readonly namesakes: readonly string[] }[];
}

export interface OfflineSavedBeat extends OfflineBeatReading {
  readonly id: string;
  readonly records?: SavedBeatRecords;
  readonly placement: {
    readonly scene: string | null;
    readonly left: string | null;
    readonly right: string | null;
    readonly sceneOrder: readonly string[];
  };
}

export interface OfflineWords {
  readonly id: string;
  readonly record: "heading" | "comment" | "reply" | "item" | "shot" | "thumbnail" | "title" | "person";
  readonly field: string;
  readonly text: string;
}

export interface OfflineClash {
  readonly id: string;
  readonly mine: OfflineSavedBeat | null;
  readonly near?: string;
  readonly words?: OfflineWords;
  readonly restore?: true;
}

export interface OfflineClashEntry extends OfflineClash {
  readonly restored: boolean;
}
