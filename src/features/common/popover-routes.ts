import { targetOf } from "./dom.ts";

export interface PopoverAnswers {
  readonly confirm: (wrap: Element | null) => void;
  readonly cancel: (wrap: Element | null) => void;
}

type PopoverKind = "link" | "video";
type Realm = Pick<typeof globalThis, "Element">;

const WRAP = ".field-wrap";

export function popoverClick(realm: Realm, e: MouseEvent, kind: PopoverKind, answers: PopoverAnswers): boolean {
  const target = targetOf(realm, e);
  for (const answer of ["confirm", "cancel"] as const) {
    const button = target?.closest('[data-action="' + kind + "-" + answer + '"]');
    if (button) { answers[answer](button.closest(WRAP)); return true; }
  }
  return false;
}

export function popoverKeydown(realm: Realm, e: KeyboardEvent, kind: PopoverKind, answers: PopoverAnswers): boolean {
  const target = targetOf(realm, e);
  if (!target?.matches("." + kind + "-popover input")) return false;
  if (e.key === "Enter") {
    e.preventDefault();
    answers.confirm(target.closest(WRAP));
  } else if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    answers.cancel(target.closest(WRAP));
  }
  return true;
}
