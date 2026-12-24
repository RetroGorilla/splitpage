import type { DocumentReader } from "../../application/session/document-reader.ts";
import type { SidePanels } from "../../application/side-panels.ts";
import type { Workspace, WorkspaceId } from "../../application/workspace.ts";
import type { WorkspaceScope } from "../../features/common/workspace-scope.ts";
import type { WorkspaceKind, WorkspaceShellHandle, WorkspaceShellPorts, WorkspaceView } from "../../features/workspace/ports.ts";

export interface WorkspaceScreenPorts {
  readonly host: HTMLElement;
  readonly workspace: Pick<Workspace, "stored" | "set" | "view" | "setView" | "onChange">;
  readonly document: Pick<DocumentReader, "current" | "numbering" | "onReplaced">;
  readonly scopeChanged: () => void;
  readonly views: (kind: WorkspaceKind) => readonly WorkspaceView[];
  readonly closeFind: () => void;
  readonly keepScriptPlace: () => () => void;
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
  readonly selectBeat: (rowId: string) => boolean;
  readonly selectScene: (rowId: string) => boolean;
  readonly clearScope: () => void;
  readonly scope: () => WorkspaceScope | null;
  readonly dispose: () => void;
}

interface ScopeChoice {
  readonly kind: WorkspaceScope["kind"];
  readonly id: string;
  readonly sceneId?: string | undefined;
}

export function resolveWorkspaceScope(
  document: Pick<DocumentReader, "current" | "numbering">, choice: ScopeChoice
): WorkspaceScope | null {
  const doc = document.current();
  if (!doc) return null;
  const numbering = document.numbering();
  const beat = numbering.beats[choice.id];
  if (choice.kind === "beat") return beat ? { kind: "beat", id: choice.id, label: "Beat " + beat.full, rowIds: new Set([choice.id]) } : null;
  const scene = choice.sceneId ? numbering.scenes.find(scene => scene.id === choice.sceneId) : beat?.scene;
  if (!scene) return null;
  const rows = doc.rows.slice(scene.start, scene.end);
  const first = rows[0]?.id;
  if (!first || !choice.sceneId && (first !== choice.id || scene.id)) return null;
  return {
    kind: "scene", id: first, label: "Scene " + scene.letter + (scene.name ? " — " + scene.name : ""),
    rowIds: new Set(rows.map((row) => row.id))
  };
}

export const PRODUCTION_VIEW_ORDER: readonly string[] = Object.freeze(["overview", "items", "broll", "prep", "shoot", "people", "packing"]);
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
  return id === "split" ? null : id;
}

function takesScope(kind: WorkspaceKind | null): boolean {
  return kind === "production" || kind === "post";
}

export function createWorkspaceScreen(ports: WorkspaceScreenPorts): WorkspaceScreen {
  const { host, workspace } = ports;
  const body = host.ownerDocument.body;
  let shown = false;
  let disposed = false;
  let choice: ScopeChoice | null = null;
  let returnToScript: (() => void) | null = null;

  function scope(): WorkspaceScope | null {
    return choice ? resolveWorkspaceScope(ports.document, choice) : null;
  }

  function dropScope(): boolean {
    if (choice === null) return false;
    choice = null;
    ports.scopeChanged();
    return true;
  }

  const shell = ports.shell({
    host,
    getKind: () => shown ? kindOf(workspace.stored()) : null,
    getViewId: (kind) => workspace.view(kind),
    setViewId: (kind, viewId) => { workspace.setView(kind, viewId); },
    getViews: ports.views,
    getScope: scope,
    clearScope: () => { dropScope(); },
    exportCsv: ports.exportCsv,
    print: ports.print
  });

  function choose(next: ScopeChoice): boolean {
    if (disposed || !shown || !takesScope(kindOf(workspace.stored()))) return false;
    if (!resolveWorkspaceScope(ports.document, next)) return false;
    choice = choice?.kind === next.kind && (next.sceneId ? choice.sceneId === next.sceneId : !choice.sceneId && choice.id === next.id) ? null : next;
    ports.scopeChanged();
    shell.render();
    return true;
  }

  function selectScene(rowId: string): boolean {
    const doc = ports.document.current();
    const beat = doc ? ports.document.numbering().beats[rowId] : undefined;
    const first = beat ? doc?.rows[beat.scene.start]?.id : undefined;
    return first !== undefined && choose({ kind: "scene", id: first, sceneId: beat?.scene.id ?? undefined });
  }

  function clearScope(): void {
    const kind = kindOf(workspace.stored());
    const view = kind === null ? null : workspace.view(kind);
    if (dropScope() || view === "people" || view === "packing" || view === "assets") render();
  }

  const stopReplaced = ports.document.onReplaced(() => {
    dropScope();
    returnToScript = null;
    if (shown) shell.resetDocumentState();
  });

  function hide(): void {
    if (!shown) return;
    shown = false;
    choice = null;
    ports.scopeChanged();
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
    const hadFocus = shown && host.contains(host.ownerDocument.activeElement);
    hide();
    const back = returnToScript;
    returnToScript = null;
    if (workspace.stored() !== "split") workspace.set("split");
    back?.();
    const active = host.ownerDocument.activeElement;
    if (hadFocus && (active === body || host.contains(active))) {
      const split = host.ownerDocument.getElementById("btn-split");
      split?.focus({ preventScroll: true });
      if (host.ownerDocument.activeElement !== split) {
        host.ownerDocument.querySelector<HTMLElement>('#phone-bar [data-for="script"]')?.focus({ preventScroll: true });
      }
    }
  }

  function open(kind: WorkspaceKind, viewId?: string): void {
    if (disposed) return;
    ports.closeFind();
    if (ports.writer.isOpen()) ports.writer.close();
    const opening = !shown;
    if (opening) returnToScript = ports.keepScriptPlace();
    ports.panels.closeAll();
    if (viewId) workspace.setView(kind, viewId);
    shown = true;
    body.classList.add("ws-sheet");
    host.hidden = false;
    if (opening) ports.scopeChanged();
    if (workspace.stored() === kind) shell.render();
    else workspace.set(kind);
  }

  function render(): void {
    if (!shown) return;
    shell.render();
  }

  function inspect(key: string): void {
    const kind = shown ? kindOf(workspace.stored()) : null;
    if (!kind) return;
    const views = ports.views(kind);
    const id = views.find((view) => view.itemId !== undefined)?.itemId?.(key) ?? key;
    const scoped = scope();
    if (scoped && !views.some((view) => view.hasItem?.(id, scoped) === true)) dropScope();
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
    if (change.step === "write" || change.step === "split") close();
    else shell.render();
  });

  host.hidden = true;

  return {
    open,
    close,
    render,
    inspectItem: inspect,
    shown: () => shown,
    selectBeat: (rowId) => choose({ kind: "beat", id: rowId }),
    selectScene,
    clearScope,
    scope: () => shown ? scope() : null,
    dispose: () => {
      if (disposed) return;
      hide();
      disposed = true;
      stopListening();
      stopReplaced();
      shell.dispose();
    }
  };
}
