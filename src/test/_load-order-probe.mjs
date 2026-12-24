import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join } from "node:path";
import { load, loadTarget } from "./_load-order-hooks.mjs";

const target = process.argv[2];
const repo = new URL("../../", import.meta.url);
loadTarget(pathToFileURL(join(fileURLToPath(repo), target)).href);
registerHooks({ load });
const calls = [];

function callerOf(stack, spiedFile) {
  for (const line of String(stack).split("\n").slice(1)) {
    const found = /\/((?:src|tests)\/[\w./-]+\.(?:js|mjs|ts)):\d+:\d+/.exec(line);
    if (!found || found[1] === spiedFile || found[1].startsWith("src/test/_load-order-")) continue;
    return found[1];
  }
  return "(unknown)";
}

globalThis.__loadOrderCall = (file, name, stack) => {
  calls.push({ file, name, from: callerOf(stack, file) });
};

await import("./_dom.mjs");
let error = null;
try {
  await import("./_load-order-target.mjs");
} catch (failure) {
  error = String((failure && failure.stack) || failure);
}

function started(read) {
  try {
    read();
    return true;
  } catch (failure) {
    if (/not started yet/.test(String(failure && failure.message))) return false;
    return "threw: " + String(failure && failure.message);
  }
}

const session = await import("../bootstrap/wiring/session-owner.ts");
const saves = await import("../bootstrap/wiring/save-owners.ts");
const recovery = await import("../bootstrap/wiring/recovery-owners.ts");
const merge = await import("../bootstrap/wiring/document-merge.ts");
const transitions = await import("../bootstrap/wiring/transition-owners.ts");
const editor = await import("../bootstrap/wiring/editor-owners.ts");
const productionEditing = await import("../bootstrap/wiring/production-editing-owners.ts");
const preferences = await import("../bootstrap/wiring/preferences-owner.ts");
const location = await import("../bootstrap/wiring/location-owner.ts");
const effects = await import("../bootstrap/wiring/effects-owner.ts");
const actions = await import("../bootstrap/wiring/ports/actions.ts");
const exports = await import("../bootstrap/wiring/export-registry.ts");
const exportServices = await import("../application/export/services.ts");
const projectFileServices = await import("../application/formats/project-file-services.ts");
const shotHiding = await import("../bootstrap/wiring/shot-hiding.ts");
const undo = await import("../bootstrap/wiring/undo.ts");
const exportKit = await import("../bootstrap/wiring/export-capture.ts");
const owners = {
  session: session.sessionStarted(),
  saves: saves.savesStarted(),
  recovery: recovery.recoveryStarted(),
  merge: merge.mergeStarted(),
  editor: editor.editorStarted(),
  productionEditing: productionEditing.productionEditingStarted(),
  preferences: preferences.preferencesStarted(),
  location: location.locationStarted(),
  effects: effects.effectsStarted(),
  transitions: started(() => transitions.documentTransitions()),
  actions: started(() => actions.appActions.list()),
  exports: started(() => exports.exportFormats.cards()),
  exportServices: exportServices.exportServicesStarted(),
  projectFileServices: projectFileServices.projectFileServicesStarted(),
  shotHiding: shotHiding.shotHidingStarted(),
  undo: undo.undoStarted(),
  exportCapture: exportKit.exportKitStarted()
};
process.stdout.write(JSON.stringify({ target, calls, error, owners }) + "\n");
process.exit(0);
