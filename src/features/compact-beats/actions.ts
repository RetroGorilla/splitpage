import type { ActionDefinition } from "../../application/actions.ts";
import { availableUnless } from "../../application/screen.ts";
import type { ScreenState } from "../../application/screen.ts";

export interface CompactBeatsControls {
  readonly on: () => boolean;
  readonly toggle: () => void;
}

export function compactBeatsActions(current: () => CompactBeatsControls | null, screen: () => ScreenState): ActionDefinition[] {
  return [
    {
      id: "toggle-compact-beats",
      label: "Compact beats",
      group: "View",
      icon: "i-compact",
      words: "compact dense tight spacing density small pictures more script on screen fit rows",
      availability: () => {
        const beats = current();
        return beats ? availableUnless(["loading", "dialog", "newtab"], screen(), beats.on()) : { enabled: false };
      },
      run: () => { current()?.toggle(); }
    }
  ];
}
