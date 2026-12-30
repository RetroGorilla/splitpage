import type { FileCopyProblem } from "../../../shared/shared-file-copy.d.ts";
import type { OpenBoxNames, WriteOpenBoxes } from "../editing/open-boxes.ts";
import type { NoticePort } from "../effects/ports.ts";
import type { AfterProjectRead, OpenedProjectState } from "../formats/project-file-services.ts";
import type { DocumentPlace } from "../location/document-place.ts";
import type { DocumentReader } from "../session/document-reader.ts";
import type { StandaloneDocumentSession } from "../session/document-session.ts";
import type { DocumentDestination, DocumentOpeningActivity, HistoryPort, OpeningProtection } from "../transitions/ports.ts";
import type { Transitions } from "../transitions/transitions.ts";
import type { ValidatedDocument } from "../../core/document/validated.ts";
import type { MergedStates } from "../../core/merge-states.ts";
import type { CaptureTimers } from "./capture-schedule.ts";
import type { DraftResume } from "./draft-resume.ts";
import type { DesktopDraftStore } from "./ports.ts";
import type { ApplyStashedWork } from "./stashed-work.ts";
import type { CellDecoder } from "../../core/text/ports.ts";
import type { CapabilityPort } from "../session/ports.ts";

export const DRAFTS_DETACHED = "DETACHED";
export const DRAFTS_NOT_KEPT = "NOT_KEPT";

export type DraftDetachRefusal = "disposed" | "detached" | "stopped" | "writing" | "discarding" | "restoring" | "taken" | "flushing" | "retrying"
  | "pending" | "no-owner";

export type DraftDetach = { readonly ok: true } | { readonly ok: false; readonly reason: DraftDetachRefusal };

export interface DraftFlush {
  readonly ok?: boolean;
  readonly code?: string;
  readonly written?: true;
  readonly obsolete?: boolean | undefined;
  readonly fileCopyProblem?: FileCopyProblem;
}

export interface DraftFile {
  readonly name: string;
}

export interface DraftFileHandle {
  readonly getFile: () => Promise<DraftFile>;
}

export type DraftParsedFile =
  | (OpenedProjectState & { readonly docIdEmbedded: boolean; readonly error?: undefined })
  | { readonly error: "unreadable" }
  | { readonly error: "not-splitpage" }
  | { readonly error: "cancelled" };

export type DraftOpening = {
  readonly kind: "file";
  readonly file: unknown;
  readonly handle: unknown;
  readonly parsed: OpenedProjectState;
  readonly options: { readonly skipSnapshot: boolean; readonly silent: boolean };
};

export interface DraftRecovery {
  readonly draftResume: () => DraftResume;
  readonly desktopDrafts: () => DesktopDraftStore;
  readonly protectOpening: () => OpeningProtection;
  readonly bytesRead: DocumentOpeningActivity["bytesRead"];
  readonly applyStashedWork: ApplyStashedWork<ValidatedDocument, MergedStates>;
}

export interface DraftsPorts {
  readonly capability: Pick<CapabilityPort, "drafts">;
  readonly entryCapability: Pick<CapabilityPort, "drafts">;
  readonly running: () => boolean;
  readonly clock: { readonly now: () => number };
  readonly timers: CaptureTimers;
  readonly report: (error: unknown) => void;
  readonly settleInput?: () => string | null;
  readonly document: Pick<DocumentReader, "current">;
  readonly session: { readonly mergeBase: () => unknown; readonly noteAbsorbedDirty: StandaloneDocumentSession["settle"] };
  readonly place: Pick<DocumentPlace, "fileHome" | "importHome" | "writtenOut">;
  readonly markWrittenOut: (on: boolean) => void;
  readonly saves: { readonly unsaved: () => boolean; readonly editSeq: () => number };
  readonly notices: Pick<NoticePort, "show">;
  readonly entry: { readonly migrate: (raw: unknown) => ValidatedDocument; readonly cell: CellDecoder };
  readonly identity: { readonly copyHistory: (fromId: string, toId: string) => void; readonly sync: () => void };
  readonly history: HistoryPort;
  readonly transitions: Pick<Transitions<DocumentDestination>, "recover" | "restore">;
  readonly documents: { readonly open: (opening: DraftOpening) => Promise<unknown> };
  readonly writeOpenBoxes: WriteOpenBoxes;
  readonly openBoxNames: OpenBoxNames;
  readonly resetProductionPanel: () => void;
  readonly pictures: {
    readonly persist: (refs: readonly string[]) => Promise<string[]>;
    readonly inline: (json: string, failed: readonly string[]) => string;
  };
  readonly files: {
    readonly handle: (entry: unknown) => DraftFileHandle;
    readonly parse: (file: unknown, afterRead: AfterProjectRead) => Promise<DraftParsedFile | null>;
  };
  readonly recovery: DraftRecovery;
  readonly documentState: { readonly notify: () => void };
}

export interface DraftsMount {
  readonly flush: (opts?: { readonly keep?: boolean } | null) => Promise<DraftFlush>;
  readonly noteChange: () => void;
  readonly taker: DesktopDraftStore["taker"];
  readonly applyTaken: (taken: unknown, protection?: OpeningProtection) => Promise<string>;
  readonly openUnsavedCopy: (doc: ValidatedDocument, keepLabel: string, notice: string) => void;
  readonly detachRefusal: () => DraftDetachRefusal | null;
  readonly detachSource: () => DraftDetach;
  readonly resumeWriting: () => boolean;
  readonly testing: Readonly<Record<string, unknown>>;
  readonly dispose: () => void;
}
