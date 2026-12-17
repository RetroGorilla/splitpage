export type WorkspaceId = "split" | "production" | "post" | "packaging";

export type FlowStep = "write" | WorkspaceId;

export const WORKSPACE_IDS: readonly WorkspaceId[] = Object.freeze(["split", "production", "post", "packaging"]) as readonly WorkspaceId[];

export const WORKSPACE_DEFAULT_VIEWS: Readonly<Record<WorkspaceId, string>> = Object.freeze({
  split: "script",
  production: "overview",
  post: "all",
  packaging: "board"
});

export interface WorkspaceChange {
  readonly step: FlowStep;
  readonly stored: WorkspaceId;
}

export interface WorkspacePorts {
  readonly writerOpen: () => boolean;
  readonly onWriterChange: (listener: () => void) => () => void;
  readonly readView: (workspace: WorkspaceId) => string | null;
  readonly saveView: (workspace: WorkspaceId, view: string) => void;
}

export interface Workspace {
  readonly current: () => FlowStep;
  readonly stored: () => WorkspaceId;
  readonly set: (workspace: WorkspaceId) => void;
  readonly view: (workspace: WorkspaceId) => string;
  readonly setView: (workspace: WorkspaceId, view: string) => void;
  readonly onChange: (listener: (change: WorkspaceChange) => void) => () => void;
  readonly dispose: () => void;
}

export function isWorkspaceId(value: unknown): value is WorkspaceId {
  return value === "split" || value === "production" || value === "post" || value === "packaging";
}

export function createWorkspace(ports: WorkspacePorts): Workspace {
  let stored: WorkspaceId = "split";
  let announced: FlowStep | null = null;
  const listeners = new Set<(change: WorkspaceChange) => void>();

  function current(): FlowStep {
    return ports.writerOpen() ? "write" : stored;
  }

  function announce(force: boolean): void {
    const step = current();
    if (!force && step === announced) return;
    announced = step;
    const change: WorkspaceChange = { step, stored };
    Array.from(listeners).forEach(function (listener) { listener(change); });
  }

  const stopWriter = ports.onWriterChange(function () { announce(false); });
  announced = current();

  return Object.freeze({
    current,
    stored: function (): WorkspaceId { return stored; },
    set: function (workspace: WorkspaceId): void {
      if (!isWorkspaceId(workspace)) throw new TypeError(String(workspace) + " is not a workspace");
      if (stored === workspace) return;
      stored = workspace;
      announce(true);
    },
    view: function (workspace: WorkspaceId): string {
      const saved = ports.readView(workspace);
      return saved && saved.length ? saved : WORKSPACE_DEFAULT_VIEWS[workspace];
    },
    setView: function (workspace: WorkspaceId, view: string): void {
      if (!isWorkspaceId(workspace)) throw new TypeError(String(workspace) + " is not a workspace");
      if (typeof view !== "string" || !view) throw new TypeError("a workspace view needs a name");
      ports.saveView(workspace, view);
    },
    onChange: function (listener: (change: WorkspaceChange) => void): () => void {
      listeners.add(listener);
      return function () { listeners.delete(listener); };
    },
    dispose: function (): void {
      stopWriter();
      listeners.clear();
    }
  });
}
