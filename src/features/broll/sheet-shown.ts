import type { ShotListSelection } from "../../application/preferences/broll-view.ts";
import { escapeHtml } from "../../core/document/text-policy.ts";
import type { BrollEntry } from "../../core/production/broll.ts";
import { inWorkspaceScope, scopeEmptyText } from "../common/workspace-scope.ts";
import type { WorkspaceScope } from "../common/workspace-scope.ts";
import { plural } from "../../../shared/text.ts";

export function shotInScope(shot: BrollEntry, scope: WorkspaceScope | null | undefined): boolean {
  return inWorkspaceScope(scope, [shot.rowId]);
}

export function createShownShots(searched: (shot: BrollEntry) => readonly string[]) {
  let ids: ReadonlySet<string> | null = null;
  let words = "";
  let scope: WorkspaceScope | null | undefined;

  function emptyText(all: readonly BrollEntry[]): string {
    return scope && all.length ? scopeEmptyText(scope, "shots")
      : all.length ? "No shots match this search." : "No B-roll shots yet. Write B-roll: in the script, or add one below.";
  }

  function matches(shot: BrollEntry, query: string): boolean {
    return !query || searched(shot).some(text => text.toLowerCase().includes(query));
  }

  return {
    pick(all: readonly BrollEntry[], query: string, within: WorkspaceScope | null | undefined): BrollEntry[] {
      words = query.trim();
      scope = within;
      const shown = all.filter(shot => shotInScope(shot, within) && matches(shot, words.toLowerCase()));
      ids = new Set(shown.map(shot => shot.id));
      return shown;
    },
    ids: (): ReadonlySet<string> | null => ids,
    emptyHtml: (all: readonly BrollEntry[]): string =>
      '<p class="broll-sheet-empty broll-muted">' + escapeHtml(emptyText(all)) + '</p>',
    printed(all: readonly BrollEntry[]): ShotListSelection | undefined {
      const why = [scope?.label, words && "search “" + words + "”"].filter(Boolean).join(" · ");
      if (!why) return undefined;
      const shown = all.filter(shot => ids?.has(shot.id));
      if (shown.length === all.length) return undefined;
      return {
        shots: shown.map(shot => shot.id),
        note: "Only " + shown.length + " of " + plural(all.length, "shot", "shots") + ": " + why,
        empty: emptyText(all)
      };
    },
    forget(): void {
      ids = null;
      words = "";
      scope = undefined;
    }
  };
}
