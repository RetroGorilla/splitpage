import type { NoticePort } from "../../application/effects/ports.ts";
import { PATH_MAX, cappedLongText, cappedText, typedText } from "../../core/document/text-policy.ts";
import { sameSpot } from "../common/open-boxes.ts";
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

export interface HeldFieldPorts<T extends FieldTarget> {
  readonly drafts: () => Pick<TypedDrafts, "submit" | "draft" | "revise" | "from">;
  readonly target: (key: string) => T | null;
  readonly targetByRecord: (record: string) => T | null;
  readonly write: (target: T, change: { readonly notes: string } | { readonly path: string }, saveNow: boolean) => { readonly held: boolean };
  readonly shared: () => boolean;
  readonly notices: () => Pick<NoticePort, "show">;
}

const storedText = (field: TagField, { item }: FieldTarget): string => (field === "notes" ? item.notes : item.path) ?? "";

const recordOf = (key: string, { item, place }: FieldTarget): string => place ? key : item.id ?? "";

function showMerged(keys: readonly (string | undefined)[], record: string, before: string, after: string): void {
  if (before === after) return;
  for (const box of document.querySelectorAll<HTMLTextAreaElement>(".tag-notes-input, .sheet-notes-input")) {
    if (box.value !== before || box.getAttribute("data-registry-id") !== record && !keys.includes(box.getAttribute("data-key") ?? "")) continue;
    const start = sameSpot(before, after, box.selectionStart), end = sameSpot(before, after, box.selectionEnd);
    box.value = after;
    box.setSelectionRange(start, end);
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

  // why: a co-writer may have saved since a write was refused,
  // so held words are weighed against what they were typed over
  function submit(field: TagField, key: string, record: string, text: string, saveNow = false): TypedWrite {
    const drafts = ports.drafts(), box = BOX[field];
    const find = (): T | null => ports.shared() && record ? ports.targetByRecord(record) : ports.target(key);
    const now = find(), stored = now && ports.shared() ? storedText(field, now) : null;
    const held = drafts.from(box, record);
    let mine = text, from = held ?? stored ?? undefined, told = (): void => {};
    if (field === "path") told = overwriting(from ?? null, stored, cappedText(text, PATH_MAX), ports.notices());
    else if (stored !== null) {
      const weigh = weighed(record, held === null);
      weigh.defaultValue = from ?? stored;
      weigh.value = text;
      const note = noteToSave(weigh, stored, NOTES_MAX, ports.notices());
      showMerged([key, shownAs.get(record)], record, text, weigh.value);
      if (!note) {
        drafts.revise(box, record, weigh.value, stored, stored);
        return "kept";
      }
      mine = note.text;
      from = stored;
      told = note.wrote;
    }
    const wrote = drafts.submit(BOX[field], record, mine, value => {
      const target = find();
      if (!target) return typedText(value).trim() ? "gone" : "saved";
      const change = field === "notes" ? { notes: cappedLongText(typedText(value), NOTES_MAX) } : { path: cappedText(value, PATH_MAX) };
      return heldWrite(ports.write(target, change, saveNow));
    }, false, from);
    if (wrote === "saved") told();
    return wrote;
  }

  return Object.freeze({
    submit,
    set: (field: TagField, key: string, text: string, resubmit: boolean, shown?: string): void => {
      const target = ports.target(key);
      if (!target) return;
      const record = recordOf(key, target);
      if (shown !== undefined) shownAs.set(record, shown);
      if (!resubmit && ports.shared() && ports.drafts().draft(BOX[field], record) !== null) {
        ports.drafts().revise(BOX[field], record, text, storedText(field, target));
        return;
      }
      submit(field, key, record, text, field === "path" && resubmit);
    },
    draft: (field: TagField, key: string | null, shown?: string): string | null => {
      const target = key === null ? null : ports.target(key);
      if (key === null || !target || !ports.shared()) return null;
      const record = recordOf(key, target);
      if (shown !== undefined) shownAs.set(record, shown);
      return ports.drafts().draft(BOX[field], record);
    }
  });
}
