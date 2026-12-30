import type { VideoFileAttachment } from "../../../application/commands/clipboard.ts";
import type { GalleryJoinRefusal } from "../../../core/document/gallery.ts";
import type { StoredImageRef } from "../../../core/document/text-policy.ts";
import type { Run } from "../../../core/text/runs.ts";
import type { NativeCommentBodyPorts, NativePastedComments } from "./comment-commands.ts";
import type { NativePlainMark } from "./format-commands.ts";
import type { NativeHeadingOutcome } from "./heading-commands.ts";
import type { NativeSavedBeat } from "./pending-edits.ts";
import type { NativeFieldTarget } from "./record-commands.ts";
import type { NativeRecordOutcome } from "./record-values.ts";
import type { NativePastedProduction } from "./registry-commands.ts";
import type { NativeScript } from "./script.ts";
import type { NativeEditStamp, NativeRefusal, NativeTextRange } from "./text-commands.ts";

interface FlowInsertion { readonly boundary?: string; readonly before?: boolean; readonly heading?: boolean; readonly runs: readonly Run[] }
interface FlowSplice { readonly id: string; readonly name: boolean; readonly visual?: boolean; readonly from: number; readonly to: number; readonly insert: readonly FlowInsertion[] }

export interface NativeWriterEdit {
  readonly splices: FlowSplice[];
  readonly marks: { id: string; from: number; to: number; mark: NativePlainMark; on: boolean }[];
  readonly removeBeats: string[];
  readonly removeHeadings: string[];
  readonly removeComments: string[];
  readonly pastedVideos?: readonly string[];
  readonly pastedVideoFiles?: readonly VideoFileAttachment[];
  readonly pastedPictures?: readonly { readonly ref: StoredImageRef; readonly name: string }[];
  readonly pastedInto?: string;
  readonly pastedComments?: NativePastedComments;
  readonly pastedProduction?: NativePastedProduction;
  readonly create: { id: string; name?: string; parent?: string; narration: readonly Run[]; visual: readonly Run[]; fields: Readonly<Record<string, unknown>> }[];
  readonly order: { kind: "beat" | "heading"; id: string }[];
  readonly paragraphs: { id: string; start: boolean }[];
  readonly stamped: string[];
  readonly title?: string;
}

export interface NativeMoveBlock {
  readonly kind: "beat" | "heading";
  readonly id: string;
}

export type NativePutBackBeat = Pick<NativeSavedBeat, "id" | "placement" | "narration" | "visual" | "fields" | "records">;

interface Written { readonly kind: "written" }
interface Unchanged { readonly kind: "unchanged" }
interface Created { readonly kind: "written"; readonly created: string }
interface Refused<Reason> { readonly kind: "refused"; readonly reason: Reason }

type RowRefusal = NativeRefusal | GalleryJoinRefusal | "taken" | "above" | "stored";
type PutBackOutcome = Created | Refused<NativeRefusal | "stored" | "taken">;
type SplitOutcome = Created | Refused<RowRefusal>;
type RowOutcome = Written | Unchanged | Refused<RowRefusal>;
type MoveOutcome = Written | Unchanged | Refused<"missing" | "drop" | "list" | "stored" | "range" | "busy" | "closed">;
type FinalizedHeading = { readonly kind: "written"; readonly beat: string; readonly offset: number; readonly consumed: number;
  readonly heading?: string; readonly notice?: string } | Unchanged | Refused<RowRefusal | "rank">;

export interface SessionEdits<S> {
  applyNativeWriterEdit: (script: S, edit: NativeWriterEdit, stamp: NativeEditStamp, body?: NativeCommentBodyPorts) => Written | Unchanged | Refused<string>;
  createFirstNativeBeat: (script: S, narration?: string, stamp?: NativeEditStamp) => PutBackOutcome | Unchanged;
  insertNativeBeatAdjacent: (script: S, beat: string, side: "above" | "below", stamp?: NativeEditStamp,
    transferParagraphStart?: boolean, narration?: string) => PutBackOutcome;
  splitNativeVisual: (script: S, beat: string, expected: string, from: number, to: number, stamp?: NativeEditStamp) => PutBackOutcome;
  splitNativeRow: (script: S, at: NativeTextRange) => SplitOutcome;
  deleteAndSplitNativeRow: (script: S, selection: NativeTextRange) => SplitOutcome | Unchanged;
  putBackNativeBeat: (script: S, saved: NativePutBackBeat | null) => PutBackOutcome;
  joinNativeRow: (script: S, beat: string, into: string, glue: string) => RowOutcome;
  removeNativeRows: (script: S, beats: readonly string[]) => RowOutcome;
  createNativeHeading: (script: S, at: NativeTextRange, id: string, name: string) => NativeHeadingOutcome;
  finalizeNativeHeading: (script: S, beat: string, offset: number, enter: boolean) => FinalizedHeading;
  renameNativeHeading: (script: S, range: NativeTextRange, name: string) => NativeHeadingOutcome;
  removeNativeHeading: (script: S, id: string) => NativeHeadingOutcome;
  restoreNativeHeading: (script: S, id: string) => NativeHeadingOutcome;
  moveNativeBlocks: (script: S, blocks: readonly NativeMoveBlock[], drop: NativeMoveBlock | null) => MoveOutcome;
  moveNativeHeading: (script: S, id: string, drop: NativeMoveBlock | null, openingId?: string) => MoveOutcome;
  setNativeField: (script: S, target: NativeFieldTarget, value: unknown) => NativeRecordOutcome;
  clearNativeField: (script: S, target: NativeFieldTarget) => NativeRecordOutcome;
}

const readOnly = () => ({ kind: "refused", reason: "closed" } as const);

// why: a copy in Formats 1 to 3 opens only to be read, exported and left
export const READ_ONLY_EDITS: SessionEdits<NativeScript> = Object.freeze({
  applyNativeWriterEdit: readOnly,
  createFirstNativeBeat: readOnly,
  insertNativeBeatAdjacent: readOnly,
  splitNativeVisual: readOnly,
  splitNativeRow: readOnly,
  deleteAndSplitNativeRow: readOnly,
  putBackNativeBeat: readOnly,
  joinNativeRow: readOnly,
  removeNativeRows: readOnly,
  createNativeHeading: readOnly,
  finalizeNativeHeading: readOnly,
  renameNativeHeading: readOnly,
  removeNativeHeading: readOnly,
  restoreNativeHeading: readOnly,
  moveNativeBlocks: readOnly,
  moveNativeHeading: readOnly,
  setNativeField: readOnly,
  clearNativeField: readOnly
});
