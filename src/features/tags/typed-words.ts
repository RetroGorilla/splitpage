import { boxName, keepTypedFrom, typedFrom } from "../common/open-boxes.ts";

export const TAG_DRAFT_BOXES = ["tag-notes-input", "tag-path-input", "tag-person-input", "tag-rename-input", "bulk-person-input", "gear-quickadd-input"];

export const TAG_UNSAVED_WHAT: Readonly<Record<string, string>> = {
  "tag-notes-input": "notes", "tag-path-input": "file path", "tag-person-input": "new person", "tag-rename-input": "new name",
  "bulk-person-input": "new person", "gear-quickadd-input": "gear list"
};

export function createTagDraftRecords(canonical: (record: string) => string | undefined) {
  let drawn: ReadonlyMap<string | null, string> = new Map();
  let previous: ReadonlyMap<string | null, string> | null = null;
  return {
    draw: (items: readonly { readonly id: string | null; readonly key: string }[], draw: () => void) => {
      const prior = previous;
      previous = drawn;
      drawn = new Map(items.map(({ id, key }) => [id, key]));
      try { draw(); } finally { previous = prior; }
    },
    shown: (record: string): string => {
      const key = previous?.get(record);
      if (key === undefined) return record;
      const id = canonical(record);
      return id && drawn.get(id) === key ? id : record;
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

// why: By scene draws one item twice, and Save would write the older card's words over the newer ones
export function syncTagCopies(box: HTMLInputElement | HTMLTextAreaElement): void {
  if (!box.matches(".tag-rename-input, .tag-person-input")) return;
  const key = box.getAttribute("data-key"), panel = box.closest("#production-panel, #gear-panel");
  for (const other of panel?.querySelectorAll<HTMLInputElement>("." + tagBoxKind(box)) ?? []) {
    if (other === box || other.getAttribute("data-key") !== key) continue;
    other.value = box.value;
    keepTypedFrom(other, typedFrom(box));
    other.toggleAttribute("data-unsaved", other.value !== other.defaultValue);
  }
}
