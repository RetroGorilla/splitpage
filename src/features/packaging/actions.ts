import type { ActionDefinition } from "../../application/actions.ts";
import type { ScreenState } from "../../application/screen.ts";
import { availableUnless, everyOverlayBut } from "../../application/screen.ts";

export function packagingStepActions(show: () => void, screen: () => ScreenState): ActionDefinition[] {
  return [{
    id: "workspace-packaging",
    label: "Packaging",
    group: "View",
    icon: "i-package",
    words: "packaging thumbnails thumbnail titles title youtube click pair compare markup publish kit description chapters credits",
    availability: () => {
      const availability = availableUnless(["loading", ...everyOverlayBut("writer")], screen());
      return document.getElementById("btn-packaging") ? availability : { ...availability, visible: false };
    },
    run: () => { show(); }
  }];
}
