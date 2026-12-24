import type { ChangeSet } from "../../application/session/change-set.ts";

export function createRenderWork() {
  return { beatsBuilt: 0, beatsInspected: 0, beatPartsBuilt: 0, orderChanges: 0, fullPaints: {} as Record<string, number> };
}

export function copyRenderWork(work: ReturnType<typeof createRenderWork> | null) {
  return work ? { ...work, fullPaints: { ...work.fullPaints } } : createRenderWork();
}

export function sessionPaintReason(kind: string, changes: ChangeSet, peer: boolean): string {
  const source = peer ? "peer" : kind;
  if (changes.whole) return source + ":document";
  if (changes.rowsInserted.length) return source + ":insert";
  if (changes.rowsRemoved.length) return source + ":remove";
  if (changes.rowsMoved) return source + ":move";
  if (changes.docFields.length) return source + ":" + changes.docFields.join(",");
  return source + ":fields";
}
