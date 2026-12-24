import { EDITED_WHILE_RESTORING_NOTICE, KEPT_NOTICE } from "./draft-restore.ts";
import { wordsLeftNotice } from "../editing/open-boxes.ts";
import type { DraftRestoreOutcome } from "./draft-restore.ts";
import type { DraftsPorts } from "./drafts-ports.ts";

const LATER = "start Splitpage again to restore the changes from the last session. They have been kept";

export function createKeptDraft(live: () => Pick<DraftsPorts, "notices" | "writeOpenBoxes" | "openBoxNames">) {
  function afterEdit(says = EDITED_WHILE_RESTORING_NOTICE): DraftRestoreOutcome {
    live().notices.show(says, "warn", true);
    return "kept-after-edit";
  }

  return Object.freeze({
    forNextLaunch: function (): DraftRestoreOutcome {
      live().notices.show(KEPT_NOTICE, "warn", true);
      return "kept";
    },
    afterEdit: () => afterEdit(),
    whileBoxesHoldWords: function (): DraftRestoreOutcome | null {
      return live().writeOpenBoxes() ? null : afterEdit(wordsLeftNotice(live().openBoxNames(), LATER));
    }
  });
}
