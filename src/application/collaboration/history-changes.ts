import type { TagName } from "../../core/document/tags.ts";
import type { StoredImageRef } from "../../core/document/text-policy.ts";
import type { Run } from "../../core/text/runs.ts";

export interface SharedHistoryTextPart {
  readonly kind: "same" | "added" | "removed";
  readonly text: string;
}

export interface SharedHistoryRichPart {
  readonly kind: "same" | "added" | "removed";
  readonly runs: readonly Run[];
}

export interface SharedHistoryCellDiff {
  readonly parts?: readonly SharedHistoryTextPart[];
  readonly richParts?: readonly SharedHistoryRichPart[];
  readonly beforeRuns?: readonly Run[];
  readonly runs: readonly Run[];
  readonly formattingChanged: boolean;
  readonly changed: boolean;
}

export interface SharedHistoryTitleDiff {
  readonly changed: boolean;
  readonly parts?: readonly SharedHistoryTextPart[];
  readonly text: string;
}

export type SharedHistoryEntryStatus = "unchanged" | "changed" | "moved" | "added" | "removed";

export interface SharedHistoryHeadingDiff {
  readonly kind: "heading";
  readonly id: string;
  readonly name: string;
  readonly status: SharedHistoryEntryStatus;
  readonly moved: boolean;
  readonly parts?: readonly SharedHistoryTextPart[];
}

export interface SharedHistoryBeatDiff {
  readonly kind: "beat";
  readonly id: string;
  readonly status: SharedHistoryEntryStatus;
  readonly moved: boolean;
  readonly imageRef: StoredImageRef | null;
  readonly visual: SharedHistoryCellDiff;
  readonly narration: SharedHistoryCellDiff;
  readonly pictureChanged: boolean;
  readonly formattingChanged: boolean;
}

export type SharedHistoryDiffEntry = SharedHistoryHeadingDiff | SharedHistoryBeatDiff;

export type SharedHistoryOtherChange = "production" | "shots" | "people" | "statuses" | "lengths" | "paragraphs" | "pictures"
  | "comments" | "packaging" | "target" | "speed" | "version" | "archive";

export interface SharedHistoryDiff {
  readonly hasChanges: boolean;
  readonly otherChanges?: readonly SharedHistoryOtherChange[];
  readonly title: SharedHistoryTitleDiff;
  readonly entries: readonly SharedHistoryDiffEntry[];
  readonly tags?: Readonly<Record<string, TagName>>;
}
