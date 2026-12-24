import { startLocalMerge as mountMergeReview } from "../../features/merge/local-merge.ts";
import type { MergeReviewControl, MergeReviewMount, MergeReviewPorts } from "../../features/merge/ports.ts";
import { owned } from "../../features/routing/owned.ts";
import { parseProjectFileState } from "../../adapters/formats/project-file.ts";
import { localFileAccess } from "../../adapters/files/local-files.ts";
import { sessionMergePorts, textMergeContext } from "./session-merge.ts";
import { mergeIncoming } from "../../application/session/merge-incoming.ts";
import { migrateRows } from "../document-ports.ts";
import { applyStashedWork } from "./recovery-owners.ts";
import { mergeStates } from "./document-merge.ts";
import { mergeBase } from "./session-owner.ts";
import { cellOf } from "../richtext.ts";
import { documentReader as portDocument } from "./ports/document.ts";
import { homes as portHomes, place as portPlace } from "./ports/location.ts";
import { pictures as portPictures } from "./ports/pictures.ts";
import { fileConflicts as portFileConflicts } from "./ports/saving.ts";
import { text as portText } from "./ports/text.ts";
import { capabilities as portCapabilities, entryCapabilities } from "./ports/capabilities.ts";
import { notices as portNotices } from "./ports/effects.ts";
import { openBoxNames, writeOpenBoxes } from "./ports/open-boxes.ts";

const mergeReview = owned<MergeReviewMount>();

function mergeReviewPorts(): MergeReviewPorts {
  return {
    capability: portCapabilities,
    entryCapability: entryCapabilities,
    notices: portNotices,
    document: portDocument,
    writeOpenBoxes,
    openBoxNames,
    session: { mergeBase: () => mergeBase() },
    place: portPlace,
    homes: portHomes,
    conflicts: portFileConflicts,
    pictures: portPictures,
    text: portText,
    entry: { migrate: (raw) => migrateRows(raw), cell: cellOf },
    files: {
      parse: (file, opts) => parseProjectFileState(file as Parameters<typeof parseProjectFileState>[0], opts),
      read: localFileAccess(window).read
    },
    recovery: { applyStashedWork: applyStashedWork },
    merge: {
      preview: (input) => {
        const session = sessionMergePorts();
        return mergeIncoming(input, session.isDocument, { entry: session.entry, cells: session.cells, merge: mergeStates });
      }
    },
    textMergeContext: (base, mine, theirs) => textMergeContext(base, mine, theirs)
  };
}

export function mountMergeReviewFeature(): MergeReviewMount {
  return mergeReview.replace(() => mountMergeReview(mergeReviewPorts()));
}

export const stopMergeReviewFeature = mergeReview.stop;

export const currentMergeReview: () => MergeReviewControl | null = mergeReview.owner;

export function offerFileMerge(currentFile: Parameters<MergeReviewControl["offer"]>[0], home: Parameters<MergeReviewControl["offer"]>[1]): Promise<void> {
  return mergeReview.owner()?.offer(currentFile, home) ?? Promise.resolve();
}

export function resetMergeOffer(): void {
  mergeReview.owner()?.reset();
}
