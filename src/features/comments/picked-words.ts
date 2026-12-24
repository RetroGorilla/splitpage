import { escapeHtml } from "../../core/document/text-policy.ts";
import { cellSelection } from "../common/cell-selection.ts";
import type { CommentStatePorts } from "./ports.ts";

export interface PickedComment { readonly id: string; readonly rowId: string; readonly field: string; readonly quotedText: string }

function startsOf(words: string, quote: string): number[] {
  const starts: number[] = [];
  for (let at = words.indexOf(quote); at !== -1; at = words.indexOf(quote, at + 1)) starts.push(at);
  return starts;
}

function selectedStart(): number | null {
  const node = window.getSelection()?.anchorNode;
  const cell = (node instanceof Element ? node : node?.parentElement)?.closest(".cell-editable[data-id][data-field], .wr-beat[data-id]");
  return cell ? cellSelection(cell)?.from ?? null : null;
}

// why: a merge or a switch to sharing builds a new script session, which has lost the words picked for an open comment
export function createPickedWords(ports: Pick<CommentStatePorts, "anchors" | "nativeComments">) {
  let picked: { session: object | null; readonly words: string; readonly from: number | null } | null = null;
  const session = () => ports.nativeComments?.() ?? null;

  function moved(pending: PickedComment): { from: number | null } | null {
    if (!pending.quotedText || !picked?.words || picked.session === session() || pending.field === "title") return null;
    const before = startsOf(picked.words, pending.quotedText);
    const after = startsOf(ports.anchors.words(pending.rowId, pending.field) ?? "", pending.quotedText);
    if (before.length === 1 && after.length === 1) return { from: after[0] as number };
    return { from: before.length === after.length ? after[before.indexOf(picked.from as number)] ?? null : null };
  }

  return {
    pick: (pending: PickedComment): void => {
      picked = { session: session(), words: ports.anchors.words(pending.rowId, pending.field) ?? "", from: selectedStart() };
    },
    quoteHtml: (pending: PickedComment): string => {
      const now = moved(pending);
      return '“<span class="comment-quote-words">' + escapeHtml(pending.quotedText) + '</span>”' +
        (now && now.from === null ? ' <span class="comment-state-tag">No longer in script</span>' : '');
    },
    stillThere: (pending: PickedComment): boolean => {
      const now = moved(pending);
      if (!now) return true;
      if (now.from === null) return false;
      const current = session();
      if (current && ports.anchors.put(pending.id, pending.rowId, pending.field, now.from, now.from + pending.quotedText.length)) {
        (picked as NonNullable<typeof picked>).session = current;
      }
      return true;
    },
    forget: (): void => { picked = null; }
  };
}
