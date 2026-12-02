import type { KeyValueStorage } from "../recovery/conflict-stash.ts";
import type { WorkspaceId } from "../workspace.ts";

const VIEWS_KEY = "splitpage-workspace-views";
const VIEW_MAX = 40;
const VIEW_NAME = /^[a-z][a-z0-9-]*$/;

export interface WorkspaceViewStorePorts {
  readonly storage: () => KeyValueStorage | null | undefined;
}

export interface WorkspaceViewStore {
  readonly read: (workspace: WorkspaceId) => string | null;
  readonly save: (workspace: WorkspaceId, view: string) => void;
}

export function createWorkspaceViewStore(ports: WorkspaceViewStorePorts): WorkspaceViewStore {
  function views(): Record<string, unknown> {
    let raw: string | null | undefined;
    try { raw = ports.storage()?.getItem(VIEWS_KEY); } catch (e) { return {}; }
    if (typeof raw !== "string" || !raw) return {};
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
    } catch (e) { return {}; }
  }

  function valid(view: unknown): view is string {
    return typeof view === "string" && view.length <= VIEW_MAX && VIEW_NAME.test(view);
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
      try { ports.storage()?.setItem(VIEWS_KEY, JSON.stringify(map)); } catch (e) { }
    }
  });
}
