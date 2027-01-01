import { plainText, textOf, truncateForPreview } from "../../core/document/text-policy.ts";
import { decodeEntities } from "../../core/text/html.ts";
import type { DocumentView } from "../session/document-session.ts";
import { sameDocContent } from "./draft-restore.ts";
import type { DraftMigrate } from "./draft-restore.ts";

const UNTITLED = "Untitled Script";
const FIRST_WORDS = 40;

type WrittenRow = Readonly<Record<string, unknown>>;

function wordsOf(html: unknown): string {
  return decodeEntities(plainText(textOf(html).replace(/<(?:br|\/?div|\/?p)\b[^>]*>/gi, " "))).replace(/\s+/g, " ").trim();
}

function some(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0;
}

function rowsOf(doc: DocumentView): readonly WrittenRow[] {
  const archived = doc["archivedBeats"];
  return [...doc.rows, ...(Array.isArray(archived) ? archived as readonly WrittenRow[] : [])];
}

export function hasWriting(doc: DocumentView): boolean {
  if (some(doc.comments) || some(doc["people"]) || some(doc["sections"]) || some(doc["productionTags"]) || some(doc["brollShots"])) return true;
  const packaging = doc["packaging"] as { readonly thumbnails?: unknown; readonly titles?: unknown; readonly publish?: unknown } | undefined;
  if (some(packaging?.thumbnails) || some(packaging?.titles) || packaging?.publish) return true;
  return rowsOf(doc).some(function (row) {
    return !!wordsOf(row["visualText"]) || !!wordsOf(row["audioText"]) || !!row["imageRef"] || some(row["moreImages"]) || some(row["imageLinks"]);
  });
}

export function writingName(doc: DocumentView): string {
  const title = textOf(doc.title).trim();
  if (title && title !== UNTITLED) return truncateForPreview(title, FIRST_WORDS);
  for (const row of rowsOf(doc)) {
    const words = wordsOf(row["audioText"]) || wordsOf(row["visualText"]);
    if (words) return truncateForPreview(words, FIRST_WORDS);
  }
  return UNTITLED;
}

export function sameWriting(a: DocumentView | null, b: DocumentView | null, migrate: DraftMigrate): boolean {
  return sameDocContent(a, b, function (raw) {
    const doc = migrate(raw);
    // why: opening the Writer or undoing an edit leaves these marks behind, and nobody wrote them
    for (const mark of ["paragraphsDecided", "personColors"]) Reflect.deleteProperty(doc, mark);
    for (const row of doc.rows) for (const mark of ["paragraphStart", "updatedAt", "updatedBy"]) Reflect.deleteProperty(row, mark);
    return doc;
  });
}
