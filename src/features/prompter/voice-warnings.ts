const DESKTOP_VOICE_WARNINGS: Record<string, (mic: string) => string> = {
  "no-signal": function (mic) {
    return "Windows isn't hearing " + (mic || "the microphone") +
      " — check it's plugged in, and that Settings › Privacy & security › Microphone lets desktop apps use it.";
  },
  "no-words": function (mic) {
    return "Nothing heard from " + (mic || "the microphone") + " yet — check that it's the microphone you're speaking into.";
  },
  "too-quiet": function (mic) {
    return "Speak up a little, or move closer to " + (mic || "the microphone") + ".";
  },
  "too-noisy": function () {
    return "It's noisy here — Follow My Voice may lose its place.";
  },
  "blocked-all": function () {
    return "Windows is blocking apps from using the microphone — turn on Settings › Privacy & security › Microphone.";
  },
  "blocked-desktop": function () {
    return "Windows is blocking desktop apps from using the microphone — turn on Settings › Privacy & security › Microphone › Let desktop apps access your microphone.";
  }
};
const CLEARABLE_VOICE_WARNINGS = ["no-signal", "no-words", "too-quiet", "blocked-all", "blocked-desktop"];
const MISSED_PHRASES_SHOWN = 3;

export const VOICE_NOT_MATCHING = "Hearing you, but not finding those words near the reading line.";

export function voiceWarningText(code: string | undefined, mic: string): string | null {
  const warning = DESKTOP_VOICE_WARNINGS[code as string];
  return warning ? warning(mic) : null;
}

export function isClearableVoiceWarning(text: string | null, mic: string): boolean {
  return CLEARABLE_VOICE_WARNINGS.some((code) => text === voiceWarningText(code, mic));
}

// why: -1 marks a phrase already followed from its interim guess, so its settled text is not counted as missed
export function missedPhrases(count: number, moved: boolean, settled: boolean): number {
  return (moved ? -1 : count) + (settled ? 1 : 0);
}

export function voicePhrasesMissed(count: number): boolean {
  return count >= MISSED_PHRASES_SHOWN;
}
