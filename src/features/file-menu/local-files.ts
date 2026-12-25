import type { LocalFileMenuPorts, LocalFileMenuControls } from "./local-files-ports.ts";
import { formatTimestamp } from "../common/comment-time.ts";
import { exportToggleOptions } from "../../application/export/registry.ts";
import { cellsCutText, imagesLeftOutText, sharedMissingPicturesText, unshownCharactersText } from "../../application/export/diagnostics.ts";
import { slugify } from "../../../shared/text.ts";

let mounted: LocalFileMenuControls | null = null;

function mountLocalFileMenu(next: LocalFileMenuPorts) {
let ports: LocalFileMenuPorts | null = next;
let active = true;
const conflictTimers = new Set<ReturnType<typeof setTimeout>>();

function running() {
  if (!active) throw new Error("The local file menu is not started yet");
  return ports as LocalFileMenuPorts;
}

function fileChipListeners(refresh: () => void): ReturnType<LocalFileMenuControls["fileChipListeners"]> {
  return {
    session: function (change) {
      if (!active) return;
      if (change.kind === "adopt" || change.kind === "disk" || change.kind === "recovery" || change.kind === "reload") refresh();
    },
    location: function (change) {
      if (!active) return;
      if (change !== "writtenOut") refresh();
    },
    save: function (change) {
      if (!active) return;
      if (change === "clean" || change === "halt") refresh();
    }
  };
}

function updateFileChip() {
  const chip = document.getElementById("file-chip");
  const imported = running().place.importHome();
  if (!imported) {
    (chip as HTMLElement).hidden = true;
    return;
  }
  (chip as HTMLElement).hidden = false;
  (document.getElementById("file-chip-name") as HTMLElement).textContent = imported.name;
  const stateEl = document.getElementById("file-chip-state");
  (stateEl as HTMLElement).textContent = imported.dirty ? "· unsaved changes" : "· up to date";
  (stateEl as HTMLElement).classList.toggle("unsaved", !!imported.dirty);
}

function exportFileName(kind: string, baseName: string, opts?: Parameters<LocalFileMenuControls["exportFileName"]>[2]) {
  const exporter = running().formats.byId(kind);
  return unlikeOpenFile(exporter ? exporter.fileName(baseName, opts || {}) : baseName + "." + kind);
}

// why: the open script is saved under the same name an export of it gets, and an export keeps less than the script
function unlikeOpenFile(filename: string): string {
  const home = running().place.fileHome() ?? running().place.importHome();
  const open = home?.handle?.name ?? home?.name;
  if (typeof open !== "string" || open.toLowerCase() !== filename.toLowerCase()) return filename;
  return filename.replace(/(\.[^.]*)?$/, " (export)$&");
}

function exportBaseName() {
  const imported = running().place.importHome();
  return imported ? imported.name.replace(/\.[^.]+$/, "") : slugify((running().document.current() as NonNullable<ReturnType<LocalFileMenuPorts["document"]["current"]>>).title);
}

function exportRequest(kind: string, opts?: Readonly<Record<string, unknown>>) {
  opts = opts || {};
  const exporter = running().formats.byId(kind) || running().formats.byId("md");
  const doc = running().exports.captureExportDocument();
  return Object.freeze({
    kind: kind,
    doc: doc,
    options: Object.freeze(Object.assign(exportToggleOptions(running().formats, exporter, opts), {
      allowImageBundle: !!opts.allowImageBundle,
      brollView: Object.freeze(running().brollView.printView(opts.brollView))
    })),
    assets: running().assets.request(doc)
  });
}

async function buildFileData(kind: string, baseName: string, opts?: Readonly<Record<string, unknown>>) {
  const request = exportRequest(kind, opts);
  const registered = running().formats.byId(kind);
  const exporter = registered || running().formats.byId("md");
  if (!(exporter as NonNullable<typeof exporter>).build) throw new Error("The " + kind + " export prints a page and builds no file");
  const home = running().place.fileHome();
  const script = home ? home.handle || null : null;
  const assets = await running().exports.loadExportAssets(request.assets);
  if (!active) throw new Error("The local file menu is not started yet");
  const made = await ((exporter as NonNullable<typeof exporter>).build as NonNullable<NonNullable<typeof exporter>["build"]>)({
    doc: request.doc,
    options: request.options,
    assets: assets,
    ports: { standaloneHtml: (...args: Parameters<LocalFileMenuPorts["standaloneHtml"]>) => running().standaloneHtml(...args) }
  }, baseName);
  if (!active) throw new Error("The local file menu is not started yet");
  const named = registered
    ? (exporter as NonNullable<typeof exporter>).fileName(baseName, { imageBundle: !!made.imageBundle })
    : baseName + "." + kind;
  const filename = opts?.asExport ? unlikeOpenFile(named) : named;
  const omitted = sharedMissingPicturesText(request.assets, assets, request.doc, exporter?.pictureRefs, filename);
  const warnings: string[] = [];
  if (omitted) warnings.push(omitted);
  else if (made.diagnostics?.imagesLeftOut && !(opts?.leftOutSaid && exporter?.leftOutInDialog)) warnings.push(imagesLeftOutText(made.diagnostics.imagesLeftOut, filename));
  if (made.diagnostics?.cellsCut) warnings.push(cellsCutText(made.diagnostics.cellsCut, filename));
  if (made.diagnostics?.unshownCharacters) warnings.push(unshownCharactersText(made.diagnostics.unshownCharacters));
  return { data: made.data, filename: filename, warnings: warnings, withFiles: made.withFiles ? { scriptName: made.withFiles.scriptName, script } : null };
}

let pendingResumeHandle: ReturnType<LocalFileMenuControls["pendingHandle"]> = null;

function showResumeBanner(handle: NonNullable<ReturnType<LocalFileMenuControls["pendingHandle"]>>) {
  pendingResumeHandle = handle;
  const banner = document.getElementById("resume-banner");
  (document.getElementById("resume-banner-text") as HTMLElement).textContent =
    " " + (handle.name || "your last project") + " needs a click to reopen.";
  (banner as HTMLElement).hidden = false;
}

function hideResumeBanner() {
  pendingResumeHandle = null;
  (document.getElementById("resume-banner") as HTMLElement).hidden = true;
}

let fileConflictShowToken = 0;

function fileConflictHome(conflict: NonNullable<Parameters<LocalFileMenuControls["showFileConflictView"]>[0]>) {
  return conflict.kind === "project" ? running().place.fileHome() : running().place.importHome();
}

function showFileConflictView(conflict: Parameters<LocalFileMenuControls["showFileConflictView"]>[0]) {
  if (!conflict) {
    hideFileConflictView();
    return;
  }
  const fileName = conflict.fileName;
  const currentFile = conflict.current;
  const picked = conflict.kind === "picked";
  (document.getElementById("file-conflict-reload") as HTMLElement).hidden = picked;
  (document.getElementById("file-conflict-overwrite") as HTMLElement).hidden = picked;
  (document.getElementById("file-conflict-copy") as HTMLElement).textContent = picked ? "Choose where to save again" : "Save as a copy";
  if (picked) {
    fileConflictShowToken++;
    (document.getElementById("file-conflict-detail") as HTMLElement).textContent =
      fileName + " changed on disk or could not be checked after you chose it. Choose where to save again.";
    running().merge.reset();
    (document.getElementById("file-conflict-modal") as HTMLElement).hidden = false;
    return;
  }
  if (!currentFile) {
    (document.getElementById("file-conflict-detail") as HTMLElement).textContent =
      "Could not check whether " + fileName + " is still there — it may have been moved, " +
      "deleted, or is on a drive that isn't connected right now. Saving now would recreate it.";
    running().merge.reset();
    (document.getElementById("file-conflict-modal") as HTMLElement).hidden = false;
    return;
  }
  const when = currentFile.lastModified
    ? formatTimestamp(new Date(currentFile.lastModified).toISOString(), running().preferences.clock())
    : "recently";
  (document.getElementById("file-conflict-detail") as HTMLElement).textContent =
    fileName + " changed on disk at " + when +
    ", after you opened it here. Saving now would overwrite that version.";
  const token = ++fileConflictShowToken;
  const show = function () {
    if (!active || token !== fileConflictShowToken) return;
    (document.getElementById("file-conflict-modal") as HTMLElement).hidden = false;
  };
  const probe = running().merge.offer(currentFile, fileConflictHome(conflict));
  const timer = setTimeout(show, 1500);
  conflictTimers.add(timer);
  probe.then(function () { clearTimeout(timer); conflictTimers.delete(timer); show(); },
             function () { clearTimeout(timer); conflictTimers.delete(timer); show(); });
}

function hideFileConflictView() {
  fileConflictShowToken++;
  (document.getElementById("file-conflict-modal") as HTMLElement).hidden = true;
  running().merge.reset();
}

async function exportAs(kind: string, more?: Readonly<Record<string, unknown>>) {
  const printing = running().pdfPrint.export(kind, more, function () { return active; });
  if (printing) return printing;
  const base = exportBaseName();
  let built;
  try {
    built = await running().notices.busy.withBar("Building the " + kind.toUpperCase() + " file…", function () {
      return buildFileData(kind, base, Object.assign({ allowImageBundle: true, asExport: true }, more));
    });
  } catch (e) {
    if (!active) return;
    running().notices.show("Could not build the " + kind.toUpperCase() + " file.", "error");
    return;
  }
  if (!active) return;
  const notices = running().notices;
  const saved = built.withFiles && typeof built.data === "string"
    ? await running().scriptFiles.export(built.filename, built.withFiles.scriptName, built.data, built.withFiles.script)
    : await running().delivery.deliver(built.filename, built.data, { savedMsg: "Exported " + built.filename });
  // why: a notice shown before the save dialog times out behind it, and a cancelled save leaves no file to warn about
  if (saved) built.warnings.forEach(function (warning) { notices.show(warning, "warn"); });
}

async function runExport(action: string | null, leftOutSaid?: boolean) {
  const exporter = running().formats.byAction(action);
  if (!exporter) return false;
  const why = exporter.reason ? exporter.reason(running().exports.captureExportDocument()) : "";
  if (!active) return false;
  if (why) {
    running().notices.show(exporter.refusal || why + ".", "warn");
    return false;
  }
  await exportAs(exporter.id, leftOutSaid ? { ...exporter.defaults, leftOutSaid } : exporter.defaults);
  return active;
}

let fileMenuChoiceListeners: ((action: string | null) => void)[] = [];

function onFileMenuChoice(listener: (action: string | null) => void) {
  fileMenuChoiceListeners.push(listener);
  return function () {
    const index = fileMenuChoiceListeners.indexOf(listener);
    if (index !== -1) fileMenuChoiceListeners.splice(index, 1);
  };
}

function noteFileMenuChoice(action: string | null) {
  fileMenuChoiceListeners.forEach(function (listener) { listener(action); });
}

function runExportAction(action: string | null, leftOutSaid?: boolean) {
  if (!running().formats.isAction(action)) return false;
  handleFileMenuAction(action, "command-menu", leftOutSaid);
  return true;
}

function handleFileMenuAction(action: string | null, source?: Parameters<LocalFileMenuPorts["actions"]["invoke"]>[1],
  leftOutSaid?: boolean) {
  noteFileMenuChoice(action);
  if (action !== "autosave") running().actions.invoke("close-file-menu", "button");
  if (running().exportControls.isExportAction(action)) running().exportControls.rememberExport(action);
  if (running().actions.has(action)) {
    running().actions.invoke(action, source || "menu");
    return;
  }
  if (!running().document.current()) {
    running().notices.show("Still loading…", "warn"); return;
  }
  if (running().formats.isAction(action)) runExport(action, leftOutSaid);
}


  const controls: LocalFileMenuControls = { updateFileChip, fileChipListeners, exportFileName, exportBaseName, exportRequest, buildFileData, showResumeBanner, hideResumeBanner, showFileConflictView, exportAs, runExport, onFileMenuChoice, noteFileMenuChoice, runExportAction, handleFileMenuAction, pendingHandle: function () { return pendingResumeHandle; }, dispose: function () {
    if (!active) return;
    active = false;
    fileConflictShowToken++;
    conflictTimers.forEach(clearTimeout);
    conflictTimers.clear();
    fileMenuChoiceListeners = [];
    pendingResumeHandle = null;
    ports = null;
    if (mounted === controls) mounted = null;
  } };
  Object.keys(controls).forEach(function (key) {
    if (key === "dispose") return;
    const call = (controls as unknown as Record<string, (...args: never[]) => unknown>)[key] as (...args: never[]) => unknown;
    (controls as unknown as Record<string, (...args: never[]) => unknown>)[key] = function (...args: never[]) {
      if (!active) throw new Error("The local file menu is not started yet");
      return call(...args);
    };
  });
  return controls;
}

export function startLocalFileMenu(next: LocalFileMenuPorts) {
  if (mounted) throw new Error("The local file menu is already started; stop it first");
  const mine = mountLocalFileMenu(next);
  mounted = mine;
  return mine;
}
