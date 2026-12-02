import type { SidePanels } from "../../application/side-panels.ts";
import type { Workspace, WorkspaceId } from "../../application/workspace.ts";
import type { WorkspaceKind, WorkspaceShellHandle, WorkspaceShellPorts, WorkspaceView } from "../../features/workspace/ports.ts";

export interface WorkspaceScreenPorts {
  readonly host: HTMLElement;
  readonly workspace: Pick<Workspace, "stored" | "set" | "view" | "setView" | "onChange">;
  readonly views: (kind: WorkspaceKind) => readonly WorkspaceView[];
  readonly closeFind: () => void;
  readonly panels: Pick<SidePanels, "closeAll">;
  readonly writer: { readonly isOpen: () => boolean; readonly close: () => void };
  readonly exportCsv: (kind: WorkspaceKind, viewId: string) => void;
  readonly print: (kind: WorkspaceKind, viewId: string) => void;
  readonly shell: (ports: WorkspaceShellPorts) => WorkspaceShellHandle;
}

export interface WorkspaceScreen {
  readonly open: (kind: WorkspaceKind, viewId?: string) => void;
  readonly close: () => void;
  readonly render: () => void;
  readonly inspectItem: (id: string) => void;
  readonly shown: () => boolean;
  readonly dispose: () => void;
}

export const PRODUCTION_VIEW_ORDER: readonly string[] = Object.freeze(["items", "broll", "prep", "shoot", "people", "packing"]);
export const POST_VIEW_ORDER: readonly string[] = Object.freeze(["all", "vfx", "sound", "assets"]);

const POST_PRINT_CATEGORIES: readonly string[] = Object.freeze(["vfx", "sound"]);
const ON_SET_PRINT_CATEGORIES: readonly string[] = Object.freeze(["prop", "location", "cast", "gear"]);

export type WorkspacePrintJob =
  | { readonly action: string }
  | { readonly exporter: string; readonly categories: readonly string[] };

export function orderedViews(views: readonly WorkspaceView[], order: readonly string[]): readonly WorkspaceView[] {
  return order.flatMap((id) => views.filter((view) => view.id === id));
}

export function workspaceExport(kind: WorkspaceKind, viewId: string): string {
  return kind === "production" && viewId === "broll" ? "export-broll-csv" : "export-breakdown";
}

export function workspacePrint(kind: WorkspaceKind, viewId: string): WorkspacePrintJob {
  if (kind === "post") return { exporter: "breakdown pdf", categories: POST_PRINT_CATEGORIES };
  if (viewId === "broll") return { action: "export-broll-pdf" };
  if (viewId === "packing") return { action: "export-packing-gear" };
  return { exporter: "breakdown pdf", categories: ON_SET_PRINT_CATEGORIES };
}

function kindOf(id: WorkspaceId): WorkspaceKind | null {
  return id === "production" || id === "post" ? id : null;
}

export function createWorkspaceScreen(ports: WorkspaceScreenPorts): WorkspaceScreen {
  const { host, workspace } = ports;
  const body = host.ownerDocument.body;
  let shown = false;
  let disposed = false;

  const shell = ports.shell({
    host,
    getKind: () => shown ? kindOf(workspace.stored()) : null,
    getViewId: (kind) => workspace.view(kind),
    setViewId: (kind, viewId) => { workspace.setView(kind, viewId); },
    getViews: ports.views,
    exportCsv: ports.exportCsv,
    print: ports.print
  });

  function hide(): void {
    if (!shown) return;
    shown = false;
    body.classList.add("ws-leaving");
    body.classList.remove("ws-sheet");
    // why: the page's padding comes back in one frame, so the full-width header never slides back into place
    void body.ownerDocument.defaultView?.getComputedStyle(body.querySelector("#root") ?? body).paddingRight;
    body.classList.remove("ws-leaving");
    host.hidden = true;
    shell.render();
  }

  function close(): void {
    if (disposed) return;
    hide();
    if (workspace.stored() !== "split") workspace.set("split");
  }

  function open(kind: WorkspaceKind, viewId?: string): void {
    if (disposed) return;
    ports.closeFind();
    if (ports.writer.isOpen()) ports.writer.close();
    ports.panels.closeAll();
    if (viewId) workspace.setView(kind, viewId);
    shown = true;
    body.classList.add("ws-sheet");
    host.hidden = false;
    if (workspace.stored() === kind) shell.render();
    else workspace.set(kind);
  }

  function render(): void {
    if (!shown) return;
    shell.render();
  }

  function inspect(id: string): void {
    const kind = shown ? kindOf(workspace.stored()) : null;
    if (!kind) return;
    const views = ports.views(kind);
    const current = views.find((view) => view.id === workspace.view(kind)) ?? views[0];
    if (current?.hasItem?.(id) !== true) {
      const holder = views.find((view) => view.inspectItem !== undefined && view.hasItem?.(id) === true);
      if (holder && holder !== current) {
        workspace.setView(kind, holder.id);
        shell.render();
      }
    }
    shell.openInspector(id);
  }

  const stopListening = workspace.onChange((change) => {
    if (!shown) return;
    if (change.step === "production" || change.step === "post") shell.render();
    else close();
  });

  host.hidden = true;

  return {
    open,
    close,
    render,
    inspectItem: inspect,
    shown: () => shown,
    dispose: () => {
      if (disposed) return;
      hide();
      disposed = true;
      stopListening();
      shell.dispose();
    }
  };
}
