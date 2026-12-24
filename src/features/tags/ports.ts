import type { CommonDocumentSession, StandaloneDocumentSession } from "../../application/session/document-session.ts";
import type { EditorRegistryCommands, TagCaretMove } from "../../application/commands/registry-editor.ts";
import type { FocusMemory } from "../../application/editing/focus-memory.ts";
import type { ViewFlags } from "../../application/preferences/view-flags.ts";
import type { PersonColorLookup } from "../../core/document/person-colors.ts";
import type { CellEditing } from "../../application/editing/cell-editing.ts";
import type { CellRange } from "../../application/editing/cell-editing.ts";
import type { TextSpan } from "../../core/text/edits.ts";
import type { DeleteConfirm } from "../../application/editing/delete-confirm.ts";
import type { OpenBoxGroup } from "../../application/editing/open-boxes.ts";
import type { ProductionSelection } from "../../application/editing/production-selection.ts";
import type { UndoControl } from "../../application/editing/undo-control.ts";
import type { NoticePort } from "../../application/effects/ports.ts";
import type { WholeFieldTextCommit } from "../../application/editing/ports.ts";
import type { SaveState } from "../../application/save/save-state.ts";
import type { DocumentEdits, SharedCommandGuard } from "../../application/session/document-edits.ts";
import type { DocumentReader } from "../../application/session/document-reader.ts";
import type { ShotHiding } from "../../application/shot-hiding.ts";
import type { SidePanels } from "../../application/side-panels.ts";
import type { TextServices } from "../../application/text/services.ts";
import type { IdSource } from "../../core/document/ports.ts";
import type { ProductionIndexOwner } from "../../core/production/index.ts";
import type { TagPanelState } from "../../application/tag-panel-state.ts";
import type { TagPanelCommands } from "../../application/tag-panel-commands.ts";
import type { TagRenameOccurrence } from "../../application/commands/tag-rewrites.ts";
import type { TagRef } from "../../application/commands/production-records.ts";
import type { BulkTagRows } from "../../application/commands/bulk-tags.ts";
import type { Marks } from "../../core/text/runs.ts";
import type { BrollEntry } from "../../core/production/broll.ts";
import type { PreferenceChanges, Preferences } from "../../application/preferences/preferences.ts";
import type { registryCompletion } from "../../core/production/records.ts";
import type { CellPoints } from "../../core/text/selection.ts";
import type { TagCategoryId } from "../../core/document/tags.ts";
import type { TaggedSpan } from "../../core/production/tag-word.ts";
import type { DocumentRow } from "../../core/document/validated.ts";
import type { RecordCommandRun } from "../../application/commands/shared-records.ts";
import type { TableColumnLayouts } from "../../application/preferences/table-column-layout.ts";

export interface TagPanelMount extends TagPanelCommands {
  readonly boxes: OpenBoxGroup;
  readonly openProductionPanel: () => void;
  readonly openGearPanel: () => void;
  readonly sheet: TagSheetWriters;
  readonly dispose: () => void;
}

export interface TagSheetWriters {
  readonly setStatus: (key: string, statusId: string | null) => void;
  readonly setStatusOf: (keys: readonly string[], statusId: string, notShown: number) => void;
  readonly setOwner: (key: string, personId: string) => void;
  readonly setNotes: (key: string, text: string, resubmit?: boolean, box?: HTMLTextAreaElement) => void;
  readonly setPath: (key: string, text: string, resubmit?: boolean, box?: HTMLInputElement) => void;
  readonly draft: (field: "notes" | "path", key: string, box?: HTMLInputElement | HTMLTextAreaElement) => string | null;
  readonly rename: (key: string, name: string, merge?: boolean, since?: string) => string | null;
  readonly removeLabel: (key: string, cuesOnly?: true) => void;
  readonly deleteFromList: (key: string) => void;
  readonly tagAll: (key: string) => void;
  readonly untagged: (key: string) => number;
  readonly addItem: (cat: TagCategoryId, name: string, path: string) => RecordCommandRun;
  readonly addPerson: (name: string) => RecordCommandRun;
  readonly dropNewPerson: () => void;
}

export interface TagSheetFiles {
  readonly reveal: (path: string) => void;
  readonly pick: () => Promise<string | null>;
  readonly canPick: () => boolean;
}

export interface TagSheetOverviewLinks {
  readonly showView: (viewId: string) => void;
  readonly openItem: (id: string) => void;
  readonly script: () => void;
}

export interface TagSheetPorts {
  readonly mergedTagId?: (id: string) => string | null;
  readonly removedInspector?: (words: string) => void;
  readonly mergedName?: (name: string) => void;
  readonly document: Pick<DocumentReader, "current" | "numbering" | "onReplaced">;
  readonly sessions: { readonly switching: () => boolean };
  readonly production: Pick<ProductionIndexOwner, "entries">;
  readonly footage: Pick<TagPanelPorts["footage"], "entries">;
  readonly overview: TagSheetOverviewLinks;
  readonly text: Pick<TextServices<HTMLElement>, "productionReaders" | "scriptCellOf">;
  readonly columns: TableColumnLayouts;
  readonly writers: TagSheetWriters;
  readonly saves: Pick<SaveState, "dueNow">;
  readonly beats: Pick<TagPanelPorts["beats"], "reveal">;
  readonly files: TagSheetFiles;
  readonly links: { readonly open: (url: string) => void };
  readonly personColors: PersonColorLookup;
}

export interface TagOccurrenceTarget {
  readonly rowId: string;
  readonly field: string;
  readonly words: string;
  readonly cellText: string;
  readonly from: number;
  readonly to: number;
}

export interface TagOccurrenceChange {
  readonly rowId: string;
  readonly field: string;
  readonly text: string;
  readonly span: TaggedSpan;
  readonly cat: TagCategoryId;
  readonly name: string;
  readonly completion: string | null;
}

export interface TagSelectionLabels {
  readonly count: (words: string) => number;
  readonly everywhere: (words: string, cat: TagCategoryId, name: string, caret: TagCaretMove) => number;
  readonly occurrence: (target: TagOccurrenceTarget, cat: TagCategoryId, name: string) => boolean;
  readonly change: (change: TagOccurrenceChange) => boolean;
}

export interface TypedTagPick {
  readonly cat: TagCategoryId | "who";
  readonly name: string;
  readonly typed: string;
}

export interface SharedTagChange {
  readonly text: string;
  readonly span: TaggedSpan;
  readonly cat: TagCategoryId;
  readonly name: string;
  readonly completion: string | null;
}

export type SharedTagChangeResult = "written" | "stale" | "refused";

export interface PlainTagPorts {
  readonly panels: Pick<SidePanels, "closeIfOverlayingScript">;
  readonly document: Pick<DocumentReader, "current">;
  readonly cells: Pick<CellEditing<Element>, "edit" | "open">;
  readonly undo: Pick<UndoControl, "breakCoalescing">;
  readonly text: Pick<TextServices<HTMLElement>, "fromHtml" | "storedHtmlFromDom" | "inertBody" | "cleanPastedCell">;
  readonly production: () => Pick<ProductionIndexOwner, "entries">;
  readonly sharedCommands: SharedCommandGuard;
  readonly shared: () => boolean;
  readonly openShared: (cellEl: HTMLElement) => boolean;
  readonly nativeChange?: () => boolean;
  readonly changeShared: (cellEl: HTMLElement, change: SharedTagChange) => SharedTagChangeResult;
  readonly labels: TagSelectionLabels;
  readonly occurrence: {
    readonly rename: (key: string, name: string, occurrence: TagRenameOccurrence) => boolean;
    readonly keepShared: (tag: TagRef, occurrence: TagRenameOccurrence) => RecordCommandRun | null;
    readonly follow: (rowId: string, field: "visualText" | "audioText", from: number, to: number) => (() => TextSpan | null) | null;
    readonly composed: () => void;
    readonly commit: WholeFieldTextCommit["commit"];
    readonly session: Pick<CommonDocumentSession, "epoch" | "subscribe">;
    readonly repaint: () => void;
    readonly notices: Pick<NoticePort, "show">;
  };
}

export interface TagDraftPorts<T> {
  readonly candidates: (draft: T) => Parameters<typeof registryCompletion>[0];
  readonly resetDismissalOnChange: boolean;
  readonly onEnd: (draft: T | null, reason: "cancel" | "detach" | "accept") => void;
}

export interface SharedTagDraftPorts<Anchor, Before> {
  readonly document: Pick<DocumentReader, "current">;
  readonly text: Pick<TextServices<HTMLElement>, "fromHtml" | "storedHtmlFromDom" | "scriptCellOf">;
  readonly surface: {
    readonly cell: (beat: string) => HTMLElement | null;
    readonly mayRestore: (old: Element, fresh: Element) => boolean;
    readonly place: (cell: HTMLElement, beat: string, anchor: number, head: number, scroll: boolean) => void;
  };
  readonly anchorKeyword: (beat: string, from: number, to: number) => Anchor | null;
  readonly resolveKeyword: (anchor: Anchor) => CellRange | null;
  readonly trackPeerSelection: (beat: string, read: () => Pick<CellPoints, "anchor" | "head"> | null) => {
    readonly take: () => Pick<CellPoints, "anchor" | "head"> | null;
    readonly dispose: () => void;
  };
  readonly prepareEdit: (cell: Element) => { beat: string; offset: number; html: DocumentRow["visualText"]; before: Before } | null;
  readonly onAccepted: (beat: string, from: number, to: number, label: {
    cat: TagCategoryId; name: string; words: string; prefix: string; completion: string | null;
  }, landing: number, before: Before) => void;
}

export type TagCaretRefusal = "audio" | "link" | "tag" | "tag-selection" | "open" | "line" | "box" | "word" | "tag-editing" | "elsewhere";

export interface PlainTagControl {
  readonly mountEditing: () => () => void;
  readonly openAtCaret: (cellEl: HTMLElement, marks: Marks) => TagCaretRefusal | null;
  readonly openCategoryAtCaret: (cellEl: HTMLElement, marks: Marks) => TagCaretRefusal | null;
  readonly openWordAtCaret: (cellEl: HTMLElement) => TagCaretRefusal | null;
  readonly openField: (cellEl: HTMLElement) => TagCaretRefusal | null;
  readonly openSharedChange: (cellEl: HTMLElement) => TagCaretRefusal | null | undefined;
  readonly chooseCategory: (cat: string | null) => boolean;
  readonly cancelCategory: () => boolean;
  readonly maybeOpen: (e: { inputType?: string; data?: string | null }, cellEl: Element) => void;
  readonly refresh: () => void;
  readonly beforeWrite: (cellEl: Element) => ((selection?: CellRange | null) => void) | null;
  readonly finishEditing: (cell?: Element, cancel?: boolean) => boolean;
  readonly finishOccurrenceDraft: () => void;
  readonly draftingOccurrence: (cell: Element) => boolean;
  readonly heldBeat: () => HTMLElement | null;
  readonly whilePainting: (paint: () => void) => boolean;
  readonly composingOccurrence: () => boolean;
  readonly noteInput: (cellEl: Element) => void;
  readonly cancel: () => void;
  readonly close: () => boolean;
  readonly isOpen: (cellEl?: Element | null) => boolean;
  readonly emptyAtCaret: () => boolean;
  readonly cancelOnBackspace: () => boolean;
  readonly dismissSuggestion: () => boolean;
  readonly onTagged: (listener: () => void) => () => void;
}

export interface PlainTagMount extends PlainTagControl {
  readonly boxes: OpenBoxGroup;
  readonly dispose: () => void;
}

export interface WhoListPorts {
  readonly pickShared: (cell: Element, name: string, typed: string) => boolean | null;
  readonly document: Pick<DocumentReader, "current">;
  readonly cells: Pick<CellEditing<Element>, "edit">;
  readonly text: Pick<TextServices<HTMLElement>, "fromHtml" | "storedHtmlFromDom">;
}

export interface WhoListControl {
  readonly maybeOpen: (e: { inputType?: string; data?: string | null }, cellEl: Element) => void;
  readonly refresh: () => void;
  readonly keydown: (e: KeyboardEvent, cellEl: Element) => boolean;
  readonly cancel: () => void;
  readonly isOpen: (cellEl?: Element | null) => boolean;
  readonly onPicked: (listener: () => void) => () => void;
}

export interface WhoListMount extends WhoListControl {
  readonly dispose: () => void;
}

export interface TagPanelPorts {
  readonly sharedCommands: SharedCommandGuard;
  readonly view: Pick<TagPanelState, "prep" | "gearGroupBy" | "productionGroupBy" | "setGearGroupBy" | "setProductionGroupBy" | "setTagAddingPerson" | "setTagExpanded" | "setTagRenaming" | "tagAddingPersonKey" | "tagExpandedKey" | "tagRenamingKey">;
  readonly preferences: Pick<Preferences, "panelGrouping">;
  readonly changes: PreferenceChanges;
  readonly focus: Pick<FocusMemory<HTMLElement>, "lastRow">;
  readonly beats: { readonly setFilmed: (rowId: string, filmed: boolean) => void; readonly reveal: (rowId: string) => void };
  readonly footage: { readonly entries: () => readonly BrollEntry[]; readonly open: (id: string) => void };
  readonly document: Pick<DocumentReader, "current" | "read" | "numbering">;
  readonly lifetime: Pick<CommonDocumentSession, "epoch">;
  readonly edits: Pick<DocumentEdits, "edit" | "run" | "stamps">;
  readonly shared: EditorRegistryCommands;
  readonly text: Pick<TextServices<HTMLElement>, "cellOf" | "scriptCellOf" | "productionReaders" | "inertBody" | "retagBody" | "sanitizeHtml">;
  readonly production: Pick<ProductionIndexOwner, "entries" | "current">;
  readonly deletion: Pick<DeleteConfirm, "armedId" | "arm" | "disarm">;
  readonly selection: Pick<ProductionSelection, "selectedKeys" | "selected" | "toggle" | "select" | "prune" | "clear" | "armed" | "disarm">;
  readonly shotHiding: Pick<ShotHiding, "reveal">;
  readonly panels: Pick<SidePanels, "open">;
  readonly personColors: PersonColorLookup;
  readonly undo: Pick<UndoControl, "breakCoalescing" | "undo" | "last">;
  readonly notices: Pick<NoticePort, "show" | "showAction">;
  readonly ids: IdSource;
  readonly bulkTag: BulkTagRows;
}

export interface ProductionTagPorts {
  readonly completeSharedBeat?: (beat: Element, pick: TypedTagPick) => boolean;
  readonly sharedCommands: SharedCommandGuard;
  readonly document: Pick<DocumentReader, "current" | "read" | "numbering">;
  readonly edits: Pick<DocumentEdits, "edit" | "run" | "stamps">;
  readonly shared: EditorRegistryCommands;
  readonly refresh: { readonly request: CommonDocumentSession["refresh"]; readonly cancel: CommonDocumentSession["cancelRefresh"] };
  readonly stamping: Pick<StandaloneDocumentSession, "stamp">;
  readonly text: Pick<TextServices<HTMLElement>, "cellOf" | "scriptCellOf" | "inertBody" | "sanitizeHtml" | "productionReaders">;
  readonly production: () => Pick<ProductionIndexOwner, "entries" | "current" | "recordsPlan" | "derived" | "resetDerived">;
  readonly editing: {
    readonly cells: () => Pick<CellEditing<Element>, "edit" | "leave">;
    readonly focus: () => Pick<FocusMemory<Element>, "promptMutedFor">;
  };
  readonly undo: Pick<UndoControl, "breakCoalescing">;
  readonly view: () => Pick<ViewFlags, "writerOpen">;
  readonly notices: Pick<NoticePort, "show">;
  readonly ids: IdSource;
}
