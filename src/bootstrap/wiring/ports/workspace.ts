import { createWorkspace } from "../../../application/workspace.ts";
import type { Workspace } from "../../../application/workspace.ts";
import { createWorkspaceViewStore } from "../../../application/preferences/workspace.ts";
import type { RundownScopePort } from "../../../features/rundown/ports.ts";
import type { WorkspaceKind } from "../../../features/workspace/ports.ts";
import { viewFlags } from "../preferences-owner.ts";
import type { WorkspaceScreen } from "../workspace-screen.ts";

let started: Workspace | null = null;

function browserStorage(): Storage | null {
  try { return window.localStorage; } catch (e) { return null; }
}

export function workspace(): Workspace {
  if (started) return started;
  const views = createWorkspaceViewStore({ storage: browserStorage });
  started = createWorkspace({
    writerOpen: () => viewFlags().writerOpen(),
    onWriterChange: (listener) => viewFlags().onChange((change) => { if (change.flag === "writerOpen") listener(); }),
    readView: views.read,
    saveView: views.save
  });
  return started;
}

export function stopWorkspace(): void {
  const stopping = started;
  started = null;
  stopping?.dispose();
}

let screen: WorkspaceScreen | null = null;

export function startWorkspaceScreen(next: WorkspaceScreen): () => void {
  if (screen) throw new Error("The workspace screen is already started; stop it first");
  screen = next;
  return function () {
    if (screen === next) screen = null;
  };
}

export function renderWorkspace(): void {
  screen?.render();
}

export function openWorkspace(kind: WorkspaceKind, viewId?: string): void {
  screen?.open(kind, viewId);
}

export function closeWorkspace(): void {
  if (screen) screen.close();
  else if (started && started.stored() !== "split") started.set("split");
}

export function openWorkspaceInspector(id: string): void {
  screen?.inspectItem(id);
}

const scopeListeners = new Set<() => void>();

export function workspaceScopeChanged(): void {
  for (const listener of [...scopeListeners]) listener();
}

export const workspaceScopePort: RundownScopePort = {
  open: () => screen?.shown() ?? false,
  selectBeat: (rowId) => screen?.selectBeat(rowId) ?? false,
  selectScene: (rowId) => screen?.selectScene(rowId) ?? false,
  selected: () => screen?.scope() ?? null,
  onChange: (listener) => {
    scopeListeners.add(listener);
    return () => { scopeListeners.delete(listener); };
  }
};

export const workspacePort: Pick<Workspace, "current" | "stored" | "set" | "view" | "setView" | "onChange"> = {
  current: () => workspace().current(),
  stored: () => workspace().stored(),
  set: (next) => { workspace().set(next); },
  view: (of) => workspace().view(of),
  setView: (of, view) => { workspace().setView(of, view); },
  onChange: (listener) => workspace().onChange(listener)
};
