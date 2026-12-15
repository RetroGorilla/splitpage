import { archiveAt, archivedBeats, restoreArchived } from "../../core/document/archive.ts";
import type { DocumentRow } from "../../core/document/validated.ts";
import { changeSet } from "../session/change-set.ts";
import type { ChangeSet } from "../session/change-set.ts";
import type { Command, DocumentView, Plan } from "../session/document-session.ts";
import type { StampPorts } from "../session/ports.ts";
import { CELL_TEXT_DERIVES } from "./cell-text.ts";
import { toPlainText } from "../../core/text/projections.ts";
import type { TextServices } from "../text/services.ts";
import { scenesAfterRemoval, scenesInOrder, withSceneFirstBeat, writeScenes } from "../../core/document/scenes.ts";
import { applyParagraphFlags, paragraphCells, paragraphFlagsAfterOrder } from "./paragraphs.ts";

export interface CreatedBeatCommand extends Command {
  readonly created: () => string | null;
}

function indexOf(rows: DocumentView["rows"], rowId: string): number {
  return rows.findIndex(function (r) { return r.id === rowId; });
}

function liveIndex(rows: DocumentRow[], rowId: string, doing: string): number {
  const at = rows.findIndex(function (r) { return r.id === rowId; });
  if (at === -1) throw new Error("scene " + rowId + " left the document before it was " + doing);
  return at;
}

function reorderedChange(scenes = false, cells: ChangeSet["cells"] = []): ChangeSet {
  return changeSet({ rowsMoved: true, cells, docFields: scenes ? ["sections"] : [], derive: CELL_TEXT_DERIVES, saveNow: true });
}

export function addBeatCommand(afterId: string | null, createdId: string, ports: StampPorts): CreatedBeatCommand {
  let created: string | null = null;
  return {
    name: "add-scene",
    needs: "edit",
    structure: { kind: "insert-beat", id: afterId },
    created: () => created,
    plan: function (doc): Plan | null {
      created = null;
      if (afterId !== null && indexOf(doc.rows, afterId) === -1) return null;
      created = createdId;
      return {
        changes: changeSet({ rowsInserted: [createdId] }),
        apply: function (live) {
          const created: DocumentRow = {
            id: createdId, visualText: "", imageRef: null, audioText: "",
            status: "todo", updatedAt: ports.clock.nowIso(), updatedBy: ports.editor.name()
          };
          if (afterId === null) live.rows.push(created);
          else live.rows.splice(liveIndex(live.rows, afterId, "given a scene below it") + 1, 0, created);
        }
      };
    }
  };
}

export function deleteBeatCommand(rowId: string): Command {
  return {
    name: "delete-scene",
    needs: "edit",
    structure: { kind: "remove-beat", id: rowId },
    plan: function (doc): Plan | null {
      if (indexOf(doc.rows, rowId) === -1) return null;
      const hadScenes = !!scenesInOrder(doc);
      const scenes = scenesAfterRemoval(doc, new Set([rowId]));
      const flags = paragraphFlagsAfterOrder(doc, idsOf(doc).filter(id => id !== rowId), scenes);
      return {
        changes: changeSet({ rowsRemoved: [rowId], cells: paragraphCells(flags), docFields: hadScenes ? ["sections"] : [], derive: CELL_TEXT_DERIVES }),
        apply: function (live) {
          live.rows.splice(liveIndex(live.rows, rowId, "deleted"), 1);
          if (hadScenes) writeScenes(live, scenes);
          applyParagraphFlags(live.rows, flags);
        }
      };
    }
  };
}

function orderAfterMove(ids: readonly string[], rowId: string, targetId: string, after: boolean): string[] {
  const rest = ids.filter(function (id) { return id !== rowId; });
  const dest = rest.indexOf(targetId);
  rest.splice(after ? dest + 1 : dest, 0, rowId);
  return rest;
}

function sameOrder(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every(function (id, i) { return id === b[i]; });
}

function reorderTo(live: DocumentRow[], order: readonly string[]): void {
  const byId = new Map(live.map(function (r) { return [r.id, r]; }));
  const next = order.map(function (id) {
    const row = byId.get(id);
    if (!row) throw new Error("scene " + id + " left the document before the scenes were reordered");
    return row;
  });
  if (next.length !== live.length) throw new Error("the scenes changed before they were reordered");
  live.splice(0, live.length, ...next);
}

function idsOf(doc: DocumentView): string[] {
  return doc.rows.map(function (r) { return r.id; });
}

export function moveBeatCommand(rowId: string, targetId: string, after: boolean, intoScene?: string): Command {
  return {
    name: "move-scene",
    needs: "edit",
    structure: { kind: "move-beat", id: rowId, target: targetId, after, ...intoScene ? { intoScene } : {} },
    plan: function (doc, capability) {
      const can = capability.moves();
      if (!can.allowed) return { refused: can.reason };
      const from = indexOf(doc.rows, rowId), to = indexOf(doc.rows, targetId);
      if (from === -1 || to === -1 || from === to) return null;
      const ids = idsOf(doc);
      const order = orderAfterMove(ids, rowId, targetId, after);
      const original = scenesInOrder(doc);
      const scenes = scenesAfterRemoval(doc, new Set([rowId]))?.map(scene =>
        scene.id === intoScene ? withSceneFirstBeat(scene, rowId) : scene);
      if (sameOrder(ids, order) && (!intoScene || JSON.stringify(scenes) === JSON.stringify(original))) return null;
      const flags = paragraphFlagsAfterOrder(doc, order, scenes, rowId);
      return {
        changes: reorderedChange(!!original, paragraphCells(flags)),
        apply: function (live) {
          reorderTo(live.rows, order);
          applyParagraphFlags(live.rows, flags);
          if (original) {
            writeScenes(live, scenes);
            writeScenes(live, scenesInOrder(live));
          }
        }
      };
    }
  };
}

function orderAfterMoveMany(ids: readonly string[], moving: ReadonlySet<string>, ordered: readonly string[], targetId: string, after: boolean): string[] {
  const rest = ids.filter(function (id) { return !moving.has(id); });
  const dest = rest.indexOf(targetId);
  if (dest === -1) return ids.slice();
  rest.splice(after ? dest + 1 : dest, 0, ...ordered);
  return rest;
}

export function shiftBeatsTarget(
  rows: readonly { readonly id: string }[],
  ids: readonly string[],
  dir: -1 | 1
): { readonly ordered: readonly string[]; readonly target: string; readonly after: boolean } | null {
  const wanted = new Set(ids);
  if (!wanted.size) return null;
  const ordered: string[] = [];
  const positions: number[] = [];
  rows.forEach((row, i) => {
    if (wanted.has(row.id)) { ordered.push(row.id); positions.push(i); }
  });
  if (!ordered.length || ordered.length === rows.length) return null;
  if (dir < 0) {
    const first = positions[0] as number;
    if (first > 0) return { ordered, target: (rows[first - 1] as { readonly id: string }).id, after: false };
    const last = positions[positions.length - 1] as number;
    if (last === ordered.length - 1) return null;
    for (let i = 0; i < last; i++) {
      const id = (rows[i] as { readonly id: string }).id;
      if (!wanted.has(id)) return { ordered, target: id, after: false };
    }
    return null;
  }
  const last = positions[positions.length - 1] as number;
  if (last < rows.length - 1) return { ordered, target: (rows[last + 1] as { readonly id: string }).id, after: true };
  const first = positions[0] as number;
  if (first === rows.length - ordered.length) return null;
  for (let i = rows.length - 1; i > first; i--) {
    const id = (rows[i] as { readonly id: string }).id;
    if (!wanted.has(id)) return { ordered, target: id, after: true };
  }
  return null;
}

export function moveBeatsCommand(rowIds: readonly string[], targetId: string, after: boolean, intoScene?: string): Command {
  const ids = rowIds.slice();
  return {
    name: "move-scenes",
    needs: "edit",
    structure: { kind: "move-beats", ids, target: targetId, after, ...intoScene ? { intoScene } : {} },
    plan: function (doc, capability) {
      const can = capability.moves();
      if (!can.allowed) return { refused: can.reason };
      const wanted = new Set(ids);
      if (!wanted.size || wanted.has(targetId) || indexOf(doc.rows, targetId) === -1) return null;
      const ordered = doc.rows.filter(r => wanted.has(r.id)).map(r => r.id);
      if (!ordered.length) return null;
      const moving = new Set(ordered);
      const docIds = idsOf(doc);
      const order = orderAfterMoveMany(docIds, moving, ordered, targetId, after);
      const original = scenesInOrder(doc);
      const scenes = scenesAfterRemoval(doc, moving)?.map(scene =>
        scene.id === intoScene ? withSceneFirstBeat(scene, ordered[0] as string) : scene);
      if (sameOrder(docIds, order) && (!intoScene || JSON.stringify(scenes) === JSON.stringify(original))) return null;
      const flags = paragraphFlagsAfterOrder(doc, order, scenes, ordered);
      return {
        changes: reorderedChange(!!original, paragraphCells(flags)),
        apply: function (live) {
          reorderTo(live.rows, order);
          applyParagraphFlags(live.rows, flags);
          if (original) {
            writeScenes(live, scenes);
            writeScenes(live, scenesInOrder(live));
          }
        }
      };
    }
  };
}

export function shiftBeatsCommand(rowIds: readonly string[], dir: -1 | 1): Command {
  const ids = rowIds.slice();
  return {
    name: "shift-scenes",
    needs: "edit",
    structure: { kind: "shift-beats", ids, direction: dir },
    plan: function (doc, capability) {
      const can = capability.moves();
      if (!can.allowed) return { refused: can.reason };
      const plan = shiftBeatsTarget(doc.rows, ids, dir);
      if (!plan) return null;
      return moveBeatsCommand(plan.ordered, plan.target, plan.after).plan(doc, capability);
    }
  };
}

export function swapBeatsCommand(rowId: string, dir: -1 | 1): Command {
  return {
    name: "swap-scenes",
    needs: "edit",
    structure: { kind: "swap-beats", id: rowId, direction: dir },
    plan: function (doc, capability) {
      const can = capability.moves();
      if (!can.allowed) return { refused: can.reason };
      const at = indexOf(doc.rows, rowId);
      const other = at + dir;
      if (at === -1 || other < 0 || other >= doc.rows.length) return null;
      return moveBeatCommand(rowId, (doc.rows[other] as DocumentView["rows"][number]).id, dir > 0).plan(doc, capability);
    }
  };
}

const NBSP = "\u00a0";

function hasItems(value: unknown): boolean {
  return !!value && !!(value as { readonly length?: unknown }).length;
}

export function isBlankBeat(
  doc: Pick<DocumentView, "comments">,
  row: DocumentView["rows"][number] | null | undefined,
  text: Pick<TextServices, "cellOf">
): boolean {
  if (!row) return false;
  const plainOf = (html: unknown): string => toPlainText(text.cellOf(html || "")).replaceAll(NBSP, " ");
  if (plainOf(row.visualText).trim() || plainOf(row.audioText).trim()) return false;
  if (row["imageRef"] || hasItems(row["moreImages"]) || hasItems(row["imageLinks"])) return false;
  if (typeof row["lengthSeconds"] === "number") return false;
  return !(doc.comments || []).some(function (c) { return c && c["rowId"] === row.id; });
}

export function archiveBeatCommand(id: string, restore = false): Command {
  return {
    name: restore ? "restore-beat" : "archive-beat", needs: "edit",
    structure: { kind: "archive-beat", id, restore },
    plan(doc) {
      const index = indexOf(doc.rows, id);
      const archived = archivedBeats(doc).some(row => row.id === id);
      if (archived !== restore || (index === -1) !== restore) return null;
      return {
        changes: changeSet({ ...(restore ? { rowsInserted: [id] } : { rowsRemoved: [id] }),
          docFields: ["archivedBeats", "sections"], derive: CELL_TEXT_DERIVES, saveNow: true }),
        apply(live) {
          if (restore) restoreArchived(live, id);
          else archiveAt(live, index);
        }
      };
    }
  };
}
