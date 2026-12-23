import type { openNativeSession } from "../../adapters/collab/native/session.ts";
import { collaborationState } from "./collaboration-owner.ts";

type NativeSession = Pick<ReturnType<typeof openNativeSession>, "pendingEdits" | "ydoc">;

export interface UnconfirmedEdits {
  readonly any: () => boolean;
  readonly dispose: () => void;
}

export function trackUnconfirmedEdits(native: NativeSession): UnconfirmedEdits {
  // why: edits an earlier session could not send are known only from the journal this copy kept
  let edited = native.pendingEdits?.hasPending() === true;
  const note = (transaction: { readonly local: boolean; readonly changed: ReadonlyMap<unknown, unknown> }): void => {
    if (transaction.local && transaction.changed.size) edited = true;
  };
  native.ydoc.on("afterTransaction", note);
  const stop = collaborationState().onChange(snapshot => { if (snapshot.relay.serverSaved) edited = false; });
  return Object.freeze({
    any: () => edited,
    dispose: () => { stop(); native.ydoc.off("afterTransaction", note); }
  });
}
