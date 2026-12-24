const NOTE_FULL = "This note is full (2,000 characters). The rest was not added.";

const NOTE_MAX = 2000;

// why: storage counts an emoji as one character and maxlength as two, so the box's limit follows the text in it
function cuts(event: InputEvent): boolean {
  const box = event.target as HTMLTextAreaElement;
  if (box.tagName !== "TEXTAREA" || box.maxLength < NOTE_MAX || !event.inputType.startsWith("insert")) return false;
  const composing = event.inputType === "insertCompositionText";
  const breaks = event.inputType === "insertLineBreak" || event.inputType === "insertParagraph";
  const added = composing ? "" : event.data ?? event.dataTransfer?.getData("text/plain") ?? (breaks ? "\n" : "");
  const letters = [...added.replace(/\r\n?/g, "\n")];
  const head = box.value.slice(0, box.selectionStart), tail = box.value.slice(box.selectionEnd);
  const room = Math.max(0, NOTE_MAX - [...head, ...tail].length);
  const kept = head + letters.slice(0, room).join("") + tail;
  box.maxLength = NOTE_MAX + kept.length - [...kept].length;
  return letters.length > room;
}

export function watchNoteLimit(page: Document, show: (message: string) => void): () => void {
  const beforeInput = (event: Event) => { if (cuts(event as InputEvent)) show(NOTE_FULL); };
  page.addEventListener("beforeinput", beforeInput, true);
  return () => page.removeEventListener("beforeinput", beforeInput, true);
}
