import type { ActionDefinition } from "../../application/actions.ts";
import { EVERY_OVERLAY, availableUnless } from "../../application/screen.ts";
import type { ScreenState } from "../../application/screen.ts";
import type { NewTabMount } from "./ports.ts";

export function startScreenAction(current: () => Pick<NewTabMount, "openOverScript"> | null,
  ports: { readonly screen: () => ScreenState; readonly desktop: () => boolean }): ActionDefinition {
  return {
    id: "start-screen",
    label: "Start screen",
    group: "File",
    icon: "i-panel",
    words: "home shared scripts list layouts templates starters",
    availability: () => ({ ...(current() && !ports.desktop() ? availableUnless(["loading", ...EVERY_OVERLAY], ports.screen()) : { enabled: false }),
      visible: !ports.desktop() }),
    run: () => { current()?.openOverScript(); }
  };
}
