import type { SharedHistoryOtherChange } from "../../../application/collaboration/history-changes.ts";
import { archivedBeats } from "../../../core/document/archive.ts";
import { BROLL_EDIT_FIELDS, newBrollShot } from "../../../core/document/broll.ts";
import type { BrollUnmergedEdit } from "../../../core/document/broll.ts";
import { rowSlots } from "../../../core/document/gallery.ts";
import type { Packaging } from "../../../core/document/packaging.ts";
import { normalizeScenes } from "../../../core/document/scenes.ts";
import { tagPlaceWords } from "../../../core/document/tags.ts";
import { DEFAULT_WPM } from "../../../core/document/timing.ts";
import type { DocumentComment, DocumentRow, DocumentShape } from "../../../core/document/validated.ts";
import { sameNativeValue } from "./values.ts";

export interface HistoryRecordsCut {
  readonly document: DocumentShape;
  readonly shotEdits: ReadonlyMap<string, readonly BrollUnmergedEdit[]> | undefined;
}

type NameOf = (person: unknown) => string;
type Bag = Readonly<Record<string, unknown>>;

const UNSEEN_COMMENT_FIELDS: ReadonlySet<string> = new Set([
  "id", "anchorId", "rowId", "field", "createdAt", "updatedAt", "updatedBy", "resolvedAt", "replies"
]);

function seen(record: Bag): [string, unknown][] {
  return Object.entries(record)
    .filter(([key, value]) => !UNSEEN_COMMENT_FIELDS.has(key) && value !== undefined && value !== null && value !== "" && value !== false)
    .sort(([a], [b]) => a < b ? -1 : 1);
}

function comments(list: readonly DocumentComment[]): unknown[] {
  return list.map(comment => [seen(comment), (comment.replies ?? []).map(seen)]);
}

function productionItems({ productionTags }: DocumentShape, nameOf: NameOf): unknown[] {
  return productionTags.flatMap(tag => tag ? [[
    tag.cat, tagPlaceWords(tag.name), nameOf(tag.owner), tag.notes || "", tag.status || "needed", tag.path || "",
    (tag.unmergedEdits ?? []).map(({ field, value }) => [field, field === "owner" ? nameOf(value) : value])
  ]] : []);
}

function shots({ document, shotEdits }: HistoryRecordsCut, nameOf: NameOf): unknown[] {
  return document.brollShots.map(stored => {
    const shot = newBrollShot(stored.id, stored);
    return [...Object.keys(BROLL_EDIT_FIELDS).map(field => field === "owner" ? nameOf(shot.owner)
      : field === "props" ? (shot.props ?? []).map(prop => prop?.name) : shot[field] ?? ""), shotEdits?.get(shot.id) ?? []];
  });
}

function pictures(row: DocumentRow, withFirst: boolean): unknown[] {
  return rowSlots(row).map((slot, index) => [index || withFirst ? slot.ref?.sha256 ?? null : null, slot.name,
    slot.links.map(({ href, name, size, location, duration }) => [href, name, size, location, duration]), slot.annotation?.marks ?? []]);
}

function archived(document: DocumentShape): unknown[] {
  return archivedBeats(document).map(row => [row.visualText || "", row.audioText || "", row.status || "todo", row.lengthSeconds, pictures(row, true)]);
}

function packaging(value: Packaging | undefined): unknown {
  if (!value) return [[], [], [], []];
  const { thumbnails, titles, pairs, publish } = value;
  return [
    thumbnails.map(({ imageRef, name, note, favourite, layers }) => [imageRef.sha256, name, note, !!favourite,
      Object.entries(layers).map(([person, { by, marks }]) => [person, by, marks]).sort(([a], [b]) => String(a) < String(b) ? -1 : 1)]),
    titles.map(({ text }) => text),
    pairs.map(({ thumb, title, ready }) => [thumbnails.findIndex(({ id }) => id === thumb), titles.findIndex(({ id }) => id === title), !!ready]),
    Object.entries(publish ?? {}).sort(([a], [b]) => a < b ? -1 : 1)
  ];
}

function paragraphStarts({ rows, sections }: DocumentShape): ReadonlySet<string> {
  const starts = new Set(normalizeScenes(sections)?.map(scene => scene.firstSceneId));
  rows.forEach((row, index) => { if (!index || row.paragraphStart) starts.add(row.id); });
  return starts;
}

function sameList(before: readonly unknown[], after: readonly unknown[]): boolean {
  if (before.length !== after.length) return false;
  const left = before.map(entry => JSON.stringify(entry)).sort(), right = after.map(entry => JSON.stringify(entry)).sort();
  return left.every((entry, index) => entry === right[index]);
}

export function otherHistoryChanges(before: HistoryRecordsCut, after: HistoryRecordsCut): SharedHistoryOtherChange[] {
  const old = before.document, now = after.document, changed = new Set<SharedHistoryOtherChange>();
  const note = (kind: SharedHistoryOtherChange, same: boolean) => { if (!same) changed.add(kind); };
  const oldNames = new Map(old.people.map(({ id, name }) => [id, name])), nowNames = new Map(now.people.map(({ id, name }) => [id, name]));
  // why: a rename is a change to the person, so an owner in both versions is compared by id and others by name
  const nameIn = (names: ReadonlyMap<string, string>): NameOf => person => typeof person !== "string" || !names.has(person) ? ""
    : oldNames.has(person) && nowNames.has(person) ? "id:" + person : "name:" + (names.get(person) ?? "");
  const oldName = nameIn(oldNames), nowName = nameIn(nowNames);

  note("production", sameList(productionItems(old, oldName), productionItems(now, nowName)));
  note("shots", sameList(shots(before, oldName), shots(after, nowName)));
  note("people", sameList([...oldNames.values()], [...nowNames.values()]));

  const oldRows = new Map(old.rows.map(row => [row.id, row])), oldStarts = paragraphStarts(old), nowStarts = paragraphStarts(now);
  for (const row of now.rows) {
    const prior = oldRows.get(row.id);
    if (!prior) continue;
    note("statuses", (prior.status || "todo") === (row.status || "todo"));
    note("lengths", prior.lengthSeconds === row.lengthSeconds);
    note("paragraphs", !prior.paragraphStart === !row.paragraphStart || oldStarts.has(row.id) === nowStarts.has(row.id));
    note("pictures", sameNativeValue(pictures(prior, false), pictures(row, false)));
  }

  note("comments", sameList(comments(old.comments), comments(now.comments)));
  note("packaging", sameNativeValue(packaging(old.packaging), packaging(now.packaging)));
  note("target", old.targetSeconds === now.targetSeconds);
  note("speed", (old.wordsPerMinute ?? DEFAULT_WPM) === (now.wordsPerMinute ?? DEFAULT_WPM));
  note("version", old.titleVersion === now.titleVersion);
  note("archive", sameList(archived(old), archived(now)));
  return [...changed];
}
