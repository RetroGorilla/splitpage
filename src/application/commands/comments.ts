import { setRowSlots } from "../../core/document/gallery.ts";
import type { GalleryRow } from "../../core/document/gallery.ts";
import { conflictRecordOf, conflictRecordValue, putConflictRecordValue } from "../../core/document/record-conflict.ts";
import { cappedText } from "../../core/document/text-policy.ts";
import type { DocumentComment, DocumentReply, ValidatedDocument } from "../../core/document/validated.ts";
import { MERGED_GALLERY_FIELDS, restoredGallerySlots } from "../../core/merge/gallery.ts";
import { changeSet } from "../session/change-set.ts";
import type { ChangeSet } from "../session/change-set.ts";
import type { Command, CommandRefusal, DocumentView, Plan } from "../session/document-session.ts";
import type { Clock, StampPorts } from "../session/ports.ts";
import { applyRewrites, realRewrites, rewriteChanges, withFields } from "./document-edit.ts";
import type { RewritePlanner } from "./document-edit.ts";
import type { RecordCommandRun } from "./shared-records.ts";

export interface CommentRecordWriter {
  readonly standalone?: boolean;
  readonly restoresImages?: boolean;
  readonly author: string;
  readonly owns: (name: string) => boolean;
  readonly add: (comment: DocumentComment) => RecordCommandRun & { readonly anchorGone?: true };
  readonly cancel: (id: string) => void;
  readonly reply: (id: string, reply: DocumentReply) => RecordCommandRun;
  readonly body: (id: string, reply: string | undefined, html: string) => RecordCommandRun;
  readonly resolve: (id: string, resolved: boolean) => RecordCommandRun;
  readonly assign: (id: string, name: string | null) => RecordCommandRun;
  readonly restore: (id: string, value: ConflictValue, done: string) => RecordCommandRun;
  readonly remove: (id: string) => RecordCommandRun;
}

export type ConflictValue =
  | { readonly kind: "title"; readonly title: string }
  | { readonly kind: "image"; readonly imageRef: unknown; readonly name?: string | undefined }
  | { readonly kind: "record"; readonly text: string }
  | { readonly kind: "text"; readonly html: string };

export const ASSIGNEE_MAX = 80;
export const NAMED_PICTURE_GONE = "That picture is no longer in this beat, so its name was not changed.";

function commentsChange(): ChangeSet {
  return changeSet({ docFields: ["comments"], saveNow: true });
}

function postedChange(): ChangeSet {
  return changeSet({ docFields: ["comments"] });
}

function copied<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function commentAt(doc: DocumentView | ValidatedDocument, id: string): number {
  return doc.comments.findIndex(function (c) { return c.id === id; });
}

function liveComment(live: ValidatedDocument, id: string): DocumentComment {
  const c = live.comments[commentAt(live, id)];
  if (!c) throw new Error("comment " + id + " left the document before it was changed");
  return c;
}

export function addCommentCommand(comment: DocumentComment): Command {
  return {
    name: "add-comment",
    needs: "nothing",
    plan: function (doc, capability): Plan | CommandRefusal | null {
      const can = capability.comment();
      if (!can.allowed) return { refused: can.reason };
      if (commentAt(doc, comment.id) !== -1) return null;
      return {
        changes: postedChange(),
        apply: function (live) { live.comments.push(copied(comment)); }
      };
    }
  };
}

export function addReplyCommand(commentId: string, reply: DocumentReply, clock: Clock): Command {
  return {
    name: "add-reply",
    needs: "nothing",
    plan: function (doc, capability): Plan | CommandRefusal | null {
      const can = capability.comment();
      if (!can.allowed) return { refused: can.reason };
      const at = commentAt(doc, commentId);
      if (at === -1) return null;
      return {
        changes: postedChange(),
        apply: function (live) {
          const c = liveComment(live, commentId);
          if (!Array.isArray(c.replies)) c.replies = [];
          c.replies.push(copied(reply));
          c.updatedAt = clock.nowIso();
        }
      };
    }
  };
}

export function setCommentAssigneeCommand(commentId: string, name: string | null | undefined, clock: Clock): Command {
  const assignee = cappedText(name || "", ASSIGNEE_MAX);
  return {
    name: "set-comment-assignee",
    needs: "edit",
    plan: function (doc): Plan | null {
      if (commentAt(doc, commentId) === -1) return null;
      return {
        changes: commentsChange(),
        apply: function (live) {
          const c = liveComment(live, commentId);
          c.assignee = assignee;
          c.updatedAt = clock.nowIso();
        }
      };
    }
  };
}

export function toggleResolveCommand(commentId: string, stamps: StampPorts): Command {
  return {
    name: "toggle-resolve-comment",
    needs: "edit",
    plan: function (doc): Plan | null {
      const seen = doc.comments[commentAt(doc, commentId)];
      if (!seen) return null;
      return {
        changes: commentsChange(),
        apply: function (live) {
          const c = liveComment(live, commentId);
          c.resolved = !c.resolved;
          c.updatedAt = stamps.clock.nowIso();
          if (c.resolved) { c.resolvedBy = stamps.editor.name(); c.resolvedAt = c.updatedAt; }
          else { c.resolvedBy = null; c.resolvedAt = null; }
        }
      };
    }
  };
}

export function deleteCommentCommand(commentId: string, unwrap: RewritePlanner): Command {
  return {
    name: "delete-comment",
    needs: "edit",
    plan: function (doc): Plan | CommandRefusal | null {
      const seen = doc.comments[commentAt(doc, commentId)];
      if (!seen) return null;
      const planned = unwrap(doc), rewrites = realRewrites(doc, planned);
      return {
        changes: withFields(rewriteChanges(rewrites, false, rewrites.length > 0), ["comments"], true),
        apply: function (live) {
          applyRewrites(live, rewrites, null);
          live.comments.splice(commentAt(live, commentId), 1);
        }
      };
    }
  };
}

export function unwrapCommentAnchorCommand(unwrap: RewritePlanner): Command {
  return {
    name: "unwrap-comment-anchor",
    needs: "nothing",
    plan: function (doc, capability): Plan | CommandRefusal | null {
      const can = capability.comment();
      if (!can.allowed) return { refused: can.reason };
      const planned = unwrap(doc), rewrites = realRewrites(doc, planned);
      const plan: Plan = {
        changes: rewriteChanges(rewrites, false, true),
        apply: function (live) { applyRewrites(live, rewrites, null); }
      };
      return rewrites.length ? plan : null;
    }
  };
}

export function restoreConflictCommand(commentId: string, value: ConflictValue, stamps: StampPorts): Command {
  return {
    name: "restore-conflict-value",
    needs: "edit",
    plan: function (doc): Plan | CommandRefusal | null {
      const at = commentAt(doc, commentId);
      const c = doc.comments[at];
      if (!c) return null;
      if (value.kind === "title") {
        return {
          changes: changeSet({ docFields: ["title", "titleOrigin", "comments"], saveNow: true }),
          apply: function (live) {
            live.title = value.title;
            live.titleOrigin = "user";
            live.comments.splice(commentAt(live, commentId), 1);
          }
        };
      }
      if (value.kind === "record") {
        const record = conflictRecordOf(c);
        if (!record || conflictRecordValue(doc, record) === null) return null;
        return {
            changes: record.list === "comments" ? commentsChange()
              : changeSet({ docFields: [record.list === "brollShots" || record.list === "sections" ? record.list : "packaging", "comments"], saveNow: true }),
          apply: function (live) {
            putConflictRecordValue(live, record, value.text);
            live.comments.splice(commentAt(live, commentId), 1);
          }
        };
      }
      const rowId = String(c["rowId"]);
      const field = String(c["field"]);
      if (!doc.rows.some(function (r) { return r.id === rowId; })) return null;
      const slots = value.kind === "image" ? restoredGallerySlots(doc.rows.find(function (r) { return r.id === rowId; }) as GalleryRow, value.imageRef, value.name) : null;
      if (value.kind === "image" && !slots) return { refused: NAMED_PICTURE_GONE };
      const fields: string[] = slots ? ["visualImage", ...MERGED_GALLERY_FIELDS] : [field];
      return {
        changes: changeSet({
          cells: fields.concat(["updatedAt", "updatedBy"]).map(function (f) { return { rowId: rowId, field: f }; }),
          docFields: ["comments"],
          saveNow: true
        }),
        apply: function (live) {
          const row = live.rows.find(function (r) { return r.id === rowId; });
          if (!row) throw new Error("scene " + rowId + " left the document before its value was restored");
          if (slots) {
            setRowSlots(row as GalleryRow, slots);
          } else if (value.kind === "text") {
            row[field] = value.html;
          }
          row["updatedAt"] = stamps.clock.nowIso();
          row["updatedBy"] = stamps.editor.name();
          live.comments.splice(commentAt(live, commentId), 1);
        }
      };
    }
  };
}
