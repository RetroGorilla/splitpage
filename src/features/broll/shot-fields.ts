import { BROLL_NAME_MAX, BROLL_TEXT_MAX } from "../../core/document/broll.ts";
import { cappedLongText, cappedText, typedText } from "../../core/document/text-policy.ts";
import type { BrollEntry } from "../../core/production/broll.ts";
import { holdBox, keepTypedFrom, returnCursor, typedFrom } from "../common/open-boxes.ts";
import type { TextBox } from "../common/open-boxes.ts";
import { noteToSave, replacing } from "../common/same-box.ts";
import type { TypedDrafts, TypedSave, TypedWrite } from "../common/typed-drafts.ts";
import type { BrollSheetPorts } from "./ports.ts";

export type ShotField = "notes" | "audioRef" | "location";

export const RECORD_INPUTS: readonly { readonly cls: string; readonly field: ShotField }[] = [
  { cls: "broll-notes-input", field: "notes" },
  { cls: "broll-ref-input", field: "audioRef" },
  { cls: "broll-loc-input", field: "location" }
];

export function recordField(el: Element | null): ShotField | null {
  if (!el || !el.classList || !el.getAttribute || !el.getAttribute("data-id")) return null;
  return RECORD_INPUTS.find(input => el.classList.contains(input.cls))?.field ?? null;
}

export const FIELD_BOX: Readonly<Record<ShotField, string>> = { notes: "broll-notes-input", audioRef: "broll-ref-input", location: "broll-loc-input" };

export function fieldText(field: ShotField, text: string): string {
  return field === "location" ? cappedText(text, 80) : cappedLongText(typedText(text), BROLL_TEXT_MAX);
}

export interface ShotSubmit {
  readonly drafts: TypedDrafts;
  readonly box: string;
  readonly id: string;
  readonly save: TypedSave;
  readonly shared: boolean;
  readonly notices: BrollSheetPorts["notices"];
  readonly quiet?: boolean;
}

export function shotSubmit(drafts: TypedDrafts, ports: Pick<BrollSheetPorts, "shared" | "notices">, box: string, id: string,
  save: TypedSave, quiet = false): ShotSubmit {
  return { drafts, box, id, save, quiet, shared: !ports.shared.standalone?.(), notices: ports.notices };
}

export function restoreDraft(box: TextBox, text: string, from: string | null): void {
  box.value = text;
  if (from !== null) keepTypedFrom(box, from);
}

export function markUnsaved(box: TextBox, unsaved: boolean): void {
  if (unsaved) box.setAttribute("data-unsaved", "true"); else box.removeAttribute("data-unsaved");
}

// why: words shown in a shot's other note box keep what they were typed over, so finishing them there merges as here
export function mirrorNote(source: TextBox, boxes: Iterable<TextBox>, saved: boolean): void {
  for (const box of boxes) {
    if (box === source) continue;
    const seen = holdBox(box);
    if (saved) box.defaultValue = source.value;
    if (box.value !== source.value) box.value = source.value;
    keepTypedFrom(box, typedFrom(source));
    markUnsaved(box, source.hasAttribute("data-unsaved"));
    returnCursor(box, seen);
  }
}

// why: a draft written with no box on screen still has to be weighed against what it was typed over
export function draftBox(drafts: TypedDrafts, box: string, id: string, text: string, stored: string | null): HTMLTextAreaElement {
  const el = document.createElement("textarea");
  el.defaultValue = drafts.from(box, id) ?? stored ?? "";
  el.value = text;
  return el;
}

export function submitShotDraft(to: ShotSubmit, field: ShotField, text: string, stored: string | null): TypedWrite {
  return submitShotField(to, field, draftBox(to.drafts, to.box, to.id, text, stored), stored);
}

export function submitShotField(to: ShotSubmit, field: ShotField, el: HTMLInputElement | HTMLTextAreaElement, stored: string | null): TypedWrite {
  const theirs = to.shared ? stored : null;
  if (field === "location") {
    const told = replacing(el, theirs, to.notices, fieldText(field, el.value));
    const wrote = to.drafts.submit(to.box, to.id, el.value, to.save, to.quiet, typedFrom(el));
    if (wrote === "saved") told();
    return wrote;
  }
  const note = noteToSave(el as HTMLTextAreaElement, theirs, BROLL_TEXT_MAX, to.notices);
  if (!note) {
    to.drafts.revise(to.box, to.id, el.value, el.defaultValue, typedFrom(el));
    el.setAttribute("data-unsaved", "true");
    return "kept";
  }
  const wrote = to.drafts.submit(to.box, to.id, note.text, to.save, to.quiet, typedFrom(el));
  if (wrote === "saved") note.wrote();
  return wrote;
}

export function submitShotName(to: ShotSubmit, input: HTMLInputElement | HTMLTextAreaElement, text: string,
  now: BrollEntry | null | undefined, target: BrollEntry | null | undefined): TypedWrite {
  // why: a shot written in the script is renamed from the words it had, so newer words leave nothing replaced
  const missed = !!now?.rowId && target?.id === to.id && target.name !== now.name;
  const stored = !to.shared || missed ? null : now?.name ?? "";
  const told = replacing(input, stored, to.notices, cappedText(text, BROLL_NAME_MAX) || stored || "");
  // why: a line a co-writer moved keeps its words, and a rename still aimed at its old place is refused for good
  if (to.shared && now?.rowId && target?.id === to.id) {
    Object.assign(target, { rowId: now.rowId, ordinal: now.ordinal, markerless: now.markerless });
  }
  const unlined = to.shared && !!now && !now.rowId && !!target?.rowId && target.id === to.id;
  const wrote = to.drafts.submit(to.box, to.id, text, unlined ? () => {
    if (!to.quiet) to.notices.show("This shot is no longer in the script, so its name was not changed.", "warn");
    return "kept";
  } : to.save, to.quiet, typedFrom(input));
  if (wrote === "saved") told();
  // why: the refusal asks for another try, so the next one renames the shot as it stands and names what it replaces
  else if (to.shared && missed && now && target) Object.assign(target, now);
  return wrote;
}
