import type { FocusMemory } from "../../application/editing/focus-memory.ts";
import type { DocumentReader } from "../../application/session/document-reader.ts";
import type { SidePanels } from "../../application/side-panels.ts";
import type { WorkspaceId } from "../../application/workspace.ts";
import type { BrollEntry } from "../../core/production/broll.ts";
import type { ProductionIndexOwner } from "../../core/production/index.ts";

export const BEAT_PANEL = "beat-panel";
export const COMMENTS_PANEL = "comments-panel";

export interface SidekickPorts {
  readonly document: Pick<DocumentReader, "current" | "numbering" | "onChange" | "onReplaced">;
  readonly focus: Pick<FocusMemory<HTMLElement>, "lastRow">;
  readonly production: Pick<ProductionIndexOwner, "entries">;
  readonly footage: { readonly entries: () => readonly BrollEntry[] };
  readonly panels: Pick<SidePanels, "open" | "close">;
  readonly openWorkspace: (workspace: WorkspaceId) => void;
  readonly openComments: () => void;
  readonly showComment: (id: string) => void;
  readonly openBroll: () => void;
  readonly openShot: (id: string) => void;
  readonly revealTag: (rowId: string | null, key: string) => void;
  readonly revealRow: (rowId: string) => void;
}

export interface SidekickControl {
  readonly toggle: () => void;
  readonly openBeat: () => void;
  readonly shown: () => boolean;
  readonly render: () => void;
}

export interface SidekickMount extends SidekickControl {
  readonly dispose: () => void;
}
