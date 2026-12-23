import { plainName, plainText } from "./text-policy.ts";

type Bag = Record<string, unknown>;

function itemsOf(value: unknown): Bag[] {
  return Array.isArray(value) ? (value as unknown[]).filter((item): item is Bag => !!item && typeof item === "object") : [];
}

function strip(items: readonly Bag[], ...fields: readonly string[]): void {
  for (const item of items) for (const field of fields) {
    if (typeof item[field] === "string") item[field] = plainText(item[field]);
  }
}

// why: a file saved before typed words were kept exactly may hold real HTML here, and must open as it always did
export function stripSavedMarkup(doc: Bag): void {
  const comments = itemsOf(doc.comments), tags = itemsOf(doc.productionTags), shots = itemsOf(doc.brollShots);
  for (const row of [...itemsOf(doc.rows), ...itemsOf(doc.archivedBeats)]) {
    if (row.updatedBy && typeof row.updatedBy === "string") row.updatedBy = plainName(plainText(row.updatedBy));
  }
  strip(comments, "author", "quotedText", "resolvedBy", "assignee");
  strip(comments.flatMap(comment => itemsOf(comment.replies)), "author");
  strip(itemsOf(doc.people), "name");
  strip(tags, "name", "notes", "path");
  strip(tags.flatMap(tag => itemsOf(tag.unmergedEdits)), "value");
  strip(shots, "name", "desc", "notes", "audioRef", "location");
  for (const shot of shots) {
    if (Array.isArray(shot.props)) shot.props = (shot.props as unknown[]).map(prop => typeof prop === "string" ? plainText(prop) : prop);
    strip(itemsOf(shot.props), "name");
  }
  strip(itemsOf(doc.sections), "name");
  const [packaging] = itemsOf([doc.packaging]);
  if (!packaging) return;
  const thumbnails = itemsOf(packaging.thumbnails);
  strip(thumbnails, "name", "note");
  strip(thumbnails.flatMap(thumbnail => itemsOf([thumbnail.layers]).flatMap(layers => itemsOf(Object.values(layers)))), "by");
  strip(itemsOf(packaging.titles), "text");
}
