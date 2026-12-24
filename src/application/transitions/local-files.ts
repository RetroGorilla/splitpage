import { cloneState } from "../../core/document/clone.ts";
import { galleryOverflowNotice } from "../effects/gallery-overflow.ts";
import type { OpenedProjectState } from "../formats/project-file-services.ts";
import { createAdoptionCompletion } from "../save/save-completion.ts";
import { createFileImport } from "./file-import.ts";
import { OPENING_ASKED, createOpeningWaits } from "./opening-waits.ts";
import type { OpeningAsk } from "./opening-waits.ts";
import type { LocalFileOpening, LocalFilesOwner, LocalFilesOwnerPorts } from "./local-files-ports.ts";
import type { LocalFileData, LocalFileHandle, LocalFileReference } from "../files/local-file-access.ts";

type FileOptions = NonNullable<LocalFileOpening["options"]>;
type CurrentFileDocument = Pick<NonNullable<ReturnType<LocalFilesOwnerPorts["document"]["current"]>>, "comments" | "title" | "rows">;

function startLocalFiles(ports: LocalFilesOwnerPorts) {
  let active = true;
  const busyReads = new Set<unknown>();
  function finishRead(token: unknown) { if (busyReads.delete(token)) endBusy(token); }
  const currentDocument = ports.document.current;
  const documentTransitions = function () { return ports.transitions; };
  const completion = createAdoptionCompletion(ports);
  const unsavedChanges = ports.saves.unsaved;
  const fileConflicts = function () { return ports.conflicts; };
  const { fileHome, importHome } = ports.location;
  const { load: loadLastFileHandle, remember: rememberLastFileHandle } = ports.lastFile;
  const { begin: beginBusy, end: endBusy } = ports.notices.busy;
  const showToast = ports.notices.show;
  const resetProductionPanelState = ports.resetProductionPanel;
  const sidePanels = function () { return ports.panels; };
  const { parseProjectFileState } = ports.imports;
  const showResumeBanner = ports.resumeNeeded;
  const runningOnDesktop = ports.desktop.running;
  const desktopPort = function () { return ports.desktop; };
  const makeDesktopHandle = ports.files.desktopHandle;
  const unconditional = function () { return true; };
  function reading(label: string): () => void {
    const token = beginBusy(label);
    busyReads.add(token);
    return function () { finishRead(token); };
  }
  const loadFileIntoEditor = createFileImport(ports, { active: () => active, reading, completion });
  const { afterWritesTo, writtenSince, end: endWaits } = createOpeningWaits(ports, { active: () => active, reading });
  function reloadPermitted(): boolean {
    const can = ports.capability.reload();
    if (can.allowed) return true;
    showToast(can.reason, "warn");
    return false;
  }
function projectFileSource(): ReturnType<LocalFilesOwner["projectFileSource"]> {
  return {
    id: "project-file",
    takes: function (opening: LocalFileOpening) { return opening.kind === "file"; },
    open: function (opening: LocalFileOpening) {
      if (!active || ports.entry.before()) return false;
      return ports.opening.track(() => {
        const parsed = opening.parsed;
        if (parsed) return adoptProjectState(parsed, opening.file, opening.handle || null, opening.options);
        return openProjectFile(opening.file, opening.handle || null, opening.options);
      });
    }
  };
}

async function openProjectFile(file: LocalFileData | null | undefined, handle: LocalFileReference | null | undefined, opts?: FileOptions | null, asked: OpeningAsk = OPENING_ASKED) {
  if (!active || ports.entry.before()) return false;
  opts = opts || {};
  let parsed: Awaited<ReturnType<typeof parseProjectFileState>>, again = false;
  for (;;) {
    const turn = await afterWritesTo(handle, asked);
    if (!active || !turn) return false;
    asked = turn;
    const before = ports.writes.inFlight();
    if (turn.waited || again) {
      try {
        file = await ports.files.read(handle);
      } catch (e) {
        if (active && asked.permitted()) showToast("Could not read " + (handle?.name || "that file") + ".", "error");
        return false;
      }
      if (!active) return false;
    }
    parsed = await parseProjectFileState(file, handle);
    if (!active) return false;
    if (!before.length && !ports.writes.inFlight().length) break;
    again = await writtenSince(handle, before);
    if (!active) return false;
    if (!again) break;
  }
  if (!asked.permitted()) return false;
  const notSaved = unsavedChanges() ? asked.notSaved : null;
  const replaced = function (opened: boolean): boolean {
    if (opened && active && notSaved) showToast(notSaved, "warn");
    return opened;
  };
  if (!parsed) return replaced(await loadFileIntoEditor(file, handle, opts.resumed ? { resumed: true } : undefined, asked.permitted, !!opts.reload));
  if (parsed.error === "unreadable") {
    showToast("Could not read " + (file as LocalFileData).name + ".", "error");
    return false;
  }
  if (parsed.error === "not-splitpage") {
    showToast((file as LocalFileData).name + " doesn't look like a Splitpage file.", "error");
    return false;
  }
  return replaced(adoptProjectState(parsed, file, handle, opts));
}

function adoptProjectState(project: OpenedProjectState, file: LocalFileData | null | undefined, handle: LocalFileReference | null | undefined, opts?: FileOptions | null) {
  if (!active) return false;
  if (ports.entry.before()) return false;
  opts = opts || {};
  if ((opts.resumed || opts.reload) && ports.settleInput() === false) return false;
  sidePanels().close("newtab-page");

  const { state: newState, kind } = project;
  resetProductionPanelState();
  documentTransitions().open({
    from: { document: newState },
    reason: "adoptProjectState: the project file as it was just read",
    keep: opts.skipSnapshot || (opts.resumed && !unsavedChanges()) ? undefined : "Before opening " + (file as LocalFileData).name,
    ...(opts.reload && handle && fileHome()?.handle === handle ? { reload: true } : {}), anotherFile: !!project.copyBeside && project.copyBeside === fileHome(),
    destination: { kind: "file", fields: { handle: handle || null, format: kind, lastModified: (file as LocalFileData).lastModified || null,
                                           name: (file as LocalFileData).name, diskBase: cloneState(newState) } },
    writtenOut: true
  });

  if (!active) return false;
  completion.projectOpened();
  if (!active) return false;
  const commentNote = (currentDocument() as CurrentFileDocument).comments.length
    ? ", " + (currentDocument() as CurrentFileDocument).comments.length + " comment" + ((currentDocument() as CurrentFileDocument).comments.length === 1 ? "" : "s") : "";
  const overflow = galleryOverflowNotice(currentDocument(), project.galleryOverflow ?? []);
  if (overflow) showToast(overflow, "warn");
  else if (!opts.silent) showToast((opts.resumed ? "Resumed " : "Opened ") + ((currentDocument() as CurrentFileDocument).title || (file as LocalFileData).name) + " — " +
    (currentDocument() as CurrentFileDocument).rows.length + " beat" + ((currentDocument() as CurrentFileDocument).rows.length === 1 ? "" : "s") + commentNote, "ok");

  if (active && handle) rememberLastFileHandle(handle);
  return true;
}

function tryResumeLastProject(): Promise<void> {
  if (!active || !ports.lastFile.permitted()) return Promise.resolve();
  return ports.opening.track(resumeLastProject);
}

async function resumeLastProject() {
  const handle = await loadLastFileHandle();
  if (!active || !ports.lastFile.permitted() || !handle) return;
  let perm;
  try {
    perm = await ports.files.permission(handle, { mode: "readwrite" });
    if (!active || !ports.lastFile.permitted()) return;
  } catch (e) {
    return;
  }
  if (perm === "granted") {
    try {
      await readResume(handle, ports.lastFile.permitted);
    } catch (e) {
      if (active && ports.lastFile.permitted()) showToast("Could not reopen " + (handle.name || "your last project") + ".", "warn");
    }
  } else if (perm === "prompt") {
    showResumeBanner(handle);
  }
}

function resumeFromHandle(handle: LocalFileReference | null | undefined, permitted: () => boolean = unconditional): Promise<boolean> {
  if (!active || !permitted() || ports.entry.before()) return Promise.resolve(false);
  return ports.opening.track(() => readResume(handle, permitted));
}

async function readResume(handle: LocalFileReference | null | undefined, asked: () => boolean) {
  const turn = await afterWritesTo(handle, { permitted: asked, notSaved: null });
  if (!active || !turn) return false;
  const { permitted } = turn;
  let file: LocalFileData;
  try {
    file = await ports.files.read(handle);
  } catch (e) {
    if (!active || !permitted()) return false;
    // why: only a vanished file is forgotten; a locked file or an unmounted drive may be back next launch
    if (handle && e && (e as Error).name === "NotFoundError") await ports.lastFile.forget(handle);
    if (!active || !permitted()) return false;
    throw e;
  }
  if (!active || !permitted()) return false;
  try {
    return await openProjectFile(file, handle, { resumed: true }, turn);
  } catch (e) {
    return false;
  }
}

function openLocalFile(): Promise<void> {
  if (!active || ports.entry.before()) return Promise.resolve();
  return ports.opening.track(chooseLocalFile);
}

async function openDesktopEntry(entry: Parameters<typeof makeDesktopHandle>[0] & { readonly id: string; readonly name: string }) {
  const unreadable = function () { if (active) showToast("Could not read " + entry.name + ".", "error"); };
  let r;
  try { r = await desktopPort().routeOpen({ kind: "file", fileId: entry.id }); }
  catch (e) { unreadable(); return; }
  if (!active || !r || r.where !== "this-tab") return;
  const desktopHandle = makeDesktopHandle(entry);
  const turn = await afterWritesTo(desktopHandle);
  if (!active) return;
  if (!turn) { desktopPort().openFailed(); return; }
  let desktopFile;
  try { desktopFile = await ports.files.read(desktopHandle); }
  catch (e) { desktopPort().openFailed(); unreadable(); return; }
  if (!active) return;
  let opened = false;
  try { opened = await openProjectFile(desktopFile, desktopHandle, null, turn); }
  finally { if (active && !opened) desktopPort().openFailed(); }
}

// why: false leaves the drop to the caller, for a file that has no path on disk
async function openDroppedFile(file: LocalFileData): Promise<boolean> {
  if (!active || !runningOnDesktop()) return false;
  if (ports.entry.before()) return true;
  return ports.opening.track(async () => {
    const entry = await desktopPort().openDroppedScript(file);
    if (!active || !entry) return false;
    await openDesktopEntry(entry);
    return true;
  });
}

async function chooseLocalFile() {
  if (runningOnDesktop()) {
    const entry = await desktopPort().openFileDialog();
    if (!active || !entry) return;
    await openDesktopEntry(entry);
    return;
  }
  if (ports.files.openPicker) {
    let handles: LocalFileHandle[];
    try {
      handles = await ports.files.openPicker({
        multiple: false,
        types: [{
          description: "Scripts and documents",
          accept: {
            "application/json": [".splitpage"],
            "text/html": [".html", ".htm"],
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [".docx"],
            "text/markdown": [".md"],
            "text/plain": [".txt"],
            "text/csv": [".csv"]
          }
        }]
      });
    } catch (err) {
      if (!active) return;
      if (err && (err as Error).name === "AbortError") return;
      ports.chooseFallback();
      return;
    }
    if (!active) return;
    const handle = handles[0];
    try {
      const turn = await afterWritesTo(handle);
      if (!active || !turn) return;
      const pickedFile = await ports.files.read(handle);
      if (!active) return;
      await openProjectFile(pickedFile, handle, null, turn);
    } catch (err) {
      if (active) showToast("Could not read " + (handle?.name || "that file") + ".", "error");
    }
    return;
  }
  if (active) ports.chooseFallback();
}

async function reloadFileFromDisk() {
  if (!reloadPermitted()) return;
  const conflict = fileConflicts().current();
  const permitted = () => active && fileConflicts().current() === conflict && reloadPermitted();
  const imported = importHome();
  if (!imported || !imported.handle) return;
  try {
    const importedFile = await ports.files.read(imported.handle);
    if (!permitted()) return;
    const opened = await loadFileIntoEditor(importedFile, imported.handle, { reload: true }, permitted);
    if (opened && active && conflict && fileConflicts().current() === conflict) fileConflicts().close();
  } catch (e) {
    if (active) showToast("Could not re-read that file.", "error");
  }
}

async function reloadProjectFromDisk() {
  if (!reloadPermitted()) return;
  const conflict = fileConflicts().current();
  const permitted = () => active && fileConflicts().current() === conflict && reloadPermitted();
  const file = fileHome();
  if (!file || !file.handle) return;
  try {
    const turn = await afterWritesTo(file.handle, { permitted, notSaved: null });
    if (!active || !turn) return;
    const projectFile = await ports.files.read(file.handle);
    if (!active) return;
    if (!turn.permitted()) return;
    const opened = await openProjectFile(projectFile, file.handle, { reload: true }, turn);
    if (opened && active && conflict && fileConflicts().current() === conflict) fileConflicts().close();
  } catch (e) {
    if (active) showToast("Could not re-read that file.", "error");
  }
}


  return { projectFileSource, tryResumeLastProject, resumeFromHandle, openLocalFile, openDroppedFile,reloadFileFromDisk, reloadProjectFromDisk, dispose: function () { active = false; endWaits(); busyReads.forEach(endBusy); busyReads.clear(); } };
}

export function createLocalFilesOwner(): LocalFilesOwner {
  let started: ReturnType<typeof startLocalFiles> | null = null;
  function running() {
    if (!started) throw new Error("The local files is not started yet");
    return started;
  }
  return {
    startLocalFiles: function (ports) {
      if (started) throw new Error("The owner is already started; stop it first");
      const mine = startLocalFiles(ports);
      started = mine;
      return function () { if (started === mine) { started = null; mine.dispose(); } };
    },
    projectFileSource: function (...args) {
      const mine = running();
      const source = mine.projectFileSource(...args);
      return { id: source.id, takes: function (...args) { if (started !== mine) throw new Error("The local files is not started yet"); return source.takes(...args); }, open: function (...args) { if (started !== mine) throw new Error("The local files is not started yet"); return source.open(...args); } };
    },
    tryResumeLastProject: function (...args) { return running().tryResumeLastProject(...args); },
    resumeFromHandle: function (...args) { return running().resumeFromHandle(...args); },
    openLocalFile: function (...args) { return running().openLocalFile(...args); },
    openDroppedFile: function (...args) { return running().openDroppedFile(...args); },
    reloadFileFromDisk: function (...args) { return running().reloadFileFromDisk(...args); },
    reloadProjectFromDisk: function (...args) { return running().reloadProjectFromDisk(...args); }
  };
}
