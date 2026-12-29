import { syncAnchorResolvedClasses } from "../../features/common/comment-anchors.ts";
import { onRefresh, onSessionChange, requestRefresh } from "./session-owner.ts";
import { documentReader } from "./ports/document.ts";
import { onPreferenceChange, preferences, viewFlags } from "./preferences-owner.ts";
import { onScriptStats, statsFollowChange, updateScriptStats } from "./beat-status.ts";
import { historyOwner } from "./history.ts";
import { renderHistory } from "./history-panel.ts";
import { currentProductionTags } from "./production-tags.ts";
import { currentPlainTags } from "./plain-tags.ts";
import { currentWhoList } from "./who-list.ts";
import { onPainted } from "../../features/rows/render.ts";
import { refreshGalleryOverlay } from "../../features/gallery/overlay.ts";
import { refreshRundownVisuals, renderRundown, setRundownExtraSeconds } from "../../features/rundown/rundown.ts";
import { paintTargetOverlay } from "../../features/rundown/target.ts";
import { refreshAnnotator } from "../../features/gallery/annotate.ts";
import { productionPanelsOpen, renderProduction, updateGearCount, updateProductionCount } from "../../features/tags/panels.ts";
import { runBrollRefresh } from "../../features/broll/panel.ts";
import { scheduleBrollRefresh, updateBrollBadge } from "./broll.ts";
import { commentsChanged, renderComments, repaintComments } from "../../features/comments/comments.ts";
import { paintWriterForScreen, writerControls } from "./writer.ts";
import { paintGuard } from "./editor-owners.ts";
import { nativeEditorActive } from "./shared-session.ts";
import { renderWorkspace } from "./ports/workspace.ts";

let stopPanels: (() => void) | null = null;

export function updateTagBadges(): void {
  updateProductionCount();
  updateGearCount();
  updateBrollBadge();
}

function refreshTagViews(): void {
  updateTagBadges();
  renderProduction();
  renderWorkspace();
}

function clockChanged(change: { key: string }): void {
  if (preferences().nameOf(change.key) !== "clock") return;
  renderHistoryPanel();
  if (documentReader.current()) renderComments();
}

function renderHistoryPanel(): void {
  try {
    void renderHistory().catch(() => {});
  } catch (error) {
    if (window.console) console.error(error);
  }
}

export function mountPanelListenersFeature(): void {
  stopPanelListenersFeature();
  const changedVisuals = new Set<string>();
  const stops: (() => void)[] = [
    onPainted((kind: string) => {
      if (kind === "rows") syncAnchorResolvedClasses(documentReader.current(), document);
      else if (kind === "screen") {
        if (viewFlags().writerOpen()) paintWriterForScreen();
        updateScriptStats();
        if (viewFlags().writerOpen()) renderRundown();
        updateTagBadges();
        scheduleBrollRefresh();
        renderProduction();
        renderWorkspace();
        repaintComments();
        refreshGalleryOverlay();
      } else if (kind === "tags") {
        updateTagBadges();
        renderProduction();
        renderWorkspace();
      } else if (kind === "row") {
        refreshGalleryOverlay();
      }
    }),
    currentProductionTags()?.onTagged(refreshTagViews) ?? (() => {}),
    currentPlainTags()?.onTagged(refreshTagViews) ?? (() => {}),
    currentWhoList()?.onPicked(refreshTagViews) ?? (() => {}),
    onScriptStats((targetSeconds: number) => {
      setRundownExtraSeconds(targetSeconds);
      if (viewFlags().writerOpen()) return;
      renderRundown();
      paintTargetOverlay();
    }),
    onSessionChange(commentsChanged),
    onSessionChange(statsFollowChange),
    onSessionChange(refreshAnnotator),
    onSessionChange(({ changes }) => {
      const structural = changes.whole || changes.rowsInserted.length > 0 || changes.rowsRemoved.length > 0;
      if (structural) changedVisuals.clear();
      else if (!viewFlags().writerOpen()) {
        for (const cell of changes.cells) if (cell.field === "visualText" && cell.rowId) changedVisuals.add(cell.rowId);
        if (changedVisuals.size) requestRefresh("rundownVisuals");
      }
      if (!structural && paintGuard().shown() && changes.cells.some(cell => cell.field === "audioText")) {
        requestRefresh("timing");
      }
      if (!nativeEditorActive()) return;
      const { cells, docFields } = changes;
      const people = docFields.includes("people"), tags = docFields.includes("productionTags"), shots = docFields.includes("brollShots");
      if ((people || shots) && !tags) {
        updateTagBadges();
        renderProduction();
      }
      if (people || tags || shots) {
        runBrollRefresh();
        renderWorkspace();
      }
      let status = false, length = false;
      for (const cell of cells) {
        if (cell.field === "status") status = true;
        else if (cell.field === "lengthSeconds") length = true;
      }
      if (status || length) requestRefresh("production");
      if (length) requestRefresh("broll");
    }),
    onRefresh((jobs) => {
      if (!documentReader.current()) return;
      if (jobs.has("production")) {
        if (productionPanelsOpen()) renderProduction();
        else updateTagBadges();
      }
      if (jobs.has("timing") || (jobs.has("writerStats") && viewFlags().writerOpen())) updateScriptStats();
      if (jobs.has("rundownVisuals")) {
        if (!jobs.has("timing") && !viewFlags().writerOpen()) refreshRundownVisuals(changedVisuals);
        changedVisuals.clear();
      }
      if (jobs.has("writerStats")) writerControls()?.updateWriterStats();
      if (jobs.has("broll")) runBrollRefresh();
      if (jobs.has("production") || jobs.has("broll")) renderWorkspace();
    }),
    historyOwner().onHistoryChange(renderHistoryPanel),
    onPreferenceChange(clockChanged)
  ];
  stopPanels = () => {
    while (stops.length) stops.pop()?.();
  };
}

export function stopPanelListenersFeature(): void {
  const stop = stopPanels;
  stopPanels = null;
  stop?.();
}
