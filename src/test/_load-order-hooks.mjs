import { fileURLToPath } from "node:url";
import { relative } from "node:path";

const REPO = fileURLToPath(new URL("../../", import.meta.url));

export const CONFIGURATION = Object.freeze({
  "src/bootstrap/wiring/export-capture.ts": { functions: ["startExportKit"] },
  "src/bootstrap/wiring/export-kit.ts": { functions: ["wireExportKit"] },
  "src/bootstrap/wiring/session-owner.ts": { functions: ["startSessionBridge", "onDocumentReplaced", "onSessionChange", "onRefresh", "onStamped", "onBeatsRemoving"] },
  "src/bootstrap/wiring/shared-session.ts": { functions: ["installNativeBackend"] },
  "src/bootstrap/wiring/undo.ts": { functions: ["startUndo", "configureUndo", "routeUndoReplays", "routeSharedUndo"] },
  "src/bootstrap/wiring/ports/actions.ts": { functions: ["installAppActions"], facade: { name: "appActions", methods: ["register", "presentRefusals"] } },
  "src/bootstrap/wiring/export-registry.ts": { functions: ["installExportFormats"], facade: { name: "exportFormats", methods: ["defineCard", "register", "onChange"] } },
  "src/bootstrap/wiring/save-owners.ts": { functions: ["startSaves", "onSaveChange", "onFileWritten"] },
  "src/bootstrap/wiring/collaboration-owner.ts": { functions: ["onCollaborationChange"] },
  "src/bootstrap/wiring/share-capability.ts": { functions: ["watchShareCapability"] },
  "src/bootstrap/wiring/transition-owners.ts": { functions: ["startTransitions"] },
  "src/bootstrap/wiring/document-identity.ts": { functions: ["mountDocumentIdentityOwner"] },
  "src/application/identity/document-guard.ts": { functions: ["startDocumentGuard", "createDocumentGuard"] },
  "src/adapters/page/standalone-html.ts": { functions: ["startStandaloneHtml"] },
  "src/bootstrap/wiring/recovery-owners.ts": { functions: ["startRecovery"] },
  "src/bootstrap/wiring/session-merge.ts": { functions: ["mountSessionMergeOwner"] },
  "src/bootstrap/wiring/history-panel.ts": { functions: ["mountHistoryPanelFeature"] },
  "src/bootstrap/wiring/shared-history.ts": { functions: ["onSharedVersionStored"] },
  "src/bootstrap/wiring/title-chrome.ts": { functions: ["mountTitleChromeFeature"] },
  "src/bootstrap/wiring/ports/session-merge.ts": { functions: ["sessionMergeOwnerPorts"] },
  "src/bootstrap/wiring/document-merge.ts": { functions: ["startMerge", "installMergeBanner"] },
  "src/bootstrap/wiring/production-editing-owners.ts": { functions: ["startProductionEditing"] },
  "src/application/production/index-owner.ts": { functions: ["startProductionIndex"] },
  "src/bootstrap/wiring/editor-owners.ts": { functions: ["startEditor", "installPicturePicker", "installCellEditing"] },
  "src/bootstrap/wiring/preferences-owner.ts": { functions: ["startPreferences", "onPreferenceChange"] },
  "src/bootstrap/wiring/shot-hiding.ts": { functions: ["startShotHiding"] },
  "src/bootstrap/wiring/location-owner.ts": { functions: ["startLocation"] },
  "src/bootstrap/wiring/effects-owner.ts": { functions: ["startEffects"] },
  "src/bootstrap/wiring/ports/panels.ts": { functions: ["startSidePanels"] },
  "src/bootstrap/wiring/ports/workspace.ts": { functions: ["startWorkspaceScreen"] },
  "src/bootstrap/wiring/desktop-owners.ts": { functions: ["startDesktopDocumentState", "handDesktopTo"] },
  "src/bootstrap/wiring/ports/desktop.ts": { functions: ["onPrompterOfferChange"] },
  "src/application/desktop/menu-commands.ts": { functions: ["runMenuCommandsWith"] },
  "src/bootstrap/wiring/script-zoom.ts": { functions: ["mountScriptZoomFeature"] },
  "src/bootstrap/wiring/read-time.ts": { functions: ["mountReadTimeFeature"] },
  "src/bootstrap/wiring/broll.ts": { functions: ["mountBrollFeature", "mountBrollPanelStateFeature"] },
  "src/bootstrap/wiring/beat-status.ts": { functions: ["mountBeatStatusFeature", "onScriptStats"] },
  "src/bootstrap/wiring/rundown.ts": { functions: ["mountRundownFeature", "mountTargetFeature"] },
  "src/bootstrap/wiring/find.ts": { functions: ["mountFindFeature", "mountFindEventsFeature"] },
  "src/bootstrap/wiring/onboarding.ts": { functions: ["mountOnboardingFeature"] },
  "src/bootstrap/wiring/drafts.ts": { functions: ["mountDraftsFeature"] },
  "src/bootstrap/wiring/shared-startup.ts": { functions: ["mountSharedSessionFeature"] },
  "src/bootstrap/wiring/shared-reopen.ts": { functions: ["startSharedReopen"] },
  "src/bootstrap/wiring/ports/shared-scripts.ts": { functions: ["wireBrowserSharedOpen"] },
  "src/bootstrap/wiring/ports/beat-links.ts": { functions: ["wireBeatLinks"] },
  "src/bootstrap/wiring/beat-links.ts": { functions: ["mountBeatLinks"] },
  "src/bootstrap/wiring/retained-shared-script.ts": { functions: ["onRetainedSharingChange"] },
  "src/bootstrap/wiring/shared-entry.ts": { functions: ["mountSharedEntry"] },
  "src/bootstrap/wiring/collaboration-join.ts": { functions: ["startInvitationEntry"] },
  "src/bootstrap/wiring/desktop.ts": { functions: ["mountDesktopFeature", "startDesktopShell"] },
  "src/bootstrap/wiring/prompter.ts": { functions: ["mountPrompterRuntimeFeature"] },
  "src/bootstrap/wiring/help.ts": { functions: ["mountHelpFeature"] },
  "src/bootstrap/wiring/command-menu.ts": { functions: ["mountCommandMenuFeature"] },
  "src/bootstrap/wiring/history.ts": { functions: ["mountHistoryOwner"] },
  "src/bootstrap/wiring/settings.ts": { functions: ["mountSettingsFeature"] },
  "src/bootstrap/wiring/clipboard.ts": { functions: ["mountCopyPasteFeature"] },
  "src/bootstrap/wiring/render.ts": { functions: ["mountRowsRenderFeature"] },
  "src/bootstrap/wiring/rows.ts": { functions: ["mountBeatsFeature", "mountBeatMediaFeature"] },
  "src/bootstrap/wiring/video-files.ts": { functions: ["mountVideoFilesFeature"] },
  "src/bootstrap/wiring/gallery.ts": { functions: ["mountGalleryFeature", "mountGalleryOverlayFeature", "mountGalleryVideoFeature"] },
  "src/bootstrap/wiring/hide-shot.ts": { functions: ["mountHideShotFeature"] },
  "src/bootstrap/wiring/production-tags.ts": { functions: ["mountProductionTagsFeature", "wireTagProduction"] },
  "src/bootstrap/wiring/plain-tags.ts": { functions: ["mountPlainTagsFeature"] },
  "src/bootstrap/wiring/merge-review.ts": { functions: ["mountMergeReviewFeature"] },
  "src/bootstrap/wiring/native-text-drag.ts": { functions: ["startTextDrag"] },
  "src/bootstrap/wiring/native-range-composition.ts": { functions: ["startRangeComposition"] },
  "src/bootstrap/wiring/file-menu-export.ts": { functions: ["mountFileMenuExportFeature"] },
  "src/bootstrap/wiring/file-menu-controls.ts": { functions: ["onFileMenuRefresh", "startNewScript"] },
  "src/bootstrap/wiring/file-saving.ts": { functions: ["mountFileSavingFeature", "wireFileSaving"] },
  "src/bootstrap/wiring/save-status.ts": { functions: ["mountSaveStatusFeature"] },
  "src/application/export/services.ts": { functions: ["installExportServices"] },
  "src/application/settings-actions.ts": { functions: ["installSettingsControls"] },
  "src/bootstrap/wiring/exporters.ts": { functions: ["registerBuiltInExporters"] },
  "src/bootstrap/wiring.ts": { functions: ["wireApp"] },
  "src/bootstrap/wiring/editor.ts": { functions: ["routeRootClick", "routeRootMouseDown", "onRootClick", "onRootMouseDown", "onRootInput", "onRootPaste", "onRootKeydown"] },
  "src/bootstrap/wiring/production-editing.ts": { functions: ["wireProductionEditing"] },
  "src/bootstrap/wiring/production.ts": { functions: ["mountTagsFeature"] },
  "src/bootstrap/wiring/comments.ts": { functions: ["mountCommentsFeature", "mountCommentsLogicFeature"] },
  "src/bootstrap/wiring/views.ts": { functions: ["mountTopbarFeature", "mountCellReachFeature", "mountPhoneBarFeature", "mountAppearanceFeature", "mountNoticesFeature", "mountPrompterVisibilityFeature", "mountIdentityFeature", "mountHistoryFeature", "mountSaveRecoveryFeature", "mountConflictsFeature", "mountPanelsFeature", "mountSaveFeature", "mountPrompterOpenFeature", "mountFileMenuFeature", "mountImportsFeature", "mountGdocFeature", "mountPrompterFeature", "mountWriterOpenFeature", "mountWriterNavigationFeature", "mountWriterCloseFeature", "mountHistoryGalleryFeature"] },
  "src/bootstrap/wiring/overlay.ts": { functions: ["mountOverlayFeature"] },
  "src/bootstrap/wiring/startup.ts": { functions: ["startupPorts", "openInitialDocument"] },
  "src/bootstrap/app.ts": { functions: ["startApp", "startAppWhenReady"] },
  "src/bootstrap/effects.ts": { functions: ["startPageEffects"] },
  "src/bootstrap/actions.ts": { functions: ["startActions"] },
  "src/bootstrap/startup/page-lifetime.ts": { functions: ["watchHistoryMigration", "registerServiceWorker"] }
});

function record(file, name) {
  return "globalThis.__loadOrderCall?.(" + JSON.stringify(file) + ", " + JSON.stringify(name) + ", new Error().stack)";
}

export function spied(file, source) {
  const spec = CONFIGURATION[file];
  if (!spec) return source;
  const typed = file.endsWith(".ts");
  let out = source;
  for (const name of spec.functions) {
    const head = "export function " + name + "(";
    const rest = typed ? "...args: unknown[]" : "...args";
    out = out.replace(head, head + rest + ") {\n  " + record(file, name) + ";\n  return spied_" + name + ".apply(this, args);\n}\nfunction spied_" + name + "(");
  }
  if (spec.facade) {
    const { name, methods } = spec.facade;
    for (const method of methods) {
      out += "\n{\n  const real = " + name + "." + method + ";\n  " + name + "." + method + " = function (...args" + (typed ? ": unknown[]" : "") + ") {\n    " + record(file, name + "." + method) + ";\n    return Reflect.apply(real, this, args);\n  };\n}\n";
    }
  }
  return out;
}

let target = null;

export function initialize(data) {
  target = (data && data.target) || null;
}

export async function load(url, context, nextLoad) {
  if (target && url === new URL("_load-order-target.mjs", import.meta.url).href) {
    return { format: "module", source: "import " + JSON.stringify(target) + ";\n", shortCircuit: true };
  }
  const result = await nextLoad(url, context);
  if (!url.startsWith("file:")) return result;
  const file = relative(REPO, fileURLToPath(url)).split("\\").join("/");
  if (!CONFIGURATION[file]) return result;
  return { ...result, source: spied(file, String(result.source)) };
}
