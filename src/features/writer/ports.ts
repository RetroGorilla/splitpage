import type { WholeFieldTextCommit } from "../../application/editing/ports.ts";
import type { ActionRegistry } from "../../application/actions.ts";
import type { PaintGuard } from "../../application/editing/paint-guard.ts";
import type { EditorSelection } from "../../application/editing/selection.ts";
import type { Undo, UndoDirection } from "../../application/editing/undo/undo.ts";
import type { NoticePort } from "../../application/effects/ports.ts";
import type { Preferences } from "../../application/preferences/preferences.ts";
import type { ViewFlags } from "../../application/preferences/view-flags.ts";
import type { DocumentEdits } from "../../application/session/document-edits.ts";
import type { DocumentReader } from "../../application/session/document-reader.ts";
import type { SidePanels } from "../../application/side-panels.ts";
import type { TextServices } from "../../application/text/services.ts";
import type { ScreenState } from "../../application/screen.ts";
import type { CellRange } from "../../application/editing/cell-editing.ts";
import type { PictureStore } from "../../application/media/picture-store.ts";
import type { Command, CommonDocumentSession } from "../../application/session/document-session.ts";
import type { CapabilityPort, CellTextPorts } from "../../application/session/ports.ts";
import type { FlowDoc, FlowPorts, FlowRange, FlowRow, FlowSelectionPair } from "../../core/flow/flow.ts";
import type { Marks, MarkName, Run } from "../../core/text/runs.ts";
import type { SurfacePorts } from "./flow-surface.ts";
import type { WriterFindAccess } from "../common/writer-find.ts";

export interface SharedReplay {
  readonly recorded: FlowSelectionPair | null;
  readonly dir: UndoDirection;
}

export type WriterReplayPlacement =
  | { readonly kind: "recorded"; readonly range: FlowRange }
  | { readonly kind: "step"; readonly step: { readonly rowId: string; readonly key: string; readonly before?: unknown; readonly after?: unknown } }
  | null;

export interface FlowWriter {
  readonly settle?: () => boolean;
  readonly find: WriterFindAccess;
  readonly discardVisual?: () => void;
  readonly openVisual: (rowId: string, highlight?: { from: number; to: number }) => void;
  readonly isCurrent: () => boolean;
  readonly finish: () => FlowRange | null;
  readonly repaint: (restore?: boolean) => void;
  readonly canKeepShownBeat?: (rowId: string, el: HTMLElement, row: FlowRow) => boolean;
  readonly markShownBeat?: (rowId: string, el: HTMLElement, row: FlowRow) => void;
  readonly placeVisualAside: () => void;
  readonly caret: (rowId: string, offset: number | "end") => void;
  readonly format: (command: string) => void;
  readonly inputTarget: (event: InputEvent) => FlowRange | null;
  readonly formatAtCaret: (mark: MarkName) => void;
  readonly takeTypingMarks: (beat: string, offset: number) => Marks | null;
  readonly holdEmptyHeading: (id: string, name: string | null) => void;
  readonly heldEmptyHeadings: () => ReadonlyMap<string, string>;
  readonly marks: () => Record<string, boolean>;
  readonly beforeReplay: (dir: UndoDirection) => void;
  readonly holdsPlainLabel?: () => boolean;
  readonly afterReplay: (steps: readonly unknown[], shared?: SharedReplay, offset?: number) => void;
  readonly comment: () => void;
  readonly jumpComment: (id: string, rowId?: string | null, field?: string | null) => void;
  readonly selection: () => FlowRange | null;
  readonly selectedText: () => string | null;
  readonly place: (range: FlowRange, scroll?: boolean) => void;
  readonly check: () => string[];
  readonly setDocumentObservers: (active: boolean) => void;
  readonly dispose: () => boolean;
}

export interface FlowUndoPorts extends Pick<Undo, "flush" | "breakCoalescing" | "last" | "nextRedo"> {
  readonly step: (dir: UndoDirection) => void;
}

export interface FlowWriterPorts {
  readonly openFind?: () => void;
  readonly closeFind?: () => void;
  readonly pictures?: Pick<PictureStore, "imgHtml">;
  readonly visualInput?: (event: InputEvent, cell: HTMLElement) => void;
  readonly visualBeforeWrite?: (cell: Element) => ((selection?: CellRange | null) => void) | null;
  readonly visualDrafting?: (cell: Element) => boolean;
  readonly visualLeave?: (cell: HTMLElement, reason: "close" | "history") => void;
  readonly visualKeydown?: (event: KeyboardEvent, cell: HTMLElement) => boolean;
  readonly visualPasteTags?: (runs: readonly Run[]) => readonly Run[];
  readonly visualClipboard?: {
    readonly copy: (event: ClipboardEvent, cell: HTMLElement, cut: boolean) => boolean;
    readonly comments: (html: string, runs: readonly Run[], rowId: string | null, rest: readonly Run[]) =>
      { runs: readonly Run[]; consume?: () => void };
  };
  readonly clipboard?: SurfacePorts["clipboard"];
  readonly insertionSession?: SurfacePorts["insertionSession"];
  readonly nativeHeadingCandidate?: (beat: string) => boolean;
  readonly beatLink?: SurfacePorts["beatLink"];
  readonly tagEdit?: SurfacePorts["tagEdit"];
  readonly captureVisualSelection?: (range: FlowRange) => ((html: string) => FlowRange | null) | null;
  readonly anchorComment?: (id: string, rowId: string, from: number, to: number) => boolean;
  readonly lifetime: Pick<CommonDocumentSession, "epoch">;
  readonly heldSelection: Pick<EditorSelection<object, unknown, unknown>, "rememberFlow" | "resolveFlow" | "forget">;
  readonly root: HTMLElement;
  readonly doc: () => FlowDoc;
  readonly flow: FlowPorts;
  readonly decode: (html: string) => Run[];
  readonly storedHtml: (html: string) => string;
  readonly moveBeat: (rowId: string, direction: -1 | 1) => Command;
  readonly run: CommonDocumentSession["run"];
  readonly shown: <T>(edit: () => T) => T;
  readonly editingBlocked: () => boolean;
  readonly text: CellTextPorts;
  readonly wholeFieldText: WholeFieldTextCommit;
  readonly undo: FlowUndoPorts;
  readonly caretAfterStep: (step: { readonly before?: unknown; readonly after?: unknown }) => number;
  readonly replayPlacement: (recorded: FlowSelectionPair | null, dir: UndoDirection, steps: readonly unknown[]) => WriterReplayPlacement;
  readonly notice: (text: string, tone: "ok" | "warn") => void;
  readonly changed: () => void;
  readonly selectionPlaced?: () => void;
  readonly selectionMoved: () => void;
  readonly plainVisual: (row: FlowRow) => string;
  readonly beatInput: (event: InputEvent, beat: HTMLElement) => void;
  readonly typeAtBeatEdge: (beat: HTMLElement, text: string) => boolean;
  readonly beatKeydown: (event: KeyboardEvent, beat: HTMLElement) => boolean;
  readonly beatSelection: (beat: HTMLElement | null) => void;
  readonly leaveBeat: (beat: HTMLElement) => void;
  readonly newCommentId: () => string;
  readonly openComment: (at: { readonly id: string; readonly rowId: string; readonly field: string; readonly quotedText: string }) => void;
}

export interface FlowWriterMaker {
  readonly prepareSplit: (rowId?: string) => void;
  readonly splitReady: () => boolean;
  readonly create: (root: HTMLElement, selectionMoved: () => void, undoStep: (dir: UndoDirection) => void) => FlowWriter;
}

export interface WriterFeaturePorts {
  readonly flow: FlowWriterMaker;
  readonly document: Pick<DocumentReader, "current" | "read" | "numbering">;
  readonly edits: Pick<DocumentEdits, "allowed" | "run" | "text">;
  readonly capability: Pick<CapabilityPort, "edit" | "comment">;
  readonly text: Pick<TextServices, "sanitizeHtml" | "storedHtmlFromDom" | "productionReaders" | "htmlToPlainText">;
  readonly editing: {
    readonly selection: () => Pick<EditorSelection<Element, Range, Element>, "remember" | "forget" | "paintedEpoch" | "resolve" | "notePainted">;
    readonly paint: () => Pick<PaintGuard, "whilePainting" | "whileShown">;
  };
  readonly undo: Pick<Undo, "breakCoalescing" | "lifetime" | "mark" | "serial"> & {
    readonly last: () => { readonly n: number } | null;
    readonly nextRedo: () => { readonly n: number } | null;
  };
  readonly panels: () => Pick<SidePanels, "closeAll">;
  readonly preferences: () => Pick<Preferences, "writerSize" | "setWriterSize">;
  readonly view: () => Pick<ViewFlags, "writerOpen" | "setWriterOpen" | "findOpen">;
  readonly notices: Pick<NoticePort, "show">;
  readonly actions: Pick<ActionRegistry, "invoke">;
  readonly formatting: {
    readonly selection: (button: Element, cell: HTMLElement, wrap: Element) => void;
    readonly confirmLink: (wrap: Element, cell: HTMLElement | null) => void;
    readonly cancelLink: (wrap: Element) => void;
  };
  readonly dismissTagGhost: () => void;
  readonly scheduleStats: (job: string) => void;
  readonly cancelStats: () => void;
}

export interface WriterActionPorts {
  readonly screen: () => ScreenState;
}
