import { TAG_REFUSAL_NOTICE } from "./plain-tags.ts";
import type { ActionDefinition } from "../../application/actions.ts";
import type { ScreenState } from "../../application/screen.ts";
import { EVERY_OVERLAY, availableUnless, firstRefusal } from "../../application/screen.ts";
import type { SidePanels } from "../../application/side-panels.ts";
import type { PlainTagControl, TagPanelMount } from "./ports.ts";
import type { NoticePort } from "../../application/effects/ports.ts";
import { cleanMarks } from "../../core/text/runs.ts";

export function tagPanelActions(current: () => TagPanelMount | null, screen: () => ScreenState, panels: Pick<SidePanels, "close">): ActionDefinition[] {
  function panel(id: string, label: string, buttonId: string, panelId: string, words: string, open: (owner: TagPanelMount) => void, listed = true): ActionDefinition {
    return {
      id,
      label,
      group: "View",
      icon: "i-panel",
      words,
      availability: () => {
        if (!current()) return { enabled: false };
        const button = document.getElementById(buttonId);
        const availability = firstRefusal(availableUnless(["loading"], screen()), availableUnless(EVERY_OVERLAY, screen()));
        return listed && button !== null && !button.hidden ? availability : { ...availability, visible: false };
      },
      run: () => {
        const owner = current();
        if (!owner) return;
        const target = document.getElementById(panelId);
        if (target !== null && !target.hidden) panels.close(panelId);
        else open(owner);
      }
    };
  }
  return [
    panel("panel-production", "Production panel", "btn-production", "production-panel",
      "breakdown tags props locations cast show hide toggle", (owner) => { owner.openProductionPanel(); }, false),
    panel("panel-gear", "Gear panel", "btn-gear", "gear-panel",
      "gear equipment kit camera show hide toggle", (owner) => { owner.openGearPanel(); })
  ];
}

const SELECTED_WORDS_CELL = "#rows .cell-editable, .wr-flow-visual-text, #writer-doc .wr-beat";

function selectedWordsCell(): HTMLElement | null {
  const selection = window.getSelection();
  const node = selection?.rangeCount ? selection.getRangeAt(0).startContainer : null;
  const element = node ? (node.nodeType === 1 ? node as Element : node.parentElement) : null;
  return element?.closest<HTMLElement>(SELECTED_WORDS_CELL) ?? null;
}

export function tagComposerActions(current: () => PlainTagControl | null, notices: Pick<NoticePort, "show">): ActionDefinition[] {
  function openField(cell: HTMLElement | null): void {
    const owner = current();
    const caret = window.getSelection()?.isCollapsed === true;
    const refusal = owner && cell ? (caret ? owner.openWordAtCaret(cell) : owner.openField(cell)) : "elsewhere";
    if (refusal) notices.show(TAG_REFUSAL_NOTICE[refusal], "warn");
  }
  return [{
    id: "tag-selection",
    label: "Tag selection",
    group: "Open",
    availability: () => ({ enabled: true, visible: false }),
    run: (_source, input) => {
      if (typeof input === "object" && input !== null && "caret" in input) {
        if (!(input.caret instanceof HTMLElement)) throw new TypeError("tag-selection needs a caret cell");
        const marks = cleanMarks("marks" in input ? input.marks : {}, false);
        const owner = current();
        const refusal = owner ? owner.openAtCaret(input.caret, marks) : "elsewhere";
        if (refusal) notices.show(TAG_REFUSAL_NOTICE[refusal], "warn");
        return;
      }
      const cell = (input as { cell?: unknown } | null | undefined)?.cell;
      if (!(cell instanceof HTMLElement)) throw new TypeError("tag-selection needs the cell of the selected words");
      openField(cell);
    }
  }, {
    id: "tag-selected-words",
    label: "Tag the selected words",
    group: "Edit",
    icon: "i-tag",
    keys: ["mod+shift+l"],
    claimKeys: true,
    words: "tag label prop location cast gear item selection",
    availability: () => ({ enabled: current() !== null, visible: false }),
    run: () => { openField(selectedWordsCell()); }
  }];
}
