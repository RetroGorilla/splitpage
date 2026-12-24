import type { BrollAnchorDeclines } from "../../application/broll-anchoring.ts";
import type { BrollView } from "../../application/preferences/broll-view.ts";
import type { Preferences } from "../../application/preferences/preferences.ts";
import type { PreferenceChanges } from "../../application/preferences/preferences.ts";
import type { ActionRegistry } from "../../application/actions.ts";
import type { PersonColorLookup } from "../../core/document/person-colors.ts";
import type { NoticePort } from "../../application/effects/ports.ts";
import type { UndoControl } from "../../application/editing/undo-control.ts";
import type { ViewFlags } from "../../application/preferences/view-flags.ts";
import type { ShotHiding } from "../../application/shot-hiding.ts";
import type { SidePanels } from "../../application/side-panels.ts";
import type { ProductionIndexOwner } from "../../core/production/index.ts";
import type { CellEditing } from "../../application/editing/cell-editing.ts";
import type { OpenBoxGroup } from "../../application/editing/open-boxes.ts";
import type { PaintGuard } from "../../application/editing/paint-guard.ts";
import type { DocumentEdits } from "../../application/session/document-edits.ts";
import type { EditorRegistryCommands } from "../../application/commands/registry-editor.ts";
import type { RecordCommandRun } from "../../application/commands/shared-records.ts";
import type { DocumentReader } from "../../application/session/document-reader.ts";
import type { CommonDocumentSession } from "../../application/session/document-session.ts";
import type { TextServices } from "../../application/text/services.ts";
import type { IdSource } from "../../core/document/ports.ts";
import type { BrollEntry } from "../../core/production/broll.ts";
import type { FieldHtml } from "../../core/production/ports.ts";
import type { Run } from "../../core/text/runs.ts";
import type { ScreenState } from "../../application/screen.ts";
import type { TableColumnLayouts } from "../../application/preferences/table-column-layout.ts";

interface BrollAnchors {
  readonly inRows: (rows: readonly { readonly id: string; visualText: FieldHtml }[]) => number;
}

export interface BrollRecordsPorts {
  readonly notices: Pick<NoticePort, "show">;
  readonly document: Pick<DocumentReader, "current" | "read" | "numbering" | "onReplaced">;
  readonly edits: Pick<DocumentEdits, "run" | "edit" | "stamps" | "text">;
  readonly shared: EditorRegistryCommands;
  readonly cells: Pick<CellEditing<Element>, "edit">;
  readonly paint: Pick<PaintGuard, "whileShown">;
  readonly text: Pick<TextServices<HTMLElement>, "htmlToPlainText" | "productionReaders">;
  readonly scriptCellOf: (html: FieldHtml) => readonly Run[];
  readonly ids: IdSource;
  readonly caretSpot: (cell: Element) => void;
  readonly position: (cell: Node, node: Node, offset: number) => number | null;
  readonly anchors: BrollAnchors;
  readonly anchoring: Pick<BrollAnchorDeclines, "reset">;
  readonly refresh: CommonDocumentSession["refresh"];
}

interface BrollRecords {
  readonly brollEntries: () => BrollEntry[];
  readonly settledId: (id: string) => string;
  readonly addBrollProp: (shotId: string, rawName: string) => RecordCommandRun;
  readonly brollShotsByProp: () => Record<string, string[]>;
  readonly maybeCaptureBroll: (e: InputEvent, cellEl: Element) => void;
  readonly anchorBrollInLeftCell: (cellEl: Element) => number;
  readonly brollNameFits: (entry: BrollEntry, quiet?: boolean) => boolean;
  readonly renameBrollInScript: (entry: BrollEntry, newName: string, quiet?: boolean) => RecordCommandRun;
  readonly updateBrollBadge: () => void;
  readonly scheduleBrollRefresh: () => void;
}

export interface BrollRecordsMount extends BrollRecords {
  readonly pendingShot: (id: string) => { readonly id: string; readonly ordinal: number; readonly name: string; readonly rowId: string } | undefined;
  readonly dispose: () => void;
}

export interface BrollPanelPorts {
  readonly screen: () => ScreenState;
  readonly view: Pick<BrollView, "load" | "current" | "setFilter" | "setGroup" | "setPageGroup">;
  readonly preferences: Pick<Preferences, "panelGrouping" | "setPanelGrouping">;
  readonly changes: PreferenceChanges;
  readonly document: Pick<DocumentReader, "current" | "read" | "numbering" | "onReplaced">;
  readonly edits: Pick<DocumentEdits, "edit" | "run">;
  readonly shared: EditorRegistryCommands;
  readonly text: Pick<TextServices<HTMLElement>, "productionReaders">;
  readonly ids: IdSource;
  readonly production: Pick<ProductionIndexOwner, "entries">;
  readonly shotHiding: Pick<ShotHiding, "reveal">;
  readonly panels: Pick<SidePanels, "open" | "close" | "closeAll" | "registerPanel" | "sync">;
  readonly flags: Pick<ViewFlags, "brollPageOpen" | "setBrollPageOpen">;
  readonly personColors: PersonColorLookup;
  readonly undo: Pick<UndoControl, "breakCoalescing">;
  readonly actions: Pick<ActionRegistry, "invoke">;
  readonly notices: Pick<NoticePort, "show">;
  readonly records: Pick<BrollRecords, "brollEntries" | "settledId" | "brollNameFits" | "renameBrollInScript" | "updateBrollBadge">;
  readonly rows: { readonly focusField: (rowId: string, field: string) => void };
}

export interface BrollPanelState {
  readonly boxes: OpenBoxGroup;
  readonly openShot: (id: string) => void;
  readonly openBrollPanel: () => void;
  readonly dispose: () => void;
}

export interface BrollPanelEventsPorts {
  readonly exportAs: (format: string) => unknown;
}

export interface BrollSheetPorts {
  readonly document: Pick<DocumentReader, "current" | "read" | "onReplaced">;
  readonly edits: Pick<DocumentEdits, "edit" | "run">;
  readonly shared: EditorRegistryCommands;
  readonly ids: IdSource;
  readonly production: Pick<ProductionIndexOwner, "entries">;
  readonly records: Pick<BrollRecords, "brollEntries" | "settledId" | "brollNameFits" | "addBrollProp" | "renameBrollInScript">;
  readonly columns: Pick<TableColumnLayouts, "read" | "write" | "reset">;
  readonly undo: Pick<UndoControl, "breakCoalescing">;
  readonly notices: Pick<NoticePort, "show">;
  readonly shotHiding: Pick<ShotHiding, "reveal">;
  readonly rows: { readonly focusField: (rowId: string, field: string) => void };
}
