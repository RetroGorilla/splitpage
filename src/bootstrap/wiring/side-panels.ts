import { SIDE_PANEL_IDS, sidekickCap } from "../../application/preferences/panel-widths.ts";
import { createSidePanels } from "../../features/panels/side-panels.ts";
import { startSidePanels } from "./ports/panels.ts";
import { panelWidths } from "./preferences-owner.ts";
import { mountScriptPlace } from "../../features/panels/script-place.ts";
import { owned } from "../../features/routing/owned.ts";
import { newTabControls } from "./newtab.ts";
import { closeWorkspace } from "./ports/workspace.ts";

const scriptPlace = owned<ReturnType<typeof mountScriptPlace>>();

export function mountScriptPlaceFeature(): ReturnType<typeof mountScriptPlace> {
  return scriptPlace.replace(() => mountScriptPlace(window));
}

export function releaseScriptPlace(): void {
  scriptPlace.owner()?.releaseScriptPlace();
}

export const holdScriptPlace: ReturnType<typeof mountScriptPlace>["holdScriptPlace"] = (line) => {
  scriptPlace.owner()?.holdScriptPlace(line);
};

export function putScriptPlace(): Element | null {
  return scriptPlace.owner()?.putScriptPlace() ?? null;
}

export function keepScriptPlace(): () => void {
  return scriptPlace.owner()?.keepScriptPlace() ?? (() => {});
}

export function panelWidthNow(id: string): number {
  return sidekickCap(id, window.innerWidth, panelWidths().read(id));
}

const PANEL_BUTTONS: readonly (readonly [string, string])[] = [
  ["gear-panel", "btn-gear"],
  ["broll-panel", "btn-broll"],
  ["comments-panel", "btn-comments"]
];

let stopSidePanels: (() => void) | null = null;

export function mountSidePanelsFeature(): void {
  stopSidePanelsFeature();
  const panels = createSidePanels(document, {
    ids: SIDE_PANEL_IDS,
    buttons: PANEL_BUTTONS,
    readWidth: panelWidthNow,
    holdPlace: () => {
      closeWorkspace();
      scriptPlace.owner()?.holdScriptPlace();
    },
    opening: (open) => scriptPlace.owner()?.sidePanelOpening(open)
  });
  const stops = [
    startSidePanels(panels),
    panels.registerPage("newtab-page", () => { newTabControls()?.closeNewTabPage(); }),
    panels.registerPage("workspace", () => { closeWorkspace(); })
  ];
  stopSidePanels = () => {
    while (stops.length) stops.pop()?.();
  };
}

export function stopSidePanelsFeature(): void {
  const stop = stopSidePanels;
  stopSidePanels = null;
  stop?.();
}
