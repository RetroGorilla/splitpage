import { escapeHtml } from "../../core/document/text-policy.ts";

export function commentQuoteHtml(quotedText: string, liveText: string, beatWords: () => string | null): string {
  const quote = (words: string) => '“<span class="comment-quote-words">' + escapeHtml(words) + '</span>”';
  if (!liveText) {
    // why: a join or an undo by a co-writer can take the mark off words that are still in the beat
    const unmarked = !!quotedText && !!beatWords()?.includes(quotedText);
    return '<div class="comment-quote orphaned">' + (quotedText ? quote(quotedText) + ' ' : '') +
      '<span class="comment-state-tag" title="' + (unmarked ? 'These words are in the beat, but this comment no longer marks them'
        : 'Text no longer found in the script') + '">' + (unmarked ? 'No longer marked in script' : 'No longer in script') + '</span></div>';
  }
  if (liveText !== quotedText) {
    return '<div class="comment-quote changed" title="Originally: “' + escapeHtml(quotedText) + '”">' + quote(liveText) +
      ' <span class="comment-state-tag" title="Text changed. Originally: “' + escapeHtml(quotedText) + '”">Changed</span></div>';
  }
  return '<div class="comment-quote">' + quote(quotedText) + '</div>';
}
