import type { BrollSeedPlace } from "../../application/commands/clipboard.ts";
import type { CellEditing, CellRange } from "../../application/editing/cell-editing.ts";
import type { PaintGuard } from "../../application/editing/paint-guard.ts";
import type { RowDrag } from "../../application/editing/row-drag.ts";
import type { UndoControl } from "../../application/editing/undo-control.ts";
import type { NoticePort } from "../../application/effects/ports.ts";
import type { PictureStore } from "../../application/media/picture-store.ts";
import type { ScreenState } from "../../application/screen.ts";
import type { DocumentEdits } from "../../application/session/document-edits.ts";
import type { CommonDocumentSession, DeepReadonly } from "../../application/session/document-session.ts";
import type { DocumentReader } from "../../application/session/document-reader.ts";
import type { TextServices } from "../../application/text/services.ts";
import type { IdSource } from "../../core/document/ports.ts";
import type { ReportGalleryOverflow } from "../../core/document/gallery.ts";
import type { StoredImageRef } from "../../core/document/text-policy.ts";
import type { DocumentRow, ValidatedDocument } from "../../core/document/validated.ts";
import type { Run } from "../../core/text/runs.ts";

export interface CellClipboardPorts {
  readonly document: Pick<DocumentReader, "read">;
  readonly edits: Pick<DocumentEdits, "run" | "text">;
  readonly undo: Pick<UndoControl, "breakCoalescing" | "flush">;
  readonly pictures: Pick<PictureStore, "internDataUrl" | "persist" | "has" | "ensureBytes">;
  readonly text: Pick<TextServices<HTMLElement>, "cellOf" | "fromHtml" | "inertBody" | "cleanPastedCell" | "storedHtmlFromDom">;
  readonly imageRefOf: (el: Element) => StoredImageRef | null;
  readonly ids: Pick<IdSource, "id">;
  readonly nonce: () => string;
  readonly selection: (cell: Element) => CellRange | null;
  readonly cells: Pick<CellEditing<Element, unknown>, "open" | "close">;
  readonly paintGuard: Pick<PaintGuard, "whileShown">;
  readonly brollSeed: (row: DeepReadonly<DocumentRow>) => BrollSeedPlace;
}

interface BeatTag {
  readonly cat: { readonly id: string } | null;
  readonly name: string;
}

export interface BeatClipPorts {
  readonly ids: Pick<IdSource, "id">;
  readonly pictures: Pick<PictureStore, "dataUrlFor" | "internDataUrl" | "queuePersist">;
  readonly text: Pick<TextServices<HTMLElement>, "cellOf" | "fromHtml" | "inertBody">;
  readonly migrate: (doc: object, onGalleryOverflow: ReportGalleryOverflow, stagePictures?: (save: () => void) => void) => ValidatedDocument;
  readonly tagsInRows: (rows: readonly unknown[]) => readonly BeatTag[];
  readonly recordPastedBroll: (doc: ValidatedDocument | null, rowId: string, cell: readonly Run[], ids: readonly string[]) => void;
  readonly sharedScript: () => boolean;
}

export interface BeatSelectPorts {
  readonly document: Pick<DocumentReader, "current" | "onChange">;
  readonly lifetime: Pick<CommonDocumentSession, "epoch">;
  readonly edits: Pick<DocumentEdits, "run" | "edit">;
  readonly undo: Pick<UndoControl, "breakCoalescing" | "flush" | "last" | "undo">;
  readonly pictures: Pick<PictureStore, "ensureBytes">;
  readonly notices: Pick<NoticePort, "show" | "showAction">;
  readonly cells: Pick<CellEditing<Element>, "sync">;
  readonly rowDrag: Pick<RowDrag, "dragging">;
  readonly scriptCell: (el: Element) => boolean;
  readonly rows: { readonly closeMenus: () => void };
  readonly production: { readonly scheduleRefresh: () => void };
  readonly stampRow: (row: object) => void;
  readonly writerOpen: () => boolean;
  readonly appScrolled: (scrolled: EventTarget | null) => boolean;
  readonly startNewScript: () => boolean;
  readonly nonce: () => string;
  readonly screen: () => ScreenState;
  readonly sharing: () => boolean;
  readonly pasteElsewhere: () => boolean;
  readonly holdMove: (rowIds: readonly string[], dir: -1 | 1) => boolean;
}

export interface CopyPasteMount {
  readonly selectedIds: () => string[];
  readonly dispose: () => void;
}
