import type { ActionDefinition } from "../../application/actions.ts";
import type { ScreenState } from "../../application/screen.ts";
import { EVERY_OVERLAY, availableUnless, firstRefusal } from "../../application/screen.ts";
import type { SidekickControl } from "./ports.ts";

export function sidekickActions(current: () => SidekickControl | null, screen: () => ScreenState): ActionDefinition[] {
  return [{
    id: "panel-beat",
    label: "Beat & comments",
    group: "View",
    icon: "i-panel",
    words: "beat sidekick inspector current beat details comments show hide toggle",
    availability: () => {
      if (!current()) return { enabled: false };
      const overlays = EVERY_OVERLAY.filter(overlay => overlay !== "writer");
      const availability = firstRefusal(availableUnless(["loading"], screen()), availableUnless(overlays, screen()));
      return document.getElementById("btn-sidekick") ? availability : { ...availability, visible: false };
    },
    run: () => { current()?.toggle(); }
  }];
}
