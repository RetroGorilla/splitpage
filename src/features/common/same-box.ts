import type { NoticePort } from "../../application/effects/ports.ts";
import { mergeNote } from "../../core/merge/note-merge.ts";
import { keepTypedFrom, sameWords, shortWords, touched, typedFrom } from "./open-boxes.ts";
import type { TextBox } from "./open-boxes.ts";

type Notices = Pick<NoticePort, "show">;

// why: a one-line value cannot hold both, so the writer's own stands and the notice keeps the other one in sight.
// A null stored value means nobody else writes this script
export function replacing(box: TextBox, stored: string | null, notices: Notices, mine = box.value): () => void {
  return touched(box) ? overwriting(typedFrom(box), stored, mine, notices) : () => {};
}

export function overwriting(from: string | null, stored: string | null, mine: string, notices: Notices): () => void {
  if (from === null || !stored?.trim() || sameWords(stored, from) || sameWords(stored, mine)) return () => {};
  return () => { notices.show("This changed while you were typing. “" + shortWords(stored) + "” was replaced by yours.", "warn"); };
}

const joined = new WeakMap<TextBox, readonly string[]>();

function forgetWhenStored(this: HTMLTextAreaElement): void {
  if (!touched(this)) joined.delete(this);
}

export function forgetNote(box: TextBox): void {
  joined.delete(box);
}

export function unwrittenNote(box: TextBox): boolean {
  return joined.has(box) && touched(box);
}

export interface NoteToSave {
  readonly text: string;
  readonly wrote: () => void;
}

// why: a co-writer can save a note while words are being typed into this box, and neither may replace the other.
// null means the two do not fit in one note, and nothing is written until the box is shortened
export function noteToSave(box: HTMLTextAreaElement, stored: string | null, max: number, notices: Notices): NoteToSave | null {
  if (stored === null) return { text: box.value, wrote: () => {} };
  const mine = box.value, base = typedFrom(box);
  if (!sameWords(stored, base)) {
    const merged = mergeNote(base, mine, stored);
    if (merged.text !== mine) {
      const start = merged.place(box.selectionStart), end = merged.place(box.selectionEnd);
      box.value = merged.text;
      box.setSelectionRange(start, end);
      if (merged.theirsKept) {
        joined.set(box, [...joined.get(box) ?? [], merged.theirsKept]);
        box.addEventListener("input", forgetWhenStored);
      }
    }
  }
  box.defaultValue = stored;
  keepTypedFrom(box, stored);
  if (!touched(box)) joined.delete(box);
  const text = box.value;
  if (Array.from(text).length > max) {
    notices.show("A co-writer’s note and yours are too long together. Shorten the note in the box to save it.", "warn");
    return null;
  }
  const kept = (joined.get(box) ?? []).some(theirs => text.includes(theirs));
  return { text, wrote: () => {
    joined.delete(box);
    if (kept) notices.show("A co-writer changed this note while you were typing, so both notes were kept.", "warn");
  } };
}
