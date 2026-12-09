import { startPlainTags as mountPlainTags } from "../../features/tags/plain-tags.ts";
import type { PlainTagControl, PlainTagMount, PlainTagPorts } from "../../features/tags/ports.ts";
import { owned } from "../../features/routing/owned.ts";
import { documentReader as portDocument } from "./ports/document.ts";
import { cells as portCells, undoControl, wholeFieldText } from "./ports/editing.ts";
import { text as portText } from "./ports/text.ts";
import { panelControl } from "./ports/panels.ts";
import { notices } from "./ports/effects.ts";
import { renameEditedOccurrence } from "../../features/tags/panels.ts";
import { currentRowsRender } from "./render.ts";

const plainTags = owned<PlainTagMount>();

export function mountPlainTagsFeature(): PlainTagMount {
  return plainTags.replace(() => {
    const ports: PlainTagPorts = {
      document: portDocument, cells: portCells, undo: undoControl, text: portText, panels: panelControl,
      occurrence: {
        rename: renameEditedOccurrence,
        commit: wholeFieldText.commit,
        repaint: () => { currentRowsRender()?.render(); },
        notices
      }
    };
    return mountPlainTags(ports);
  });
}

export const stopPlainTagsFeature = plainTags.stop;

export const currentPlainTags: () => PlainTagControl | null = plainTags.owner;
