import { startPlainTags as mountPlainTags } from "../../features/tags/plain-tags.ts";
import type { PlainTagControl, PlainTagMount, PlainTagPorts } from "../../features/tags/ports.ts";
import { owned } from "../../features/routing/owned.ts";
import { openBoxes } from "./save-owners.ts";
import { documentReader as portDocument } from "./ports/document.ts";
import { cells as portCells, undoControl, wholeFieldText } from "./ports/editing.ts";
import { text as portText } from "./ports/text.ts";
import { panelControl } from "./ports/panels.ts";
import { notices } from "./ports/effects.ts";
import { sharedRecordCommands } from "./ports/shared-commands.ts";
import { renameEditedOccurrence } from "../../features/tags/panels.ts";
import { currentRowsRender } from "./render.ts";
import { liveSession, projectedSession, sharedSession } from "./session-owner.ts";
import { cellEditing, paintGuard } from "./editor-owners.ts";
import { activeBackend, changeSharedTag, tagNativeVisual } from "./shared-session.ts";
import { productionOwner } from "./ports/production.ts";
import { sharedCommandGuard } from "./ports/shared-command-notices.ts";
import { changeTagOccurrence, countPhraseMatches, tagEveryMention, tagOneOccurrence } from "../../features/tags/production-tags.ts";

const plainTags = owned<PlainTagMount>();

export function mountPlainTagsFeature(): PlainTagMount {
  return plainTags.replace(() => {
    const ports: PlainTagPorts = {
      document: portDocument, cells: { open: portCells.open, edit: (cell, change) => cellEditing().edit(cell, change, activeBackend()?.tagCell) }, undo: undoControl, text: portText, panels: panelControl,
      production: productionOwner, sharedCommands: sharedCommandGuard(sharedSession, notices), shared: sharedSession, openShared: tagNativeVisual,
      nativeChange: projectedSession, changeShared: changeSharedTag,
      labels: { count: countPhraseMatches, everywhere: tagEveryMention, occurrence: tagOneOccurrence, change: changeTagOccurrence },
      occurrence: {
        rename: renameEditedOccurrence,
        keepShared: (tag, occurrence) => {
          const keep = () => sharedRecordCommands.native?.()?.keepTagOccurrence(tag, occurrence) ?? null;
          return !sharedSession() && (tag.cat === "sound" || tag.cat === "vfx") ? paintGuard().whileShown(keep) : keep();
        },
        follow: (rowId, field, from, to) => sharedSession() ? activeBackend()?.followWords?.(rowId, field, from, to) ?? null : null,
        composed: () => { activeBackend()?.publishHeld?.(); },
        commit: wholeFieldText.commit,
        session: { epoch: () => liveSession().epoch(), subscribe: listener => liveSession().subscribe(listener) },
        repaint: () => { currentRowsRender()?.render(); },
        notices
      }
    };
    return mountPlainTags(ports);
  }, owner => [() => openBoxes.add(owner.boxes)]);
}

export const stopPlainTagsFeature = plainTags.stop;

export const currentPlainTags: () => PlainTagControl | null = plainTags.owner;

export function finishRuledTagEdit(): void {
  currentPlainTags()?.finishOccurrenceDraft();
}
