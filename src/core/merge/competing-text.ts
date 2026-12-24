import { sha256Hex } from "../document/ids.ts";
import type { DocumentReply } from "../document/validated.ts";

export function competingTextReply(
  threadId: string, origin: string, reply: DocumentReply, replies: Map<string, unknown>
): DocumentReply | undefined {
  const wanted = "rp-recovery-" + sha256Hex(JSON.stringify([threadId, origin, reply.author ?? null, reply.body])).slice(0, 24);
  for (let id = wanted, suffix = 0; ; id = wanted + "-" + (++suffix)) {
    if (!replies.has(id)) {
      replies.set(id, reply.body);
      return { ...reply, id };
    }
    if (replies.get(id) === reply.body) return;
  }
}
