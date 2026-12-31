import { tagComposerActions } from "./wiring/production-tags.ts";
import { prompterActions } from "./wiring/prompter.ts";
import { importActions } from "./wiring/imports.ts";
import { newTabActions } from "./wiring/newtab.ts";
import { commandMenuActions } from "./wiring/command-menu.ts";
import { tagPanelActions } from "./wiring/production.ts";
import { appDataActions, settingsActions } from "./wiring/settings.ts";
import { brollPanelActions } from "./wiring/broll.ts";
import { onboardingActions } from "./wiring/onboarding.ts";
import { commentsPanelActions, commentsHelpActions, commentsOpenActions } from "./wiring/comments.ts";
import type { ActionRegistry, ActionSource, Refusal } from "../application/actions.ts";
import { registerAll } from "../application/actions.ts";
import { bindShortcuts } from "../features/shortcuts/bind-shortcuts.ts";
import { showRefusal } from "./wiring/save-status.ts";
import { runMenuCommandsWith } from "../application/desktop/menu-commands.ts";
import { editorOpenActions } from "../features/gallery/actions.ts";
import { videoFiles } from "./wiring/video-files.ts";
import { autosaveActions, fileMenuActions } from "./wiring/file-menu.ts";
import { toggleFileMenu } from "./wiring/file-menu-controls.ts";
import { nativeMenuRunner } from "./native-menu.ts";
import { historyActions } from "./wiring/history-panel.ts";
import { targetActions } from "./wiring/title-chrome.ts";
import { writerActions } from "../bootstrap/wiring/writer.ts";
import { rowsActions } from "./wiring/editor.ts";
import { rundownMinimizeActions, rundownBeatActions } from "./wiring/rundown.ts";
import { scriptZoomActions } from "./wiring/script-zoom.ts";
import { helpActions } from "./wiring/help.ts";
import { updateActions } from "./wiring/update.ts";
import { galleryActions } from "./wiring/gallery.ts";
import { findActions } from "./wiring/find.ts";
import { fileMenuExportActions } from "./wiring/file-menu-export.ts";
import { compactBeatsActions } from "./wiring/compact-beats.ts";
import { hideShotActions } from "./wiring/hide-shot.ts";
import { desktopActions } from "./wiring/desktop.ts";
import { registerCollaborationActions } from "./wiring/collaboration.ts";
import { flowActions } from "./wiring/flow.ts";
import { packagingActions } from "./wiring/packaging.ts";
import { sidekickActions } from "./wiring/sidekick.ts";

let running: (() => void) | null = null;

export function presentRefusal(refusal: Refusal, source: ActionSource): void {
  if (source !== "shortcut") showRefusal(refusal);
}

export function startActions(registry: ActionRegistry, keyTarget: EventTarget): () => void {
  if (running) throw new Error("the actions are already started; stop them first");
  const steps: readonly (() => () => void)[] = [
    () => registry.presentRefusals(presentRefusal),
    () => registerAll(registry, [...hideShotActions(), ...rundownMinimizeActions(), ...compactBeatsActions(), ...historyActions(), ...findActions()]),
    () => {
      const menu = fileMenuActions();
      return registerAll(registry, [...menu.slice(0, 3), ...fileMenuExportActions().slice(0, 1), ...commandMenuActions(), ...menu.slice(3, 4)]);
    },
    () => {
      const views = writerActions();
      return registerAll(registry, [...tagPanelActions(), ...brollPanelActions(), ...commentsPanelActions(), ...views, ...flowActions(), ...packagingActions(), ...sidekickActions(), ...prompterActions()]);
    },
    () => {
      return registerAll(registry, [...settingsActions(), ...helpActions(), ...fileMenuActions().slice(6), ...onboardingActions(), ...updateActions(), ...commentsHelpActions(), ...appDataActions()]);
    },
    () => {
      const file = fileMenuActions();
      return registerAll(registry, [...autosaveActions(), ...file.slice(4, 6), ...importActions(), ...newTabActions(), ...fileMenuExportActions().slice(1), ...targetActions(), ...desktopActions()]);
    },
    () => registerAll(registry, scriptZoomActions()),
    () => registerAll(registry, [...rundownBeatActions(), ...galleryActions(), ...editorOpenActions(videoFiles.openGallery), ...commentsOpenActions(), ...tagComposerActions()]),
    () => registerAll(registry, rowsActions()),
    () => registerCollaborationActions(registry),
    () => runMenuCommandsWith(nativeMenuRunner(registry, presentRefusal, () => { toggleFileMenu(false); })),
    () => bindShortcuts(keyTarget, registry)
  ];
  const disposers: (() => void)[] = [];
  const undo = (): void => {
    while (disposers.length) disposers.pop()?.();
  };
  try {
    for (const step of steps) disposers.push(step());
  } catch (error) {
    undo();
    throw error;
  }
  const stop = (): void => {
    undo();
    if (running === stop) running = null;
  };
  running = stop;
  return stop;
}

export function stopActions(): void {
  running?.();
}
