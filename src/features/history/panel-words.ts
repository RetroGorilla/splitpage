import type { NoticeKind } from "../../application/effects/ports.ts";
import type { SnapshotRestoreResult } from "../../application/session/session-merge-ports.ts";
import type { SharedHistorySource, UnconfirmedSharedRestore } from "./ports.ts";
import { VERSION_UNREADABLE } from "./unreadable.ts";

type SharedRestoreAnswer = Exclude<Awaited<ReturnType<SharedHistorySource["restore"]>>, UnconfirmedSharedRestore>;

export const RESTORE_STOPPED: Readonly<Partial<Record<SnapshotRestoreResult, string>>> = Object.freeze({
  "missing": "That version is no longer in the history.",
  "unreadable": VERSION_UNREADABLE,
  "corrupt": "That version could not be read, so nothing was restored.",
  "changed": "A different document was opened while restoring, so nothing was restored.",
  "editing": "There are edits still being made. Finish typing and try restoring again."
});

export const SHARED_RESTORE_SAYS: Readonly<Record<SharedRestoreAnswer, readonly [string, NoticeKind]>> = Object.freeze({
  "restored": ["Restored the shared script for everyone.", "ok"],
  "noop": ["The shared script already matches this version.", "ok"],
  "too-large": ["This restore is too large to send to the relay. You can still put back individual beats.", "warn"],
  "restore-limit": ["This shared script has reached its restore limit. You can still save the version as a separate copy.", "warn"],
  "forbidden": ["You don’t have permission to restore for everyone.", "warn"],
  "contended": ["Someone is still typing. Ask them to pause and try again.", "warn"]
});

export const HISTORY_SUBTITLES: Readonly<Record<string, string>> = Object.freeze({
  idb: "Snapshots of this document, kept in this browser before anything that could overwrite your work.",
  desktop: "Snapshots of this document, kept on this computer before anything that could overwrite your work.",
  memory: "Snapshots of this document, kept only until this page closes — this browser isn't letting Splitpage store them."
});
export const HISTORY_SUBTITLE_DEFAULT = "Snapshots of this document, kept before anything that could overwrite your work.";
