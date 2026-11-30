import { cloneState } from "../../core/document/clone.ts";
import { sha256Hex } from "../../core/document/ids.ts";
import type { DocumentComment, DocumentReply, ValidatedDocument } from "../../core/document/validated.ts";
import { mergeComments } from "../../core/merge/rows.ts";

function droppedText(base: DocumentComment | undefined, mine: DocumentComment, disk: DocumentComment): DocumentReply[] {
  const merged = mergeComments(null, { rows: [], comments: [mine] }, { rows: [], comments: [disk] })[0];
  const kept = new Set([merged?.body, ...(merged?.replies || []).map(reply => reply.body)]);
  const taken = new Set([...(mine.replies || []), ...(disk.replies || [])].map(reply => reply.id));
  const baseReplies = new Map((base?.replies || []).map(reply => [reply.id, reply]));
  const extra: DocumentReply[] = [];
  function keep(origin: string, reply: DocumentReply): void {
    const id = "rp-recovery-" + sha256Hex(JSON.stringify([mine.id, origin, reply.body])).slice(0, 24);
    if (kept.has(reply.body) || taken.has(id)) return;
    kept.add(reply.body);
    taken.add(id);
    extra.push({ ...reply, id });
  }
  for (const side of [mine, disk]) {
    if (!base || side.body !== base.body) {
      keep("note", { id: "", body: side.body, author: side.author, createdAt: side.updatedAt || side.createdAt || null });
    }
  }
  for (const side of [mine, disk]) {
    for (const reply of side.replies || []) {
      if (reply.body !== baseReplies.get(reply.id)?.body) keep("reply\u0000" + reply.id, reply);
    }
  }
  return extra;
}

export function keepCompetingThreadText(
  base: ValidatedDocument | null,
  mine: ValidatedDocument,
  disk: ValidatedDocument
): ValidatedDocument {
  const baseComments = new Map(base?.comments.map(comment => [comment.id, comment]));
  const diskComments = new Map(disk.comments.map(comment => [comment.id, comment]));
  const extras = new Map<string, DocumentReply[]>();
  for (const comment of mine.comments) {
    const theirs = diskComments.get(comment.id);
    const extra = theirs ? droppedText(baseComments.get(comment.id), comment, theirs) : [];
    if (extra.length) extras.set(comment.id, extra);
  }
  if (!extras.size) return mine;
  const kept = cloneState(mine);
  for (const comment of kept.comments) {
    const extra = extras.get(comment.id);
    if (extra) comment.replies = [...(comment.replies || []), ...extra];
  }
  return kept;
}
