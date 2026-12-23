import { EDITED_WHILE_RESTORING_NOTICE, KEPT_NOTICE } from "./draft-restore.ts";
import type { DraftRestoreOutcome } from "./draft-restore.ts";
import type { DraftsPorts } from "./drafts-ports.ts";

export function createKeptDraft(live: () => Pick<DraftsPorts, "notices" | "writeOpenBoxes">) {
  function afterEdit(): DraftRestoreOutcome {
    live().notices.show(EDITED_WHILE_RESTORING_NOTICE, "warn", true);
    return "kept-after-edit";
  }

  return Object.freeze({
    forNextLaunch: function (): DraftRestoreOutcome {
      live().notices.show(KEPT_NOTICE, "warn", true);
      return "kept";
    },
    afterEdit,
    whileBoxesHoldWords: function (): DraftRestoreOutcome | null { return live().writeOpenBoxes() ? null : afterEdit(); }
  });
}
