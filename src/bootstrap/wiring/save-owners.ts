import type { Operations } from "../../application/session/operation.ts";
import { createOpenBoxes } from "../../application/editing/open-boxes.ts";
import { DEFAULT_AUTOSAVE_TIMING, createAutoSavePolicy } from "../../application/save/autosave.ts";
import type { AutoSaveChange, AutoSavePolicy } from "../../application/save/autosave.ts";
import { createSaveCoordinator } from "../../application/save/coordinator.ts";
import type {
  ActiveWrite,
  Confirmed,
  DestinationKey,
  InPlaceWrite,
  SaveCoordinator,
  SaveJob,
  SaveOutcome,
  WriterResult
} from "../../application/save/coordinator.ts";
import { createSaveDestinations } from "../../application/save/destinations.ts";
import { COPY_NEVER_BEGUN, FILE_CHANGED, createFileConflicts, previousNotSaved } from "../../application/save/file-conflict.ts";
import type { FileConflicts } from "../../application/save/file-conflict.ts";
import type { SaveDestination, SaveDestinations } from "../../application/save/destinations.ts";
import type { SaveChange } from "../../application/save/save-state.ts";
import type { AutoSaveTarget } from "../../application/save/status.ts";
import type { Home } from "../../application/location/document-location.ts";
import type { CapabilityPort, TimerPort } from "../../application/session/ports.ts";
import { autosaveStored } from "../../application/preferences/preferences.ts";
import type { PreferenceChange } from "../../application/preferences/preferences.ts";
import { showToast } from "./effects-owner.ts";
import { preferences } from "./preferences-owner.ts";

export type LegacySaveKind = "save" | "auto" | "autosave" | "force" | "saveAs" | "writeback" | "writebackForce";

export interface LegacySaveRequest {
  readonly kind: LegacySaveKind;
  readonly target?: unknown;
}

export type LegacySaveJob = SaveJob<LegacySaveRequest>;

export type LegacySaveDestinations = SaveDestinations<LegacySaveRequest, unknown>;

export type LegacySaveDestination = SaveDestination<LegacySaveRequest, unknown>;

export interface LegacySavePorts {
  readonly capability: Pick<CapabilityPort, "saveDestinations" | "autosave">;
  readonly destination: () => unknown;
  readonly keyOf: (identity: unknown) => DestinationKey;
  readonly obsolete: (request: LegacySaveRequest, here: boolean) => void;
  readonly ownership: Operations;
  readonly autosave: LegacyAutoSavePorts;
}

export interface LegacyAutoSavePorts {
  readonly enabledAtStart: () => boolean;
  readonly changed: (what: AutoSaveChange) => void;
}

type Coordinator = SaveCoordinator<LegacySaveRequest, unknown>;

interface Started {
  readonly capability: LegacySavePorts["capability"];
  readonly coordinator: Coordinator;
  readonly autosave: AutoSavePolicy;
  readonly destinations: LegacySaveDestinations;
  readonly conflicts: FileConflicts;
  readonly place: () => unknown;
  readonly due: { place: unknown };
  readonly timers: Pick<TimerPort, "start" | "stop">;
  readonly copies: { begun: number; waiting: { readonly epoch: number; readonly hush: () => void } | null };
  readonly epoch: () => number;
}

let started: Started | null = null;

const changeListeners: ((change: SaveChange) => void)[] = [];

export function onSaveChange(listener: (change: SaveChange) => void): () => void {
  changeListeners.push(listener);
  return function () {
    const at = changeListeners.indexOf(listener);
    if (at !== -1) changeListeners.splice(at, 1);
  };
}

function announce(change: SaveChange): void {
  changeListeners.slice().forEach(function (listener) {
    try {
      listener(change);
    } catch (error) {
      queueMicrotask(() => { throw error; });
    }
  });
}

export const openBoxes = createOpenBoxes({
  timers: {
    start: (run, ms) => setTimeout(run, ms),
    stop: timer => { clearTimeout(timer as ReturnType<typeof setTimeout>); }
  },
  timing: () => started?.autosave.timing ?? DEFAULT_AUTOSAVE_TIMING,
  changed: () => { announce("change"); },
  paused: () => { if (started) flushAutoSave(); },
  report: error => { console.error(error); }
});

function live(): Started {
  if (!started) throw new Error("The save coordinator is not started yet");
  return started;
}

function running(): Coordinator {
  return live().coordinator;
}

const PLAIN: readonly LegacySaveKind[] = Object.freeze(["save", "auto", "autosave"]);
const AUTOMATIC: readonly LegacySaveKind[] = Object.freeze(["auto", "autosave"]);

export function joinSaves(pending: LegacySaveRequest, next: LegacySaveRequest): LegacySaveRequest | null {
  if (PLAIN.indexOf(pending.kind) === -1 || PLAIN.indexOf(next.kind) === -1) return null;
  if (pending.kind === next.kind) return pending;
  if (AUTOMATIC.indexOf(pending.kind) !== -1 && AUTOMATIC.indexOf(next.kind) !== -1) return Object.freeze({ kind: "auto" });
  return pending.kind === "save" ? pending : Object.freeze({ kind: "save" });
}

const AUTOSAVE_REQUEST: LegacySaveRequest = Object.freeze({ kind: "autosave" });
const NO_DESTINATION: WriterResult = Object.freeze({ kind: "refused", reason: "No save destination takes this save" });
const NOT_AUTOSAVING: WriterResult = Object.freeze({ kind: "refused", reason: "Autosave is off, paused, has nowhere to write or nothing to write" });

const autoSavesWriting = new Map<unknown, number>();

function writeAutoSave(mine: Started, write: () => Promise<WriterResult>, target: AutoSaveTarget, place: unknown): Promise<WriterResult> {
  const can = mine.capability.autosave();
  if (!can.allowed) return Promise.resolve({ kind: "refused", reason: can.reason });
  if (!mine.autosave.may(target) || !mine.coordinator.unsaved()) return Promise.resolve(NOT_AUTOSAVING);
  autoSavesWriting.set(place, mine.coordinator.changes());
  return write().finally(function () { autoSavesWriting.delete(place); });
}

function failedWrite(job: LegacySaveJob, error: unknown): WriterResult {
  const why = error instanceof Error && error.message ? error.message : "please try again";
  console.error(error);
  showToast("Could not save — " + why + (/[.!?]$/.test(why) ? "" : "."), "error");
  if (AUTOMATIC.indexOf(job.request.kind) !== -1) haltAutoSave("Autosave is paused — the last save failed (" + why + "). Press Save to try again.");
  return { kind: "failed", error };
}

// why: the writers report their own failures, so one that throws instead would end the save without a word
function writeReported(destination: LegacySaveDestination, job: LegacySaveJob): Promise<WriterResult> {
  try {
    return destination.write(job).catch((error: unknown) => failedWrite(job, error));
  } catch (error) { return Promise.resolve(failedWrite(job, error)); }
}

function writeThrough(mine: Started, job: LegacySaveJob): Promise<WriterResult> {
  const can = mine.capability.saveDestinations();
  if (!can.allowed) return Promise.resolve({ kind: "refused", reason: can.reason });
  if (AUTOMATIC.indexOf(job.request.kind) !== -1) {
    const can = mine.capability.autosave();
    if (!can.allowed) return Promise.resolve({ kind: "refused", reason: can.reason });
  }
  if (job.request.kind === "saveAs") {
    mine.copies.begun++;
    mine.copies.waiting?.hush();
  }
  const place = mine.place();
  const destination = mine.destinations.taking(job.request, place);
  if (!destination) return Promise.resolve(NO_DESTINATION);
  if (job.request.kind !== "autosave") return writeReported(destination, job);
  return writeAutoSave(mine, function () { return writeReported(destination, job); }, destination.autoSaveTarget(place), place);
}

export function startSaves(ports: LegacySavePorts, timers: Pick<TimerPort, "start" | "stop">): () => void {
  if (started) throw new Error("The save coordinator is already started; stop it first");
  const destinations = createSaveDestinations<LegacySaveRequest, unknown>(ports.capability);
  const mine: Started = Object.freeze({
    capability: ports.capability,
    coordinator: createSaveCoordinator<LegacySaveRequest, unknown>({
      ownership: ports.ownership,
      destination: { current: ports.destination, keyOf: ports.keyOf },
      writer: { write: function (job) { return writeThrough(mine, job); } },
      report: {
        obsolete: ports.obsolete,
        neverRun: request => { if (request.kind === "saveAs") showToast(COPY_NEVER_BEGUN, "warn"); }
      },
      join: joinSaves
    }),
    autosave: createAutoSavePolicy({
      capability: ports.capability,
      timers: timers,
      enabledAtStart: ports.autosave.enabledAtStart,
      due: autoSaveDue,
      changed: function (change) {
        ports.autosave.changed(change);
        announce(change);
      }
    }),
    destinations: destinations,
    conflicts: createFileConflicts(),
    due: { place: null },
    place: ports.destination,
    timers,
    copies: { begun: 0, waiting: null },
    epoch: () => ports.ownership.capture().epoch
  });
  started = mine;
  const stopChanges = mine.coordinator.onChange(announce);
  return function () {
    stopChanges();
    if (started === mine) started = null;
    openBoxes.rest();
    mine.copies.waiting?.hush();
    mine.autosave.stop();
    mine.coordinator.stop();
    mine.conflicts.stop();
  };
}

export function savesStarted(): boolean {
  return started !== null;
}

export function requestSave(request: LegacySaveRequest): Promise<SaveOutcome> {
  const now = live();
  const can = now.capability.saveDestinations();
  if (!can.allowed) return Promise.resolve({ kind: "refused", reason: can.reason });
  if (AUTOMATIC.indexOf(request.kind) !== -1) {
    const can = now.capability.autosave();
    if (!can.allowed) return Promise.resolve({ kind: "refused", reason: can.reason });
  } else openBoxes.commit();
  const place = now.place();
  return now.coordinator.request(Object.freeze(request.target === undefined ? { kind: request.kind } : { kind: request.kind, target: request.target }))
    .then(function (outcome) {
      if (outcome.kind === "refused" && started === now) {
        const current = now.capability.saveDestinations();
        if (outcome.conflict) {
          if (current.allowed) now.conflicts.show(outcome.conflict);
          else showToast(outcome.reason, "warn");
        } else if (!current.allowed && outcome.reason === FILE_CHANGED && now.place() !== place) {
          // why: once a shared script is open the writer only pauses autosave for a conflict, and nothing would show that
          showToast(previousNotSaved((place as Home).name || "its file"), "warn");
        }
      }
      // why: a save that lands settles the conflict an earlier one found, for example on a drive that has come back
      // why: a picked destination was not written by this save, so only a save that moves there settles it
      if (outcome.kind === "saved" && started === now && now.conflicts.current() && now.conflicts.current()?.kind !== "picked") now.conflicts.close();
      return outcome;
    });
}

export function saveRunning(): boolean {
  return running().running();
}

export function savesWriting(): readonly ActiveWrite[] {
  return started ? started.coordinator.writing() : [];
}

export function onFileWritten(listener: (write: ActiveWrite) => void): () => void {
  return running().onWritten(listener);
}

export function savesWritingInPlace(): readonly InPlaceWrite[] {
  return started ? started.coordinator.writingInPlace() : [];
}

export function savesWaiting(): number {
  return running().waiting();
}

export function noteSaveChange(): number {
  return running().noteChange();
}

export function saveChanges(): number {
  return running().changes();
}

export function confirmSavedNow(): void {
  const now = live();
  now.autosave.clear();
  now.autosave.resume();
  now.coordinator.confirmClean();
}

export function markUnsaved(): void {
  running().markUnsaved();
}

export function confirmBaseline<B>(baseline: B | null): B | null {
  running().confirmBaseline(baseline);
  return baseline;
}

export function confirmedSave(identity?: unknown): Confirmed<unknown> {
  return running().confirmed(identity);
}

export function confirmedGeneration(): number {
  return running().confirmed().generation;
}

export function unsavedFor(identity?: unknown): boolean {
  return running().dirty(identity);
}

export function saveBusy(): boolean {
  return started !== null && started.coordinator.running();
}

// why: a left script's save can wait long for its file, and says nothing about the script on screen
export function saveBusyHere(): boolean {
  return started !== null && !started.coordinator.startsNow();
}

export function unsavedEdits(): boolean {
  return started !== null && started.coordinator.unsaved();
}

export function unsavedChanges(): boolean {
  return unsavedEdits() || openBoxes.open();
}

export function autoSavePolicy(): AutoSavePolicy {
  return live().autosave;
}

export function saveDestinations(): LegacySaveDestinations {
  return live().destinations;
}

export function autoSaveTarget(): AutoSaveTarget {
  const now = live();
  if (!now.capability.autosave().allowed || !now.capability.saveDestinations().allowed) return null;
  const place = now.place();
  const destination = now.destinations.taking(AUTOSAVE_REQUEST, place);
  return destination ? destination.autoSaveTarget(place) : null;
}

export function scheduleAutoSave(): void {
  live().autosave.schedule(autoSaveTarget());
}

export function haltAutoSave(reason: string): void {
  live().autosave.halt(reason);
}

export function resumeAutoSave(): void {
  live().autosave.resume();
}

function currentWrite(): InPlaceWrite | undefined {
  const now = started;
  return now?.coordinator.writingInPlace().find(write => write.identity === now.place());
}

export function canQueueSave(): boolean {
  const writing = currentWrite();
  if (writing) return writing.generation !== saveChanges() || openBoxes.open();
  return started !== null && started.coordinator.startsNow();
}

export function autoSaveArmed(): boolean {
  const now = live(), place = now.place();
  // why: an autosave that writes these words, or waits to, has used up the timer, and may still fail or be dropped
  return now.autosave.pending() || (place !== null && now.due.place === place) || autoSavesWriting.get(place) === saveChanges()
    || now.coordinator.waitingHere();
}

// why: words typed while a first Save is written armed no autosave, because the script had no file yet
export function autoSaveNewer(): void {
  // why: another file's save can have marked the script clean, but the file it has now does not hold these words
  if (!unsavedEdits()) markUnsaved();
  if (!live().autosave.pending()) scheduleAutoSave();
}

export function saveBeforeLeaving(): void {
  const now = started;
  if (!now || !unsavedEdits() || now.conflicts.current() || !now.capability.saveDestinations().allowed) return;
  const target = autoSaveTarget();
  const due = now.autosave.pending() || now.due.place === now.place();
  // why: a script whose first Save is being written has no file yet, but autosave would write to that one
  if (now.coordinator.leave(now.autosave.may(target ?? "file"))) return;
  if (now.autosave.may(target) && due) void requestSave(AUTOSAVE_REQUEST);
}

export function stayedAfterAll(): void { started?.coordinator.stayed(); }

export function queueAutoSave(): void {
  const now = live();
  if (!now.autosave.may(autoSaveTarget())) return;
  now.autosave.clear();
  // why: a left script's save blocks only its own file, so it does not hold back the script on screen
  if (!now.coordinator.startsNow() && !autoSavesWriting.size) { scheduleAutoSave(); return; }
  const place = now.place();
  now.due.place = place;
  void Promise.resolve().then(() => {
    if (started !== now || now.due.place !== place) return;
    now.due.place = null;
    if (now.place() !== place) return;
    return requestSave(AUTOSAVE_REQUEST);
  }).catch(() => {});
}

function autoSaveDue(): void {
  if (!unsavedEdits()) return;
  queueAutoSave();
}

export function flushAutoSave(): void {
  const policy = live().autosave;
  if (!policy.pending()) return;
  policy.clear();
  if (unsavedEdits()) queueAutoSave();
}

export function setAutoSaveEnabled(on: boolean): void {
  const can = live().capability.autosave();
  if (!can.allowed) { showToast(can.reason, "warn"); return; }
  live().autosave.setEnabled(on);
  preferences().setAutosave(!!on);
  if (on && unsavedEdits()) scheduleAutoSave();
}

export function followAutoSavePreference(change: PreferenceChange): void {
  if (!started || preferences().nameOf(change.key) !== "autosave") return;
  // why: a timer here would start with every other tab's, and two tabs on one file would write it at the same instant
  started.autosave.follow(autosaveStored(change.value));
}

export function toggleAutoSave(): void {
  const can = live().capability.autosave();
  if (!can.allowed) { showToast(can.reason, "warn"); return; }
  const on = !live().autosave.enabled();
  setAutoSaveEnabled(on);
  showToast(on
    ? "Autosave is on — edits go to the file you saved to, a moment after you stop typing."
    : "Autosave is off — your changes are only written when you press Save.", "ok");
}

export interface SaveDocOptions {
  readonly auto?: boolean;
  readonly force?: boolean;
  readonly saveAs?: boolean;
}

function saveKind(opts: SaveDocOptions): LegacySaveKind {
  if (opts.saveAs) return "saveAs";
  if (opts.force) return "force";
  return opts.auto ? "auto" : "save";
}

const COPY_WAITING_MS = 5000;
const COPY_WAITING = "The last save has not finished, so this copy is waiting for it. Export still works if you need a copy now.";

function sayIfKeptWaiting(mine: Started, saved: Promise<unknown>): void {
  const epoch = mine.epoch();
  if (mine.copies.waiting?.epoch === epoch) return;
  mine.copies.waiting?.hush();
  const hush = (): void => {
    if (mine.copies.waiting?.hush !== hush) return;
    mine.copies.waiting = null;
    mine.timers.stop(timer);
  };
  const timer = mine.timers.start(() => {
    hush();
    // why: a copy asked for in a script since replaced is dropped, and Export would give the script on screen
    if (mine.epoch() === epoch) showToast(COPY_WAITING, "warn");
  }, COPY_WAITING_MS);
  mine.copies.waiting = { epoch, hush };
  void saved.then(hush, hush);
}

export function saveDoc(opts?: SaveDocOptions | null): Promise<void> {
  const can = live().capability.saveDestinations();
  if (!can.allowed) { showToast(can.reason, "warn"); return Promise.resolve(); }
  const given = opts || {};
  if (!given.auto) resumeAutoSave();
  const mine = live(), begun = mine.copies.begun, kind = saveKind(given);
  const saved = requestSave({ kind });
  if (kind === "saveAs" && mine.copies.begun === begun) sayIfKeptWaiting(mine, saved);
  return saved.then(function () {});
}

export function fileConflicts(): FileConflicts {
  return live().conflicts;
}
