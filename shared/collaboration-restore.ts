export const HISTORY_RESTORE_QUERY = "history-restore";
export const HISTORY_RESTORE_DOWNLOAD = "history-restore:download";
export const HISTORY_RESTORE_PROTOCOL = 1;
export const HISTORY_RESTORE_PATH = "restore-with-reset";
export const HISTORY_VERSION_STORED = "history-version:stored";

export function historyRestoreSignal(kind: "sync" | "apply", beforeSequence: number): string {
  return `history-restore:${kind}:${beforeSequence}`;
}

export function readHistoryRestoreSignal(payload: string) {
  const match = /^history-restore:(sync|apply):(0|[1-9]\d*)$/.exec(payload);
  if (!match) return null;
  const kind = match[1];
  const beforeSequence = Number(match[2]);
  if (!Number.isSafeInteger(beforeSequence) || (kind === "apply" && beforeSequence === 0)) return null;
  return { kind: kind === "apply" ? "apply" as const : "sync" as const, beforeSequence };
}
