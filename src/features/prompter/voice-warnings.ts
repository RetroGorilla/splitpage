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
// why: in a noisy room the recogniser sends guesses, about four a second, and never settles a phrase to count
const MISSED_RESULTS_SHOWN = 16;

export const VOICE_NOT_MATCHING = "Hearing you, but not finding those words near the reading line.";

export function voiceWarningText(code: string | undefined, mic: string): string | null {
  const warning = DESKTOP_VOICE_WARNINGS[code as string];
  return warning ? warning(mic) : null;
}

export function isClearableVoiceWarning(text: string | null, mic: string): boolean {
  return CLEARABLE_VOICE_WARNINGS.some((code) => text === voiceWarningText(code, mic));
}

export function voiceLostPlace(missedResults: number): boolean {
  return missedResults >= MISSED_RESULTS_SHOWN;
}
