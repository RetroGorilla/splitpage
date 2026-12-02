export type WorkspaceKind = "production" | "post";

export interface WorkspaceRenderContext {
  readonly query: string;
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
  render: (host: HTMLElement, ctx: WorkspaceRenderContext) => void;
  hasItem?: (id: string) => boolean;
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
  exportCsv?: (kind: WorkspaceKind, viewId: string) => void;
  print?: (kind: WorkspaceKind, viewId: string) => void;
}

export interface WorkspaceShellHandle {
  render: () => void;
  openInspector: (id: string) => void;
  closeInspector: () => void;
  inspectedId: () => string | null;
  dispose: () => void;
}
