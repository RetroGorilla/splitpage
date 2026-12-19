import type { ActionDefinition } from "../../application/actions.ts";
import { jumpToComment, openCommentsPanel } from "../../features/comments/comments.ts";
import { owned } from "../../features/routing/owned.ts";
import { sidekickActions as definitions } from "../../features/sidekick/actions.ts";
import { startSidekick } from "../../features/sidekick/mount.ts";
import type { SidekickMount } from "../../features/sidekick/ports.ts";
import { productionFootage } from "./broll.ts";
import { showFlowStep } from "./flow.ts";
import { openWorkspace, openWorkspaceInspector } from "./ports/workspace.ts";
import { actions, runFromButton } from "./ports/actions.ts";
import { documentReader } from "./ports/document.ts";
import { focus } from "./ports/editing.ts";
import { panelControl } from "./ports/panels.ts";
import { production } from "./ports/production.ts";
import { screen } from "./ports/screen.ts";

const sidekick = owned<SidekickMount>();
const POST_KEY = /^(\[")?(vfx|sound) /;

export function mountSidekickFeature(): SidekickMount {
  return sidekick.replace(() => startSidekick(window, {
    document: documentReader,
    focus,
    production,
    footage: productionFootage,
    panels: { open: panelControl.open, close: panelControl.close },
    openWorkspace: showFlowStep,
    openComments: openCommentsPanel,
    showComment: (id) => { jumpToComment(id); },
    openBroll: () => { openWorkspace("production", "broll"); },
    openShot: (id) => {
      openWorkspace("production", "broll");
      openWorkspaceInspector(id);
    },
    revealTag: (_rowId, key) => {
      openWorkspace(POST_KEY.test(key) ? "post" : "production");
      openWorkspaceInspector(key);
    },
    revealRow: (rowId) => { actions.invoke("reveal-row", "button", rowId); },
    runFromButton
  }));
}

export const stopSidekickFeature = sidekick.stop;

export function sidekickActions(): ActionDefinition[] {
  return definitions(sidekick.owner, screen);
}
