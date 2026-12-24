import type { ActionRegistry } from "../../application/actions.ts";
import type { SharedDocumentSetting } from "../../application/commands/shared-values.ts";
import type { CellEditing } from "../../application/editing/cell-editing.ts";
import type { RowDrag } from "../../application/editing/row-drag.ts";
import type { NoticePort } from "../../application/effects/ports.ts";
import type { PreferenceChanges, Preferences } from "../../application/preferences/preferences.ts";
import type { DocumentEdits } from "../../application/session/document-edits.ts";
import type { DocumentReader } from "../../application/session/document-reader.ts";
import type { TextServices } from "../../application/text/services.ts";
import type { WorkspaceScope } from "../common/workspace-scope.ts";

export interface RundownScopePort {
  readonly open: () => boolean;
  readonly selectBeat: (rowId: string) => boolean;
  readonly selectScene: (rowId: string) => boolean;
  readonly selected: () => WorkspaceScope | null;
  readonly onChange: (listener: () => void) => () => void;
}

export interface RundownPorts {
  readonly scope?: RundownScopePort;
  readonly document: Pick<DocumentReader, "current" | "read" | "numbering">;
  readonly text: Pick<TextServices, "cellOf" | "productionReaders" | "cacheSeal">;
  readonly rowDrag: Pick<RowDrag, "dragging" | "end"> & Partial<Pick<RowDrag, "draggingIds" | "onEnd">>;
  readonly cells: Pick<CellEditing<Element>, "moveRow"> & Partial<Pick<CellEditing<Element>, "moveRows">>;
  readonly actions: Pick<ActionRegistry, "invoke">;
  readonly minimized: Pick<Preferences, "rundownMin" | "setRundownMin">;
  readonly changes: PreferenceChanges;
}

export interface TargetPorts {
  readonly document: Pick<DocumentReader, "current">;
  readonly edits: Pick<DocumentEdits, "edit" | "run">;
  readonly notices: Pick<NoticePort, "show">;
  readonly documentSetting: SharedDocumentSetting;
}

export interface TargetMount {
  readonly dispose: () => void;
}
