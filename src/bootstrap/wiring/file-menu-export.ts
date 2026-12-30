import type { ActionDefinition } from "../../application/actions.ts";
import { documentReader as portDocument } from "./ports/document.ts";
import { text as portText } from "./ports/text.ts";
import { notices as portNotices, menuItems as portMenuItems } from "./ports/effects.ts";
import { exports as portExports } from "./ports/files.ts";
import { screen as portScreen } from "./ports/screen.ts";
import { brollSummaryText, exportBrollBeats, exportComments, exportFacts, exportRuns } from "../../adapters/formats/export-kit.ts";
import { breakdownRows, beatFacts, scriptSceneFacts } from "../../adapters/formats/export-projections.ts";
import { PRINT_NO_BEATS, scriptStatusLine } from "../../adapters/formats/script-print.ts";
import { exportMetaLine, toMarkdownDoc, toMarkdownTableDoc } from "../../adapters/formats/export-text.ts";
import { narrationRows } from "../../adapters/formats/docx.ts";
import { assetPorts, exportAssetsRequest } from "../../adapters/formats/export-assets.ts";
import { has } from "../../adapters/storage/02c-blobs.ts";
import { tagPrintColor } from "../../adapters/formats/print-colors.ts";
import { fileMenuExportActions as definitions } from "../../features/file-menu/actions.ts";
import { startExportDialog as mountExportDialog } from "../../features/file-menu/export-dialog.ts";
import type { FileMenuExportMount, FileMenuExportPorts } from "../../features/file-menu/ports.ts";
import { localFileMenuControls } from "./local-files.ts";
import { fileMenuOpen, onFileMenuRefresh, toggleFileMenu } from "./file-menu-controls.ts";
import { fileMenuExport as dialog } from "./file-menu-export-controls.ts";
import { presence } from "./ports/desktop-presence.ts";

export function mountFileMenuExportFeature(capture: FileMenuExportPorts["capture"]): FileMenuExportMount {
  return dialog.replace(() => {
    const ports: FileMenuExportPorts = {
      document: portDocument,
      text: portText,
      notices: portNotices,
      menuItems: portMenuItems,
      exports: portExports,
      capture,
      pictures: { readable: has, load: (doc) => assetPorts.load(exportAssetsRequest(doc).shas) },
      preview: {
        facts: exportFacts,
        beats: beatFacts,
        breakdown: breakdownRows,
        shots: exportBrollBeats,
        runs: exportRuns,
        narration: narrationRows,
        meta: (doc) => exportMetaLine(exportFacts(doc)),
        statusLine: (doc) => scriptStatusLine(exportFacts(doc)),
        printedNoBeats: PRINT_NO_BEATS,
        scenes: (doc) => scriptSceneFacts(doc, beatFacts(doc)),
        shotSummary: (doc) => brollSummaryText(exportBrollBeats(doc)),
        commentCount: (doc) => exportComments(doc).length,
        markdown: (doc) => toMarkdownDoc(doc, { beats: 3 }),
        markdownTable: (doc) => toMarkdownTableDoc(doc, { export: true, beats: 7 }),
        tagColor: tagPrintColor
      },
      fileName: (format, options) => localFileMenuControls().exportFileName(format, localFileMenuControls().exportBaseName(), options),
      printWorkflow: (action) => !presence.running() && !!portExports.byAction(action)?.printPage,
      exportAction: (...args: Parameters<ReturnType<typeof localFileMenuControls>["runExportAction"]>) => localFileMenuControls().runExportAction(...args),
      onMenuRefresh: onFileMenuRefresh
    };
    return mountExportDialog(ports) as FileMenuExportMount;
  });
}

export const stopFileMenuExportFeature = dialog.stop;

export function fileMenuExportActions(): ActionDefinition[] {
  return definitions(dialog.owner, {
    screen: portScreen,
    closeMenu: () => { if (fileMenuOpen()) toggleFileMenu(false); }
  });
}
