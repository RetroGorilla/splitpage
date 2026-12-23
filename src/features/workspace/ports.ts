import type { WorkspaceScope } from "../common/workspace-scope.ts";

export type WorkspaceKind = "production" | "post" | "packaging";

export interface WorkspaceRenderContext {
  readonly query: string;
  readonly scope?: WorkspaceScope | null;
  readonly selectMode: boolean;
  readonly inspectedId: string | null;
  readonly openInspector: (id: string) => void;
  readonly closeInspector: () => void;
  readonly render: () => void;
}

export interface WorkspaceView {
  id: string;
  label: string;
  count?: () => number;
  ownsScreen?: boolean;
  printOnly?: boolean;
  render: (host: HTMLElement, ctx: WorkspaceRenderContext) => void;
  beforeRedraw?: () => void;
  afterRedraw?: () => void;
  itemId?: (key: string) => string | null;
  inspectorRecord?: (key: string) => string | null;
  inspectorKey?: (record: string) => string | null;
  inspectorRemoved?: () => void;
  inspectorClosed?: () => void;
  hasItem?: (id: string, scope?: WorkspaceScope | null) => boolean;
  canKeepInspector?: (id: string, scope?: WorkspaceScope | null) => boolean;
  inspectItem?: (host: HTMLElement, id: string) => void;
  refreshInspector?: (host: HTMLElement, id: string) => void;
  isColsCustom?: () => boolean;
  resetCols?: () => void;
  supportsSelect?: boolean;
  onExitSelect?: () => void;
  renderBulkBar?: (host: HTMLElement, ctx: { readonly exitSelect: () => void }) => void;
  filterSummary?: () => string | null;
  onOpenFilter?: (anchor: HTMLElement) => void;
  onClearFilters?: () => void;
}

export interface WorkspaceShellPorts {
  host: HTMLElement;
  getKind: () => WorkspaceKind | null;
  getViewId: (kind: WorkspaceKind) => string;
  setViewId: (kind: WorkspaceKind, viewId: string) => void;
  getViews: (kind: WorkspaceKind) => readonly WorkspaceView[];
  getScope?: () => WorkspaceScope | null;
  clearScope?: () => void;
  exportCsv?: (kind: WorkspaceKind, viewId: string) => void;
  print?: (kind: WorkspaceKind, viewId: string) => void;
}

export interface WorkspaceShellHandle {
  render: () => void;
  resetDocumentState: () => void;
  openInspector: (id: string) => void;
  closeInspector: () => void;
  inspectedId: () => string | null;
  dispose: () => void;
}
