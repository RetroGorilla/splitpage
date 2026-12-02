import type { ActionDefinition } from "../../application/actions.ts";
import { renderProduction } from "../../application/tag-panel-commands.ts";
import type { WorkspaceId } from "../../application/workspace.ts";
import type { DocumentView } from "../../application/session/document-session.ts";
import { flowStepActions } from "../../features/title/actions.ts";
import type { FlowSegPorts } from "../../features/title/flow-seg.ts";
import { actions } from "./ports/actions.ts";
import { documentReader } from "./ports/document.ts";
import { sidePanels } from "./ports/panels.ts";
import { preferenceValues } from "./ports/preferences.ts";
import { production, tagPanelState } from "./ports/production.ts";
import { screen } from "./ports/screen.ts";
import { workspace, workspacePort } from "./ports/workspace.ts";
import { viewFlags } from "./preferences-owner.ts";
import { writerControls } from "./writer.ts";

const PRODUCTION_PANEL = "production-panel";
const POST_CATEGORIES: readonly string[] = ["vfx", "sound"];
const POST_GROUPING = "cat";

function productionShown(): boolean {
  const panel = document.getElementById(PRODUCTION_PANEL);
  return panel !== null && !panel.hidden;
}

function preferredGrouping(): string {
  return preferenceValues.panelGrouping("production") || "prep";
}

function focusPostGroup(): void {
  const list = document.getElementById("production-list");
  const dot = list?.querySelector<HTMLElement>(POST_CATEGORIES.map(cat => '.tag-group-head .tag-cat-dot[data-tag-cat="' + cat + '"]').join(", "));
  dot?.closest(".tag-group")?.scrollIntoView({ block: "start" });
}

export function showFlowStep(step: WorkspaceId): void {
  if (viewFlags().writerOpen()) writerControls()?.closeWriter();
  if (step === "split") {
    workspace().set("split");
    if (productionShown()) sidePanels().close(PRODUCTION_PANEL);
    return;
  }
  if (!productionShown()) actions.invoke("panel-production", "button");
  if (!productionShown()) return;
  workspace().set(step);
  tagPanelState.setProductionGroupBy(step === "post" ? POST_GROUPING : preferredGrouping());
  renderProduction();
  if (step === "post") focusPostGroup();
}

export function closeProductionPanel(id: string): void {
  if (id === PRODUCTION_PANEL && workspace().stored() === "post") showFlowStep("production");
  else sidePanels().close(id);
}

export function postItemCount(): number {
  const doc = documentReader.current();
  if (!doc) return 0;
  const entries = production.entries as (doc: DocumentView) => ReturnType<typeof production.entries>;
  return entries(doc).filter(entry => POST_CATEGORIES.includes(entry.cat.id)).length;
}

export function flowSegPorts(): FlowSegPorts {
  return {
    workspace: workspacePort,
    actions,
    postCount: postItemCount,
    onDocumentChange: (listener) => documentReader.onChange(() => { listener(); })
  };
}

export function flowActions(): ActionDefinition[] {
  return flowStepActions(showFlowStep, screen);
}
