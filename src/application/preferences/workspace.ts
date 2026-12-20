import type { KeyValueStorage } from "../recovery/conflict-stash.ts";
import { WORKSPACE_IDS, type WorkspaceId } from "../workspace.ts";

export const WORKSPACE_VIEWS_KEY = "splitpage-workspace-views";
const VIEW_MAX = 40;
const VIEW_NAME = /^[a-z][a-z0-9-]*$/;

export interface WorkspaceViewStorePorts {
  readonly storage: () => KeyValueStorage | null | undefined;
}

export interface WorkspaceViewStore {
  readonly read: (workspace: WorkspaceId) => string | null;
  readonly save: (workspace: WorkspaceId, view: string) => void;
}

function valid(view: unknown): view is string {
  return typeof view === "string" && view.length <= VIEW_MAX && VIEW_NAME.test(view);
}

export function parseAppDataWorkspaceViews(value: string): Record<string, string> | null {
  let map: unknown;
  try { map = JSON.parse(value); } catch { return null; }
  if (!map || typeof map !== "object" || Array.isArray(map)) return null;
  const views: Record<string, string> = {};
  for (const id of WORKSPACE_IDS) {
    const view = (map as Record<string, unknown>)[id];
    if (valid(view)) views[id] = view;
  }
  return Object.keys(views).length ? views : null;
}

export function createWorkspaceViewStore(ports: WorkspaceViewStorePorts): WorkspaceViewStore {
  function views(): Record<string, unknown> {
    let raw: string | null | undefined;
    try { raw = ports.storage()?.getItem(WORKSPACE_VIEWS_KEY); } catch (e) { return {}; }
    if (typeof raw !== "string" || !raw) return {};
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
    } catch (e) { return {}; }
  }

  return Object.freeze({
    read: function (workspace: WorkspaceId): string | null {
      const map = views();
      const view = Object.prototype.hasOwnProperty.call(map, workspace) ? map[workspace] : null;
      return valid(view) ? view : null;
    },
    save: function (workspace: WorkspaceId, view: string): void {
      if (!valid(view)) return;
      const map = views();
      map[workspace] = view;
      try { ports.storage()?.setItem(WORKSPACE_VIEWS_KEY, JSON.stringify(map)); } catch (e) { }
    }
  });
}
