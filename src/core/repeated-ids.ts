import { archivedBeats } from "./document/archive.ts";
import { canonicalSourceJson } from "./document/load-ids.ts";
import { normalizeTagName } from "./document/tags.ts";
import type { DocumentComment, DocumentReply, DocumentShape, DocumentShot } from "./document/validated.ts";
import { brollInCell } from "./production/broll.ts";
import type { Run } from "./text/runs.ts";

type Item = { id: string };
type Cells = (html: string) => readonly Run[];
type Likeness<T> = readonly ((item: T) => string)[];

const NAMED: Likeness<Item & { name?: string | undefined }> = [
  item => canonicalSourceJson({ ...item, id: "" }), item => normalizeTagName(item.name ?? "")
];
const WRITTEN: Likeness<DocumentComment | DocumentReply> = [
  item => canonicalSourceJson([item.author, item.createdAt, item.body]), item => canonicalSourceJson([item.author, item.createdAt])
];

function distinct(items: readonly Item[]): boolean {
  return new Set(items.map(item => item.id)).size === items.length;
}

function repeats(doc: DocumentShape): boolean {
  return !distinct(doc.people) || !distinct(doc.brollShots) || !distinct(doc.comments) ||
    doc.comments.some(comment => !distinct(comment.replies ?? []));
}

function suffixedFrom(id: string, first: string): boolean {
  return id === first || id.startsWith(first + "-") && /^\d+$/.test(id.slice(first.length + 1));
}

function separate<T extends Item>(items: T[], taken: Set<string>, known: readonly T[], alike: Likeness<T>,
  preferred?: (item: T) => boolean): T[] {
  if (distinct(items)) return items;
  const single = new Set<string>(), repeated = new Set<string>();
  for (const { id } of items) {
    if (repeated.has(id)) continue;
    if (single.delete(id)) repeated.add(id);
    else single.add(id);
  }
  const given = new Map<T, string>(), used = new Set<string>();
  function pair(among: readonly T[], suits: (item: T) => (other: T) => boolean): void {
    for (const item of among) {
      if (given.has(item) || !repeated.has(item.id)) continue;
      const fits = suits(item);
      const match = known.find(other => !used.has(other.id) && !single.has(other.id) && suffixedFrom(other.id, item.id) && fits(other));
      if (!match) continue;
      given.set(item, match.id);
      used.add(match.id);
    }
  }
  for (const like of alike) {
    pair(items, item => {
      const wanted = like(item);
      return other => like(other) === wanted;
    });
  }
  const first = preferred ? items.filter(preferred) : [];
  pair(first, item => other => other.id === item.id);
  // why: the line names the bare id, so in pairing by position the record on the line waits until the others have one.
  pair([...items.filter(item => !first.includes(item)), ...first], () => () => true);
  for (const item of [...first, ...items]) {
    if (given.has(item) || used.has(item.id)) continue;
    given.set(item, item.id);
    used.add(item.id);
  }
  return items.map(item => {
    let id = given.get(item);
    if (id === undefined) {
      let suffix = 1;
      while (taken.has(item.id + "-" + suffix)) suffix++;
      id = item.id + "-" + suffix;
      taken.add(id);
    }
    return id === item.id ? item : { ...item, id };
  });
}

function recordIds(doc: DocumentShape): string[] {
  const replies = doc.comments.flatMap(comment => comment.replies ?? []);
  return [...doc.people, ...doc.brollShots, ...doc.comments, ...replies].map(item => item.id);
}

// why: Format 4 and the merges key records by id, so a repeat gets its own id and follows a copy that has one already.
export function separateRepeatedIds<D extends DocumentShape>(source: D, cells: Cells, known: readonly DocumentShape[] = []): D {
  if (!repeats(source)) return source;
  const taken = new Set([source, ...known].flatMap(recordIds));
  let lines: ReturnType<typeof brollInCell> | undefined;
  const onItsLine = (shot: DocumentShot): boolean => {
    lines ??= [...source.rows, ...archivedBeats(source)].flatMap(row => brollInCell(cells(row.visualText ?? "")));
    const name = normalizeTagName(shot.name ?? "");
    return lines.some(line => line.id === shot.id && normalizeTagName(line.name) === name);
  };
  const comments = known.flatMap(doc => doc.comments);
  return {
    ...source,
    people: separate(source.people, taken, known.flatMap(doc => doc.people), NAMED),
    brollShots: separate(source.brollShots, taken, known.flatMap(doc => doc.brollShots), NAMED, onItsLine),
    comments: separate(source.comments, taken, comments, WRITTEN).map(comment => comment.replies
      ? { ...comment, replies: separate(comment.replies, taken,
        comments.filter(other => other.id === comment.id).flatMap(other => other.replies ?? []), WRITTEN) }
      : comment)
  };
}

export function separateMergeSides<B extends DocumentShape | null, D extends DocumentShape>(base: B, mine: D, theirs: D,
  cells: Cells): { base: B; mine: D; theirs: D } {
  const known: DocumentShape[] = [mine, base, theirs].flatMap(side => side && !repeats(side) ? [side] : []);
  function apart<S extends DocumentShape>(side: S): S {
    if (!repeats(side)) return side;
    const separated = separateRepeatedIds(side, cells, known);
    known.push(separated);
    return separated;
  }
  const open = apart(mine);
  return { base: base && apart(base), mine: open, theirs: apart(theirs) };
}
