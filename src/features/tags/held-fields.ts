import type { NoticePort } from "../../application/effects/ports.ts";
import { PATH_MAX, cappedLongText, cappedText, typedText } from "../../core/document/text-policy.ts";
import { isTagSplitFrom, registryKey } from "../../core/document/tags.ts";
import { keepTypedFrom, sameSpot, typedFrom } from "../common/open-boxes.ts";
import type { TextBox } from "../common/open-boxes.ts";
import { noteToSave, overwriting } from "../common/same-box.ts";
import { heldWrite } from "../common/typed-drafts.ts";
import type { TypedDrafts, TypedWrite } from "../common/typed-drafts.ts";

export type TagField = "notes" | "path";

const NOTES_MAX = 2000;
const BOX: Readonly<Record<TagField, string>> = { notes: "tag-notes-input", path: "tag-path-input" };

export function tagFieldOf(box: string): TagField | null {
  return box === BOX.notes ? "notes" : box === BOX.path ? "path" : null;
}

interface FieldTarget {
  readonly item: { readonly id: string | null; readonly notes: string; readonly path?: string | undefined };
  readonly place: object | null;
}

interface PlaceNow {
  readonly rowId: string;
  readonly field: string;
  readonly text: string;
  readonly item: { readonly id: string | null; readonly name: string; readonly cat: { readonly id: string } };
}

// why: a place gets its own item when its details first differ, and words held under its old key belong to that item.
// The key holds the item it had, the beat and cell, and for a repeat in one cell its number, their count and its words
export function recordOfPlace(record: string, places: readonly PlaceNow[]): string | null {
  const [itemKey, rowId, field, ordinal, count, words] = JSON.parse(record) as [string, string, string, number?, number?, string?];
  const found = places.filter(({ item, rowId: row, field: cell }) => row === rowId && cell === field &&
    itemKey.startsWith(item.cat.id + " ") &&
    (registryKey(item.cat.id, item.name) === itemKey || isTagSplitFrom(item.name, itemKey.slice(item.cat.id.length + 1))));
  const place = found.length === (count ?? 1) ? found[ordinal ?? 0] : undefined;
  return place && (words === undefined || place.text === words) ? place.item.id : null;
}

export interface HeldFieldPorts<T extends FieldTarget> {
  readonly drafts: () => Pick<TypedDrafts, "submit" | "draft" | "revise" | "from">;
  readonly follow: () => void;
  readonly target: (key: string) => T | null;
  readonly targetByRecord: (record: string) => T | null;
  readonly write: (target: T, change: { readonly notes: string } | { readonly path: string }, saveNow: boolean) => { readonly held: boolean };
  readonly shared: () => boolean;
  readonly notices: () => Pick<NoticePort, "show">;
}

const storedText = (field: TagField, { item }: FieldTarget): string => (field === "notes" ? item.notes : item.path) ?? "";

const recordOf = (key: string, { item, place }: FieldTarget): string => place ? key : item.id ?? "";

const writtenText = (field: TagField, text: string): string =>
  field === "notes" ? cappedLongText(typedText(text), NOTES_MAX) : cappedText(text, PATH_MAX);

function showMerged(keys: readonly (string | undefined)[], record: string, before: string, after: string, base: string): void {
  if (before === after) return;
  for (const box of document.querySelectorAll<HTMLTextAreaElement>(".tag-notes-input, .sheet-notes-input")) {
    if (box.value !== before || box.getAttribute("data-registry-id") !== record && !keys.includes(box.getAttribute("data-key") ?? "")) continue;
    const start = sameSpot(before, after, box.selectionStart), end = sameSpot(before, after, box.selectionEnd);
    box.value = after;
    box.setSelectionRange(start, end);
    keepTypedFrom(box, base);
  }
}

export function createTagFieldWrites<T extends FieldTarget>(ports: HeldFieldPorts<T>) {
  const weighing = new Map<string, HTMLTextAreaElement>();
  // why: a side panel over one place names its box by that place, and a write of held words is not given that name
  const shownAs = new Map<string, string>();

  // why: the box remembers which co-writer's words were joined in, until the held note is written
  function weighed(record: string, fresh: boolean): HTMLTextAreaElement {
    const box = !fresh && weighing.get(record) || document.createElement("textarea");
    weighing.set(record, box);
    return box;
  }

  const shownIn = (record: string, box: TextBox): void => { shownAs.set(record, box.getAttribute("data-key") ?? ""); };

  // why: held words are weighed against what they were typed over, as a co-writer may have saved since.
  // An open box knows that itself; the draft's memory of it is for words with no box to ask
  function submit(field: TagField, key: string, record: string, text: string, saveNow = false, typed?: TextBox): TypedWrite {
    ports.follow();
    const drafts = ports.drafts(), box = BOX[field];
    const find = (): T | null => ports.shared() && record ? ports.targetByRecord(record) : ports.target(key);
    const now = find(), stored = now && ports.shared() ? storedText(field, now) : null;
    const held = drafts.from(box, record);
    let mine = text, merged: string | null = null, told = (): void => {};
    let from = (typed ? typedFrom(typed) : held) ?? stored ?? undefined;
    if (field === "path") told = overwriting(from ?? null, stored, writtenText(field, text), ports.notices());
    else if (stored !== null) {
      const weigh = weighed(record, held === null);
      weigh.defaultValue = from ?? stored;
      weigh.value = text;
      const note = noteToSave(weigh, stored, NOTES_MAX, ports.notices());
      merged = weigh.value;
      if (!note) {
        drafts.revise(box, record, merged, stored, stored);
        showMerged([key, shownAs.get(record)], record, text, merged, stored);
        if (typed) keepTypedFrom(typed, stored);
        return "kept";
      }
      mine = note.text;
      from = stored;
      told = note.wrote;
    }
    const wrote = drafts.submit(BOX[field], record, mine, value => {
      const target = find();
      if (!target) return typedText(value).trim() ? "gone" : "saved";
      const change = field === "notes" ? { notes: writtenText(field, value) } : { path: writtenText(field, value) };
      return heldWrite(ports.write(target, change, saveNow));
    }, false, from);
    // why: the next letter is typed over what this write stored, drawn or not. Until a shared write shows,
    // a microtask later, the stored text is still the old one and must not read as a co-writer's
    const base = wrote === "saved" ? writtenText(field, mine) : merged === null || merged === text ? null : stored;
    if (merged !== null) showMerged([key, shownAs.get(record)], record, text, merged, base ?? stored ?? "");
    if (typed && base !== null) {
      if (wrote === "saved") queueMicrotask(() => keepTypedFrom(typed, base));
      else keepTypedFrom(typed, base);
    }
    if (wrote === "saved") told();
    return wrote;
  }

  return Object.freeze({
    submit,
    set: (field: TagField, key: string, text: string, resubmit: boolean, box?: TextBox): void => {
      ports.follow();
      const target = ports.target(key);
      if (!target) return;
      const record = recordOf(key, target);
      if (box) shownIn(record, box);
      if (!resubmit && ports.shared() && ports.drafts().draft(BOX[field], record) !== null) {
        ports.drafts().revise(BOX[field], record, text, storedText(field, target), box && typedFrom(box));
        return;
      }
      submit(field, key, record, text, field === "path" && resubmit, box);
    },
    draft: (field: TagField, key: string | null, box?: TextBox): string | null => {
      ports.follow();
      const target = key === null ? null : ports.target(key);
      if (key === null || !target || !ports.shared()) return null;
      const record = recordOf(key, target), drafts = ports.drafts();
      if (box) shownIn(record, box);
      const words = drafts.draft(BOX[field], record), from = drafts.from(BOX[field], record);
      if (box && words !== null) {
        box.value = words;
        if (from !== null) keepTypedFrom(box, from);
      }
      return words;
    }
  });
}
