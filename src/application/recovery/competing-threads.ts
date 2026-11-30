import { cloneState } from "../../core/document/clone.ts";
import { sha256Hex } from "../../core/document/ids.ts";
import type { DocumentComment, ValidatedDocument } from "../../core/document/validated.ts";
import { mergeComments } from "../../core/merge/rows.ts";

function mergeLosesText(base: DocumentComment, mine: DocumentComment, disk: DocumentComment): boolean {
  const merged = mergeComments({ rows: [], comments: [base] }, { rows: [], comments: [mine] }, { rows: [], comments: [disk] })[0];
  const baseReplies = new Map((base.replies || []).map(reply => [reply.id, reply.body]));
  const mergedReplies = new Map((merged?.replies || []).map(reply => [reply.id, reply.body]));
  return [mine, disk].some(side =>
    (side.body !== base.body && side.body !== merged?.body) ||
    (side.replies || []).some(reply => reply.body !== baseReplies.get(reply.id) && reply.body !== mergedReplies.get(reply.id)));
}

export function separateCompetingThreads(
  base: ValidatedDocument | null,
  mine: ValidatedDocument,
  disk: ValidatedDocument
): ValidatedDocument {
  if (!base) return mine;
  const baseComments = new Map(base.comments.map(comment => [comment.id, comment]));
  const diskComments = new Map(disk.comments.map(comment => [comment.id, comment]));
  const competing = new Set(mine.comments.filter(comment => {
    const was = baseComments.get(comment.id), theirs = diskComments.get(comment.id);
    return !!was && !!theirs && mergeLosesText(was, comment, theirs);
  }).map(comment => comment.id));
  if (!competing.size) return mine;

  const reserved = new Set<string>();
  for (const doc of [base, mine, disk]) {
    for (const comment of doc.comments) {
      reserved.add(comment.id);
      if (comment.anchorId) reserved.add(comment.anchorId);
    }
  }
  const separated = cloneState(mine);
  for (const comment of separated.comments) {
    if (!competing.has(comment.id)) continue;
    const wanted = "c-recovery-" + sha256Hex("thread\u0000" + comment.id).slice(0, 24);
    let id = wanted, suffix = 0;
    while (reserved.has(id)) id = wanted + "-" + (++suffix);
    reserved.add(id);
    comment.id = id;
  }
  return separated;
}
