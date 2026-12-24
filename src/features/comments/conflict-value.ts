import type { ConflictValue } from "../../application/commands/comments.ts";
import { conflictRecordOf, conflictRecordValue } from "../../core/document/record-conflict.ts";
import { normalizeImageRef } from "../../../shared/blob-policy.ts";

interface ConflictCard {
  readonly field: string;
  readonly body: string;
  readonly emptyValue?: unknown;
  readonly imageValue?: unknown;
  readonly titleValue?: string;
}

const RECORD_NAMES = { brollShots: "shot", titles: "title", thumbnails: "thumbnail" } as const;

export function conflictValueOf(card: ConflictCard, sanitizeHtml: (html: string) => string): ConflictValue {
  if (card.field === "title") return { kind: "title", title: card.emptyValue ? "" : (card.titleValue || "") };
  if (conflictRecordOf({ ...card })) return { kind: "record", text: card.titleValue || "" };
  if (card.field === "visualImage") {
    return { kind: "image", imageRef: card.emptyValue ? null : (normalizeImageRef(card.imageValue) || null), name: card.titleValue };
  }
  return { kind: "text", html: card.emptyValue ? "" : sanitizeHtml(card.body) };
}

export function conflictPlaceGone(doc: { readonly brollShots?: unknown; readonly packaging?: unknown }, card: ConflictCard, beatGone: () => boolean): string | null {
  const record = conflictRecordOf({ ...card });
  if (record) return conflictRecordValue(doc, record) === null ? "That " + RECORD_NAMES[record.list] + " no longer exists." : null;
  return card.field !== "title" && beatGone() ? "That beat no longer exists." : null;
}
