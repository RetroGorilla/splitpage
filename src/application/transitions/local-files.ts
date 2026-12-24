import { cloneState } from "../../core/document/clone.ts";
import { galleryOverflowNotice } from "../effects/gallery-overflow.ts";
import type { OpenedProjectState } from "../formats/project-file-services.ts";
import { createAdoptionCompletion } from "../save/save-completion.ts";
import { createFileImport } from "./file-import.ts";
import { OPENING_ASKED, createOpeningWaits, createProjectRead, createReadNotices } from "./opening-waits.ts";
import type { OpeningAsk } from "./opening-waits.ts";
import type { LocalFileOpening, LocalFilesOwner, LocalFilesOwnerPorts } from "./local-files-ports.ts";
import type { LocalFileData, LocalFileHandle, LocalFileReference } from "../files/local-file-access.ts";
import type { OpeningProtection } from "./ports.ts";

type FileOptions = NonNullable<LocalFileOpening["options"]>;

function startLocalFiles(ports: LocalFilesOwnerPorts) {
  let active = true;
  const { begin: reading, end: endReads } = createReadNotices(ports.notices.busy);
  const completion = createAdoptionCompletion(ports);
  const loadFileIntoEditor = createFileImport(ports, { active: () => active, reading, completion });
  const { afterWritesTo, watchRead, end: endWaits } = createOpeningWaits(ports, { active: () => active, reading });
  function reloadUnchanged(protection: OpeningProtection): boolean {
    const refusal = protection();
    if (refusal === "edited") ports.notices.show("The file was not reloaded because the script changed while it was being read. Your edits are still here.", "warn");
    return refusal === null;
  }
  function reopenUnchanged(name: string, protection: OpeningProtection): boolean {
    const refusal = protection();
    if (refusal === "edited" || refusal && ports.saves.unsaved())
      ports.notices.show(name + " was not opened again — the script on screen changed while it was being read. Your edits are still here.", "warn");
    return refusal === null;
  }
  function reloadPermitted(): boolean {
    const can = ports.capability.reload();
    if (can.allowed) return true;
    ports.notices.show(can.reason, "warn");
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
        return openProjectFile(opening.read ?? opening.file, opening.handle || null, opening.options, OPENING_ASKED, opening.protection);
      });
    }
  };
}

async function openProjectFile(input: LocalFileData | null | undefined | (() => Promise<LocalFileData | null>), handle: LocalFileReference | null | undefined, opts?: FileOptions | null, asked: OpeningAsk = OPENING_ASKED, asBefore?: OpeningProtection) {
  if (!active || ports.entry.before()) return false;
  opts = opts || {};
  let protection = asBefore ?? ports.opening.protect();
  const reload = !!opts.reload;
  let reopening = false;
  const { current: readingNow, parse, admit } = createProjectRead(ports, { active: () => active, reading }, opts.automatic);
  const unchanged = () => reload ? reloadUnchanged(protection) : !reopening || reopenUnchanged(file?.name || handle?.name || "That file", protection);
  const permitted = () => readingNow() && asked.permitted() && unchanged();
  let file = typeof input === "function" ? undefined : input;
  let parsed: Awaited<ReturnType<typeof parse>>["parsed"], again = false;
  for (;;) {
    const turn = await afterWritesTo(handle, asked);
    if (!readingNow() || !turn) return false;
    asked = turn;
    if (!reload && handle && (again || turn.waited || typeof input === "function")) {
      const fresh = ports.opening.protect();
      // why: the file is read after this, so it already holds every word that was saved
      if (!ports.saves.unsaved()) protection = fresh;
    }
    const read = watchRead(handle);
    try {
      if (!again && typeof input === "function") {
        file = await input();
        if (!file || !readingNow() || !asked.permitted() || ports.entry.before()) return false;
      } else if (turn.waited || again) {
        try {
          file = await ports.files.read(handle);
        } catch (e) {
          if (active && asked.permitted()) ports.notices.show("Could not read " + (handle?.name || "that file") + ".", "error");
          return false;
        }
        if (!active) return false;
      }
      if (!readingNow()) return false;
      ({ parsed, again } = await parse(file, handle, read.written, permitted));
      if (again && readingNow()) continue;
      if (!readingNow() || parsed?.error === "cancelled") return false;
      reopening = !reload && !parsed?.error && await ports.isOpen(handle, parsed?.state?.docId ?? null);
      if (!readingNow()) return false;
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
  if (parsed?.error === "unreadable") {
    ports.notices.show("Could not read " + (file as LocalFileData).name + ".", "error");
    return false;
  }
  if (parsed?.error === "not-splitpage") {
    ports.notices.show((file as LocalFileData).name + " doesn't look like a Splitpage file.", "error");
    return false;
  }
  const notSaved = ports.saves.unsaved() ? asked.notSaved : null;
  const opened = parsed ? adoptProjectState(parsed, file, handle, opts) : await loadFileIntoEditor(file, handle, opts.resumed ? { resumed: true } : undefined, { current: readingNow, admit, permitted }, reload);
  if (opened && active && notSaved) ports.notices.show(notSaved, "warn");
  return opened;
}

function adoptProjectState(project: OpenedProjectState, file: LocalFileData | null | undefined, handle: LocalFileReference | null | undefined, opts?: FileOptions | null) {
  if (!active) return false;
  if (ports.entry.before()) return false;
  opts = opts || {};
  if ((opts.resumed || opts.reload) && ports.settleInput() === false) return false;
  ports.panels.close("newtab-page");

  const { state: newState, kind } = project;
  ports.resetProductionPanel();
  ports.transitions.open({
    from: { document: newState },
    reason: "adoptProjectState: the project file as it was just read",
    keep: opts.skipSnapshot || (opts.resumed && !ports.saves.unsaved()) ? undefined : "Before opening " + (file as LocalFileData).name,
    ...(opts.reload && handle && ports.location.fileHome()?.handle === handle ? { reload: true } : {}), anotherFile: !!project.copyBeside && project.copyBeside === ports.location.fileHome(),
    destination: { kind: "file", fields: { handle: handle || null, format: kind, lastModified: (file as LocalFileData).lastModified || null,
                                           name: (file as LocalFileData).name, diskBase: cloneState(newState) } },
    writtenOut: true
  });

  if (!active) return false;
  completion.projectOpened();
  if (!active) return false;
  const current = ports.document.current();
  if (!current) return false;
  const comments = current.comments.length;
  const commentNote = comments ? ", " + comments + " comment" + (comments === 1 ? "" : "s") : "";
  const overflow = galleryOverflowNotice(current, project.galleryOverflow ?? []);
  if (overflow) ports.notices.show(overflow, "warn");
  else if (!opts.silent) ports.notices.show((opts.resumed ? "Resumed " : "Opened ") + (current.title || (file as LocalFileData).name) + " — " +
    current.rows.length + " beat" + (current.rows.length === 1 ? "" : "s") + commentNote, "ok");

  if (active && handle) ports.lastFile.remember(handle);
  return true;
}

function tryResumeLastProject(): Promise<void> {
  if (!active || !ports.lastFile.permitted()) return Promise.resolve();
  return ports.opening.track(resumeLastProject);
}

async function resumeLastProject() {
  const protect = ports.opening.protect("automatic");
  const permitted = () => ports.lastFile.permitted() && protect() !== "superseded";
  const handle = await ports.lastFile.load();
  if (!active || !permitted() || !handle) return;
  let perm;
  try {
    perm = await ports.files.permission(handle, { mode: "readwrite" });
    if (!active || !permitted()) return;
  } catch (e) {
    return;
  }
  if (perm === "granted") {
    try {
      await readResume(handle, permitted, true);
    } catch (e) {
      if (active && permitted()) ports.notices.show("Could not reopen " + (handle.name || "your last project") + ".", "warn");
    }
  } else if (perm === "prompt") {
    ports.resumeNeeded(handle);
  }
}

function resumeFromHandle(handle: LocalFileReference | null | undefined, permitted: () => boolean = () => true): Promise<boolean> {
  if (!active || !permitted() || ports.entry.before()) return Promise.resolve(false);
  return ports.opening.track(() => readResume(handle, permitted));
}

async function readResume(handle: LocalFileReference | null | undefined, permitted: () => boolean, automatic = false) {
  let readFailed = false;
  const read = async () => {
    try { return await ports.files.read(handle); }
    catch (error) {
      if (!active || !permitted()) return null;
      // why: only a vanished file is forgotten; a locked file or an unmounted drive may be back next launch
      if (handle && (error as Error)?.name === "NotFoundError") await ports.lastFile.forget(handle);
      if (!active || !permitted()) return null;
      readFailed = true;
      throw error;
    }
  };
  try { return await openProjectFile(read, handle, { resumed: true, automatic }, { permitted, notSaved: null }); }
  catch (error) {
    if (readFailed) throw error;
    return false;
  }
}

function openLocalFile(): Promise<void> {
  if (!active || ports.entry.before()) return Promise.resolve();
  return ports.opening.track(chooseLocalFile);
}

async function openDesktopEntry(entry: Parameters<typeof ports.files.desktopHandle>[0] & { readonly id: string; readonly name: string }, protection = ports.opening.protect()) {
  const unreadable = function () { if (active) ports.notices.show("Could not read " + entry.name + ".", "error"); };
  let r;
  try { r = await ports.desktop.routeOpen({ kind: "file", fileId: entry.id }); }
  catch (e) { unreadable(); return; }
  if (!active || !r || r.where !== "this-tab") return;
  const desktopHandle = ports.files.desktopHandle(entry);
  const read = async () => {
    try { return await ports.files.read(desktopHandle); }
    catch { unreadable(); return null; }
  };
  let opened = false;
  try { opened = await openProjectFile(read, desktopHandle, null, OPENING_ASKED, protection); }
  finally { if (active && !opened) ports.desktop.openFailed(); }
}

// why: false leaves the drop to the caller, for a file that has no path on disk
async function openDroppedFile(file: LocalFileData): Promise<boolean> {
  if (!active || !ports.desktop.running()) return false;
  if (ports.entry.before()) return true;
  return ports.opening.track(async () => {
    const protection = ports.opening.protect();
    const entry = await ports.desktop.openDroppedScript(file);
    if (!active || !entry) return false;
    await openDesktopEntry(entry, protection);
    return true;
  });
}

async function chooseLocalFile() {
  if (ports.desktop.running()) {
    const entry = await ports.desktop.openFileDialog();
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
      await openProjectFile(() => ports.files.read(handle), handle);
    } catch (err) {
      if (active) ports.notices.show("Could not read " + (handle?.name || "that file") + ".", "error");
    }
    return;
  }
  if (active) ports.chooseFallback();
}

async function reloadFileFromDisk() {
  if (!reloadPermitted()) return;
  const conflict = ports.conflicts.current();
  const permitted = () => active && ports.conflicts.current() === conflict && reloadPermitted();
  const imported = ports.location.importHome();
  if (!imported || !imported.handle) return;
  const protection = ports.opening.protect();
  try {
    const importedFile = await ports.files.read(imported.handle);
    if (!permitted()) return;
    const opened = await loadFileIntoEditor(importedFile, imported.handle, { reload: true }, { ...createProjectRead(ports, { active: () => active, reading }), permitted: () => permitted() && reloadUnchanged(protection) });
    if (opened && active && conflict && ports.conflicts.current() === conflict) ports.conflicts.close();
  } catch (e) {
    if (active) ports.notices.show("Could not re-read that file.", "error");
  }
}

async function reloadProjectFromDisk() {
  if (!reloadPermitted()) return;
  const conflict = ports.conflicts.current();
  const permitted = () => active && ports.conflicts.current() === conflict && reloadPermitted();
  const file = ports.location.fileHome();
  if (!file || !file.handle) return;
  try {
    const opened = await openProjectFile(() => ports.files.read(file.handle), file.handle, { reload: true }, { permitted, notSaved: null });
    if (opened && active && conflict && ports.conflicts.current() === conflict) ports.conflicts.close();
  } catch (e) {
    if (active) ports.notices.show("Could not re-read that file.", "error");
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
