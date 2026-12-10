import { tagCategory } from "../../core/production/looks.ts";
import { escapeHtml } from "../../core/document/text-policy.ts";
import type { TagCategoryId } from "../../core/document/tags.ts";

export interface TagShortcut {
  readonly open: string;
  readonly close: string;
  readonly cat: TagCategoryId;
  readonly inner?: true;
}

export const TAG_SHORTCUTS: readonly TagShortcut[] = [
  { open: "[", close: "]", cat: "prop" },
  { open: "{", close: "}", cat: "location" },
  { open: "^", close: "^", cat: "cast", inner: true },
  { open: "~", close: "~", cat: "vfx" },
  { open: "|", close: "|", cat: "sound", inner: true },
  { open: "<", close: ">", cat: "gear" }
];

export function tagWrapSymbol(cat: TagCategoryId): string {
  const rule = TAG_SHORTCUTS.find(r => r.cat === cat);
  return rule ? rule.open + " " + rule.close : "";
}

export function tagCategoryMarkHtml(cat: TagCategoryId): string {
  return '<span class="tag-cat-icon" data-tag-cat="' + cat + '" aria-hidden="true"></span><span class="tag-cat-label">' +
    escapeHtml(tagCategory(cat)?.label ?? "") + '</span><span class="tag-cat-wrap" data-tag-cat="' + cat + '">' +
    escapeHtml(tagWrapSymbol(cat)) + "</span>";
}
