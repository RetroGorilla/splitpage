import { owned } from "../../features/routing/owned.ts";
import { onBeforePaint, startRowsRender } from "../../features/rows/render.ts";
import { endRowSlide } from "../../features/rows/row-slide.ts";
import { beatDropForReference } from "../../features/rows/beats.ts";
import { sceneUiForReference } from "../../features/rows/scene-controls.ts";
import { readTimeEditing } from "../../features/rows/read-time.ts";
import { editedTagForReference } from "../../features/tags/plain-tags.ts";
import type { RowsRenderPorts } from "../../features/rows/render-ports.ts";
import { rememberCellSelection } from "../../features/common/cell-selection.ts";
import type { ShotHiding } from "../../application/shot-hiding.ts";
import { documentReader, peerProjection } from "./ports/document.ts";
import { edits, renderEditing, renderDraft, renderUndo } from "./ports/editing.ts";
import { text, video } from "./ports/text.ts";
import { notices } from "./ports/effects.ts";
import { pictures } from "./ports/pictures.ts";
import { renderPreferences, tagView } from "./ports/preferences.ts";
import { actions } from "./ports/actions.ts";
import { personColors } from "./ports/person-colors.ts";
import { renderDeletes, renderProduction, tagPanelState } from "./ports/production.ts";
import { ids } from "./ports/identity.ts";
import { shotHiding } from "./shot-hiding.ts";
import { rowDrag, sceneView } from "./editor-owners.ts";
import { claimAppScroll } from "./follow-typed-caret.ts";
import { tagGhost, updateTagGhost } from "../../features/tags/production-tags.ts";
import { sharedMediaCaption } from "./ports/shared-media.ts";

declare const SPLITPAGE_TEST_HOOKS: boolean | undefined;

const render = owned<ReturnType<typeof startRowsRender>>();

const readingPlace: RowsRenderPorts["readingPlace"] = {
  paintMovedPage(): void {
    claimAppScroll(document.scrollingElement || document.documentElement, true);
    if (tagGhost?.cellEl.contains(window.getSelection()?.focusNode ?? null)) updateTagGhost(tagGhost.cellEl);
  }
};

function caretBeat(): string | null {
  const active = document.activeElement, selection = renderEditing.selection(), cell = active?.closest("#rows .cell-editable");
  if (cell) rememberCellSelection(selection, cell);
  // why: only a script cell, Find and the command menu give the caret back in the beat that is left
  else if (!active?.closest("#findbar, #cmdk")) return null;
  return selection.snapshot()?.selection.rowId === shotHiding().inUse() ? selection.resolve()?.rowId ?? null : null;
}

const shotGroups: Pick<ShotHiding, "groups"> = {
  groups: rows => {
    shotHiding().useAfterRemoval(caretBeat);
    return shotHiding().groups(rows);
  }
};

export function mountRowsRenderFeature() {
  return render.replace(() => {
    const ports: RowsRenderPorts = {
      document: documentReader, edits, text, video, sharedMedia: sharedMediaCaption, editing: renderEditing, draft: renderDraft,
      undo: renderUndo, hiding: () => shotGroups, scenes: sceneView, pictures, personColors,
      preferences: renderPreferences, view: tagView, readingPlace, notices, actions,
      deletes: renderDeletes, peer: peerProjection, tagPanel: tagPanelState, ids, production: renderProduction
    };
    if (typeof SPLITPAGE_TEST_HOOKS === "undefined" || SPLITPAGE_TEST_HOOKS) {
      return startRowsRender(ports, () => ({
        draggedBeats: rowDrag().draggingIds(), lengthBeat: readTimeEditing(), tagDraft: editedTagForReference(),
        linkCell: renderEditing.selection().heldLink()?.cell ?? null,
        beatDrop: beatDropForReference(), scene: sceneUiForReference()
      }));
    }
    return startRowsRender(ports);
  }, control => [
    () => endRowSlide,
    () => onBeforePaint(endRowSlide),
    () => sceneView().subscribe(control.render),
    () => documentReader.onReplaced(() => sceneView().reset())
  ]);
}

export const stopRowsRenderFeature = render.stop;
export const currentRowsRender = render.owner;
