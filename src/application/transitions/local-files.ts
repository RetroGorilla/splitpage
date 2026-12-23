import { SCHEMA_VERSION } from "../../core/document/fields.ts";
import { cloneState } from "../../core/document/clone.ts";
import type { GalleryOverflow } from "../../core/document/gallery.ts";
import { fileKindFromName } from "../../../shared/file-names.ts";
import { galleryOverflowNotice } from "../effects/gallery-overflow.ts";
import type { OpenedProjectState } from "../formats/project-file-services.ts";
import { createAdoptionCompletion } from "../save/save-completion.ts";
import { NO_DESTINATION } from "./ports.ts";
import type { LocalFileOpening, LocalFilesOwner, LocalFilesOwnerPorts } from "./local-files-ports.ts";
import type { LocalFileData, LocalFileHandle, LocalFileReference } from "../files/local-file-access.ts";
import type { ImportedRow } from "../formats/import-formats.ts";
import type { SaveOutcome } from "../save/coordinator.ts";
import type { FileWriteInFlight } from "../save/save-state.ts";

type FileOptions = NonNullable<LocalFileOpening["options"]>;
type CurrentFileDocument = Pick<NonNullable<ReturnType<LocalFilesOwnerPorts["document"]["current"]>>, "comments" | "title" | "rows">;

interface OpeningTurn {
  readonly waited: boolean;
  readonly permitted: () => boolean;
}

const WRITE_WAIT_MS = 15000;

function startLocalFiles(ports: LocalFilesOwnerPorts) {
  let active = true;
  const busyReads = new Set<unknown>();
  const endWaits = new Set<() => void>();
  const waitedFor = new WeakMap<object, FileWriteInFlight["settled"]>();
  function finishRead(token: unknown) { if (busyReads.delete(token)) endBusy(token); }
  const currentDocument = ports.document.current;
  const { noteAbsorbedDirty, noteReload } = ports.session;
  const documentTransitions = function () { return ports.transitions; };
  const keepSnapshot = ports.history.keep;
  const completion = createAdoptionCompletion(ports);
  const unsavedChanges = ports.saves.unsaved;
  const fileConflicts = function () { return ports.conflicts; };
  const { setHome, fileHome, importHome } = ports.location;
  const { load: loadLastFileHandle, remember: rememberLastFileHandle } = ports.lastFile;
  const syncDocIdentity = ports.syncIdentity;
  const stampRow = ports.stamps.stampRow;
  const { begin: beginBusy, end: endBusy } = ports.notices.busy;
  const showToast = ports.notices.show;
  const resetProductionPanelState = ports.resetProductionPanel;
  const sidePanels = function () { return ports.panels; };
  const flushEdits = ports.undo.flush;
  const { detectTwoColumnFormat, parseImportRows, docxToRows, csvToRows, normalizeImportedRows, parseProjectFileState } = ports.imports;
  const sanitizeHtml = ports.text.sanitizeHtml;
  const showResumeBanner = ports.resumeNeeded;
  const runningOnDesktop = ports.desktop.running;
  const desktopPort = function () { return ports.desktop; };
  const makeDesktopHandle = ports.files.desktopHandle;
  const unconditional = function () { return true; };
  function openedBesides(handle: object): boolean {
    // why: another opening that waited for the same save already put this file on screen, so nothing was missed
    const open = (fileHome() ?? importHome())?.handle;
    return !!open && waitedFor.get(open) === waitedFor.get(handle);
  }
  function scriptUntouched(name: string, handle: object): () => boolean {
    ports.settleInput();
    const epoch = ports.session.epoch(), changes = ports.saves.changes();
    let told = false;
    return function () {
      if (ports.session.epoch() === epoch) {
        ports.settleInput();
        if (ports.saves.changes() === changes) return true;
      } else if (openedBesides(handle)) return false;
      if (!told) showToast(name + " was not opened again — the script on screen changed while it was being saved.", "warn");
      told = true;
      return false;
    };
  }
  async function writeTo(handle: object): Promise<FileWriteInFlight | null> {
    for (const write of ports.writes.inFlight()) if (await write.writes(handle)) return write;
    return null;
  }
  async function afterWritesTo(handle: LocalFileReference | null | undefined, permitted: () => boolean = unconditional): Promise<OpeningTurn | null> {
    if (!handle || !ports.writes.inFlight().length) return { waited: false, permitted };
    const name = handle.name || "That file";
    const untouched = scriptUntouched(name, handle);
    let write = await writeTo(handle);
    if (!active) return null;
    if (!write) return { waited: false, permitted };
    let giveUp: () => void = () => {};
    const late = new Promise<null>(function (resolve) { giveUp = function () { resolve(null); }; });
    const timer = ports.timers.start(giveUp, WRITE_WAIT_MS);
    const busy = beginBusy("Waiting for the save to finish…");
    busyReads.add(busy);
    endWaits.add(giveUp);
    try {
      while (write) {
        waitedFor.set(handle, write.settled);
        const outcome: SaveOutcome | null = await Promise.race([write.settled, late]);
        if (!active) return null;
        if (!outcome) {
          showToast(name + " is still being saved, so it was not opened again. Try again in a moment.", "warn");
          return null;
        }
        if (!untouched()) return null;
        if (outcome.kind === "failed" && write.ofLiveScript()) {
          showToast(name + " was not opened again — saving it failed, so the script on screen stays as it is.", "warn");
          return null;
        }
        write = await writeTo(handle);
        if (!active) return null;
      }
    } finally {
      ports.timers.stop(timer);
      endWaits.delete(giveUp);
      finishRead(busy);
    }
    return { waited: true, permitted: function () { return permitted() && untouched(); } };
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
        const parsed = opening.parsed;
        if (parsed) return adoptProjectState(parsed, opening.file, opening.handle || null, opening.options);
        return openProjectFile(opening.file, opening.handle || null, opening.options);
      });
    }
  };
}

async function openProjectFile(file: LocalFileData | null | undefined, handle: LocalFileReference | null | undefined, opts?: FileOptions | null, permitted: () => boolean = unconditional) {
  if (!active || ports.entry.before()) return false;
  opts = opts || {};
  const turn = await afterWritesTo(handle, permitted);
  if (!active || !turn) return false;
  if (turn.waited) {
    try {
      file = await ports.files.read(handle);
    } catch (e) {
      if (active && turn.permitted()) showToast("Could not read " + (handle?.name || "that file") + ".", "error");
      return false;
    }
    if (!active) return false;
  }
  permitted = turn.permitted;
  const parsed = await parseProjectFileState(file);
  if (!active) return false;
  if (!permitted()) return false;
  if (!parsed) return loadFileIntoEditor(file, handle, undefined, permitted, !!opts.reload);
  if (parsed.error === "unreadable") {
    showToast("Could not read " + (file as LocalFileData).name + ".", "error");
    return false;
  }
  if (parsed.error === "not-splitpage") {
    showToast((file as LocalFileData).name + " doesn't look like a Splitpage file.", "error");
    return false;
  }
  return adoptProjectState(parsed, file, handle, opts);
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
    ...(opts.reload && handle && fileHome()?.handle === handle ? { reload: true } : {}),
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
    (currentDocument() as CurrentFileDocument).rows.length + " row" + ((currentDocument() as CurrentFileDocument).rows.length === 1 ? "" : "s") + commentNote, "ok");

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

function resumeFromHandle(handle: LocalFileReference | null | undefined, permitted: () => boolean = unconditional): Promise<void> {
  if (!active || !permitted() || ports.entry.before()) return Promise.resolve();
  return ports.opening.track(() => readResume(handle, permitted));
}

async function readResume(handle: LocalFileReference | null | undefined, asked: () => boolean) {
  const turn = await afterWritesTo(handle, asked);
  if (!active || !turn) return;
  const { permitted } = turn;
  let file: LocalFileData;
  try {
    file = await ports.files.read(handle);
  } catch (e) {
    if (!active || !permitted()) return;
    // why: only a vanished file is forgotten; a locked file or an unmounted drive may be back next launch
    if (handle && e && (e as Error).name === "NotFoundError") await ports.lastFile.forget(handle);
    if (!active || !permitted()) return;
    throw e;
  }
  if (!active || !permitted()) return;
  try {
    await openProjectFile(file, handle, { resumed: true }, permitted);
  } catch (e) {
  }
}

async function loadFileIntoEditor(file: LocalFileData | null | undefined, handle: LocalFileReference | null | undefined, opts?: FileOptions, permitted: () => boolean = unconditional, reloadingProject = false): Promise<boolean> {
  if (!active) return false;
  opts = opts || {};
  let kind = fileKindFromName((file as LocalFileData).name);
  if (kind === "splitpage" || kind === "html") kind = null;
  if (!kind) { showToast("That file type isn't supported — try .docx, .md, .txt or .csv.", "warn"); return false; }

  let newRows: ImportedRow[] | undefined, newTitle: string | null = null;
  const readBusy = beginBusy("Reading " + (file as LocalFileData).name + "…");
  busyReads.add(readBusy);
  try {
    if (kind === "docx") {
      const parsed = await docxToRows(file as LocalFileData);
      if (!active) return false;
      newTitle = parsed.title;
      newRows = parsed.rows;
      if (!newRows.length && parsed.looseText) {
        const looseMode = detectTwoColumnFormat(parsed.looseText) ? "twocolumn" : "paragraph";
        newRows = normalizeImportedRows(parseImportRows(parsed.looseText, looseMode), sanitizeHtml);
      }
    } else if (kind === "csv") {
      const csvText = await ports.files.text(file as LocalFileData);
      if (!active) return false;
      newRows = csvToRows(csvText);
    } else {
      const text = await ports.files.text(file as LocalFileData);
      if (!active) return false;
      const mode = detectTwoColumnFormat(text) ? "twocolumn" : "paragraph";
      newRows = normalizeImportedRows(parseImportRows(text, mode), sanitizeHtml);
      const firstHeading = /^#\s+(.+)$/m.exec(text);
      // why: an anchor or a line break in someone else's Markdown heading is markup, not part of the title.
      if (firstHeading) newTitle = (firstHeading[1] as string).replace(/<\/?(?:a|b|br|code|em|i|img|kbd|s|span|strong|sub|sup|u)(?:\s[^>]*)?\/?>/gi, "").trim();
    }
  } catch (err) {
    if (!active) return false;
    let msg = "Could not read that file.";
    if (err && (err as Error).message === "no-decompression-stream") msg = "This browser can't unzip .docx files — try Chrome or Edge.";
    else if (err && ((err as Error).message === "not-a-zip" || (err as Error).message === "no-document-xml")) msg = "That doesn't look like a Word document.";
    showToast(msg, "error");
    return false;
  } finally {
    finishRead(readBusy);
  }

  if (!active) return false;
  if (!permitted()) return false;
  if (ports.entry.before()) return false;
  if (!newRows || !newRows.length) { showToast("No beats found in that file.", "warn"); return false; }


  newRows.forEach(stampRow);
  const openedTitle = newTitle || (file as LocalFileData).name.replace(/\.[^.]+$/, "");
  const galleryOverflow: GalleryOverflow[] = [];
  const reportOverflow = (overflow: GalleryOverflow) => { galleryOverflow.push(overflow); };
  if (opts.reload) {
    flushEdits();
    noteReload({ title: openedTitle, rows: newRows }, reportOverflow);
  }
  const importFields = {
    name: (file as LocalFileData).name,
    handle: handle || null,
    format: kind,
    inPlace: !!(handle && (handle as LocalFileHandle).createWritable),
    dirty: false,
    lastModified: (file as LocalFileData).lastModified || null,
    size: (file as LocalFileData).size || null
  };
  if (opts.reload) {
    setHome("import", importFields);
  } else {
    resetProductionPanelState();
    // why: a file's title is plain text. Without an origin, loading cuts words in angle brackets out of it.
    const origin = /<[^>]*>/.test(openedTitle) ? { titleOrigin: "user" } : {};
    documentTransitions().open({
      from: { raw: { schema: SCHEMA_VERSION, title: openedTitle, ...origin, rows: newRows, wordsPerMinute: ports.preferences.defaultWpm() } },
      ...(reloadingProject && handle && fileHome()?.handle === handle ? { replacedFile: true } : {}),
      reason: "loadFileIntoEditor: the imported document as it was just read",
      keep: "Before opening " + (file as LocalFileData).name,
      destination: NO_DESTINATION,
      writtenOut: false,
      onGalleryOverflow: reportOverflow
    });
  }
  if (!active) return true;
  const imported = importHome();

  noteAbsorbedDirty(opts.reload ? "reload" : "adopt");
  if (!active) return true;
  if (imported) completion.importOpened(imported);
  sidePanels().close("newtab-page");
  if (typeof syncDocIdentity === "function") syncDocIdentity();
  const overflow = galleryOverflowNotice(currentDocument(), galleryOverflow);
  if (overflow) showToast(overflow, "warn");
  else showToast(opts.reload
    ? "Reloaded " + (file as LocalFileData).name + " — " + newRows.length + " row" + (newRows.length === 1 ? "" : "s")
    : "Opened " + (file as LocalFileData).name + " — " + newRows.length + " row" + (newRows.length === 1 ? "" : "s") +
      " — as a new document", "ok");
  return true;
}

function openLocalFile(): Promise<void> {
  if (!active || ports.entry.before()) return Promise.resolve();
  return ports.opening.track(chooseLocalFile);
}

async function chooseLocalFile() {
  if (runningOnDesktop()) {
    const entry = await desktopPort().openFileDialog();
    if (!active || !entry) return;
    const r = await desktopPort().routeOpen({ kind: "file", fileId: entry.id });
    if (!active || !r || r.where !== "this-tab") return;
    const desktopHandle = makeDesktopHandle(entry);
    const turn = await afterWritesTo(desktopHandle);
    if (!active) return;
    if (!turn) { desktopPort().openFailed(); return; }
    let desktopFile;
    try { desktopFile = await ports.files.read(desktopHandle); }
    catch (e) { desktopPort().openFailed(); throw e; }
    if (!active) return;
    let opened = false;
    try { opened = await openProjectFile(desktopFile, desktopHandle, null, turn.permitted); }
    finally { if (active && !opened) desktopPort().openFailed(); }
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
      await openProjectFile(pickedFile, handle, null, turn.permitted);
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
  try {
    keepSnapshot("Before reloading " + imported.name + " from disk");
    const importedFile = await ports.files.read(imported.handle);
    if (!active) return;
    if (!reloadPermitted()) return;
    await loadFileIntoEditor(importedFile, imported.handle, { reload: true }, reloadPermitted);
  } catch (e) {
    if (active) showToast("Could not re-read that file.", "error");
  }
}

async function reloadProjectFromDisk() {
  if (!reloadPermitted()) return;
  fileConflicts().close();
  const file = fileHome();
  if (!file || !file.handle) return;
  try {
    const turn = await afterWritesTo(file.handle, reloadPermitted);
    if (!active || !turn) return;
    const projectFile = await ports.files.read(file.handle);
    if (!active) return;
    if (!turn.permitted()) return;
    await openProjectFile(projectFile, file.handle, { reload: true }, turn.permitted);
  } catch (e) {
    if (active) showToast("Could not re-read that file.", "error");
  }
}


  return { projectFileSource, tryResumeLastProject, resumeFromHandle, openLocalFile, reloadFileFromDisk, reloadProjectFromDisk, dispose: function () { active = false; endWaits.forEach(function (end) { end(); }); busyReads.forEach(endBusy); busyReads.clear(); } };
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
    reloadFileFromDisk: function (...args) { return running().reloadFileFromDisk(...args); },
    reloadProjectFromDisk: function (...args) { return running().reloadProjectFromDisk(...args); }
  };
}
