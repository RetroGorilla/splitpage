import type { PreferenceChanges, Preferences } from "../../application/preferences/preferences.ts";

export interface ScriptLine {
  readonly el: Element;
  readonly y: number;
  readonly frac: number;
}

export interface CompactBeatsPorts {
  readonly preferences: Pick<Preferences, "compactBeats" | "setCompactBeats">;
  readonly changes: PreferenceChanges;
  readonly holdPlace: (line: ScriptLine | null) => void;
  readonly slide: (paint: () => void) => void;
}
