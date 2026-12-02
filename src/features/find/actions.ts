import type { ActionDefinition } from "../../application/actions.ts";
import { availableUnless, everyOverlayBut } from "../../application/screen.ts";
import type { FindActionPorts, FindControls } from "./ports.ts";

export function findActions(current: () => FindControls | null, ports: FindActionPorts): ActionDefinition[] {
  return [{
    id: "find",
    label: "Find & replace",
    group: "This document",
    icon: "i-find",
    keys: ["mod+f", "mod+shift+f", "mod+alt+f", "mod+alt+shift+f"],
    words: "search replace look for",
    availability: () => current() ? availableUnless(["loading", ...everyOverlayBut("launcher").filter((overlay) => overlay !== "prompter" && !(overlay === "writer" && ports.flowWriterOpen?.()))], ports.screen()) : { enabled: false },
    run: (source, input) => {
      if (input === "close") { current()?.closeFindBar(); return; }
      if (!ports.screen().prompter) ports.closeWorkspace();
      const field = document.getElementById("find-input");
      if (source === "shortcut" && ports.flags.findOpen() && field instanceof HTMLInputElement) { field.focus(); field.select(); }
      else current()?.openFindBar();
    }
  }];
}
