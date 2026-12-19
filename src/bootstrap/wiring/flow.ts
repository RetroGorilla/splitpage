import type { ActionDefinition } from "../../application/actions.ts";
import type { WorkspaceId } from "../../application/workspace.ts";
import type { DocumentView } from "../../application/session/document-session.ts";
import { isPlaceCategory } from "../../core/production/places.ts";
import { flowStepActions } from "../../features/title/actions.ts";
import type { FlowSegPorts } from "../../features/title/flow-seg.ts";
import { actions } from "./ports/actions.ts";
import { documentReader } from "./ports/document.ts";
import { production } from "./ports/production.ts";
import { screen } from "./ports/screen.ts";
import { closeWorkspace, openWorkspace, workspacePort } from "./ports/workspace.ts";
import { viewFlags } from "./preferences-owner.ts";
import { prompterControls } from "./prompter.ts";
import { writerControls } from "./writer.ts";

const POST_CATEGORIES: readonly string[] = ["vfx", "sound"];

export function showFlowStep(step: WorkspaceId): void {
  if (step !== "split") {
    openWorkspace(step);
    return;
  }
  if (viewFlags().writerOpen()) writerControls()?.closeWriter();
  closeWorkspace();
}

export function postItemCount(): number {
  const doc = documentReader.current();
  if (!doc) return 0;
  const entries = production.entries as (doc: DocumentView) => ReturnType<typeof production.entries>;
  return entries(doc).filter(entry => POST_CATEGORIES.includes(entry.cat.id))
    .reduce((count, entry) => count + (isPlaceCategory(entry.cat.id) ? Math.max(1, entry.mentions.length) : 1), 0);
}

export function flowSegPorts(): FlowSegPorts {
  return {
    workspace: workspacePort,
    actions,
    postCount: postItemCount,
    onDocumentChange: (listener) => documentReader.onChange(() => { listener(); }),
    presenting: {
      isOpen: () => prompterControls()?.isOpen() ?? false,
      onChange: (listener) => prompterControls()?.onViewChange(listener) ?? (() => {}),
      close: () => { prompterControls()?.closePrompter(); }
    }
  };
}

export function flowActions(): ActionDefinition[] {
  return flowStepActions(showFlowStep, screen);
}
