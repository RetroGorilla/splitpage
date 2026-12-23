import type { BrollEntry } from "../../core/production/broll.ts";
import type { TypedDraft, TypedDrafts } from "../common/typed-drafts.ts";

export type SettledId = (id: string) => string;

export const SHOT_TEXT_KEPT = ". The text is kept at the top of the b-roll list.";

export function removedShotText(what: string): string {
  return "The shot was removed, so its " + what + " was not saved";
}

export function followInPage(root: Element | null, settledId: SettledId): void {
  if (!root) return;
  for (const el of [root, ...root.querySelectorAll("[data-id]")]) {
    const id = el.getAttribute("data-id");
    if (id === null || settledId(id) === id) continue;
    el.setAttribute("data-id", settledId(id));
    if (el.hasAttribute("data-note-cell")) el.setAttribute("data-note-cell", "shot:" + settledId(id));
  }
}

export function followKeys<T>(held: Map<string, T>, settledId: SettledId, moved: (value: T, id: string) => T = value => value): void {
  for (const [id, value] of [...held]) {
    const now = settledId(id);
    if (now === id) continue;
    held.delete(id);
    if (!held.has(now)) held.set(now, moved(value, now));
  }
}

// why: a name box checks the name it opened with, so the shot's new id keeps that name
export function followTarget(target: BrollEntry, id: string, entries: readonly BrollEntry[]): BrollEntry {
  const now = entries.find(entry => entry.id === id);
  return now && id !== target.id ? { ...now, name: target.name } : target;
}

export function wordsOfRemovedShots(drafts: TypedDrafts, live: ReadonlySet<string>): readonly TypedDraft[] {
  const exists = ({ record }: TypedDraft) => !record || live.has(record);
  for (const draft of drafts.held()) if (!exists(draft) && !draft.text.trim()) drafts.drop(draft.box, draft.record);
  return drafts.hidden(() => true, exists);
}
