import { NO_DESTINATION } from "../transitions/ports.ts";
import type { ValidatedDocument } from "../../core/document/validated.ts";
import { draftMigrate, hasHeader } from "./draft-restore.ts";
import type { DraftCopy, DraftRestoreOutcome, HeaderedDraft, TakenOrigin } from "./draft-restore.ts";
import type { DraftsPorts } from "./drafts-ports.ts";

type UnsavedCopyPorts = Pick<DraftsPorts, "entry" | "identity" | "notices" | "resetProductionPanel" | "session" | "transitions">;

export function createUnsavedCopies(live: () => UnsavedCopyPorts, started: () => boolean) {
  function adopt(mine: ValidatedDocument, detached: boolean, writtenOut: boolean, keep?: string): Promise<boolean> {
    const ports = live();
    ports.resetProductionPanel();
    const arrived = ports.transitions.recover({
      from: { document: mine },
      reason: "recoverDraftAsUnsavedCopy: a copy with no home has no ancestor",
      destination: NO_DESTINATION,
      baseline: null,
      detached,
      writtenOut,
      keep,
      carry: true
    });
    if (arrived.forkedFrom) ports.identity.copyHistory(arrived.forkedFrom, arrived.document.docId);
    ports.identity.sync();
    ports.session.noteAbsorbedDirty("recovery");
    return arrived.kept;
  }

  return Object.freeze({
    recover: function (draft: HeaderedDraft, copy: DraftCopy, mine: ValidatedDocument): DraftRestoreOutcome {
      const origin: TakenOrigin = draft.header.origin || {};
      const wasUntitled = origin.kind === "untitled";
      void adopt(mine, !wasUntitled, wasUntitled ? !!draft.header.docIdWrittenOut : false);
      live().notices.show(copy.notice, "warn", true);
      return copy.outcome;
    },
    open: function (doc: ValidatedDocument, keepLabel: string, notice: string): void {
      void adopt(doc, true, false, keepLabel).then(function (kept) {
        if (started()) live().notices.show(notice + (kept ? " The script before is in Version history." : ""), "warn", true);
      });
    }
  });
}
