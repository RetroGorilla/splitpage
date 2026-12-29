import { sceneGroups, scenesInOrder } from "../document/scenes.ts";
import type { DocumentScene, SceneDocument } from "../document/scenes.ts";

export type FlowLocation =
  | { readonly kind: "beat"; readonly rowId: string; readonly offset: number }
  | { readonly kind: "heading"; readonly sceneId: string; readonly offset: number };

export function scenesOf(doc: SceneDocument): readonly DocumentScene[] {
  const scenes = scenesInOrder(doc) ?? [];
  if (!scenes.length || !Array.isArray(doc.sections)) return scenes;
  // why: editing positions refer to the original heading, including whitespace trimmed by scene normalization
  const pending = new Map(scenes.map((scene, index) => [scene.id, index]));
  for (const item of doc.sections as readonly DocumentScene[]) {
    const index = pending.get(item?.id);
    if (index === undefined) continue;
    const scene = scenes[index] as DocumentScene;
    if (item.firstSceneId !== scene.firstSceneId) continue;
    if (typeof item.name === "string") scenes[index] = { ...scene, name: item.name };
    pending.delete(scene.id);
  }
  return scenes;
}

export function indexOfRow(doc: SceneDocument, rowId: string): number {
  return doc.rows.findIndex(row => row.id === rowId);
}

export function orderKey(doc: SceneDocument, pos: FlowLocation): [number, number] {
  if (pos.kind === "beat") return [indexOfRow(doc, pos.rowId) * 2 + 1, pos.offset];
  const group = sceneGroups(doc).find(item => item.scene.id === pos.sceneId);
  return [(group?.start ?? -1) * 2, pos.offset];
}

export function compareKeys(a: [number, number], b: [number, number]): number {
  return a[0] - b[0] || a[1] - b[1];
}

export function flowComparator(doc: SceneDocument) {
  const beats = new Map(doc.rows.map((row, index) => [row.id, index * 2 + 1]));
  const headings = new Map(sceneGroups(doc).map(group => [group.scene.id, group.start * 2]));
  const rank = (pos: FlowLocation) => pos.kind === "beat" ? beats.get(pos.rowId) ?? -1 : headings.get(pos.sceneId) ?? -2;
  return (a: FlowLocation, b: FlowLocation) => rank(a) - rank(b) || a.offset - b.offset;
}
