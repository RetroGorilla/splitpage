import type { OverlayPorts } from "../../features/overlay/mount.ts";
import { owned } from "../../features/routing/owned.ts";
import { mountOverlay } from "../../features/overlay/mount.ts";
import { paintingScreen } from "../../features/rows/render.ts";
import { closeRowMenus } from "../../features/rows/row-menu.ts";
import { hideTagGhost, tagGhost } from "../../features/tags/production-tags.ts";
import { clearProductionSelection, selectedKeys } from "./production-editing-owners.ts";
import { renderProduction } from "../../features/tags/panels.ts";
import { closeCommentComposer } from "../../features/comments/comments.ts";
import { actions } from "./ports/actions.ts";
import { connectWriter } from "./writer.ts";
import { viewFlags } from "./preferences-owner.ts";
import { sidePanels } from "./ports/panels.ts";
import { screen } from "./ports/screen.ts";

function inactiveWriterOverlay(): void {}

const overlay = owned<ReturnType<typeof mountOverlay>>();

export function mountOverlayFeature(): ReturnType<typeof mountOverlay> {
  return overlay.replace(function () {
    const ports: { -readonly [K in keyof OverlayPorts]: OverlayPorts[K] } = {
      screen,
      closeRowMenus: closeRowMenus,
      selectedKeys: selectedKeys,
      clearProductionSelection: clearProductionSelection,
      renderProduction: renderProduction,
      closeCommentComposer: closeCommentComposer,
      closeSidePanel: (id) => { sidePanels().close(id); },
      findOpen: () => viewFlags().findOpen(),
      closeFind: () => { actions.invoke("find", "shortcut", "close"); },
      writerOpen: function () { return viewFlags().writerOpen(); },
      paintingScreen: paintingScreen,
      hasTagGhost: function () { return !!tagGhost; },
      hideTagGhost: hideTagGhost,
      closeWriter: inactiveWriterOverlay,
      focus: function (target) { target.focus(); }
    };
    const mounted = mountOverlay({ window: window, ports: ports });
    const disconnect = connectWriter((control) => { ports.closeWriter = control?.closeWriter ?? inactiveWriterOverlay; });
    return { ...mounted, dispose: () => { disconnect(); mounted.dispose(); } };
  });
}

export const stopOverlayFeature = overlay.stop;
