import type { ActionDefinition } from "../../application/actions.ts";
import { documentReader as portDocument } from "./ports/document.ts";
import { text as portText } from "./ports/text.ts";
import { actions as portActions } from "./ports/actions.ts";
import { changes as portChanges } from "./ports/preferences.ts";
import { edits as portEdits } from "./ports/editing.ts";
import { notices as portNotices } from "./ports/effects.ts";
import { screen as portScreen } from "./ports/screen.ts";
import { nativeDocumentSetting } from "./ports/shared-commands.ts";
import { workspaceScopePort } from "./ports/workspace.ts";
import { owned } from "../../features/routing/owned.ts";
import { rundownMinimizeActions as minimizeDefinitions, rundownBeatActions as beatDefinitions } from "../../features/rundown/actions.ts";
import type { RundownPorts, TargetMount, TargetPorts } from "../../features/rundown/ports.ts";
import { startRundown as mountRundown } from "../../features/rundown/rundown.ts";
import { startTarget as mountTarget } from "../../features/rundown/target.ts";
import { cellEditing, rowDrag } from "./editor-owners.ts";
import { preferences } from "./preferences-owner.ts";

const rundown = owned<ReturnType<typeof mountRundown>>();

export function mountRundownFeature(): ReturnType<typeof mountRundown> {
  return rundown.replace(function () {
    const ports: RundownPorts = {
      scope: workspaceScopePort,
      document: portDocument,
      text: portText,
      rowDrag: { dragging: () => rowDrag().dragging(), draggingIds: () => rowDrag().draggingIds(), end: () => { rowDrag().end(); }, onEnd: listener => rowDrag().onEnd(listener) },
      cells: {
        moveRow: (rowId, targetId, after) => { cellEditing().moveRow(rowId, targetId, after); },
        moveRows: (rowIds, targetId, after) => { cellEditing().moveRows(rowIds, targetId, after); }
      },
      actions: portActions,
      minimized: { rundownMin: () => preferences().rundownMin(), setRundownMin: (on) => { preferences().setRundownMin(on); } },
      changes: portChanges
    };
    return mountRundown(ports);
  });
}

export const stopRundownFeature = rundown.stop;

const target = owned<TargetMount>();

export function mountTargetFeature(): TargetMount {
  return target.replace(function () {
    const ports: TargetPorts = {
      document: portDocument,
      edits: portEdits,
      notices: portNotices,
      documentSetting: nativeDocumentSetting
    };
    const mounted: TargetMount = mountTarget(ports);
    return mounted;
  });
}

export const stopTargetFeature = target.stop;

function mounted(): ReturnType<typeof mountRundown> | null {
  const owner = rundown.owner();
  return owner?.mounted() ? owner : null;
}

export function rundownMinimizeActions(): ActionDefinition[] {
  return minimizeDefinitions(mounted, portScreen);
}

export function rundownBeatActions(): ActionDefinition[] {
  return beatDefinitions(mounted);
}
