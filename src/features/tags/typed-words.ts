import { boxName } from "../common/open-boxes.ts";

export const TAG_DRAFT_BOXES = ["tag-notes-input", "tag-path-input", "tag-person-input", "tag-rename-input", "bulk-person-input", "gear-quickadd-input"];

export const TAG_UNSAVED_WHAT: Readonly<Record<string, string>> = {
  "tag-notes-input": "notes", "tag-path-input": "file path", "tag-person-input": "new person", "tag-rename-input": "new name",
  "bulk-person-input": "new person", "gear-quickadd-input": "gear list"
};

export function createTagDraftRecords(canonical: (record: string) => string | undefined) {
  let drawn: ReadonlySet<string | null> = new Set();
  let previous: ReadonlySet<string | null> | null = null;
  return {
    draw: (ids: readonly (string | null)[], draw: () => void) => {
      const prior = previous;
      previous = drawn;
      drawn = new Set(ids);
      try { draw(); } finally { previous = prior; }
    },
    shown: (record: string): string => {
      if (!previous) return record;
      const id = canonical(record);
      return id && drawn.has(id) && !previous.has(id) ? id : record;
    }
  };
}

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
