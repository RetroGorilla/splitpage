import type { Format4StandaloneWrites } from "../../adapters/collab/format4/live-session.ts";
import type { openNativeSession } from "../../adapters/collab/native/session.ts";
import type { NativeRecordOutcome } from "../../adapters/collab/native/record-values.ts";
import type { NativeTextRange } from "../../adapters/collab/native/text-commands.ts";
import { ASSIGNEE_MAX } from "../../application/commands/comments.ts";
import type { CommentRecordWriter, ConflictValue } from "../../application/commands/comments.ts";
import { REWRITE_CELL_CHANGED } from "../../application/commands/document-edit.ts";
import { RECORD_REFUSED } from "../../application/commands/shared-records.ts";
import type { RecordCommandRun } from "../../application/commands/shared-records.ts";
import { conflictRecordOf, conflictRecordValue } from "../../core/document/record-conflict.ts";
import { cappedText, typedText } from "../../core/document/text-policy.ts";
import type { DocumentComment, DocumentReply } from "../../core/document/validated.ts";
import { scriptCellOf } from "../richtext.ts";
import { documentReader } from "./ports/document.ts";
import { notices } from "./ports/effects.ts";

type NativeCommentSession = ReturnType<typeof openNativeSession>;

interface NativeCommentWriterPorts {
  readonly native: NativeCommentSession;
  readonly run: (permission: "edit" | "comment",
    write: () => NativeRecordOutcome | { readonly kind: "refused"; readonly reason: string }, done?: () => void, beat?: boolean) => RecordCommandRun;
  readonly selections: Map<string, readonly NativeTextRange[]>;
  readonly standalone: boolean;
  readonly restoreImage: Format4StandaloneWrites["restoreImage"] | undefined;
  readonly settle: () => string | null;
  readonly editAttribution: () => { readonly by: string; readonly at: string };
  readonly opened: string;
  readonly currentEditor: () => string;
}

export function createNativeCommentWriter(ports: NativeCommentWriterPorts) {
  const { native, run, selections, standalone, restoreImage, editAttribution, currentEditor } = ports;
  const commands = native.commands;
  // why: comments carry only a name, so every name this open session has signed with stays the person's own
  const used = new Set([ports.opened]);
  const signed = (name: string): string => { used.add(name); return name; };
  const owns = (name: string): boolean => name === currentEditor() || used.has(name);

  function conflictCellChanged(id: string): boolean {
    const shown = documentReader.current(), latest = native.document();
    const comment = latest.comments.find(item => item.id === id);
    if (!shown || !comment) return false;
    if (comment.field === "title") return shown.title !== latest.title;
    const record = conflictRecordOf(comment);
    if (record) return conflictRecordValue(shown, record) !== conflictRecordValue(latest, record);
    const field = comment.field === "audioText" || comment.field === "visualText" ? comment.field : null;
    return !!field && shown.rows.find(row => row.id === comment.rowId)?.[field] !== latest.rows.find(row => row.id === comment.rowId)?.[field];
  }

  function ownAuthor(id: string, reply: string | undefined): string | undefined {
    const thread = native.document().comments.find(item => item.id === id);
    const author = (reply === undefined ? thread : thread?.replies?.find(item => item.id === reply))?.author;
    return typeof author === "string" && owns(author) ? author : undefined;
  }

  return {
    standalone,
    add: (comment: DocumentComment) => {
      let anchorGone = false;
      const wrote = run("comment", () => {
        const { id, rowId, field, body, quotedText, createdAt } = comment;
        const range = selections.get(id);
        if ((field !== "audioText" && field !== "visualText") || !rowId || (!range && !standalone)) return { kind: "refused", reason: "anchor" };
        const result = commands.createComment({ field, rowId, anchorId: id, quotedText: typedText(quotedText),
          author: signed(standalone ? String(comment.author) : currentEditor()), body: String(body), createdAt: String(createdAt), ...(range && { range }) });
        if (result.kind === "written") selections.delete(id);
        if (result.kind === "refused" && result.reason === "anchor-gone") {
          anchorGone = true;
          return { kind: "unchanged" };
        }
        return result;
      });
      return anchorGone ? { ...RECORD_REFUSED, anchorGone: true as const } : wrote;
    },
    cancel: (id: string) => { selections.delete(id); },
    reply: (id: string, reply: DocumentReply) => run("comment", () => commands.createReply(id,
      { author: signed(standalone ? String(reply.author) : currentEditor()), body: String(reply.body), createdAt: String(reply.createdAt) })),
    restoresImages: !!restoreImage,
    get author() { return currentEditor(); },
    owns,
    body: (id: string, reply: string | undefined, html: string) => run("edit", () =>
      commands.setCommentBody(reply === undefined ? { comment: id } : { comment: id, reply }, html, ownAuthor(id, reply))),
    resolve: (id: string, resolved: boolean) => run("edit", () => resolved
      ? commands.resolveComment({ comment: id }, editAttribution())
      : commands.reopenComment({ comment: id })),
    assign: (id: string, name: string | null) => run("edit", () => commands.setCommentAssignee(id, cappedText(name ?? "", ASSIGNEE_MAX))),
    restore: (id: string, value: ConflictValue, done: string) => run("edit", () => {
      if (native.isClosingOrClosed()) return { kind: "refused", reason: "closed" };
      if (value.kind === "image" && !restoreImage) return { kind: "refused", reason: "value" };
      if (conflictCellChanged(id)) return { kind: "refused", reason: REWRITE_CELL_CHANGED };
      const pending = ports.settle();
      if (pending) return { kind: "refused", reason: pending };
      if (value.kind === "image") return restoreImage?.(id, value.imageRef, editAttribution(), value.name) ?? { kind: "refused", reason: "value" };
      if (value.kind === "title" || value.kind === "record") return commands.restoreConflict(id, value, editAttribution());
      return commands.restoreConflict(id, { kind: "text", runs: scriptCellOf(value.html) }, editAttribution());
    }, () => { notices.show(done, "ok"); }, true),
    remove: (id: string) => run("edit", () => commands.removeComment({ comment: id }))
  } satisfies CommentRecordWriter;
}
