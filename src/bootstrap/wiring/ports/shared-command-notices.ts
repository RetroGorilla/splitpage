import type { NoticePort } from "../../../application/effects/ports.ts";
import type { SharedSessionPorts } from "../../../application/session/shared-session.ts";
import type { SharedCommandGuard } from "../../../application/session/document-edits.ts";
import type { CommandOutcome } from "../../../application/session/document-session.ts";
import { VIEWER_READ_ONLY } from "../../../application/collaboration/state.ts";
import { SHARED_SESSION_DISABLED } from "../../../application/session/ports.ts";
import { NAMED_PICTURE_GONE } from "../../../application/commands/comments.ts";
import { REWRITE_CELL_CHANGED } from "../../../application/commands/document-edit.ts";
import { GALLERY_JOIN_REFUSALS } from "../../../core/document/gallery.ts";
import { FLOW_REFUSALS } from "../../../core/flow/flow.ts";
import { TAG_RENAME_REFUSALS } from "../../../core/production/tag-rename.ts";

export const NATIVE_REMOVED_TYPING = "native-removed-typing";
export const NATIVE_SPLIT_TYPING = "native-split-typing";

const PLAIN_REFUSALS: ReadonlySet<string> = new Set([
  ...Object.values(GALLERY_JOIN_REFUSALS), ...Object.values(FLOW_REFUSALS), ...Object.values(TAG_RENAME_REFUSALS),
  SHARED_SESSION_DISABLED.moves, VIEWER_READ_ONLY, NAMED_PICTURE_GONE
]);

export function sharedCommandRefusalNotice(
  notices: Pick<NoticePort, "show">,
  isShared: () => boolean = () => true
): NonNullable<SharedSessionPorts["refused"]> {
  return reason => {
    if (reason === "native-selection-stale" || reason === "native-input-pending") {
      console.warn("Editor input refused", reason);
      notices.show(reason === "native-selection-stale"
        ? "The editor lost your place. Click where you want to edit and try again."
        : "An edit is still in progress. Finish it before trying again.", "warn");
      return;
    }
    notices.show(reason === NATIVE_REMOVED_TYPING ? "Typing was discarded because a peer removed this beat."
      : reason === NATIVE_SPLIT_TYPING ? "Typing was discarded because a peer split this beat."
      : PLAIN_REFUSALS.has(reason) ? reason : reason === REWRITE_CELL_CHANGED ? "This line changed. Try replacing again."
      : reason.startsWith("legacy session only: ") || !isShared() ? "This action is not available here yet."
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

export function sharedCommandGuard(
  active: () => boolean,
  notices: Pick<NoticePort, "show">,
  isShared: () => boolean = active
): SharedCommandGuard {
  const refuse = sharedCommandRefusalNotice(notices);
  return { refuseUnsupported: () => {
    if (!active()) return false;
    if (isShared()) refuse("not shared");
    else notices.show("This action is not available here yet.", "warn");
    return true;
  } };
}
