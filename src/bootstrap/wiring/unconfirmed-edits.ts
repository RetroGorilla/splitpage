import { nativeStoreSession } from "../../adapters/collab/native/local-store.ts";
import type { openNativeSession } from "../../adapters/collab/native/session.ts";
import { collaborationState } from "./collaboration-owner.ts";

export interface UnconfirmedEdits {
  readonly any: () => boolean;
  readonly dispose: () => void;
}

export function trackUnconfirmedEdits(native: ReturnType<typeof openNativeSession>): UnconfirmedEdits {
  const stored = nativeStoreSession(native);
  let edited = native.pendingEdits?.hasPending() === true;
  let saved = false;
  const note = (transaction: { readonly local: boolean; readonly changed: ReadonlyMap<unknown, unknown> }): void => {
    if (transaction.local && transaction.changed.size) edited = true;
  };
  native.ydoc.on("afterTransaction", note);
  const stop = collaborationState().onChange(({ relay }) => {
    // why: other changes still carry the answer from before an edit, so only a new "saved" confirms it
    if (relay.serverSaved && !saved) {
      edited = false;
      stored?.noteConfirmed();
    }
    saved = relay.serverSaved;
  });
  return Object.freeze({
    // why: a copy stored by an older version does not say, and then only its journal and this session's edits are known
    any: () => stored?.unconfirmed() ?? edited,
    dispose: () => { stop(); native.ydoc.off("afterTransaction", note); }
  });
}
