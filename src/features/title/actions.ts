import type { ActionDefinition } from "../../application/actions.ts";
import type { ScreenState } from "../../application/screen.ts";
import { firstRefusal, availableUnless, everyOverlayBut } from "../../application/screen.ts";
import type { WorkspaceId } from "../../application/workspace.ts";
import type { DocumentChromeControl } from "./ports.ts";

export function flowStepActions(show: (step: WorkspaceId) => void, screen: () => ScreenState): ActionDefinition[] {
  function step(id: string, label: string, buttonId: string, icon: string, words: string, target: WorkspaceId, listed = true): ActionDefinition {
    return {
      id,
      label,
      group: "View",
      icon,
      words,
      availability: () => {
        const availability = availableUnless(["loading", ...everyOverlayBut("writer")], screen());
        return listed && document.getElementById(buttonId) ? availability : { ...availability, visible: false };
      },
      run: () => { show(target); }
    };
  }
  return [
    step("split", "Split", "btn-split", "i-panel", "split script visual audio columns side by side table edit", "split"),
    step("workspace-production", "Production", "btn-production", "i-tag", "production props locations cast gear b-roll", "production", false),
    step("workspace-post", "Post", "btn-post", "i-play", "post production edit vfx graphics music sound effects assets", "post")
  ];
}

export function targetActions(current: () => Pick<DocumentChromeControl, "promptForTarget">, screen: () => ScreenState): ActionDefinition[] {
  function loaded(own: ReturnType<typeof availableUnless>) {
    return firstRefusal(availableUnless(["loading"], screen()), own);
  }
  return [
    {
      id: "set-target",
      label: "Set target length…",
      group: "This document",
      icon: "i-clock",
      words: "target length goal duration aim runtime running time clock back timing over under minutes",
      availability: () => loaded({ enabled: true }),
      run: () => { current().promptForTarget(); }
    }
  ];
}
