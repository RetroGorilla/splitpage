import type { ValidatedDocument } from "../../core/document/validated.ts";
import { refsIn } from "../../../shared/blob-policy.ts";
import { autoSaveWhere } from "./autosave.ts";
import { createSaveCompletion } from "./save-completion.ts";
import { cloneState } from "../../core/document/clone.ts";
import { fileKindFromName } from "../../../shared/file-names.ts";
import { slugify } from "../../../shared/text.ts";
import { fileTitleChange } from "../../core/document/file-title.ts";
import type { FileTitleChange } from "../../core/document/file-title.ts";
import { deepFreeze } from "../../core/document/freeze.ts";
import { pathVideoLinks } from "../../core/document/gallery.ts";
import type { BundledPathLink } from "../../core/document/gallery.ts";
import type { ExportCaptureOptions, ExportDocument } from "../../core/document/export-document.ts";
import type { NoticeKind } from "../effects/ports.ts";
import type { FileSaveCheck } from "../files/local-file-access.ts";
import type { DeliverOptions } from "../files/file-delivery.ts";
import type { Home, HomeFields } from "../location/document-location.ts";
import type { DocumentView } from "../session/document-session.ts";
import type { Capability } from "../session/ports.ts";
import type { Operations } from "../session/operation.ts";
import type { AutoSaveChange } from "./autosave.ts";
import type { DestinationKey, LastWords, PickedWrite, SaveJob, SaveLanding, WriterResult } from "./coordinator.ts";
import type { SaveDestination } from "./destinations.ts";
import { FILE_CHANGED, previousNotSaved, previousStillSaving, replacedBeforeSaved } from "./file-conflict.ts";
import { saveFailureReason } from "./save-failure.ts";
import type { LandedWrite, SaveCompletion } from "./save-completion.ts";
import type { NotSavedReason } from "../recovery/not-saved-offer.ts";
import type { BundleSaveWindow, FileSaveDialogs, FileSaveHandle, FileSavePorts, FileSaveRequest, FileSaveTarget, FileSavingMount, FileSavingPorts } from "./file-saving-ports.ts";
import type { AutoSaveTarget } from "./status.ts";

interface WriteOptions {
  readonly saveAs?: boolean;
  readonly auto?: boolean;
  readonly force?: boolean;
}

type FileSavingBaseline = NonNullable<Home["diskBase"]>;
type FileSavingCompletion = SaveCompletion<FileSavingBaseline, ValidatedDocument>;

let ports: FileSavingPorts | null = null;
let completion: FileSavingCompletion | null = null;

interface SetAsideLanding {
  readonly landed: LandedWrite<FileSavingBaseline>;
  readonly published: ValidatedDocument;
}

// why: a home whose script was left stays as it was, but a failed join puts it back, and its next Save needs this stamp
let setAside: WeakMap<Home, SetAsideLanding> | null = null;

function recordLateLanding(landed: LandedWrite<FileSavingBaseline>, published: ValidatedDocument): void {
  if (currentHome() !== landed.home) setAside?.set(landed.home, { landed, published });
  else if (currentSavePermitted()) {
    // why: a stamp set aside earlier is older than this one, and the next Save would put it back
    setAside?.delete(landed.home);
    mountedCompletion().recordLanding(landed, published);
  }
}

function applySetAside(home: Home): void {
  const late = setAside?.get(home);
  if (!late) return;
  setAside?.delete(home);
  mountedCompletion().recordLanding(late.landed, late.published);
}

function mountedPorts(): FileSavingPorts {
  if (!ports) throw new Error("The file saving is not started yet");
  return ports;
}

function mountedCompletion(): FileSavingCompletion {
  if (!completion) throw new Error("The file saving is not started yet");
  return completion;
}

function mintDocId(): string { return mountedPorts().ids.docId(); }
function nowIso(): string { return mountedPorts().clock.nowIso(); }
function currentDocument(): DocumentView | null { return mountedPorts().document.current(); }
function documentEpoch(): number { return mountedPorts().document.epoch(); }
function documentLocation(): FileSavingPorts["location"] { return mountedPorts().location; }
function currentHome(): Home { return mountedPorts().location.home(); }
function fileHome(): Home | null { return mountedPorts().location.fileHome(); }
// why: a file opened through the file input or a drop has a name but no handle, so nothing can be written back to it
function writableHome(): Home | null {
  const home = fileHome();
  return home?.handle ? home : null;
}
function setHome(kind: string, fields?: HomeFields | null): Home { return mountedPorts().location.setHome(kind, fields); }
function rememberLastFileHandle(handle: FileSaveHandle): Promise<void> { return mountedPorts().lastFile.remember(handle); }
function ensureBytes(shas: readonly string[]): Promise<unknown> { return mountedPorts().pictures.ensureBytes(shas); }
function captureExportDocument(opts?: ExportCaptureOptions | null): ExportDocument { return mountedPorts().exports.captureExportDocument(opts); }
function buildSplitpageFile(doc: ExportDocument, livePictures?: readonly string[]): string { return mountedPorts().formats.buildSplitpage(doc, livePictures); }
function buildMarkdownProject(doc: ExportDocument, livePictures?: readonly string[]): string { return mountedPorts().formats.buildMarkdown(doc, livePictures); }
function fileImagesMissing(doc: ExportDocument): readonly string[] { return mountedPorts().formats.imagesMissing(doc); }
function saveDialogs(suggestedName: string, beside?: unknown): FileSaveDialogs { return mountedPorts().files.dialogs(suggestedName, beside); }
function copyName(name: string): string {
  return name.replace(/\.[^.]*$/, "") + " copy" + (fileKindFromName(name) === "splitpage" ? ".splitpage" : ".md");
}
function pickTarget(dialogs: FileSaveDialogs): Promise<FileSaveTarget | { readonly kind: "cancelled" }> { return mountedPorts().files.pick(dialogs); }
function existingTarget(handle: FileSaveHandle): FileSaveTarget { return mountedPorts().files.existing(handle); }
function checkFileConflict(...args: Parameters<FileSavingPorts["files"]["checkConflict"]>): ReturnType<FileSavingPorts["files"]["checkConflict"]> { return mountedPorts().files.checkConflict(...args); }
function writeToHandle(...args: Parameters<FileSavingPorts["files"]["write"]>): ReturnType<FileSavingPorts["files"]["write"]> { return mountedPorts().files.write(...args); }
function holdsWrite(handle: FileSaveHandle, body: string, lastModified: number | null): Promise<boolean> { return mountedPorts().files.holds(handle, body, lastModified); }
function sameFile(a: FileSaveHandle, b: FileSaveHandle): Promise<boolean> { return mountedPorts().files.same(a, b); }
async function readFingerprint(handle: FileSaveHandle, matching?: string): Promise<string> {
  const { fingerprint } = mountedPorts().files;
  const first = await fingerprint(handle, matching);
  return first === "unknown" ? fingerprint(handle, matching) : first;
}
async function pickedContentsChanged(handle: FileSaveHandle, picked: string): Promise<boolean> {
  if (picked === "unknown") return true;
  const now = await readFingerprint(handle, picked);
  return now === "unknown" || now.slice(now.indexOf(":") + 1) !== picked.slice(picked.indexOf(":") + 1);
}
interface PickedDestination extends PickedWrite {
  readonly kind: "file";
  readonly handle: FileSaveHandle;
  closing: boolean;
}

// why: a picked write gives way to a file opened since the pick, so a save in place waits for it only once it closes
async function earlierWritesTo(handle: FileSaveHandle, mine: PickedDestination | Home): Promise<void> {
  for (const write of mountedPorts().saves.writing()) {
    const other = write.identity as PickedDestination | Home;
    if (other === mine || ("closing" in other && !("closing" in mine) && !other.closing)) continue;
    if (await sameFile(handle, other.handle as FileSaveHandle)) await write.settled;
  }
}
async function savingInPlaceTo(handle: FileSaveHandle): Promise<boolean> {
  for (const { identity } of mountedPorts().saves.writing()) {
    if (!("closing" in (identity as object)) && await sameFile(handle, (identity as Home).handle as FileSaveHandle)) return true;
  }
  return false;
}
async function writesOwnFile(handle: FileSaveHandle, home: Home): Promise<boolean> {
  return !!home.handle && sameFile(handle, home.handle as FileSaveHandle);
}
function isAbort(error: unknown): boolean { return mountedPorts().files.isAbort(error); }
function deliverFile(filename: string, data: unknown, opts?: DeliverOptions | null): Promise<boolean> { return mountedPorts().delivery.deliver(filename, data, opts); }
function autoSavePolicy(): ReturnType<FileSavingPorts["saves"]["policy"]> { return mountedPorts().saves.policy(); }
function haltAutoSave(reason: string): void { return mountedPorts().saves.halt(reason); }
function resumeAutoSave(): void { return mountedPorts().saves.resume(); }
function saveChanges(): number { return mountedPorts().saves.changes(); }
function showToast(message: string, kind?: NoticeKind, sticky?: boolean): unknown { return mountedPorts().notices.show(message, kind, sticky); }
function currentSavePermitted(report = true): boolean {
  const can = mountedPorts().capability.saveDestinations();
  if (can.allowed) return true;
  if (report) showToast(can.reason, "warn");
  return false;
}
function warnImagesLeftOut(count: number, name: string): void { return mountedPorts().notices.imagesLeftOut(count, name); }
function getEditorName(): string { return mountedPorts().preferences.editorName(); }
function preferences(): FileSavingPorts["preferences"] { return mountedPorts().preferences; }

const SAVED: WriterResult = Object.freeze({ kind: "saved" });
const CANCELLED: WriterResult = Object.freeze({ kind: "cancelled" });
const FAILED: WriterResult = Object.freeze({ kind: "failed" });
const CONFLICTED: WriterResult = Object.freeze({ kind: "refused", reason: "The file changed on disk since it was opened" });
const LEFT_EXTRA_WAITS = 9;

interface PickedFile {
  readonly handle: FileSaveHandle;
  readonly format: string;
}

function publishHome(job: SaveJob<FileSaveRequest>, picked: PickedFile): Home {
  const home = setHome("file", { handle: picked.handle, format: picked.format, name: picked.handle.name });
  job.moved();
  return home;
}

function landedSave(job: SaveJob<FileSaveRequest>, captured: ExportDocument, published: ValidatedDocument, forkDocId: string | null, docIdAtSave: string, seqAtSave: number, epochAtSave: number, landed: () => LandedWrite<FileSavingBaseline> | null, naming: FileTitleChange | null,
  links: readonly BundledPathLink[] | null = null, retargeted = false, late: LandedWrite<FileSavingBaseline> | null = null, publish: (() => void) | null = null): SaveLanding {
  return {
    current: function () {
      publish?.();
      mountedCompletion().confirmWrite({ captured, published, forkDocId, docIdAtSave, seqAtSave, landed: landed(), naming, links, retargeted });
      if (forkDocId) job.moved();
      mountedPorts().copies.saved(docIdAtSave, seqAtSave, epochAtSave);
    },
    obsolete: function () {
      // why: a history restore keeps the home but not the save; its stamp must be this write's or the next Save is a conflict
      if (late && job.alive()) recordLateLanding(late, published);
      adoptSavedCopyDocId(forkDocId, docIdAtSave, false);
      mountedPorts().copies.saved(docIdAtSave, seqAtSave, epochAtSave);
    }
  };
}

async function writeDoc(opts: WriteOptions | null | undefined, job: SaveJob<FileSaveRequest>): Promise<WriterResult> {
  const can = mountedPorts().capability.saveDestinations();
  if (!can.allowed) return { kind: "refused", reason: can.reason };
  const canAuto = opts?.auto ? mountedPorts().capability.autosave() : null;
  if (canAuto && !canAuto.allowed) return { kind: "refused", reason: canAuto.reason };
  opts = opts || {};
  const auto = !!opts.auto;
  const converting = !opts.saveAs && currentHome().kind === "file" && currentHome().format === "html";
  const saveAs = !!opts.saveAs || converting;
  const picking = saveAs || !writableHome();
  if (picking && !job.sameDocument()) return CANCELLED;
  if (!auto) resumeAutoSave();

  if (converting) {
    showToast("Older .html projects are saved as Markdown from now on — choose where to keep it.", "ok");
  }

  if (!saveAs || !job.owns()) return writeCaptured(opts, job, saveAs, picking, auto, null, can, canAuto);
  const bundles = mountedPorts().bundles.beginSave();
  try {
    // why: no copy into the old folder may still be running once the bytes that carry the folder along are captured
    if (bundles.drained && !(await bundles.drained)) return CANCELLED;
    if (!job.sameDocument()) return CANCELLED;
    if (!currentSavePermitted()) return CANCELLED;
    // why: the save clears undo history at its commit, so an undo before then would land in a history about to go
    const release = mountedPorts().history.hold();
    try {
      return await writeCaptured(opts, job, saveAs, picking, auto, bundles, can, canAuto);
    } finally {
      release();
    }
  } finally {
    bundles.end();
  }
}

interface LastEdits {
  readonly capture: ExportDocument;
  readonly changes: number;
  readonly epoch: number;
}

interface LeftWrite {
  readonly handle: FileSaveHandle;
  readonly home: Home | null;
  readonly docId: string;
  readonly kind: string;
  readonly unchanged: () => Promise<boolean>;
}

function withFileTitle(captured: ExportDocument, naming: FileTitleChange): ExportDocument {
  const named = Object.assign({}, captured.document, {
    title: naming.title, titleOrigin: naming.titleOrigin, titleVersion: naming.titleVersion
  });
  if (!naming.titleVersion) Reflect.deleteProperty(named, "titleVersion");
  return deepFreeze({ ...captured, document: named, title: naming.title });
}

function withPathLinks(captured: ExportDocument, links: readonly BundledPathLink[]): ExportDocument {
  const linked = cloneState(captured.document);
  pathVideoLinks(linked.rows, links);
  return deepFreeze({ ...captured, document: linked });
}

// why: the last words were taken before the copy landed, so they get the title and links the copy was written with
function asInCopy(last: ExportDocument, naming: FileTitleChange | null, links: readonly BundledPathLink[] | null): ExportDocument {
  const named = naming && last.document.title === naming.before.title ? withFileTitle(last, naming) : last;
  return links?.length ? withPathLinks(named, links) : named;
}

async function finishLeavingWrite(job: SaveJob<FileSaveRequest>, { handle, home, docId, kind, unchanged: check }: LeftWrite,
  last: LastEdits, keepWaiting: () => boolean): Promise<boolean | "busy"> {
  const captured = last.capture;
  await ensureBytes(refsIn(captured.document));
  const body = kind === "splitpage" ? buildSplitpageFile(captured) : buildMarkdownProject(captured);
  let unchanged = false;
  // why: the first close can return a stamp read from someone else's write. Check the bytes again before committing.
  const verify = async () => { unchanged = await check(); };
  const written = await writeToHandle(handle, body, () => unchanged && job.alive(), verify, undefined, undefined, keepWaiting);
  if (written === "busy") return "busy";
  if (!written) return false;
  if (home && await holdsWrite(handle, body, written.lastModified)) {
    recordLateLanding({ home, lastModified: written.lastModified }, cloneState(captured.document));
  }
  mountedPorts().copies.saved(docId, last.changes, last.epoch);
  warnImagesLeftOut(fileImagesMissing(captured).length, handle.name);
  return true;
}

async function writeToOwnFile(job: SaveJob<FileSaveRequest>, home: Home, docId: string, last: LastEdits, keepWaiting: () => boolean): Promise<void> {
  const handle = home.handle as FileSaveHandle, open = writableHome();
  job.writesInPlace(home);
  if (open && await sameFile(handle, open.handle as FileSaveHandle)) return;
  try {
    const written = await finishLeavingWrite(job, {
      handle, home, docId, kind: String(home.format),
      unchanged: async () => (await checkFileConflict(handle, home.lastModified as number | null | undefined)).ok
    }, last, keepWaiting);
    if (written !== true && job.alive()) showToast(written === "busy" ? previousStillSaving(handle.name) : previousNotSaved(handle.name), "warn");
  } catch (error) {
    showToast("Could not save to " + handle.name + " — " + saveFailureReason((error as Error).message, handle.name), "error");
  }
}

function changedOnDisk(check: Extract<FileSaveCheck, { readonly ok: false }>, home: Home, auto: boolean): WriterResult {
  const name = (home.handle as FileSaveHandle).name;
  if ("denied" in check) throw new Error("permission to change " + name + " was withdrawn, so use Save a copy or open the file again");
  // why: the conflict belongs to the script this save started on, and the dialog acts on the one open now
  if (currentHome() !== home && currentSavePermitted(false)) {
    showToast(previousNotSaved(name), "warn");
    return CONFLICTED;
  }
  if (!auto) return { kind: "refused", reason: FILE_CHANGED, conflict: { fileName: name, current: check.current, kind: "project" } };
  haltAutoSave("Autosave is paused — " + name + " changed on disk since it was opened. Press Save to sort it out.");
  return CONFLICTED;
}

async function writeCaptured(opts: WriteOptions, job: SaveJob<FileSaveRequest>, saveAs: boolean, picking: boolean, auto: boolean, bundles: BundleSaveWindow | null, can: Capability, canAuto: Capability | null): Promise<WriterResult> {
  if (!can.allowed) return { kind: "refused", reason: can.reason };
  if (canAuto && !canAuto.allowed) return { kind: "refused", reason: canAuto.reason };
  const forkDocId = (saveAs && opts.saveAs && documentLocation().writtenOut()) ? mintDocId() : null;
  const docIdAtSave = (currentDocument() as { readonly docId: string }).docId;
  const homeAtSave = currentHome();
  applySetAside(homeAtSave);
  let picked: PickedFile | null = null;
  let destination: PickedDestination | null = null;
  let openThere: { readonly home: Home; readonly same: boolean } | null = null;
  let fingerprintAtPick: string | null = null;
  let changedThere = false;
  let refusedThere: NotSavedReason | null = null;
  const openInPicked = () => {
    const home = writableHome();
    return !!picked && !!home && (!openThere || openThere.home !== home || openThere.same);
  };
  const displaced = () => preserveCapture && !job.sameDocument() && job.alive() && currentSavePermitted(false);
  const stillSaving = () => {
    if (job.sameDocument()) return true;
    if (!displaced()) return false;
    if (openInPicked()) refusedThere = "open";
    else if (changedThere) refusedThere = "changed";
    else return true;
    return false;
  };
  const settle = async () => {
    if (!job.alive()) return;
    if (picked && fingerprintAtPick !== null && !changedThere && !job.sameDocument()) {
      const changed = await pickedContentsChanged(picked.handle, fingerprintAtPick);
      if (!job.alive()) return;
      // why: a save in place that began after the pick is newer, also when its script has been left since
      changedThere = changed || await savingInPlaceTo(picked.handle);
    }
    for (;;) {
      const home = writableHome();
      if (!picked || !home || job.sameDocument() || openThere?.home === home) return;
      const same = await sameFile(picked.handle, home.handle as FileSaveHandle);
      if (!job.alive()) return;
      openThere = { home, same };
    }
  };
  let captured = captureExportDocument({
    docId: forkDocId,
    stamp: { rev: ((currentDocument() as { readonly rev: number }).rev || 0) + 1, lastEditedBy: getEditorName(), lastEditedAt: nowIso() }
  });
  // why: the capture settles the last typing, so only now does the count of unsaved changes include it
  const preserveCapture = picking && !auto && !writableHome() && mountedPorts().saves.unsaved();
  const beforeNaming = captured.document;
  let published = cloneState(captured.document);
  const firstSave = !documentLocation().writtenOut();
  let naming: FileTitleChange | null = null;
  const seqAtSave = saveChanges(), epochAtSave = documentEpoch();
  const slug = slugify(published.title);
  const reusing = saveAs ? null : writableHome();
  const copied = opts.saveAs && homeAtSave.kind === "file" && homeAtSave.name ? copyName(homeAtSave.name as string) : null;
  let kind = saveAs ? (fileKindFromName(copied) === "splitpage" ? "splitpage" : "md") : ((fileHome()?.format as string | null | undefined) || "md");
  let wrote = false;
  const ownHome = saveAs ? writableHome() : null;
  const departure: { last: LastEdits | null; own: LastEdits | null } = { last: null, own: null };
  let extraWaits = 0;
  // why: nothing else tries the words of a script that has left the screen, so its writes wait longer for the file
  const keepWaiting = () => (!!reusing || !!destination?.closing || !!departure.own) && job.alive() && !job.sameDocument() && extraWaits++ < LEFT_EXTRA_WAITS;
  const lastWords: LastWords<FileSaveRequest> = { take: (waiting, automatic) => {
    departure.last = null;
    // why: a copy that is not closing yet stops when its script is left, so the words still belong to the script's own file
    if (!reusing && (!job.sameDocument() || !(destination?.closing || preserveCapture))) return "gives way";
    if (ownHome && automatic) {
      // why: if the copy then fails, autosave still owes these words to the file the script had
      departure.own = {
        capture: captureExportDocument({ stamp: { rev: published.rev + 1, lastEditedBy: getEditorName(), lastEditedAt: nowIso() } }),
        changes: saveChanges(), epoch: documentEpoch()
      };
      mountedPorts().files.hold(ownHome.handle as FileSaveHandle);
    }
    if (seqAtSave === saveChanges() || (!automatic && !waiting.some(request => request.kind === "save"))) return "answered";
    departure.last = {
      capture: captureExportDocument({
        docId: forkDocId,
        stamp: { rev: published.rev + 1, lastEditedBy: getEditorName(), lastEditedAt: nowIso() }
      }),
      changes: saveChanges(), epoch: documentEpoch()
    };
    return "answered";
  }, drop: () => { departure.last = departure.own = null; } };
  if (reusing) job.writesInPlace(reusing, lastWords);
  const stopped = (failure?: string): WriterResult => {
    if (picked && job.alive() && !job.sameDocument() && !refusedThere) {
      const name = picked.handle.name;
      showToast(failure ? "Could not save to " + name + " — " + failure : replacedBeforeSaved(name), failure ? "error" : "warn");
    }
    return CANCELLED;
  };

  let written: WriterResult;
  try {
    // why: this tab may open another script while the save runs, and its file must stay closed to other tabs until then
    if (reusing) mountedPorts().files.hold(reusing.handle as FileSaveHandle);
    const target = reusing ? existingTarget(reusing.handle as FileSaveHandle) : await pickTarget(saveDialogs(copied ?? slug + ".md", copied ? homeAtSave.handle : null));
    if (target.kind === "cancelled") return CANCELLED;
    const browserTarget = target.kind === "handle" && !("holdSave" in target.handle);
    if (target.kind === "handle" && target.picked) {
      kind = fileKindFromName(target.handle.name) === "splitpage" ? "splitpage" : "md";
      picked = { handle: target.handle, format: kind };
      destination = { kind: "file", handle: target.handle, closing: false, ofLiveScript: job.sameDocument };
      job.writesTo(destination, lastWords);
      // why: the picked baseline must include the save this tab is already writing to that file
      await earlierWritesTo(target.handle, destination);
      if (!job.alive()) return CANCELLED;
      if (browserTarget || preserveCapture) fingerprintAtPick = await readFingerprint(target.handle);
      await settle();
    }
    if (picking && !stillSaving()) return stopped();
    if (target.kind === "handle" && target.picked) {
      naming = fileTitleChange(captured.document, target.handle.name, firstSave);
      if (naming) {
        captured = withFileTitle(captured, naming);
        published = cloneState(captured.document);
      }
    }

    if (reusing) {
      await earlierWritesTo(reusing.handle as FileSaveHandle, reusing);
      if (!job.alive()) return CANCELLED;
    }
    const stampCheck = reusing && !opts.force
      ? (size?: number) => checkFileConflict(reusing.handle as FileSaveHandle, homeAtSave.lastModified as number | null | undefined, size) : null;
    const early = await stampCheck?.();
    if (early && !early.ok) return changedOnDisk(early, homeAtSave, auto);
    const fallbackFingerprint = reusing && browserTarget && (opts.force || !homeAtSave.lastModified)
      ? await readFingerprint(reusing.handle as FileSaveHandle) : null;

    const pictureRefs = refsIn(published);
    await ensureBytes(pictureRefs);
    await settle();
    if (picking && !stillSaving()) return stopped();
    const imagesLeftOut = fileImagesMissing(captured).length;

    const filename = copied ?? slug + (kind === "splitpage" ? ".splitpage" : ".md");
    let body: string;
    try {
      const livePictures = job.alive() && job.sameDocument() && epochAtSave === documentEpoch() && seqAtSave === saveChanges()
        ? pictureRefs : undefined;
      body = kind === "splitpage" ? buildSplitpageFile(captured, livePictures) : buildMarkdownProject(captured, livePictures);
    } catch (e) {
      if (displaced()) refusedThere = { failed: "the file could not be prepared" };
      else showToast("Could not prepare the file to save.", "error");
      return FAILED;
    }

    if (target.kind === "handle") {
      const handle = target.handle;
      const links = bundles && job.sameDocument() ? await bundles.ask(handle, body, job.sameDocument) : [];
      await settle();
      if ((!links && job.sameDocument()) || (picking && !stillSaving())) return stopped();
      if (links?.length) {
        captured = withPathLinks(captured, links);
        published = cloneState(captured.document);
        body = kind === "splitpage" ? buildSplitpageFile(captured) : buildMarkdownProject(captured);
      }
      const late: { check: FileSaveCheck | null } = { check: null };
      let pickedChanged = false;
      const landedOn = await writeToHandle(handle, body, picking ? stillSaving : undefined, picking ? settle : undefined,
        () => { if (destination) destination.closing = true; },
        async () => {
          if (fallbackFingerprint !== null) {
            const latest = await readFingerprint(handle, fallbackFingerprint);
            if (latest === "unknown" || latest !== fallbackFingerprint) late.check = { ok: false, current: null };
            return late.check === null;
          }
          if (stampCheck && browserTarget) return (late.check = await stampCheck(early?.size)).ok;
          if (browserTarget && fingerprintAtPick !== null) {
            pickedChanged = await pickedContentsChanged(handle, fingerprintAtPick);
          }
          return !pickedChanged;
        }, keepWaiting);
      if (landedOn === "busy") {
        if (!job.alive()) return CANCELLED;
        const reason = "Another tab is still saving a file named " + handle.name + ". Try saving again in a moment.";
        if (displaced()) refusedThere = { failed: reason };
        else if (reusing && !job.sameDocument()) showToast(previousStillSaving(handle.name), "warn");
        else if (!auto) showToast(reason, "warn");
        if (reusing && job.sameDocument()) mountedPorts().saves.autoSaveNewer();
        return { kind: "refused", reason };
      }
      if (!landedOn) {
        if (late.check && !late.check.ok) return changedOnDisk(late.check, homeAtSave, auto);
        if (!pickedChanged || !job.alive()) return stopped();
        if (displaced()) refusedThere = "changed";
        else if (job.sameDocument()) return { kind: "refused", reason: FILE_CHANGED, conflict: { fileName: handle.name, current: null, kind: "picked" } };
        else showToast(previousNotSaved(handle.name), "warn");
        return CONFLICTED;
      }
      wrote = true;
      let writtenTo: Home | null = reusing;
      const placed = picked;
      const retargeted = saveAs && placed !== null;
      let tied = false;
      // why: the next Save needs the old stamp to detect outside edits if a fresh read cannot tie the new stamp
      // to the text this save wrote
      if (job.alive() && !job.owns() && (reusing || await writesOwnFile(handle, homeAtSave))) tied = await holdsWrite(handle, body, landedOn.lastModified);
      job.landed(landedSave(job, captured, published, forkDocId, docIdAtSave, seqAtSave, epochAtSave, function () {
        return writtenTo && (writtenTo === reusing || currentHome() === writtenTo) && writtenTo.handle === handle ? { home: writtenTo, lastModified: landedOn.lastModified } : null;
      }, naming, links?.length ? links : null, retargeted, tied ? { home: homeAtSave, lastModified: landedOn.lastModified } : null, placed ? function () { writtenTo = publishHome(job, placed); } : null));
      if (placed && writtenTo && currentHome() === writtenTo && currentSavePermitted()) rememberLastFileHandle(handle);
      if (departure.last && !job.owns()) {
        const last = { ...departure.last, capture: asInCopy(departure.last.capture, naming, links) };
        const finished = (tied || !!placed) && await finishLeavingWrite(job, {
          handle, home: tied ? homeAtSave : null, docId: docIdAtSave, kind,
          unchanged: () => holdsWrite(handle, body, landedOn.lastModified)
        }, last, keepWaiting);
        if (finished !== true) {
          showToast(finished === "busy" ? previousStillSaving(handle.name)
            : "The last changes to " + handle.name + " were not saved because the earlier write could not be verified.", "warn");
          return CONFLICTED;
        }
      }
      departure.own = null;
      const previousScript = (preserveCapture || !!departure.last) && !job.sameDocument();
      if (!auto) {
        const message = previousScript ? "Saved the previous script to " : (saveAs ? "Saved a new copy: " : "Saved to ");
        showToast(message + handle.name, "ok");
      }
      if (!departure.last) warnImagesLeftOut(imagesLeftOut, handle.name);
      written = picking && !job.sameDocument() ? { kind: "saved", destination: { kind: "file", handle } } : SAVED;
    } else {
      if (picking && !job.sameDocument()) {
        if (displaced()) refusedThere = "not-downloaded";
        return CANCELLED;
      }
      const ok = await deliverFile(filename, body, { savedMsg: "Downloaded " + filename });
      if (!ok) return CANCELLED;
      wrote = true;
      job.landed(landedSave(job, captured, published, forkDocId, docIdAtSave, seqAtSave, epochAtSave, function () { return null; }, null));
      if (job.owns() && !mountedPorts().saves.unsaved()) mountedPorts().notices.downloaded();
      warnImagesLeftOut(imagesLeftOut, filename);
      written = SAVED;
    }
  } catch (err) {
    if (picking && !wrote) await settle();
    const name = picked?.handle.name ?? (reusing?.handle as FileSaveHandle | undefined)?.name ?? "the file";
    const why = err && (err as Error).message ? saveFailureReason((err as Error).message, name) : "please try again";
    if ((picking && !wrote && !stillSaving()) || isAbort(err)) {
      written = stopped(why + (/[.!?]$/.test(why) ? "" : "."));
    } else {
      if (!wrote && displaced()) refusedThere = { failed: why };
      else {
        const previous = reusing && currentHome() !== homeAtSave;
        const message = previous ? "Could not save the previous script to " + (reusing.handle as FileSaveHandle).name : "Could not save";
        showToast(message + " — " + why + (/[.!?]$/.test(why) ? "" : "."), "error");
        if (auto && !previous) haltAutoSave("Autosave is paused — the last save failed (" + why + "). Press Save to try again.");
      }
      written = { kind: "failed", error: err };
    }
  } finally {
    if (ownHome && departure.own && job.alive()) await writeToOwnFile(job, ownHome, docIdAtSave, departure.own, keepWaiting);
    if (ownHome) ports?.files.release(ownHome.handle as FileSaveHandle);
    if (picked) ports?.files.release(picked.handle);
    else if (reusing) ports?.files.release(reusing.handle as FileSaveHandle);
    if (refusedThere && !wrote) {
      void mountedPorts().copies.keep(Object.assign(cloneState(beforeNaming), { docId: docIdAtSave }), picked?.handle.name, refusedThere, epochAtSave);
    }
  }
  return written;
}

function adoptSavedCopyDocId(forkDocId: string | null, docIdAtSave: string, owned: boolean): void {
  mountedCompletion().adoptSavedCopyDocId(forkDocId, docIdAtSave, owned);
}

function readAutoSavePref(): boolean {
  return preferences().autosave();
}

function fileAutoSaveTarget(): AutoSaveTarget {
  const file = fileHome();
  return autoSaveWhere({
    file: file ? { handle: file.handle, format: (file.format as string | null) || null } : null
  });
}

function updateAutoSaveMenu(): void {
  const item = mountedPorts().page.getElementById("menu-autosave");
  if (!item) return;
  const on = autoSavePolicy().enabled();
  item.setAttribute("aria-checked", on ? "true" : "false");
  item.classList.toggle("is-on", on);
}

function autoSaveChanged(what: AutoSaveChange): void {
  if (what === "enabled") updateAutoSaveMenu();
}

const FILE_REQUESTS: readonly string[] = Object.freeze(["saveAs", "save", "auto", "autosave", "force"]);

function fileTakes(request: FileSaveRequest): boolean {
  return FILE_REQUESTS.indexOf(request.kind) !== -1;
}

function writeToFile(job: SaveJob<FileSaveRequest>): Promise<WriterResult> {
  const kind = job.request.kind;
  return writeDoc({ auto: kind === "auto" || kind === "autosave", force: kind === "force", saveAs: kind === "saveAs" }, job);
}

function fileDestination(): SaveDestination<FileSaveRequest, unknown> {
  return { id: "file", takes: fileTakes, autoSaveTarget: fileAutoSaveTarget, write: writeToFile };
}

const NO_DESTINATION_KEY = Object.freeze({});

function destinationKeyOf(h: unknown): DestinationKey {
  if (!h || (h as Home).kind === "none") return { owner: NO_DESTINATION_KEY, name: "none", shared: true };
  const handle = (h as Home).handle as { readonly _desktopId?: unknown } | null | undefined;
  if (handle && handle._desktopId) return { owner: "desktop:" + String(handle._desktopId), name: "handle" };
  if (handle) return { owner: handle, name: "handle" };
  return { owner: h, name: (h as Home).kind };
}

function reportObsoleteSave(request: FileSaveRequest, here: boolean): void {
  if (!here || !currentDocument()) return;
  showToast(obsoleteSaveText((currentDocument() as { readonly title: string }).title), "warn");
}

export function obsoleteSaveText(title: string | null | undefined): string {
  return "An earlier save of “" + (title || "Untitled Script") + "” finished after you reopened it. Your open copy is unchanged.";
}

function savePorts(ownership: Operations): FileSavePorts {
  return {
    capability: mountedPorts().capability,
    destination: function () { return currentHome(); },
    keyOf: destinationKeyOf,
    obsolete: reportObsoleteSave,
    ownership: ownership,
    autosave: {
      enabledAtStart: readAutoSavePref,
      changed: autoSaveChanged
    }
  };
}

export function mountFileSaving(given: FileSavingPorts): FileSavingMount {
  ports = given;
  const mounted = given;
  const completed = createSaveCompletion(given);
  completion = completed;
  setAside = new WeakMap();
  return {
    destination: fileDestination,
    savePorts: savePorts,
    updateAutoSaveMenu: updateAutoSaveMenu,
    dispose: function () {
      if (ports === mounted) ports = setAside = null;
      if (completion === completed) completion = null;
    }
  };
}
