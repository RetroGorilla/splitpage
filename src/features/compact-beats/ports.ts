import type { PreferenceChanges, Preferences } from "../../application/preferences/preferences.ts";
import type { ScriptPlace } from "../common/keep-place.ts";

export interface CompactBeatsPorts {
  readonly preferences: Pick<Preferences, "compactBeats" | "setCompactBeats">;
  readonly changes: PreferenceChanges;
  readonly holdPlace: (line: ScriptPlace | null) => void;
  readonly slide: (paint: () => void) => void;
}
