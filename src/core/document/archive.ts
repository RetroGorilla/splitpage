import { normalizeScenes, scenesAfterRemoval, scenesInOrder, writeScenes } from "./scenes.ts";
import type { DocumentRow, DocumentShape } from "./validated.ts";

export function archivedBeats(doc: { readonly [key: string]: unknown }): DocumentRow[] {
  return Array.isArray(doc.archivedBeats) ? doc.archivedBeats.filter((row): row is DocumentRow =>
    !!row && typeof row === "object" && typeof row.id === "string") : [];
}

interface PlacedComment { readonly id?: unknown; readonly anchorId?: unknown; readonly rowId?: unknown; readonly field?: unknown }

export function commentsOutsideArchive<T extends PlacedComment>(
  doc: { readonly [key: string]: unknown }, comments: readonly T[]): T[] {
  const archive = archivedBeats(doc);
  if (!archive.length) return comments.slice();
  const ids = new Set<unknown>(archive.map(row => row.id));
  const live = Array.isArray(doc.rows) ? doc.rows as DocumentRow[] : [];
  const holds = (rows: readonly DocumentRow[], mark: string) => rows.some(row =>
    [row.visualText, row.audioText].some(cell => typeof cell === "string" && cell.includes(mark)));
  return comments.filter(comment => {
    const mark = 'data-cmt="' + String(comment.anchorId ?? comment.id) + '"';
    return comment.field === "title" || holds(live, mark) || !ids.has(comment.rowId) && !holds(archive, mark);
  });
}

export function projectArchive(doc: { rows: { id: string }[]; [key: string]: unknown }, ids: ReadonlySet<string>): void {
  delete doc.archivedBeats;
  if (!ids.size) return;
  const headings = new Map(normalizeScenes(doc.sections)?.map(scene => [scene.firstSceneId, scene]));
  const sections = scenesAfterRemoval(doc, ids);
  const visible = new Set(sections?.map(scene => scene.id));
  const archive: { id: string; archivePosition: unknown }[] = [];
  let next: string | null = null;
  const following = new Map<string, string | null>();
  for (let index = doc.rows.length - 1; index >= 0; index--) {
    const row = doc.rows[index];
    if (!row) continue;
    if (ids.has(row.id)) following.set(row.id, next);
    else next = row.id;
  }
  let previous: string | null = null;
  doc.rows = doc.rows.filter((row, index) => {
    if (!ids.has(row.id)) { previous = row.id; return true; }
    const heading = headings.get(row.id);
    const anchor = heading && (visible.has(heading.id) ? { headingId: heading.id } : { heading });
    archive.push({ ...row, archivePosition: { index, previous, next: following.get(row.id), ...anchor } });
    return false;
  });
  if (archive.length) doc.archivedBeats = archive;
  writeScenes(doc, sections);
}

export function expandArchived<T extends { readonly rows: readonly DocumentRow[]; readonly [key: string]: unknown }>(doc: T): T {
  const archive = archivedBeats(doc);
  if (!archive.length) return doc;
  const live = new Map(doc.rows.map((row, index) => [row.id, index]));
  const headings = new Map(scenesInOrder(doc)?.map(scene => [scene.id, scene]));
  const gaps = new Map<number, DocumentRow[]>();
  const seen = new Set<string>();
  for (const entry of archive) {
    const { archivePosition, ...row } = entry;
    if (live.has(row.id) || seen.has(row.id)) throw new Error("Duplicate archived beat");
    seen.add(row.id);
    const pos = archivePosition && typeof archivePosition === "object" ? archivePosition as Record<string, unknown> : {};
    const next = typeof pos.next === "string" ? live.get(pos.next) : undefined;
    const previous = typeof pos.previous === "string" ? live.get(pos.previous) : undefined;
    const fallback = typeof pos.index === "number" && Number.isSafeInteger(pos.index) && pos.index >= 0
      ? Math.min(pos.index, doc.rows.length) : doc.rows.length;
    const at = next ?? (previous === undefined ? fallback : previous + 1);
    const group = gaps.get(at) ?? [];
    group.push(row);
    gaps.set(at, group);
    const heading = typeof pos.headingId === "string" ? headings.get(pos.headingId) : normalizeScenes([pos.heading])?.[0];
    if (heading) {
      const current = headings.get(heading.id);
      if (!current || current.firstSceneId === pos.next) headings.set(heading.id, { ...(current ?? heading), firstSceneId: row.id });
    }
  }
  const rows: DocumentRow[] = [];
  for (let index = 0; index <= doc.rows.length; index++) {
    for (const row of gaps.get(index) ?? []) rows.push(row);
    const liveRow = doc.rows[index];
    if (liveRow) rows.push(liveRow);
  }
  const copy = { ...doc, rows };
  Reflect.deleteProperty(copy, "archivedBeats");
  writeScenes(copy, scenesInOrder({ rows, sections: [...headings.values()] }));
  return copy;
}

function setArchive(doc: DocumentShape, ids: Set<string>): void {
  const full = expandArchived(doc);
  projectArchive(full, ids);
  doc.rows = full.rows;
  if (full.archivedBeats) doc.archivedBeats = full.archivedBeats;
  else delete doc.archivedBeats;
  writeScenes(doc, normalizeScenes(full.sections));
}

export function archiveAt(doc: DocumentShape, index: number): void {
  const row = doc.rows[index];
  if (row) setArchive(doc, new Set([...archivedBeats(doc).map(item => item.id), row.id]));
}

export function restoreArchived(doc: DocumentShape, id: string): void {
  const ids = new Set(archivedBeats(doc).map(row => row.id));
  if (ids.delete(id)) setArchive(doc, ids);
}
