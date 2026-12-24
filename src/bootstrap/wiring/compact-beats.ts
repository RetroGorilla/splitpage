import type { ActionDefinition } from "../../application/actions.ts";
import { compactBeatsActions as definitions } from "../../features/compact-beats/actions.ts";
import { createCompactBeats } from "../../features/compact-beats/compact-beats.ts";
import type { CompactBeatsMount } from "../../features/compact-beats/compact-beats.ts";
import { owned } from "../../features/routing/owned.ts";
import { withBeatSlide } from "../../features/rows/row-motion.ts";
import { changes } from "./ports/preferences.ts";
import { screen } from "./ports/screen.ts";
import { preferences } from "./preferences-owner.ts";
import { holdScriptPlace, putScriptPlace } from "./side-panels.ts";

const compactBeats = owned<CompactBeatsMount>();

export function mountCompactBeatsFeature(): CompactBeatsMount {
  return compactBeats.replace(() => createCompactBeats(document, {
    preferences: {
      compactBeats: () => preferences().compactBeats(),
      setCompactBeats: (on) => { preferences().setCompactBeats(on); }
    },
    changes,
    holdPlace: holdScriptPlace,
    slide: (paint) => {
      withBeatSlide(document.getElementById("rows"), () => { paint(); return putScriptPlace(); });
    }
  }));
}

export const stopCompactBeatsFeature = compactBeats.stop;

export function compactBeatsActions(): ActionDefinition[] {
  return definitions(compactBeats.owner, screen);
}
