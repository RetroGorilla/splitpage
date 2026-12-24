import { boxName } from "../common/open-boxes.ts";
import { removedShotText } from "./follow-shots.ts";
import type { TypedDraft } from "../common/typed-drafts.ts";

export const BROLL_BOXES = ["broll-notes-input", "broll-ref-input", "broll-loc-input", "broll-rename-input", "broll-prop-input",
  "broll-person-input", "broll-bulk-input", "broll-add-input"];

const UNSAVED_WHAT: Readonly<Record<string, string>> = {
  "broll-notes-input": "note", "broll-ref-input": "line it cuts against", "broll-loc-input": "location", "broll-rename-input": "new name",
  "broll-prop-input": "prop", "broll-person-input": "new person", "broll-bulk-input": "text", "broll-add-input": "shot"
};

export function unsavedLabel(draft: TypedDraft, shot: string | undefined): string {
  const what = UNSAVED_WHAT[draft.box] ?? "text";
  if (draft.box === "broll-bulk-input") return "Selected shots: unsaved " + draft.record;
  if (draft.box === "broll-add-input") return "New shot: unsaved name";
  if (shot !== undefined) return shot + ": unsaved " + what;
  return draft.record ? removedShotText(what) : "The selected shots were removed, so the " + what + " was not saved";
}

export function brollBoxName({ box, record }: Pick<TypedDraft, "box" | "record">, shot: string | undefined): string {
  const where = "the B-roll list";
  if (box === "broll-add-input") return boxName("the new shot", "", where);
  if (box === "broll-bulk-input") return boxName("the " + record + " for the selected shots", "", where);
  return boxName("the " + (UNSAVED_WHAT[box] ?? "text") + " for", shot || "Untitled shot", where);
}
