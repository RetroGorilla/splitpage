import type { OpenBoxNames, WriteOpenBoxes } from "../../application/editing/open-boxes.ts";
import type { IdSource } from "../../core/document/ports.ts";
import type { HistoryOwner, HistorySnapshotReply } from "../../application/recovery/history-ports.ts";
import type { DocumentReader } from "../../application/session/document-reader.ts";
import type { SessionMergeOwner, SnapshotRestoreRequest, SnapshotRestoreResult } from "../../application/session/session-merge-ports.ts";
import type { SidePanels } from "../../application/side-panels.ts";
import type { NoticePort } from "../../application/effects/ports.ts";
import type { Preferences } from "../../application/preferences/preferences.ts";
import type { PersonColorLookup } from "../../core/document/person-colors.ts";
import type { CapabilityPort } from "../../application/session/ports.ts";
import type { SharedHistoryDiff } from "../../application/collaboration/history-changes.ts";
import type { OfflineSavedBeat } from "../../application/collaboration/offline-clashes.ts";

export interface SharedHistoryVersion {
  readonly id: string;
  readonly at: number;
  readonly names: readonly string[];
  readonly kind: "store" | "reconnect" | "legacy";
  readonly name: string | null;
  readonly namedBy?: string;
  readonly sequence?: number;
  readonly beforeRestore?: { readonly prominent: boolean; readonly targetSequence: number; readonly targetName: string | null;
    readonly restoredBy: string; readonly restoredByYou?: boolean };
}

export interface SharedHistoryPreview {
  readonly beforeUpgrade?: boolean;
  readonly title: string;
  readonly outline: readonly ({ readonly heading: string } | { readonly beat: OfflineSavedBeat })[];
  readonly loadPictures: (signal: AbortSignal) => Promise<void>;
  readonly missingPictures: () => number;
  readonly saveCopy: (signal: AbortSignal) => Promise<boolean>;
}

export interface SharedHistoryComparison {
  readonly diff: SharedHistoryDiff;
  readonly loadPictures: (signal: AbortSignal) => Promise<void>;
}

export interface UnconfirmedSharedRestore {
  readonly kind: "unknown";
  readonly targetSequence: number;
  readonly latestBeforeSequence: number;
}

export interface SharedHistorySource {
  readonly online: () => boolean;
  readonly list: (signal: AbortSignal) => Promise<{
    readonly cuts: readonly SharedHistoryVersion[]; readonly canName: boolean; readonly canRestore: boolean;
    readonly restoreSupported: boolean;
  }>;
  readonly read: (version: SharedHistoryVersion, signal: AbortSignal) => Promise<SharedHistoryPreview>;
  readonly compare: (version: SharedHistoryVersion, previous: SharedHistoryVersion, signal: AbortSignal) => Promise<SharedHistoryComparison>;
  readonly name: (sequence: number, value: string | null, signal: AbortSignal) => Promise<void>;
  readonly restore: (sequence: number, restoredBy: string, signal: AbortSignal) => Promise<
    "restored" | "noop" | "contended" | "too-large" | "restore-limit" | "forbidden" | UnconfirmedSharedRestore>;
  readonly closePreview: () => void;
  readonly putBack?: ((beat: OfflineSavedBeat) => boolean) | undefined;
}

export interface SharedHistoryPanelPort {
  readonly sendOpenBoxes: (signal: AbortSignal) => Promise<boolean>;
  readonly openBoxNames: OpenBoxNames;
  readonly active: () => boolean;
  readonly current: () => SharedHistorySource | null;
  readonly restoredSequence?: () => number | null;
  readonly dismissRestore?: () => void;
  readonly onChange: (listener: () => void) => () => void;
  readonly onVersionStored?: (listener: () => void) => () => void;
}

export interface HistoryPanelPorts {
  readonly writeOpenBoxes: WriteOpenBoxes;
  readonly openBoxNames: OpenBoxNames;
  readonly capability: Pick<CapabilityPort, "history">;
  readonly ids: Pick<IdSource, "id">;
  readonly history: Pick<HistoryOwner, "listDocHistory">;
  readonly document: Pick<DocumentReader, "current">;
  readonly merge: Pick<SessionMergeOwner, "restoreMergeSnapshot">;
  readonly panels: Pick<SidePanels, "open" | "close">;
  readonly effects: Pick<NoticePort, "show">;
  readonly preferences: Pick<Preferences, "clock"> & { readonly editorName: () => string };
  readonly personColors: PersonColorLookup;
  readonly shared: SharedHistoryPanelPort | null;
}

export interface HistoryPanelControl {
  readonly openHistoryPanel: () => void;
  readonly closeHistoryPanel: () => void;
  readonly renderHistory: () => Promise<void>;
  readonly restoreSnapshotFromCard: (button: Element | null) => Promise<SnapshotRestoreResult> | undefined;
  readonly handleSharedClick: (event: MouseEvent) => boolean;
  readonly toastLastEditor: (loaded: Readonly<Record<string, unknown>>) => void;
  readonly restored: (snapshot: HistorySnapshotReply, request: SnapshotRestoreRequest) => void;
  readonly dispose: () => void;
}
