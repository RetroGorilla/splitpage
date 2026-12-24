import { createCollaborationState, IDLE_COLLABORATION_SNAPSHOT } from "../../application/collaboration/state.ts";
import type { CollaborationLocalWriteError, CollaborationSnapshot, CollaborationState } from "../../application/collaboration/state.ts";

let owner: CollaborationState | null = null;
let retryLocalWrite: (() => Promise<void>) | null = null;
let showRecovery: (() => void) | null = null;
let textWriteError: CollaborationLocalWriteError | null = null;

export function collaborationState(): CollaborationState {
  owner ??= createCollaborationState();
  return owner;
}

export function collaborationSnapshot(): CollaborationSnapshot {
  return owner ? owner.snapshot() : IDLE_COLLABORATION_SNAPSHOT;
}

export function onCollaborationChange(listener: (snapshot: CollaborationSnapshot) => void): () => void {
  return collaborationState().onChange(listener);
}

export function setSharedRetryLocalWrite(retry: (() => Promise<void>) | null): void {
  retryLocalWrite = retry;
  if (!retry) textWriteError = null;
}

// why: the snapshot's local error can be a picture's, and then the words may only be waiting to be stored
export function setSharedTextWriteError(error: CollaborationLocalWriteError | null): void {
  textWriteError = error;
}

export function sharedTextWriteError(): CollaborationLocalWriteError | null {
  return textWriteError;
}

export function retrySharedLocalWrite(): Promise<void> {
  return retryLocalWrite ? retryLocalWrite() : Promise.resolve();
}

export function setSharedRecoveryView(show: (() => void) | null): void {
  showRecovery = show;
}

export function showSharedRecovery(): void {
  showRecovery?.();
}

export function stopCollaborationOwner(): void {
  retryLocalWrite = null;
  textWriteError = null;
  owner?.leave();
}
