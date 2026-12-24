import { boxName } from "../common/open-boxes.ts";

export const TAG_DRAFT_BOXES = ["tag-notes-input", "tag-path-input", "tag-person-input", "tag-rename-input", "bulk-person-input", "gear-quickadd-input"];

export const TAG_UNSAVED_WHAT: Readonly<Record<string, string>> = {
  "tag-notes-input": "notes", "tag-path-input": "file path", "tag-person-input": "new person", "tag-rename-input": "new name",
  "bulk-person-input": "new person", "gear-quickadd-input": "gear list"
};

export function tagBoxKind(el: HTMLElement): string {
  return TAG_DRAFT_BOXES.find(box => el.id === box || el.classList.contains(box)) ?? "";
}

export function tagBoxRecord(el: HTMLElement): string {
  return el.getAttribute("data-registry-id") || el.classList.contains("tag-rename-input") && el.getAttribute("data-key") || "";
}

export function tagBoxName(box: string, item: string | null): string {
  const what = "the " + (TAG_UNSAVED_WHAT[box] ?? "text"), where = box === "gear-quickadd-input" ? "Gear" : "Production";
  return item === null ? boxName(what, "", where) : boxName(what + " for", item, where);
}
