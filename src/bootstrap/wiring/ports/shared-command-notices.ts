import type { NoticePort } from "../../../application/effects/ports.ts";
import type { SharedSessionPorts } from "../../../application/session/shared-session.ts";
import type { SharedCommandGuard } from "../../../application/session/document-edits.ts";
import type { CommandOutcome } from "../../../application/session/document-session.ts";
import { VIEWER_READ_ONLY } from "../../../application/collaboration/state.ts";
import { SHARED_SESSION_DISABLED } from "../../../application/session/ports.ts";
import { REWRITE_CELL_CHANGED } from "../../../application/commands/document-edit.ts";
import { GALLERY_JOIN_REFUSALS } from "../../../core/document/gallery.ts";
import { NATIVE_GALLERY_ORDER } from "../../../adapters/collab/native/record-commands.ts";

export const NATIVE_REMOVED_TYPING = "native-removed-typing";
export const JOINED_GALLERY_ORDER_NOTICE =
  "In a shared script, a picture can only move among the pictures of its own joined beat. Split the beats apart to move it further.";

export function sharedCommandRefusalNotice(notices: Pick<NoticePort, "show">): NonNullable<SharedSessionPorts["refused"]> {
  return reason => {
    notices.show(reason === NATIVE_REMOVED_TYPING ? "Typing was discarded because a peer removed this beat."
      : reason === NATIVE_GALLERY_ORDER ? JOINED_GALLERY_ORDER_NOTICE
      : reason === GALLERY_JOIN_REFUSALS.items || reason === GALLERY_JOIN_REFUSALS.links
        || reason === SHARED_SESSION_DISABLED.moves || reason === VIEWER_READ_ONLY ? reason : reason === REWRITE_CELL_CHANGED ? "This line changed. Try replacing again."
      : "This is not available in a shared session yet.", "warn");
  };
}

export function sharedCommandReport(notices: Pick<NoticePort, "show">, report: (outcome: CommandOutcome) => void): (outcome: CommandOutcome) => void {
  const refuse = sharedCommandRefusalNotice(notices);
  return outcome => {
    if (outcome.kind !== "rejected") { report(outcome); return; }
    if (!outcome.notified) refuse(outcome.reason);
  };
}

export function sharedCommandGuard(shared: () => boolean, notices: Pick<NoticePort, "show">): SharedCommandGuard {
  const refuse = sharedCommandRefusalNotice(notices);
  return { refuseUnsupported: () => {
    if (!shared()) return false;
    refuse("not shared");
    return true;
  } };
}
