import type { ConflictValue } from "../../application/commands/comments.ts";
import { shotsNamedInRows } from "../../core/production/broll.ts";
import type { BrollState } from "../../core/production/broll.ts";
import type { ProductionReaders } from "../../core/production/ports.ts";
import type { DocumentComment } from "../../core/document/validated.ts";
import { conflictRecordOf, conflictRecordValue } from "../../core/document/record-conflict.ts";
import { normalizeImageRef } from "../../../shared/blob-policy.ts";

interface ConflictCard {
  readonly field: string;
  readonly body: string;
  readonly emptyValue?: unknown;
  readonly imageValue?: unknown;
  readonly titleValue?: string;
}

const RECORD_NAMES = { brollShots: "shot", titles: "title", thumbnails: "thumbnail", publish: "description", sections: "scene", comments: "comment" } as const;

export function commentBeat(card: { readonly field: string; readonly rowId: string }, comments?: readonly Pick<DocumentComment, "id" | "rowId">[]) {
  const record = conflictRecordOf({ ...card });
  if (record?.list !== "comments") return card.field === "title" ? null : card.rowId;
  const target = comments?.find(item => item.id === record.id);
  return target ? target.rowId : record.beatId;
}

export function conflictValueOf(card: ConflictCard, sanitizeHtml: (html: string) => string): ConflictValue {
  if (card.field === "title") return { kind: "title", title: card.emptyValue ? "" : (card.titleValue || "") };
  const record = conflictRecordOf({ ...card });
  if (record) return { kind: "record", text: record.list === "comments" ? sanitizeHtml(card.body) : card.titleValue || "" };
  if (card.field === "visualImage") {
    return { kind: "image", imageRef: card.emptyValue ? null : (normalizeImageRef(card.imageValue) || null), name: card.titleValue };
  }
  return { kind: "text", html: card.emptyValue ? "" : sanitizeHtml(card.body) };
}

export function conflictBlocked(doc: Pick<BrollState, "rows" | "brollShots"> & { readonly packaging?: unknown; readonly comments?: unknown; readonly sections?: unknown }, card: ConflictCard,
  readers: ProductionReaders, beatGone: () => boolean): string | null {
  const record = conflictRecordOf({ ...card });
  if (record) {
    const name = record.list === "comments" && record.replyId ? "reply" : RECORD_NAMES[record.list];
    if (conflictRecordValue(doc, record) === null) return "That " + name + " no longer exists.";
    const inBeat = record.list === "brollShots" && (record.field === "name" || record.field === "desc") && shotsNamedInRows(doc, readers).has(record.id);
    return inBeat ? "A beat holds that shot, so change its name or description there." : null;
  }
  return card.field !== "title" && beatGone() ? "That beat no longer exists." : null;
}
