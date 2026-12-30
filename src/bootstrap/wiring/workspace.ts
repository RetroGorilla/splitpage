import { NOTHING_RAN } from "../../application/commands/shared-records.ts";
import type { BrollSheetPorts } from "../../features/broll/ports.ts";
import { createBrollSheetView } from "../../features/broll/sheet.ts";
import { owned } from "../../features/routing/owned.ts";
import type { TagSheetPorts, TagSheetWriters } from "../../features/tags/ports.ts";
import { createPostSheetViews } from "../../features/tags/post-sheet.ts";
import { createProductionSheetViews } from "../../features/tags/sheet.ts";
import { createWorkspaceShell } from "../../features/workspace/shell.ts";
import { currentBrollRecords } from "./broll.ts";
import { localFileMenuControls } from "./local-files.ts";
import { actions } from "./ports/actions.ts";
import { assetFilesPort } from "./ports/asset-files.ts";
import { fileDocumentReader } from "./ports/document.ts";
import { sessionEntryRefusal } from "./session-owner.ts";
import { nativeEditorRecords, SHARED_SWITCHING } from "./shared-session.ts";
import { edits, undoControl } from "./ports/editing.ts";
import { clipboard, notices } from "./ports/effects.ts";
import { ids } from "./ports/identity.ts";
import { panelControl } from "./ports/panels.ts";
import { personColors } from "./ports/person-colors.ts";
import { production } from "./ports/production.ts";
import { rows } from "./ports/rows.ts";
import { saves } from "./ports/saving.ts";
import { sharedRecordCommands } from "./ports/shared-commands.ts";
import { shotHiding } from "./ports/shot-hiding.ts";
import { tableColumnLayouts } from "./ports/table-columns.ts";
import { text } from "./ports/text.ts";
import {
  closeWorkspace, openWorkspace, openWorkspaceInspector, startWorkspaceScreen, workspacePort, workspaceScopeChanged
} from "./ports/workspace.ts";
import { viewFlags } from "./preferences-owner.ts";
import { keepScriptPlace } from "./side-panels.ts";
import { packagingViews } from "./packaging.ts";
import { openBoxes } from "./save-owners.ts";
import { currentTagPanels } from "./production.ts";
import { POST_VIEW_ORDER, PRODUCTION_VIEW_ORDER, createWorkspaceScreen, orderedViews, workspaceExport, workspacePrint } from "./workspace-screen.ts";
import type { WorkspaceScreen } from "./workspace-screen.ts";
import { writerControls } from "./writer.ts";

const screen = owned<WorkspaceScreen>();

function writers(): TagSheetWriters | null {
  return currentTagPanels()?.sheet ?? null;
}

const sheetWriters: TagSheetWriters = {
  setStatus: (key, statusId) => { writers()?.setStatus(key, statusId); },
  setStatusOf: (keys, statusId, notShown) => { writers()?.setStatusOf(keys, statusId, notShown); },
  setOwner: (key, personId) => { writers()?.setOwner(key, personId); },
  setNotes: (key, value, resubmit, box) => { writers()?.setNotes(key, value, resubmit, box); },
  setPath: (key, value, resubmit, box) => { writers()?.setPath(key, value, resubmit, box); },
  draft: (field, key, box) => writers()?.draft(field, key, box) ?? null,
  rename: (key, name, merge, since) => writers()?.rename(key, name, merge, since) ?? null,
  removeLabel: (key, cuesOnly) => { writers()?.removeLabel(key, cuesOnly); },
  deleteFromList: (key) => { writers()?.deleteFromList(key); },
  tagAll: (key) => { writers()?.tagAll(key); },
  untagged: (key) => writers()?.untagged(key) ?? 0,
  addItem: (cat, name, path) => writers()?.addItem(cat, name, path) ?? NOTHING_RAN,
  addPerson: (name) => writers()?.addPerson(name) ?? NOTHING_RAN,
  dropNewPerson: () => { writers()?.dropNewPerson(); }
};

function leaveForScript(): void {
  closeWorkspace();
}

export function mountWorkspaceFeature(): WorkspaceScreen {
  return screen.replace(() => {
    const files = assetFilesPort();
    const columns = tableColumnLayouts();
    const tagPorts: TagSheetPorts = {
      mergedTagId: id => nativeEditorRecords()?.mergedTagId(id) ?? null,
      removedInspector: words => {
        if (words) notices.showAction("The item is gone. Its changes were not saved.", "warn", "Copy changes",
          () => { void clipboard.copyText(words); }, true);
        else notices.show("The item is gone.", "warn");
      },
      mergedName: name => {
        notices.showAction("Two items became one. One of the new names was not saved.", "warn", "Copy name",
          () => { void clipboard.copyText(name); }, true);
      },
      document: fileDocumentReader,
      sessions: { switching: () => sessionEntryRefusal() === SHARED_SWITCHING },
      production,
      footage: { entries: () => currentBrollRecords()?.brollEntries() ?? [] },
      openGearPanel: () => { actions.invoke("panel-gear", "button"); },
      overview: {
        showView: (viewId) => { openWorkspace("production", viewId); },
        openItem: (id) => { openWorkspaceInspector(id); },
        script: () => { actions.invoke("split", "button"); }
      },
      text,
      columns,
      writers: sheetWriters,
      saves,
      beats: {
        reveal: (rowId) => {
          leaveForScript();
          actions.invoke("reveal-row", "button", rowId);
          rows.focusField(rowId, "visualText");
        }
      },
      files: files.files,
      links: files.links,
      personColors
    };
    const brollPorts: BrollSheetPorts = {
      document: fileDocumentReader,
      edits,
      shared: sharedRecordCommands,
      ids,
      production,
      records: {
        brollEntries: () => currentBrollRecords()?.brollEntries() ?? [],
        settledId: id => currentBrollRecords()?.settledId(id) ?? id,
        addBrollProp: (shotId, name) => currentBrollRecords()?.addBrollProp(shotId, name) ?? NOTHING_RAN,
        brollNameFits: entry => currentBrollRecords()?.brollNameFits(entry) ?? true,
        renameBrollInScript: (entry, name, quiet) => currentBrollRecords()?.renameBrollInScript(entry, name, quiet) ?? NOTHING_RAN
      },
      columns,
      undo: undoControl,
      notices,
      shotHiding,
      rows: { focusField: (rowId, field) => { leaveForScript(); rows.focusField(rowId, field); } }
    };
    const productionSheets = createProductionSheetViews(tagPorts);
    const postSheets = createPostSheetViews(tagPorts);
    const broll = createBrollSheetView(brollPorts);
    const productionViews = orderedViews([...productionSheets.views, broll], PRODUCTION_VIEW_ORDER);
    const postViews = orderedViews(postSheets.views, POST_VIEW_ORDER);
    const host = document.getElementById("workspace") ?? document.createElement("section");
    const made = createWorkspaceScreen({
      host,
      workspace: workspacePort,
      document: fileDocumentReader,
      scopeChanged: workspaceScopeChanged,
      views: (kind) => kind === "production" ? productionViews : kind === "post" ? postViews : packagingViews(),
      closeFind: () => { if (viewFlags().findOpen()) actions.invoke("find", "button", "close"); },
      panels: panelControl,
      keepScriptPlace,
      writer: { isOpen: () => viewFlags().writerOpen(), close: () => { writerControls()?.closeWriter(); } },
      exportCsv: (kind, viewId) => { void localFileMenuControls().runExport(workspaceExport(kind, viewId)); },
      print: (kind, viewId) => {
        const job = workspacePrint(kind, viewId);
        const onScreen = viewId === broll.id
          ? { brollView: { filter: "all", group: broll.grouping() }, brollShown: broll.printSelection() } : undefined;
        if ("action" in job) void localFileMenuControls().runExport(job.action, false, onScreen);
        else void localFileMenuControls().exportAs(job.exporter, { categories: job.categories });
      },
      shell: createWorkspaceShell
    });
    const stopBoxes = [...productionSheets.boxes, ...postSheets.boxes, broll.boxes].map(openBoxes.add);
    return {
      ...made,
      dispose: () => {
        for (const stop of stopBoxes) stop();
        made.dispose();
        broll.dispose();
        postSheets.dispose();
        productionSheets.dispose();
      }
    };
  }, (owner) => [() => startWorkspaceScreen(owner)]);
}

export const stopWorkspaceFeature = screen.stop;
