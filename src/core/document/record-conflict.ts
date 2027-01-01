import { BROLL_EDIT_FIELDS } from "./broll.ts";
import { editPackaging, editTitle, renameThumbnail, setPublish, setThumbnailNote } from "./packaging.ts";
import type { Packaging } from "./packaging.ts";
import { publishKeyLabel } from "./publish.ts";
import { cleanId } from "./text-policy.ts";

export const RECORD_CONFLICT_FIELD = "record";

export const CONFLICT_SHOT_FIELDS = ["name", "desc", "notes", "audioRef", "location"] as const;

export type ConflictRecord =
  | { readonly list: "brollShots"; readonly id: string; readonly field: (typeof CONFLICT_SHOT_FIELDS)[number] }
  | { readonly list: "thumbnails"; readonly id: string; readonly field: "name" | "note" }
  | { readonly list: "titles"; readonly id: string; readonly field: "text" }
  | { readonly list: "publish"; readonly id: string; readonly field: "text" }
  | { readonly list: "sections"; readonly id: string; readonly field: "name" }
  | { readonly list: "comments"; readonly id: string; readonly field: "body"; readonly replyId?: string; readonly beatId?: string };

interface RecordHolder {
  readonly brollShots?: unknown;
  readonly packaging?: unknown;
  readonly comments?: unknown;
  readonly sections?: unknown;
}

const FIELDS: Readonly<Record<ConflictRecord["list"], readonly string[]>> = Object.freeze({
  brollShots: CONFLICT_SHOT_FIELDS, thumbnails: ["name", "note"], titles: ["text"], publish: ["text"], sections: ["name"], comments: ["body"]
});

export function conflictRecordOf(comment: Readonly<Record<string, unknown>>): ConflictRecord | null {
  const record = comment["conflictRecord"] as Partial<Record<"list" | "id" | "field" | "replyId" | "beatId", unknown>> | null | undefined;
  if (comment["kind"] !== "conflict" || comment["field"] !== RECORD_CONFLICT_FIELD || !record || typeof record !== "object") return null;
  const { list, id, field, replyId, beatId } = record;
  if (typeof list !== "string" || typeof field !== "string" ||
    !Object.hasOwn(FIELDS, list) || !FIELDS[list as ConflictRecord["list"]].includes(field)) return null;
  if (!cleanId(id) || (list === "comments" && replyId !== undefined && !cleanId(replyId))) return null;
  if (list === "comments") return {
    list, id: cleanId(id), field: "body", ...(replyId !== undefined && { replyId: cleanId(replyId) }),
    ...(cleanId(beatId) && { beatId: cleanId(beatId) })
  };
  return { list, id: cleanId(id), field } as ConflictRecord;
}

export function conflictRecordLabel(record: ConflictRecord, name: unknown): string {
  if (record.list === "comments") return (record.replyId ? "Reply" : "Comment") + (name ? " by " + String(name) : "");
  if (record.list === "titles") return "Packaging title";
  if (record.list === "publish") return publishKeyLabel(record.id);
  if (record.list === "sections") return (name ? String(name) + " · " : "") + "Scene name";
  const field = record.list === "brollShots" ? BROLL_EDIT_FIELDS[record.field] : record.field === "name" ? "Name" : "Note";
  return (name ? String(name) : record.list === "brollShots" ? "Unnamed shot" : "Thumbnail") + " · " + field;
}

export function conflictRecordPlace(comment: Readonly<Record<string, unknown>>): string {
  const record = conflictRecordOf(comment);
  return record?.list === "comments" ? "Comments" : record?.list === "brollShots" ? "B-roll" : record?.list === "sections" ? "Scenes" : "Packaging";
}

function heldRecord(doc: RecordHolder, record: ConflictRecord): Record<string, unknown> | undefined {
  if (record.list === "comments") {
    const comment = Array.isArray(doc.comments) ? (doc.comments as Record<string, unknown>[]).find(item => item?.id === record.id) : undefined;
    if (!record.replyId) return comment;
    return Array.isArray(comment?.replies) ? (comment.replies as Record<string, unknown>[]).find(item => item?.id === record.replyId) : undefined;
  }
  if (record.list === "publish") return { text: (doc.packaging as Partial<Packaging> | undefined)?.publish?.[record.id] };
  const list = record.list === "brollShots" || record.list === "sections" ? doc[record.list] : (doc.packaging as Partial<Packaging> | undefined)?.[record.list];
  return Array.isArray(list) ? (list as Record<string, unknown>[]).find(item => item?.id === record.id) : undefined;
}

export function conflictRecordValue(doc: RecordHolder, record: ConflictRecord): string | null {
  const held = heldRecord(doc, record);
  return held ? String(held[record.field] ?? "") : null;
}

export function putConflictRecordValue(doc: { brollShots?: unknown; packaging?: unknown; comments?: unknown; sections?: unknown }, record: ConflictRecord, value: string): void {
  if (record.list === "brollShots" || record.list === "comments" || record.list === "sections") {
    const item = heldRecord(doc, record);
    if (item) item[record.field] = value;
    return;
  }
  const next = editPackaging(doc.packaging, record.list === "titles" ? editTitle(record.id, value)
    : record.list === "publish" ? setPublish({ [record.id]: value })
    : record.field === "name" ? renameThumbnail(record.id, value) : setThumbnailNote(record.id, value));
  if (next) doc.packaging = next.value;
}
