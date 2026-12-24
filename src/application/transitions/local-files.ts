import { cloneState } from "../../core/document/clone.ts";
import { galleryOverflowNotice } from "../effects/gallery-overflow.ts";
import type { OpenedProjectState } from "../formats/project-file-services.ts";
import { createAdoptionCompletion } from "../save/save-completion.ts";
import { createFileImport } from "./file-import.ts";
import { OPENING_ASKED, createOpeningWaits, createReadNotices } from "./opening-waits.ts";
import type { OpeningAsk } from "./opening-waits.ts";
import type { LocalFileOpening, LocalFilesOwner, LocalFilesOwnerPorts } from "./local-files-ports.ts";
import type { LocalFileData, LocalFileHandle, LocalFileReference } from "../files/local-file-access.ts";
import type { OpeningTicket } from "./ports.ts";

type FileOptions = NonNullable<LocalFileOpening["options"]>;
type CurrentFileDocument = Pick<NonNullable<ReturnType<LocalFilesOwnerPorts["document"]["current"]>>, "comments" | "title" | "rows">;

function startLocalFiles(ports: LocalFilesOwnerPorts) {
  let active = true;
  const { begin: reading, end: endReads } = createReadNotices(ports.notices.busy);
  const currentDocument = ports.document.current;
  const documentTransitions = function () { return ports.transitions; };
  const keepSnapshot = ports.history.keep;
  const completion = createAdoptionCompletion(ports);
  const unsavedChanges = ports.saves.unsaved;
  const fileConflicts = function () { return ports.conflicts; };
  const { fileHome, importHome } = ports.location;
  const { load: loadLastFileHandle, remember: rememberLastFileHandle } = ports.lastFile;
  const showToast = ports.notices.show;
  const resetProductionPanelState = ports.resetProductionPanel;
  const sidePanels = function () { return ports.panels; };
  const { parseProjectFileState } = ports.imports;
  const showResumeBanner = ports.resumeNeeded;
  const runningOnDesktop = ports.desktop.running;
  const desktopPort = function () { return ports.desktop; };
  const makeDesktopHandle = ports.files.desktopHandle;
  const unconditional = function () { return true; };
  const loadFileIntoEditor = createFileImport(ports, { active: () => active, reading, completion });
  const { afterWritesTo, watchRead, end: endWaits } = createOpeningWaits(ports, { active: () => active, reading });
  const beginOpening = ports.opening.ticket;
  function admit(ticket: OpeningTicket, reload = false): boolean {
    if (!active) return false;
    const refusal = ticket.check(reload);
    if (refusal === "edited") showToast("The file was not reloaded because the script changed while it was being read. Your edits are still here.", "warn");
    return refusal === null;
  }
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
        const ticket = opening.ticket ?? beginOpening();
        const parsed = opening.parsed;
        if (parsed) return admit(ticket, !!opening.options?.reload) && adoptProjectState(parsed, opening.file, opening.handle || null, opening.options);
        return openProjectFile(ticket, opening.read ?? opening.file, opening.handle || null, opening.options);
      });
    }
  };
}

async function openProjectFile(ticket: OpeningTicket, input: LocalFileData | null | undefined | (() => Promise<LocalFileData | null>), handle: LocalFileReference | null | undefined, opts?: FileOptions | null, asked: OpeningAsk = OPENING_ASKED) {
  if (!active || ports.entry.before()) return false;
  opts = opts || {};
  const readingNow = () => active && !ticket.signal.aborted;
  const permitted = () => asked.permitted() && admit(ticket, !!opts?.reload);
  const admission = { signal: ticket.signal, permitted };
  let file = typeof input === "function" ? undefined : input;
  let parsed: Awaited<ReturnType<typeof parseProjectFileState>>, again = false;
  for (;;) {
    const turn = await afterWritesTo(handle, asked);
    if (!readingNow() || !turn) return false;
    asked = turn;
    const read = watchRead(handle);
    try {
      if (!again && typeof input === "function") {
        file = await input();
        if (!file || !readingNow() || !asked.permitted() || ports.entry.before()) return false;
      } else if (turn.waited || again) {
        try {
          file = await ports.files.read(handle);
        } catch (e) {
          if (active && asked.permitted()) showToast("Could not read " + (handle?.name || "that file") + ".", "error");
          return false;
        }
        if (!active) return false;
      }
      if (!readingNow()) return false;
      const finish = reading("Reading script…", ticket.signal);
      try { parsed = await parseProjectFileState(file, handle, readingNow, admission); }
      finally { finish(); }
      if (!readingNow() || parsed?.error === "cancelled") return false;
      const written = read.written();
      if (!written) break;
      again = await written;
      if (!readingNow()) return false;
      if (!again) break;
    } finally {
      read.end();
    }
  }
  if (!permitted()) return false;
  const notSaved = unsavedChanges() ? asked.notSaved : null;
  const replaced = function (opened: boolean): boolean {
    if (opened && active && notSaved) showToast(notSaved, "warn");
    return opened;
  };
  if (!parsed) return replaced(await loadFileIntoEditor(file, handle, undefined, permitted, !!opts.reload));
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
  return ports.opening.track(() => resumeLastProject(beginOpening()));
}

async function resumeLastProject(ticket: OpeningTicket) {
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
      await readResume(ticket, handle, ports.lastFile.permitted);
    } catch (e) {
      if (active && ports.lastFile.permitted()) showToast("Could not reopen " + (handle.name || "your last project") + ".", "warn");
    }
  } else if (perm === "prompt" && admit(ticket)) {
    showResumeBanner(handle);
  }
}

function resumeFromHandle(handle: LocalFileReference | null | undefined, permitted: () => boolean = unconditional): Promise<void> {
  if (!active || !permitted() || ports.entry.before()) return Promise.resolve();
  return ports.opening.track(() => readResume(beginOpening(), handle, permitted));
}

async function readResume(ticket: OpeningTicket, handle: LocalFileReference | null | undefined, permitted: () => boolean) {
  let readFailed = false;
  const read = async () => {
    try { return await ports.files.read(handle); }
    catch (error) {
      if (!admit(ticket) || !permitted()) return null;
      // why: only a vanished file is forgotten; a locked file or an unmounted drive may be back next launch
      if (handle && (error as Error)?.name === "NotFoundError") await ports.lastFile.forget(handle);
      if (!admit(ticket) || !permitted()) return null;
      readFailed = true;
      throw error;
    }
  };
  try { await openProjectFile(ticket, read, handle, { resumed: true }, { permitted, notSaved: null }); }
  catch (error) { if (readFailed) throw error; }
}

function openLocalFile(): Promise<void> {
  if (!active || ports.entry.before()) return Promise.resolve();
  return ports.opening.track(() => chooseLocalFile(beginOpening()));
}

async function openDesktopEntry(ticket: OpeningTicket, entry: Parameters<typeof makeDesktopHandle>[0] & { readonly id: string; readonly name: string }) {
  if (ticket.signal.aborted) return;
  const unreadable = function () { if (active) showToast("Could not read " + entry.name + ".", "error"); };
  let r;
  try { r = await desktopPort().routeOpen({ kind: "file", fileId: entry.id }); }
  catch (e) { unreadable(); return; }
  if (!active || !r || r.where !== "this-tab") return;
  const desktopHandle = makeDesktopHandle(entry);
  const read = async () => {
    try { return await ports.files.read(desktopHandle); }
    catch { unreadable(); return null; }
  };
  let opened = false;
  try { opened = await openProjectFile(ticket, read, desktopHandle); }
  finally { if (active && !opened) desktopPort().openFailed(); }
}

// why: false leaves the drop to the caller, for a file that has no path on disk
async function openDroppedFile(file: LocalFileData): Promise<boolean> {
  if (!active || !runningOnDesktop()) return false;
  if (ports.entry.before()) return true;
  return ports.opening.track(async () => {
    const ticket = beginOpening();
    const entry = await desktopPort().openDroppedScript(file);
    if (!active || !entry) return false;
    await openDesktopEntry(ticket, entry);
    return true;
  });
}

async function chooseLocalFile(ticket: OpeningTicket) {
  if (runningOnDesktop()) {
    const entry = await desktopPort().openFileDialog();
    if (!active || !entry) return;
    await openDesktopEntry(ticket, entry);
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
      await openProjectFile(ticket, () => ports.files.read(handle), handle);
    } catch (err) {
      if (active) showToast("Could not read " + (handle?.name || "that file") + ".", "error");
    }
    return;
  }
  if (active) ports.chooseFallback();
}

async function reloadFileFromDisk() {
  if (!reloadPermitted()) return;
  fileConflicts().close();
  const imported = importHome();
  if (!imported || !imported.handle) return;
  const ticket = beginOpening();
  try {
    keepSnapshot("Before reloading " + imported.name + " from disk");
    const importedFile = await ports.files.read(imported.handle);
    if (!active) return;
    if (!reloadPermitted()) return;
    await loadFileIntoEditor(importedFile, imported.handle, { reload: true }, () => reloadPermitted() && admit(ticket, true));
  } catch (e) {
    if (active) showToast("Could not re-read that file.", "error");
  }
}

async function reloadProjectFromDisk() {
  if (!reloadPermitted()) return;
  fileConflicts().close();
  const file = fileHome();
  if (!file || !file.handle) return;
  const ticket = beginOpening();
  try {
    await openProjectFile(ticket, () => ports.files.read(file.handle), file.handle, { reload: true }, { permitted: reloadPermitted, notSaved: null });
  } catch (e) {
    if (active) showToast("Could not re-read that file.", "error");
  }
}


  return { projectFileSource, tryResumeLastProject, resumeFromHandle, openLocalFile, openDroppedFile,reloadFileFromDisk, reloadProjectFromDisk, dispose: function () { active = false; endWaits(); endReads(); } };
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
