import type { NoticePort } from "../../application/effects/ports.ts";
import { TAG_CATEGORIES } from "../../core/production/looks.ts";
import type { TagRenameBlock, TagRenameStep } from "../../core/production/tag-rename.ts";
import { onScreen, touched, typedFrom } from "../common/open-boxes.ts";
import { overwriting } from "../common/same-box.ts";

export function renameBlockedNotice(block: TagRenameBlock): string {
  const cat = TAG_CATEGORIES.find(c => c.id === block.label.cat);
  const label = cat ? cat.label + " " : "";
  if (block.why === "inner") return "Not renamed: the new name must include " + block.label.name + ", the " + label + "tag inside " + block.other.name + ".";
  if (block.why === "touching") return "Not renamed: two mentions of " + block.label.name + ", the " + label + "tag, sit side by side and would join into one.";
  if (block.why === "kept") return "Not renamed: " + block.label.name + ", the " + label + "tag this merge keeps, holds " + block.other.name + " and would have to be renamed too.";
  const outer = "Not renamed: " + block.label.name + ", the " + label + "tag around " + block.other.name + ", ";
  if (block.why === "taken") return outer + "would become " + block.to + ", which is already a " + label + "name.";
  if (block.why === "long") return outer + "would get a name longer than 80 characters.";
  if (block.why === "differs") return outer + "has a mention that reads differently from its name.";
  return outer + "does not hold " + block.other.name + " in the same place in every mention, so its new name is unclear.";
}

export function cascadeNotice(steps: readonly TagRenameStep[]): string {
  return steps.map(step => "; " + step.from + " is now " + step.to).join("");
}

export function replacingTagName(stored: string | null, renamed: string, notices: Pick<NoticePort, "show">,
  since: string | null, held: string | null): { readonly from: string | undefined; readonly told: () => void } {
  const box = [...document.querySelectorAll<HTMLInputElement>(".tag-rename-input, .sheet-rename-input")].find(el => el.value === renamed);
  const from = since ?? (box && onScreen(box) && touched(box) ? typedFrom(box) : held);
  return { from: from ?? stored ?? undefined, told: overwriting(from, stored, renamed.trim() || stored || "", notices) };
}
