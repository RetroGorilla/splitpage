import { cloneState } from "../../core/document/clone.ts";
import { sha256Hex } from "../../core/document/ids.ts";
import type { DocumentComment, DocumentReply, ValidatedDocument } from "../../core/document/validated.ts";
import { mergeComments } from "../../core/merge/rows.ts";

function droppedText(base: DocumentComment | undefined, mine: DocumentComment, disk: DocumentComment): DocumentReply[] {
  const merged = mergeComments(null, { rows: [], comments: [mine] }, { rows: [], comments: [disk] }, "prepared-draft")[0];
  const replies = new Map((merged?.replies || []).map(reply => [reply.id, reply.body]));
  const baseReplies = new Map((base?.replies || []).map(reply => [reply.id, reply]));
  const extra: DocumentReply[] = [];
  function keep(origin: string, reply: DocumentReply): void {
    const wanted = "rp-recovery-" + sha256Hex(JSON.stringify([mine.id, origin, reply.author ?? null, reply.body])).slice(0, 24);
    for (let id = wanted, suffix = 0; ; id = wanted + "-" + (++suffix)) {
      if (!replies.has(id)) {
        replies.set(id, reply.body);
        extra.push({ ...reply, id });
        return;
      }
      if (replies.get(id) === reply.body) return;
    }
  }
  for (const side of [mine, disk]) {
    if ((!base || side.body !== base.body) && side.body !== merged?.body) {
      keep("note", { id: "", body: side.body, author: side.author, createdAt: side.updatedAt || side.createdAt || null });
    }
  }
  for (const side of [mine, disk]) {
    for (const reply of side.replies || []) {
      if (reply.body !== baseReplies.get(reply.id)?.body && reply.body !== replies.get(reply.id)) keep("reply\u0000" + reply.id, reply);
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
