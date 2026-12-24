import { OPENING_SCENE_NAME, newScene, normalizeScenes, sceneGroups } from "../document/scenes.ts";
import type { DocumentScene, SceneDocument } from "../document/scenes.ts";

export interface SceneNameCards {
  readonly holds: (id: string, name?: string) => boolean;
  readonly lose: (id: string, lost: string, live: string, base?: string) => void;
}

const NO_CARDS: SceneNameCards = Object.freeze({ holds: () => false, lose: () => {} });

function scenesById(doc: SceneDocument | null | undefined): Map<string, DocumentScene> {
  return new Map((normalizeScenes(doc?.sections) ?? []).map(scene => [scene.id, scene]));
}

// why: moving a scene to the top makes a heading with this name by itself, so a new one is nobody's words
function typedName(name: string, before?: DocumentScene): boolean {
  return before ? name !== before.name : name !== OPENING_SCENE_NAME;
}

function identities(base: SceneDocument | null | undefined, mine: SceneDocument, theirs: SceneDocument, cards: SceneNameCards): Map<string, string> {
  const b = scenesById(base), m = scenesById(mine), t = scenesById(theirs);
  const merged = new Map<string, string>();
  for (const id of new Set([...t.keys(), ...m.keys()])) {
    const bs = b.get(id), ms = m.get(id), ts = t.get(id);
    if (!ms && bs && ts?.name === bs.name) continue;
    if (!ts && bs && ms?.name === bs.name) continue;
    let name = (ts ?? ms)?.name;
    if (ms && ts && ms.name !== ts.name && typedName(ms.name, bs)) {
      // why: a copy whose card already holds the other name has met this conflict, so merging again must not turn it round
      if (!typedName(ts.name, bs) || cards.holds(id, ts.name)) name = ms.name;
      else cards.lose(id, ms.name, ts.name, bs?.name);
    }
    if (name) merged.set(id, name);
  }
  return merged;
}

function sharingNewHeadings(base: SceneDocument | null | undefined, mine: SceneDocument, theirs: SceneDocument, cards: SceneNameCards): SceneDocument[] {
  const b = scenesById(base), m = scenesById(mine), t = scenesById(theirs), ids = new Map<string, string>();
  const theirNew = [...t.values()].filter(scene => !b.has(scene.id) && !m.has(scene.id));
  for (const { id, name, firstSceneId } of m.values()) {
    const other = b.has(id) || t.has(id) ? undefined : theirNew.find(scene => !ids.has(scene.id) && ![...ids.values()].includes(scene.id) &&
      (scene.firstSceneId === firstSceneId || cards.holds(scene.id, name) || cards.holds(id, scene.name) ||
        (scene.name === name && (cards.holds(scene.id) || cards.holds(id)))));
    if (!other) continue;
    const noCard = name === other.name || !typedName(name) || !typedName(other.name);
    const own = cards.holds(id) === cards.holds(other.id) ? noCard && id < other.id : cards.holds(id);
    ids.set(own ? other.id : id, own ? id : other.id);
  }
  return [mine, theirs].map((doc, i) => ids.size
    ? { ...doc, sections: [...(i ? t : m).values()].map(scene => ({ ...scene, id: ids.get(scene.id) ?? scene.id })) } : doc);
}

export function losesTypedScene(base: Partial<SceneDocument>, kept: Partial<SceneDocument>, other: Partial<SceneDocument>, firstBeatId: unknown,
  unchanged: (before: { readonly id: string }, row: { readonly id: string }, doc: Partial<SceneDocument>) => boolean): boolean {
  const scene = normalizeScenes(kept.sections)?.find(item => item.firstSceneId === firstBeatId);
  if (!scene || !typedName(scene.name, scenesById(base as SceneDocument).get(scene.id))) return false;
  return ([[kept, other], [other, kept]] as const).every(([doc, against]) => {
    const rows = doc.rows ?? [], group = sceneGroups({ rows, sections: doc.sections }).find(item => item.scene.id === scene.id);
    return rows.slice(group?.start, group?.end ?? 0).every(row => {
      const before = base.rows?.find(item => item.id === row.id);
      return before && !against.rows?.some(item => item.id === row.id) && unchanged(before, row, doc);
    });
  });
}

interface PlacedBeat { readonly row: { readonly id: string }; id: string }

function keepTypedScenes(placed: readonly PlacedBeat[], names: ReadonlyMap<string, string>, base: SceneDocument | null | undefined,
  sides: readonly SceneDocument[], cards: SceneNameCards): void {
  const before = scenesById(base), populated = new Set(placed.map(item => item.id));
  for (const [id, name] of names) {
    if (populated.has(id) || !typedName(name, before.get(id))) continue;
    const typedIn = sides.filter(doc => scenesById(doc).get(id)?.name === name);
    const own = [...typedIn, ...sides].map(side => {
      let inside = false;
      return sceneGroups(side).flatMap(({ scene, start, end }) => {
        inside = scene.id === id || (inside && !populated.has(scene.id));
        return inside ? side.rows.slice(start, end).flatMap(row => placed.find(item => item.row.id === row.id) ?? []) : [];
      });
    }).find(items => items.length);
    const from = own?.[0]?.id;
    if (!own || from === undefined) continue;
    const group = placed.filter(item => item.id === from), taken = group.filter(item => own.includes(item));
    if (from && taken.length === group.length) {
      const live = names.get(from) ?? "";
      if ((before.has(from) || typedName(live)) && !cards.holds(id, live)) {
        cards.lose(from, name, live);
        continue;
      }
      populated.delete(from);
    }
    for (const item of taken) item.id = id;
    populated.add(id);
  }
}

function membership(doc: SceneDocument): Map<string, string> {
  const out = new Map(doc.rows.map(row => [row.id, ""]));
  for (const group of sceneGroups(doc)) {
    for (let i = group.start; i < group.end; i++) {
      const row = doc.rows[i];
      if (row) out.set(row.id, group.scene.id);
    }
  }
  return out;
}

function mergeOrder(base: readonly string[], mine: readonly string[], theirs: readonly string[], all: readonly string[]): string[] {
  const allowed = new Set(all), b = new Set(base), m = new Set(mine), t = new Set(theirs);
  const common = (ids: readonly string[]): string => ids.filter(id => b.has(id) && m.has(id) && t.has(id)).join("\n");
  const preferred = common(theirs) === common(base) && common(mine) !== common(base) ? mine : theirs;
  const additions = preferred === mine ? theirs : mine;
  const ordered = preferred.filter(id => allowed.has(id));
  const placed = new Set(ordered);
  for (const source of [additions, all]) {
    source.forEach((id, i) => {
      if (!allowed.has(id) || placed.has(id)) return;
      const preceding = source.slice(0, i).reverse().find(item => placed.has(item));
      const following = source.slice(i + 1).find(item => placed.has(item));
      const at = preceding !== undefined ? ordered.indexOf(preceding) + 1 : following !== undefined ? ordered.indexOf(following) : ordered.length;
      ordered.splice(at, 0, id);
      placed.add(id);
    });
  }
  return ordered;
}

export function mergeSceneLayout<T extends { readonly id: string }>(
  base: SceneDocument | null | undefined, mineSide: SceneDocument, theirSide: SceneDocument, rows: T[], cards: SceneNameCards = NO_CARDS
): { rows: T[]; sections: DocumentScene[] | undefined } {
  if (!(base?.sections || mineSide.sections || theirSide.sections)) return { rows, sections: undefined };
  const empty: SceneDocument = { rows: [] };
  const original = base ?? empty;
  const [mine = mineSide, theirs = theirSide] = sharingNewHeadings(base, mineSide, theirSide, cards);
  const names = identities(base, mine, theirs, cards);
  const sceneIds = (doc: SceneDocument): string[] => sceneGroups(doc).map(group => group.scene.id);
  const baseOrder = sceneIds(original), mineOrder = sceneIds(mine), theirOrder = sceneIds(theirs);
  const order = mergeOrder(baseOrder, mineOrder, theirOrder, [...names.keys()]);
  const b = membership(original), m = membership(mine), t = membership(theirs);
  const mineGroups = new Map(m), theirGroups = new Map(t);
  for (const [members, ids] of [[m, mineOrder], [t, theirOrder]] as const) {
    for (const [rowId, sceneId] of b) {
      if (!sceneId || ids.includes(sceneId) || !members.has(rowId)) continue;
      const preceding = baseOrder.slice(0, baseOrder.indexOf(sceneId)).reverse().find(id => ids.includes(id)) ?? "";
      if (members.get(rowId) === preceding) members.set(rowId, sceneId);
    }
  }
  if (!base && !mineOrder.length && theirOrder.length) m.clear();
  if (!base && !theirOrder.length && mineOrder.length) t.clear();
  const assignments = rows.map(row => {
    const bm = b.get(row.id), mm = m.get(row.id), tm = t.get(row.id);
    const preferMine = tm === undefined || (mm !== undefined && tm === bm);
    let id = (preferMine ? mm : tm) ?? "";
    if (id && !names.has(id)) {
      const observedMine = mineGroups.get(row.id), observedTheirs = theirGroups.get(row.id);
      id = (observedTheirs === undefined || (observedMine !== undefined && observedTheirs === bm) ? observedMine : observedTheirs) ?? "";
    }
    return { row, id, sideOrder: preferMine ? mineOrder : theirOrder };
  });
  const populated = new Set(assignments.filter(item => names.has(item.id)).map(item => item.id));
  const survivingGroup = (id: string, sideOrder: readonly string[]): string => {
    if (!id || populated.has(id)) return id;
    const source = baseOrder.includes(id) ? baseOrder : sideOrder;
    const before = source.slice(0, source.indexOf(id));
    return before.reverse().find(item => populated.has(item)) ?? "";
  };
  const placed = assignments.map(({ row, id, sideOrder }) => ({ row, id: survivingGroup(id, sideOrder) }));
  keepTypedScenes(placed, names, base, [theirs, mine], cards);
  const bucket = new Map<string, T[]>();
  for (const { row, id } of placed) {
    const group = bucket.get(id) ?? [];
    group.push(row);
    bucket.set(id, group);
  }
  const ordered: T[] = [], scenes: DocumentScene[] = [];
  const canonicalGroups = ["", ...baseOrder];
  const rank = new Map(canonicalGroups.map((id, i) => [id, i]));
  for (const side of [mine, theirs]) {
    for (const group of sceneGroups(side)) {
      if (rank.has(group.scene.id)) continue;
      const neighbour = side.rows.slice(0, group.start + 1).reverse().find(row => b.has(row.id));
      rank.set(group.scene.id, rank.get(neighbour ? b.get(neighbour.id) ?? "" : "") ?? 0);
    }
  }
  for (const id of ["", ...order]) {
    const group = bucket.get(id);
    if (!group?.length) continue;
    const byId = new Map(group.map(row => [row.id, row]));
    const ids = (doc: SceneDocument, members: ReadonlyMap<string, string>): string[] =>
      doc.rows.filter(row => byId.has(row.id))
        .sort((a, z) => (rank.get(members.get(a.id) ?? "") ?? 0) - (rank.get(members.get(z.id) ?? "") ?? 0))
        .map(row => row.id);
    const groupOrder = mergeOrder(ids(original, b), ids(mine, mineGroups), ids(theirs, theirGroups), group.map(row => row.id));
    for (const rowId of groupOrder) {
      const row = byId.get(rowId);
      if (row) ordered.push(row);
    }
    const firstBeatId = groupOrder[0], name = names.get(id);
    if (id && name && firstBeatId) scenes.push(newScene(id, name, firstBeatId));
  }
  return { rows: ordered, sections: scenes.length ? scenes : undefined };
}
