import { createWorkspace } from "../../../application/workspace.ts";
import type { Workspace } from "../../../application/workspace.ts";
import { createWorkspaceViewStore } from "../../../application/preferences/workspace.ts";
import { viewFlags } from "../preferences-owner.ts";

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

export const workspacePort: Pick<Workspace, "current" | "stored" | "set" | "view" | "setView" | "onChange"> = {
  current: () => workspace().current(),
  stored: () => workspace().stored(),
  set: (next) => { workspace().set(next); },
  view: (of) => workspace().view(of),
  setView: (of, view) => { workspace().setView(of, view); },
  onChange: (listener) => workspace().onChange(listener)
};
