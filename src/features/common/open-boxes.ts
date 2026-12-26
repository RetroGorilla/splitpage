import type { OpenBoxGroup } from "../../application/editing/open-boxes.ts";

export type TextBox = HTMLInputElement | HTMLTextAreaElement;

export interface BoxKind<B extends TextBox> {
  readonly boxes: () => Iterable<B>;
  readonly name: (box: B) => string;
  readonly adds?: boolean;
  readonly notes?: boolean;
  readonly commit: (box: B, paused: boolean) => void;
}

const words = (text: string): string => text.replace(/\r\n?/g, "\n").trim();

export function sameWords(a: string, b: string): boolean {
  return words(a) === words(b);
}

export function sameName(a: string, b: string): boolean {
  return a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();
}

export function appShortcutFromTextBox(event: KeyboardEvent): boolean {
  if (!(event.ctrlKey || event.metaKey) || event.isComposing || event.getModifierState("AltGraph")) return false;
  const key = event.key.toLowerCase();
  return /^\p{Letter}$/u.test(key) && !"acvxyz".includes(key) && !/^Key[ACVXYZ]$/.test(event.code);
}

export function touched(box: TextBox): boolean {
  return !sameWords(box.value, box.defaultValue);
}

// why: words waiting for Enter or Add in a box the writer can no longer see must not be written behind their back
export function onScreen(el: Element | null | undefined): boolean {
  return !!el?.isConnected && !el.closest("[hidden]");
}

// why: a hidden panel is not drawn again after a write, and its old letters would come back over newer words.
// The next draw puts held words in its other boxes
export function followHidden(boxes: Iterable<TextBox>, text: string | null): void {
  for (const box of boxes) {
    const drawn = box.value === box.defaultValue;
    if (drawn && text === null) box.removeAttribute("data-unsaved");
    if (drawn || onScreen(box)) continue;
    box.value = text ?? box.defaultValue;
    box.toggleAttribute("data-unsaved", text !== null);
  }
}

export function sameSpot(before: string, after: string, at: number): number {
  const most = Math.min(before.length, after.length);
  let head = 0;
  while (head < most && before[head] === after[head]) head++;
  let tail = 0;
  while (tail < most - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
  if (at <= head) return at;
  if (at >= before.length - tail) return after.length - (before.length - at);
  return Math.min(at, after.length - tail);
}

type SeenText = Pick<TextBox, "value" | "selectionStart" | "selectionEnd">;

function seenText({ value, selectionStart, selectionEnd }: TextBox): SeenText {
  return { value, selectionStart, selectionEnd };
}

function selectAsSeen(box: TextBox, { value, selectionStart, selectionEnd }: SeenText): void {
  if (selectionStart === null || selectionEnd === null) return;
  box.setSelectionRange(sameSpot(value, box.value, selectionStart), sameSpot(value, box.value, selectionEnd));
}

function replaceText(box: TextBox, text: string, seen: SeenText): void {
  box.value = text;
  selectAsSeen(box, seen);
}

const typedOver = new WeakMap<TextBox, { readonly from: string; readonly stored: string }>();

export function typedFrom(box: TextBox): string {
  const over = typedOver.get(box);
  return over && over.stored === box.defaultValue ? over.from : box.defaultValue;
}

export function keepTypedFrom(box: TextBox, from: string): void {
  if (touched(box)) typedOver.set(box, { from, stored: box.defaultValue });
}

// why: with nothing of the writer's own in the box, the next edit is made to the stored text and must stand
export function startTyping(box: TextBox): void {
  if (!touched(box)) typedOver.delete(box);
}

// why: letters typed and taken back leave nothing of the writer's own, so a co-writer's newer text shows again
export function showStoredAgain(box: TextBox): void {
  if (box.value === box.defaultValue || box.value !== typedFrom(box)) return;
  typedOver.delete(box);
  replaceText(box, box.defaultValue, seenText(box));
}

export function showStored(box: TextBox, text: string): void {
  const typed = touched(box), seen = seenText(box), from = typedFrom(box);
  // why: in a text area nobody typed in yet, setting even the same default text drops the selection
  if (box.defaultValue !== text) box.defaultValue = text;
  if (typed) { keepTypedFrom(box, from); return; }
  if (sameWords(seen.value, text) && box.ownerDocument.activeElement === box) {
    // why: writing the value here would stop the box following later stored text
    if (box.value !== seen.value) selectAsSeen(box, seen);
    return;
  }
  replaceText(box, text, seen);
}

export interface HeldBox {
  readonly text: string;
  readonly drawn: string;
  readonly from: string;
  readonly start: number | null;
  readonly end: number | null;
  readonly direction: "forward" | "backward" | "none" | null;
  readonly focused: boolean;
}

export function holdBox(box: TextBox): HeldBox {
  return {
    text: box.value, drawn: box.defaultValue, from: typedFrom(box), start: box.selectionStart, end: box.selectionEnd,
    direction: box.selectionDirection, focused: box.ownerDocument.activeElement === box
  };
}

export function returnBox(box: TextBox | null | undefined, held: HeldBox, written = false): void {
  if (!box) return;
  const stored = box.value;
  const typed = written ? sameName(held.text, stored) : !sameWords(held.text, held.drawn) || sameWords(held.text, stored);
  if (typed && stored !== held.text) box.value = held.text;
  if (written) box.defaultValue = box.value;
  else keepTypedFrom(box, held.from);
  returnCursor(box, held);
}

export function returnCursor(box: TextBox, held: HeldBox): void {
  if (held.focused) box.focus({ preventScroll: true });
  if (held.start === null || held.end === null) return;
  if (box.ownerDocument.activeElement !== box) return;
  box.setSelectionRange(sameSpot(held.text, box.value, held.start), sameSpot(held.text, box.value, held.end), held.direction ?? undefined);
}

// why: a shared script shows its own writes a microtask later, and a name box is put back once its item has the name
export function whenStored(stored: () => boolean, run: (stored: boolean) => void): void {
  if (stored()) run(true); else queueMicrotask(() => { run(stored()); });
}

export interface PausedNotes {
  readonly wrote: (record: string, before: string, text: string) => void;
  readonly before: (record: string, stored: string) => string | null;
  readonly follow: (settledId: (record: string) => string) => void;
  readonly clear: () => void;
}

export function createPausedNotes(): PausedNotes {
  let last: { readonly record: string; readonly before: string; readonly text: string } | null = null;
  const before = (record: string, stored: string): string | null =>
    last?.record === record && sameWords(last.text, stored) ? last.before : null;
  return {
    wrote: (record, stored, text) => { last = { record, before: before(record, stored) ?? stored, text }; },
    before,
    follow: settledId => { if (last) last = { ...last, record: settledId(last.record) }; },
    clear: () => { last = null; }
  };
}

const NAME_SHOWN = 60;

export function shortWords(text: string): string {
  const letters = Array.from(text.replace(/\s+/g, " ").trim());
  return letters.length > NAME_SHOWN ? letters.slice(0, NAME_SHOWN).join("").trim() + "…" : letters.join("");
}

export function boxName(what: string, of: string | null | undefined, where: string): string {
  const shown = shortWords(of ?? "");
  return what + (shown ? " “" + shown + "”" : "") + " in " + where;
}

export function addFormBoxes(name: string, form: () => HTMLFormElement | null | undefined, add: (form: HTMLFormElement) => boolean,
  hasDetails?: (form: HTMLFormElement) => boolean): OpenBoxGroup {
  const visible = (): HTMLFormElement | null => {
    const typed = form();
    return typed && onScreen(typed) ? typed : null;
  };
  const named = (typed: HTMLFormElement) => !!typed.querySelector<HTMLInputElement>('input[name="name"]')?.value.trim();
  const open = (): boolean => {
    const typed = visible();
    return !!typed && (named(typed) || !!hasDetails?.(typed));
  };
  return {
    open,
    names: () => open() ? [name] : [],
    blocksEntry: () => {
      const typed = visible();
      return !!typed && !named(typed) && !!hasDetails?.(typed);
    },
    commit: () => {
      const typed = visible();
      if (!typed || !named(typed) || !add(typed)) return;
      for (const box of typed.querySelectorAll("input")) box.value = "";
    }
  };
}

export function openBoxGroup<B extends TextBox>(...kinds: readonly BoxKind<B>[]): OpenBoxGroup {
  const waiting = (kind: BoxKind<B>): B[] => [...kind.boxes()].filter(box => kind.adds ? onScreen(box) && box.value.trim() !== "" : touched(box));
  function write(kind: BoxKind<B>, paused: boolean): void {
    let refused = 0;
    // why: writing one box can redraw the others, so the list is read again after each
    for (let left = waiting(kind); left.length > refused;) {
      const box = left[refused] as B;
      kind.commit(box, paused);
      const next = waiting(kind);
      if (next.length >= left.length) refused++;
      left = next;
    }
  }
  return {
    open: () => kinds.some(kind => waiting(kind).length > 0),
    names: () => kinds.flatMap(kind => waiting(kind).map(kind.name)),
    commit: () => { for (const kind of kinds) write(kind, false); },
    pause: () => { for (const kind of kinds) if (kind.notes) write(kind, true); }
  };
}
