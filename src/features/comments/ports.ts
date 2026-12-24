import type { PictureStore } from "../../application/media/picture-store.ts";
import type { CommentSorting } from "../../application/comment-sort.ts";
import type { PersonColorLookup } from "../../core/document/person-colors.ts";
import type { DeleteConfirm } from "../../application/editing/delete-confirm.ts";
import type { EditorSelection } from "../../application/editing/selection.ts";
import type { NoticePort } from "../../application/effects/ports.ts";
import type { Preferences } from "../../application/preferences/preferences.ts";
import type { PreferenceChanges } from "../../application/preferences/preferences.ts";
import type { Operations } from "../../application/session/operation.ts";
import type { SaveState } from "../../application/save/save-state.ts";
import type { DocumentEdits } from "../../application/session/document-edits.ts";
import type { DocumentReader } from "../../application/session/document-reader.ts";
import type { SidePanels } from "../../application/side-panels.ts";
import type { ShotHiding } from "../../application/shot-hiding.ts";
import type { TextServices } from "../../application/text/services.ts";
import type { HistoryPort } from "../../application/transitions/ports.ts";
import type { Clock, IdSource } from "../../core/document/ports.ts";
import type { CommentRecordWriter } from "../../application/commands/comments.ts";

export interface CommentStatePorts {
  readonly sort: CommentSorting;
  readonly document: Pick<DocumentReader, "current" | "read" | "numbering">;
  readonly edits: Pick<DocumentEdits, "edit" | "stamps">;
  readonly notices: Pick<NoticePort, "show">;
  readonly preferences: Pick<Preferences, "clock" | "commentAuthor" | "rememberCommentAuthor" | "commentsSort" | "setCommentsSort" | "commentFilter" | "setCommentFilter" | "taggingHelpShown" | "taggingHelpDismissed">;
  readonly changes: PreferenceChanges;
  readonly sidePanels: Pick<SidePanels, "open" | "close">;
  readonly text: Pick<TextServices<HTMLElement>, "inertBody" | "productionReaders" | "sanitizeHtml">;
  readonly ids: Pick<IdSource, "id">;
  readonly clock: Clock;
  readonly saves: Pick<SaveState, "dueNow">;
  readonly selection: Pick<EditorSelection<Element, Range, Element>, "dropLink" | "heldLink" | "holdLink">;
  readonly deletion: Pick<DeleteConfirm, "armedId" | "arm" | "disarm">;
  readonly ownership: Operations;
  readonly history: HistoryPort;
  readonly personColors: PersonColorLookup;
  readonly shots: Pick<ShotHiding, "reveal">;
  readonly pictures: Pick<PictureStore, "imgHtml">;
  readonly clearDraftUndo: (box: HTMLElement) => void;
  readonly anchors: {
    readonly words: (rowId: string, field: string) => string | null;
    readonly put: (id: string, rowId: string, field: string, from: number, to: number) => boolean;
  };
  readonly nativeComments?: () => Pick<CommentRecordWriter, "standalone" | "restoresImages" | "author" | "owns" | "add" | "cancel" | "reply" | "body" | "resolve" | "assign" | "restore" | "remove"> | null;
}
