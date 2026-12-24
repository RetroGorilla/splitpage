import type { DocumentView } from "../../application/session/document-session.ts";

export function bodyDraftKey(id: string, reply?: string): string {
  return JSON.stringify([id, reply]);
}

export function bodyDraftExists(record: string, comments: DocumentView["comments"]): boolean {
  return comments.some(comment => bodyDraftKey(comment.id) === record ||
    comment.replies?.some(reply => bodyDraftKey(comment.id, reply.id) === record));
}
