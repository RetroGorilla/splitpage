import { POST_CATEGORIES } from "./sheet-table.ts";
import type { PresentedProductionEntry } from "../../core/production/index.ts";

export function paintCountBadge(id: string, count: number): void {
  const badge = document.getElementById(id);
  if (!badge) return;
  if (count > 0) { badge.hidden = false; badge.textContent = count > 99 ? "99+" : String(count); }
  else badge.hidden = true;
}

export function productionCount(entries: readonly Pick<PresentedProductionEntry, "cat">[]): number {
  return entries.filter(entry => !POST_CATEGORIES.includes(entry.cat.id)).length;
}