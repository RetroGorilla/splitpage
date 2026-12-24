import { archivedBeats } from "../../../core/document/archive.ts";
import { normalizeTagName } from "../../../core/document/tags.ts";
import type { DocumentShape, DocumentShot } from "../../../core/document/validated.ts";
import { brollInCell } from "../../../core/production/broll.ts";
import type { Run } from "../../../core/text/runs.ts";

type Item = { id: string };

function separate<T extends Item>(items: T[], taken: Set<string>, preferred?: (item: T) => boolean): T[] {
  if (new Set(items.map(item => item.id)).size === items.length) return items;
  const keepers = new Map<string, T>();
  for (const item of preferred ? [...items.filter(preferred), ...items] : items) {
    if (!keepers.has(item.id)) keepers.set(item.id, item);
  }
  return items.map(item => {
    if (keepers.get(item.id) === item) return item;
    let suffix = 1;
    while (taken.has(item.id + "-" + suffix)) suffix++;
    taken.add(item.id + "-" + suffix);
    return { ...item, id: item.id + "-" + suffix };
  });
}

// why: Format 4 keys records by id, so only its own copy renames repeats; merges read the file's ids.
export function separateRepeatedIds(source: DocumentShape, cells: (html: string) => readonly Run[]): DocumentShape {
  const replies = source.comments.flatMap(comment => comment.replies ?? []);
  const taken = new Set([...source.people, ...source.brollShots, ...source.comments, ...replies].map(item => item.id));
  let lines: ReturnType<typeof brollInCell> | undefined;
  const onItsLine = (shot: DocumentShot): boolean => {
    lines ??= [...source.rows, ...archivedBeats(source)].flatMap(row => brollInCell(cells(row.visualText ?? "")));
    const name = normalizeTagName(shot.name ?? "");
    return lines.some(line => line.id === shot.id && normalizeTagName(line.name) === name);
  };
  return {
    ...source,
    people: separate(source.people, taken),
    brollShots: separate(source.brollShots, taken, onItsLine),
    comments: separate(source.comments, taken).map(comment => comment.replies
      ? { ...comment, replies: separate(comment.replies, taken) } : comment)
  };
}
