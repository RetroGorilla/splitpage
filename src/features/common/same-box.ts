import type { NoticePort } from "../../application/effects/ports.ts";
import { keepTypedFrom, sameWords, shortWords, touched, typedFrom } from "./open-boxes.ts";
import type { TextBox } from "./open-boxes.ts";

type Notices = Pick<NoticePort, "show">;

// why: a one-line value cannot hold both, so the writer's own stands and the notice keeps the other one in sight.
// A null stored value means nobody else writes this script
export function replacing(box: TextBox, stored: string | null, notices: Notices, mine = box.value): () => void {
  if (!touched(box) || !stored?.trim() || sameWords(stored, typedFrom(box)) || sameWords(stored, mine)) return () => {};
  return () => { notices.show("A co-writer changed this while you were typing. “" + shortWords(stored) + "” was replaced by yours.", "warn"); };
}

const paragraphs = (text: string): string => "\n\n" + text.replace(/\r\n?/g, "\n").trim() + "\n\n";
const holds = (note: string, part: string): boolean => paragraphs(note).includes(paragraphs(part));
const joined = new WeakMap<TextBox, string>();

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
  const mine = box.value;
  if (stored.trim() && !sameWords(stored, typedFrom(box)) && !holds(mine, stored)) {
    const start = box.selectionStart, end = box.selectionEnd;
    box.value = mine.trim() ? mine.trimEnd() + "\n\n" + stored : stored;
    box.setSelectionRange(start, end);
    if (mine.trim()) joined.set(box, stored);
  }
  box.defaultValue = stored;
  keepTypedFrom(box, stored);
  const text = box.value, theirs = joined.get(box);
  if (Array.from(text).length > max) {
    notices.show("A co-writer’s note and yours are too long together. Shorten the note in the box to save it.", "warn");
    return null;
  }
  const kept = theirs !== undefined && holds(text, theirs) && !sameWords(text, theirs);
  return { text, wrote: () => {
    joined.delete(box);
    if (kept) notices.show("A co-writer changed this note while you were typing, so both notes were kept.", "warn");
  } };
}
