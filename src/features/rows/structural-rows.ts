import type { SessionChange } from "../../application/session/change-set.ts";
import type { DocumentView } from "../../application/session/document-session.ts";

const DOCUMENT_FIELDS = new Set(["sections", "comments", "archivedBeats", "rev", "lastEditedAt", "lastEditedBy", "paragraphsDecided"]);
const BEAT_FIELDS = new Set([
  "visualText", "audioText", "status", "lengthSeconds", "updatedAt", "updatedBy",
  "imageRef", "imageData", "imageName", "moreImages", "imageLinks", "videoLinks"
]);

export function structuralRowsToInspect(change: SessionChange, doc: DocumentView): ReadonlySet<string> | null {
  if (change.kind !== "edit" && change.kind !== "replay" && change.kind !== "remote") return null;
  const extent = change.changes;
  if (extent.whole || !extent.rowsMoved && !extent.rowsInserted.length && !extent.rowsRemoved.length ||
    extent.docFields.some(field => !DOCUMENT_FIELDS.has(field))) return null;
  const ids = new Set(doc.rows.map(row => row.id));
  if (ids.size !== doc.rows.length || ids.has("") ||
    extent.rowsInserted.some(id => !ids.has(id)) || extent.rowsRemoved.some(id => ids.has(id))) return null;
  const changedRows = new Set<string>();
  const removed = new Set(extent.rowsRemoved);
  for (const { rowId, field } of extent.cells) {
    if (!rowId || !field || !ids.has(rowId) && !removed.has(rowId)) return null;
    if (field === "paragraphStart") continue;
    if (!BEAT_FIELDS.has(field)) return null;
    if (ids.has(rowId)) changedRows.add(rowId);
  }
  return changedRows;
}
