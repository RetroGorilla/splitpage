import { startHistoryPanel } from "../../features/history/panel.ts";
import type { HistoryPanelControl, HistoryPanelPorts } from "../../features/history/ports.ts";
import { historyActions as definitions } from "../../features/history/actions.ts";
import { owned } from "../../features/routing/owned.ts";
import { historyOwner } from "./history.ts";
import type { SessionMergeOwner } from "../../application/session/session-merge-ports.ts";
import { documentReader } from "./ports/document.ts";
import { panelControl as panels } from "./ports/panels.ts";
import { notices } from "./ports/effects.ts";
import { personColors } from "./ports/person-colors.ts";
import { historyPreferences } from "./ports/preferences.ts";
import { ids } from "./ports/identity.ts";
import { screen } from "./ports/screen.ts";
import { entryCapabilities } from "./ports/capabilities.ts";
import { collaborationState } from "./collaboration-owner.ts";
import { collaboration } from "./ports/collaboration.ts";
import { retainedSharedHistory } from "./shared-history.ts";

declare const SPLITPAGE_COLLAB_UI: boolean | undefined;
declare const SPLITPAGE_HISTORY_RESTORE_UI: boolean | undefined;

const panel = owned<HistoryPanelControl>();
export function historyPanelControls(): HistoryPanelControl {
  const current = panel.owner();
  if (!current) throw new Error("The history panel is not started yet");
  return current;
}
export function mountHistoryPanelFeature(merge: Pick<SessionMergeOwner, "restoreMergeSnapshot">): HistoryPanelControl {
  return panel.replace(() => {
    const ports: HistoryPanelPorts = {
      capability: entryCapabilities,
      history: { listDocHistory: (...args) => historyOwner().listDocHistory(...args) },
      document: documentReader,
      merge: { restoreMergeSnapshot: (...args) => merge.restoreMergeSnapshot(...args) },
      panels, effects: notices, personColors, ids,
      preferences: historyPreferences,
      shared: typeof SPLITPAGE_COLLAB_UI !== "undefined" && SPLITPAGE_COLLAB_UI
        ? {
          active: () => collaboration.snapshot().active, current: retainedSharedHistory, onChange: collaboration.onChange,
          restoreEnabled: () => typeof SPLITPAGE_HISTORY_RESTORE_UI !== "undefined" && SPLITPAGE_HISTORY_RESTORE_UI,
          restoredSequence: () => collaboration.snapshot().restoredSequence,
          dismissRestore: () => collaborationState().dismissRestore()
        }
        : null
    };
    return startHistoryPanel(ports);
  });
}
export const stopHistoryPanelFeature = panel.stop;
export const historyActions = () => definitions(historyPanelControls, screen);
export const renderHistory = () => historyPanelControls().renderHistory();
export const restoreSnapshotFromCard: HistoryPanelControl["restoreSnapshotFromCard"] = (...args) => historyPanelControls().restoreSnapshotFromCard(...args);
export const toastLastEditor: HistoryPanelControl["toastLastEditor"] = (...args) => { historyPanelControls().toastLastEditor(...args); };
