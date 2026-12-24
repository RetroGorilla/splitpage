import { EDITED_WHILE_RESTORING_NOTICE, KEPT_NOTICE } from "./draft-restore.ts";
import { wordsLeftNotice } from "../editing/open-boxes.ts";
import type { DraftRestoreOutcome } from "./draft-restore.ts";
import type { DraftsPorts } from "./drafts-ports.ts";
import type { OpeningProtection } from "../transitions/ports.ts";
import { projectReadAdmission } from "../transitions/opening-ticket.ts";

const LATER = "start Splitpage again to restore the changes from the last session. They have been kept";

export function createKeptDraft(live: () => Pick<DraftsPorts, "notices" | "writeOpenBoxes" | "openBoxNames" | "entryCapability" | "recovery" | "settleInput">) {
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

  function refusal(protect: OpeningProtection): DraftRestoreOutcome | null {
    if (protect() === "superseded") return forNextLaunch();
    if (!live().entryCapability.drafts().allowed) return "kept";
    const held = whileBoxesHoldWords();
    if (held) return held;
    const changed = protect();
    if (changed === "superseded") return forNextLaunch();
    return live().settleInput?.() || changed === "edited" ? afterEdit() : null;
  }

  function read(protect: OpeningProtection) {
    const admission = projectReadAdmission(() => live().recovery.bytesRead("automatic"));
    const permitted = () => protect() === null && live().entryCapability.drafts().allowed;
    return {
      afterRead: () => admission.admit(permitted),
      refusal: () => admission.current() ? refusal(protect) : forNextLaunch()
    };
  }

  return Object.freeze({ forNextLaunch, whileBoxesHoldWords, refusal, read });
}
