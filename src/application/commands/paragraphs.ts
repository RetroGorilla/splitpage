import { sceneFirstBeatId, scenesInOrder } from "../../core/document/scenes.ts";
import type { DocumentScene } from "../../core/document/scenes.ts";
import type { DocumentRow } from "../../core/document/validated.ts";
import type { DocumentView } from "../session/document-session.ts";

export interface ParagraphFlagChange {
  readonly rowId: string;
  readonly start: boolean;
}

export function paragraphMembership(doc: {
  readonly rows: readonly { readonly id: string; readonly paragraphStart?: unknown }[];
  readonly sections?: unknown;
}): Map<string, string> {
  const anchors = new Set(scenesInOrder(doc)?.map(sceneFirstBeatId));
  const membership = new Map<string, string>();
  let first = "";
  doc.rows.forEach((row, at) => {
    if (at === 0 || row.paragraphStart === true || anchors.has(row.id)) first = row.id;
    membership.set(row.id, first);
  });
  return membership;
}

export function paragraphFlagsAfterOrder(
  doc: DocumentView, order: readonly string[], scenes: readonly DocumentScene[] | undefined, moved?: string | readonly string[]
): ParagraphFlagChange[] {
  const membership = paragraphMembership(doc);
  const anchors = new Set(scenes?.map(sceneFirstBeatId));
  const byId = new Map(doc.rows.map(row => [row.id, row]));
  const movedList = typeof moved === "string" ? [moved] : moved ?? [];
  if (movedList.length) {
    const firstAt = order.indexOf(movedList[0] as string);
    const lastAt = order.indexOf(movedList[movedList.length - 1] as string);
    const before = firstAt > 0 ? membership.get(order[firstAt - 1] ?? "") : undefined;
    const after = lastAt >= 0 ? membership.get(order[lastAt + 1] ?? "") : undefined;
    if (before && before === after) {
      for (const id of movedList) {
        if (!anchors.has(id)) membership.set(id, before);
      }
    }
  }
  return order.flatMap((rowId, at) => {
    const row = byId.get(rowId);
    if (!row) return [];
    const implicit = at === 0 || anchors.has(rowId);
    const start = membership.get(rowId) !== membership.get(order[at - 1] ?? "");
    const flag = implicit ? row.paragraphStart === true : start;
    return flag === (row.paragraphStart === true) ? [] : [{ rowId, start: flag }];
  });
}

export function paragraphCells(changes: readonly ParagraphFlagChange[]) {
  return changes.map(({ rowId }) => ({ rowId, field: "paragraphStart" }));
}

export function applyParagraphFlags(rows: DocumentRow[], changes: readonly ParagraphFlagChange[]): void {
  const byId = new Map(rows.map(row => [row.id, row]));
  for (const change of changes) {
    const row = byId.get(change.rowId);
    if (!row) throw new Error("beat " + change.rowId + " left the paragraph before it was updated");
    if (change.start) row.paragraphStart = true;
    else delete row.paragraphStart;
  }
}
