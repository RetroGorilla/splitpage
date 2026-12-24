import { cappedText } from "../../core/document/text-policy.ts";
import { archivedBeats, expandArchived, projectArchive } from "../../core/document/archive.ts";
import { OPENING_SCENE_NAME, newScene, sceneFirstBeatId, sceneGroups, scenesInOrder, writeScenes } from "../../core/document/scenes.ts";
import type { DocumentScene } from "../../core/document/scenes.ts";
import { changeSet } from "../session/change-set.ts";
import type { Command, DocumentStructureIntent, DocumentView, Plan } from "../session/document-session.ts";
import { CELL_TEXT_DERIVES } from "./cell-text.ts";

function sceneEdit(name: string, structure: DocumentStructureIntent, update: (doc: DocumentView) => readonly DocumentScene[] | null): Command {
  return {
    name, needs: "edit", structure,
    plan(doc): Plan | null {
      const next = update(doc);
      if (next === null || JSON.stringify(next) === JSON.stringify(scenesInOrder(doc) ?? [])) return null;
      return {
        changes: changeSet({ docFields: ["sections"], derive: CELL_TEXT_DERIVES, saveNow: true }),
        apply(live) { writeScenes(live, next); }
      };
    }
  };
}

export function addSceneCommand(firstBeatId: string, id: string, name: string): Command {
  return sceneEdit("add-section", { kind: "add-heading", id, beat: firstBeatId, name }, doc => {
    const scenes = scenesInOrder(doc) ?? [];
    const clean = cappedText(name, 200);
    if (!clean || !/^[A-Za-z0-9_-]+$/.test(id) || !doc.rows.some(row => row.id === firstBeatId) ||
      scenes.some(scene => scene.id === id || sceneFirstBeatId(scene) === firstBeatId)) return null;
    return scenesInOrder({ rows: doc.rows, sections: [...scenes, newScene(id, clean, firstBeatId)] }) ?? [];
  });
}

export function renameSceneCommand(id: string, name: string): Command {
  return sceneEdit("rename-section", { kind: "rename-heading", id, name }, doc => {
    const clean = cappedText(name, 200);
    if (!clean) return null;
    return (scenesInOrder(doc) ?? []).map(scene => scene.id === id ? { ...scene, name: clean } : scene);
  });
}

export function removeSceneCommand(id: string): Command {
  return {
    name: "remove-section", needs: "edit",
    structure: { kind: "remove-heading", id },
    plan(doc): Plan | null {
      const scenes = scenesInOrder(doc);
      const scene = scenes?.find(item => item.id === id);
      if (!scene) return null;
      const rowId = sceneFirstBeatId(scene);
      const flagged = doc.rows.find(row => row.id === rowId)?.paragraphStart === true;
      const changes = flagged ? [] : [{ rowId, field: "paragraphStart" }];
      return {
        changes: changeSet({ cells: changes, docFields: ["sections"], derive: CELL_TEXT_DERIVES, saveNow: true }),
        apply(live) {
          const first = live.rows.find(row => row.id === rowId);
          if (!first) throw new Error("scene's first beat left before its header was removed");
          first.paragraphStart = true;
          writeScenes(live, scenes?.filter(item => item.id !== id));
        }
      };
    }
  };
}

export function moveSceneCommand(id: string, targetId: string, after: boolean, opening?: { beat: string; id: string }): Command {
  return {
    name: "move-section", needs: "edit",
    structure: { kind: "move-heading", id, target: targetId, after, ...(opening && { opening }) },
    plan(doc, capability) {
      const can = capability.moves();
      if (!can.allowed) return { refused: can.reason };
      const groups = sceneGroups(doc);
      const moving = groups.find(group => group.scene.id === id);
      if (opening && (targetId || after || doc.rows[0]?.id !== opening.beat || !groups[0]?.start ||
          !/^[A-Za-z0-9_-]+$/.test(opening.id) || groups.some(group => group.scene.id === opening.id))) return null;
      const target = opening ? { start: 0, end: groups[0]?.start ?? 0 } : groups.find(group => group.scene.id === targetId);
      if (!moving || !target || moving === target) return null;
      const archived = new Set(archivedBeats(doc).map(row => row.id));
      const full = expandArchived(doc), fullGroups = sceneGroups(full);
      const source = fullGroups.find(group => group.scene.id === id) ?? moving;
      const dest = opening ? { start: 0, end: fullGroups[0]?.start ?? 0 } :
        fullGroups.find(group => group.scene.id === targetId) ?? target;
      const movedIds = full.rows.slice(source.start, source.end).map(row => row.id);
      const movingSet = new Set(movedIds);
      const remaining = full.rows.filter(row => !movingSet.has(row.id)).map(row => row.id);
      const anchor = full.rows[after ? dest.end - 1 : dest.start]?.id;
      if (!anchor) return null;
      const at = remaining.indexOf(anchor) + (after ? 1 : 0);
      remaining.splice(at, 0, ...movedIds);
      if (remaining.filter(rowId => !archived.has(rowId)).every((rowId, i) => rowId === doc.rows[i]?.id)) return null;
      return {
        changes: changeSet({ rowsMoved: true, docFields: archived.size ? ["sections", "archivedBeats"] : ["sections"],
          derive: CELL_TEXT_DERIVES, saveNow: true }),
        apply(live) {
          const expanded = expandArchived(live);
          const byId = new Map(expanded.rows.map(row => [row.id, row]));
          const rows = remaining.map(rowId => {
            const row = byId.get(rowId);
            if (!row) throw new Error("scene left the section before it was moved");
            return row;
          });
          const sections = scenesInOrder(expanded) ?? [];
          if (opening && expanded.rows[0]) sections.push(newScene(opening.id, OPENING_SCENE_NAME, expanded.rows[0].id));
          const reordered = { rows, sections: scenesInOrder({ rows, sections }), archivedBeats: live.archivedBeats };
          projectArchive(reordered, archived);
          live.rows.splice(0, live.rows.length, ...reordered.rows);
          if (archived.size) live.archivedBeats = reordered.archivedBeats;
          writeScenes(live, reordered.sections);
        }
      };
    }
  };
}
