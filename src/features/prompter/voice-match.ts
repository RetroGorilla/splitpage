export const VOICE_MAX_AHEAD = 60;
export const VOICE_MAX_BEHIND = 30;
export const VOICE_NEAR_AHEAD = 15;
export const VOICE_NEAR_BEHIND = 6;
export const VOICE_GUESS_MATCH = 3;
export const VOICE_FAR_MATCH = 4;
export const VOICE_FAR_MATCH_IN_FLOW = 6;
export const VOICE_FLOW_MS = 5000;
const WORDS_PER_POINT = 10;

export interface VoiceMatchInput {
  readonly recent: readonly string[];
  readonly script: readonly string[];
  readonly cursor: number;
  readonly inFlow: boolean;
  readonly guess: boolean;
}

function wordsNeeded(distance: number, inFlow: boolean): number {
  if (distance === 0) return 1;
  if (distance > 0 && distance <= VOICE_NEAR_AHEAD) return 2;
  if (distance < 0 && distance >= -VOICE_NEAR_BEHIND) return 3;
  return inFlow ? VOICE_FAR_MATCH_IN_FLOW : VOICE_FAR_MATCH;
}

export function matchedWords(recent: readonly string[], script: readonly string[], end: number): number {
  const n = recent.length;
  let score = 0;
  for (let k = 1; k <= n && end - k + 1 >= 0; k++) {
    if (script[end - k + 1] === recent[n - k]) score++;
    else break;
  }
  return score;
}

function jumpBeforeGuess(input: VoiceMatchInput): number {
  const { script, cursor } = input;
  const recent = input.recent.slice(0, -1);
  const from = Math.max(0, cursor - VOICE_NEAR_AHEAD);
  const to = Math.min(script.length - 1, cursor + VOICE_NEAR_AHEAD);
  let found = -1;
  for (let end = from; end <= to; end++) {
    if (matchedWords(recent, script, end) < VOICE_GUESS_MATCH) continue;
    // why: with a second copy near, the misheard word is what would tell them apart, so wait for it
    if (found !== -1) return -1;
    found = end;
  }
  return found > cursor ? found : -1;
}

export function voiceJump(input: VoiceMatchInput): number {
  const { recent, script, cursor, inFlow } = input;
  if (!recent.length || !script.length) return -1;
  const from = Math.max(0, cursor - VOICE_MAX_BEHIND);
  const to = Math.min(script.length - 1, cursor + VOICE_MAX_AHEAD);
  let best = -1, bestRank = -Infinity;
  for (let end = from; end <= to; end++) {
    const distance = end - cursor;
    const score = matchedWords(recent, script, end);
    if (score < wordsNeeded(distance, inFlow)) continue;
    const rank = score - Math.abs(distance) / WORDS_PER_POINT;
    if (rank > bestRank) { bestRank = rank; best = end; }
  }
  // why: the newest word of a guess is often misheard, and waiting for its correction holds the words before it back
  return best === -1 && input.guess ? jumpBeforeGuess(input) : best;
}
