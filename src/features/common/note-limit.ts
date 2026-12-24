const NOTE_FULL = "This note is full (2,000 characters). The rest was not added.";

const NOTE_MAX = 2000;

function cuts(event: InputEvent): boolean {
  const box = event.target as HTMLTextAreaElement;
  if (box.tagName !== "TEXTAREA" || box.maxLength !== NOTE_MAX) return false;
  if (!event.inputType.startsWith("insert") || event.inputType === "insertCompositionText") return false;
  const breaks = event.inputType === "insertLineBreak" || event.inputType === "insertParagraph";
  const added = event.data ?? event.dataTransfer?.getData("text/plain") ?? (breaks ? "\n" : "");
  const replaced = box.selectionEnd - box.selectionStart;
  return box.value.length - replaced + added.replace(/\r\n?/g, "\n").length > NOTE_MAX;
}

export function watchNoteLimit(page: Document, show: (message: string) => void): () => void {
  const beforeInput = (event: Event) => { if (cuts(event as InputEvent)) show(NOTE_FULL); };
  page.addEventListener("beforeinput", beforeInput, true);
  return () => page.removeEventListener("beforeinput", beforeInput, true);
}
