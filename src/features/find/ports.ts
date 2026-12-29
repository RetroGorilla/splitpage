import type { UndoControl } from "../../application/editing/undo-control.ts";
import type { BulkTagRows } from "../../application/commands/bulk-tags.ts";
import type { NoticePort } from "../../application/effects/ports.ts";
import type { FindOptions } from "../../application/find-options.ts";
import type { ViewFlags } from "../../application/preferences/view-flags.ts";
import type { ScreenState } from "../../application/screen.ts";
import type { DocumentEdits, SharedCommandGuard } from "../../application/session/document-edits.ts";
import type { DocumentReader } from "../../application/session/document-reader.ts";
import type { ShotHiding } from "../../application/shot-hiding.ts";
import type { TextServices } from "../../application/text/services.ts";
import type { PrompterState } from "../../application/prompter-state.ts";
import type { WriterFindAccess, WriterSearchMatch } from "../common/writer-find.ts";
import type { HeldFocusSelection } from "../common/held-focus.ts";
import type { DocumentView } from "../../application/session/document-session.ts";

export type FindNativeReplace = ((index: number | null, text: string) => {
  readonly changed: number;
  readonly alreadyMatched?: boolean;
  readonly left: number;
  readonly reason: string;
} | null) & {
  readonly hold?: (index: number) => void;
  readonly indexIn?: (index: number, matches: readonly WriterSearchMatch[]) => number;
};
export type FindNativeBulkTag = ((category: string) => number | null) & { readonly hits: number };

export interface FindNativeAccess {
  readonly cells: TextServices<HTMLElement>["cellOf"];
  readonly capture: (matches: readonly WriterSearchMatch[], needle: string, matchCase: boolean) => FindNativeReplace;
  readonly captureBulkTags: (rows: DocumentView["rows"], needle: string, matchCase: boolean) => FindNativeBulkTag;
}

export interface FindPorts {
  readonly sharedCommands: SharedCommandGuard;
  readonly writer?: () => WriterFindAccess | null;
  readonly native?: () => FindNativeAccess | null;
  readonly document: Pick<DocumentReader, "current" | "read" | "onChange" | "onRefresh">;
  readonly requestRefresh: (job: string) => void;
  readonly edits: Pick<DocumentEdits, "edit" | "stamps">;
  readonly text: Pick<TextServices<HTMLElement>, "cellOf" | "scriptCellOf">;
  readonly shotHiding: () => Pick<ShotHiding, "reveal">;
  readonly undo: Pick<UndoControl, "breakCoalescing">;
  readonly notices: Pick<NoticePort, "show">;
  readonly flags: Pick<ViewFlags, "setFindOpen">;
  readonly options: Pick<FindOptions, "matchesCase">;
  readonly bulkTag: BulkTagRows;
  readonly selection: HeldFocusSelection;
  readonly present: Pick<PrompterState, "isOpen"> & {
    readonly setSearching: (value: boolean, dismiss?: () => void) => void;
    readonly jump: (range: Range) => void;
    readonly onViewChange: (listener: () => void) => () => void;
  };
}

export interface FindControls {
  readonly openFindBar: () => void;
  readonly closeFindBar: () => void;
  readonly dispose: () => void;
}

export interface FindActionPorts {
  readonly closeWorkspace: () => void;
  readonly flowWriterOpen?: () => boolean;
  readonly screen: () => ScreenState;
  readonly flags: Pick<ViewFlags, "findOpen">;
}
