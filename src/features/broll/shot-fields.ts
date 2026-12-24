import { BROLL_NAME_MAX, BROLL_TEXT_MAX } from "../../core/document/broll.ts";
import { cappedLongText, cappedText, typedText } from "../../core/document/text-policy.ts";
import type { BrollEntry } from "../../core/production/broll.ts";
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

export function submitShotField(to: ShotSubmit, field: ShotField, el: HTMLInputElement | HTMLTextAreaElement, stored: string): TypedWrite {
  const theirs = to.shared ? stored : null;
  if (field === "location") {
    const told = replacing(el, theirs, to.notices, fieldText(field, el.value));
    const wrote = to.drafts.submit(to.box, to.id, el.value, to.save, to.quiet);
    if (wrote === "saved") told();
    return wrote;
  }
  const note = noteToSave(el as HTMLTextAreaElement, theirs, BROLL_TEXT_MAX, to.notices);
  if (!note) {
    to.drafts.revise(to.box, to.id, el.value, el.defaultValue);
    el.setAttribute("data-unsaved", "true");
    return "kept";
  }
  const wrote = to.drafts.submit(to.box, to.id, note.text, to.save, to.quiet);
  if (wrote === "saved") note.wrote();
  return wrote;
}

export function submitShotName(to: ShotSubmit, input: HTMLInputElement | HTMLTextAreaElement, text: string,
  now: BrollEntry | null, target: BrollEntry | null): TypedWrite {
  // why: a shot written in the script is renamed from the words it had, so newer words leave nothing replaced
  const missed = !!now?.rowId && target?.id === to.id && target.name !== now.name;
  const stored = !to.shared || missed ? null : now?.name ?? "";
  const told = replacing(input, stored, to.notices, cappedText(text, BROLL_NAME_MAX) || stored || "");
  const wrote = to.drafts.submit(to.box, to.id, text, to.save, to.quiet);
  if (wrote === "saved") told();
  return wrote;
}
