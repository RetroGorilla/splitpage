import { EDITED_WHILE_RESTORING_NOTICE, KEPT_NOTICE } from "./draft-restore.ts";
import { wordsLeftNotice } from "../editing/open-boxes.ts";
import type { DraftRestoreOutcome } from "./draft-restore.ts";
import type { DraftsPorts } from "./drafts-ports.ts";
import type { OperationContext } from "../session/operation.ts";

const LATER = "start Splitpage again to restore the changes from the last session. They have been kept";

export function createKeptDraft(live: () => Pick<DraftsPorts, "notices" | "writeOpenBoxes" | "openBoxNames" | "recovery" | "entryCapability" | "settleInput" | "saves">) {
  function afterEdit(says = EDITED_WHILE_RESTORING_NOTICE): DraftRestoreOutcome {
    live().notices.show(says, "warn", true);
    return "kept-after-edit";
  }

  function forNextLaunch(): DraftRestoreOutcome {
    live().notices.show(KEPT_NOTICE, "warn", true);
    return "kept";
  }

  function whileBoxesHoldWords(): DraftRestoreOutcome | null {
    return live().writeOpenBoxes() ? null : afterEdit(wordsLeftNotice(live().openBoxNames(), LATER));
  }

  function afterWait(ctx: OperationContext, editsBefore: number): DraftRestoreOutcome | null {
    const current = live();
    if (!current.recovery.stillRestoring(ctx)) return forNextLaunch();
    if (!current.entryCapability.drafts().allowed) return "kept";
    const held = whileBoxesHoldWords();
    if (held) return held;
    return current.settleInput?.() || current.saves.editSeq() !== editsBefore ? afterEdit() : null;
  }

  return Object.freeze({
    forNextLaunch,
    afterEdit: () => afterEdit(),
    afterWait,
    whileBoxesHoldWords
  });
}
