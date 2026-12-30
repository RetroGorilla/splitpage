import { cloneState } from "../../core/document/clone.ts";
import type { FileTitleChange } from "../../core/document/file-title.ts";
import type { BundledPathLink } from "../../core/document/gallery.ts";
import type { TextSpan } from "../../core/text/edits.ts";
import { stopNativeCaretWait } from "./native-switch-caret.ts";
import { collaborationState, setSharedRetryLocalWrite } from "./collaboration-owner.ts";
import type { OfflineBeatReading, OfflineSavedBeat } from "../../application/collaboration/offline-clashes.ts";
import { waitDuringLifetime } from "../startup/page-lifetime.ts";
import type { Command, CommandOutcome, DocumentStructureIntent, Replay, Stamp } from "../../application/session/document-session.ts";
import { VIEWER_READ_ONLY } from "../../application/collaboration/state.ts";
import { createSessionCapabilities } from "../../application/session/capabilities.ts";
import type { CapabilityPort, ReportPort, TimerPort } from "../../application/session/ports.ts";
import { createSharedSession } from "../../application/session/shared-session.ts";
import type { DocumentOpeningActivity } from "../../application/transitions/ports.ts";
import type { ReplicaPort, SharedDocumentSession, SharedSessionPorts } from "../../application/session/shared-session.ts";
import type { ValidatedDocument } from "../../core/document/validated.ts";
import { upgradeStandalone, adoptReplacement, adoptShared, collectReplacementErrors, currentDocument, holdMergeBase, holdSessionCommands, landStandalone, mergeBase, projectedSession, sessionEntryRefusal, sessionStarted, sharedRecoverySession, sharedSession } from "./session-owner.ts";
import type { OwnerSwap } from "./session-owner.ts";
import { withFilePlaces } from "./shared-file-copy.ts";
import type { SharedUndoRoute } from "./undo.ts";
import { routeSharedUndo, undoOwner } from "./undo.ts";
import { documentReader } from "./ports/document.ts";
import type { NativeEditorRecords } from "./native-shared-records.ts";
import type { FindNativeAccess } from "../../features/find/ports.ts";
import type { FlowWriterPorts } from "../../features/writer/ports.ts";
import type { SharedTagChange, SharedTagChangeResult, TypedTagPick } from "../../features/tags/ports.ts";
import type { createNativePresenceCarets } from "./native-presence-carets.ts";

interface NativeWriterPaintBinding {
  readonly leaveVisual: (cell: HTMLElement) => void;
  readonly captureVisualSelection: NonNullable<FlowWriterPorts["captureVisualSelection"]>;
  readonly headingCandidate: (beat: string) => boolean;
  readonly settle: () => boolean;
  readonly finish: () => void;
  readonly dispose: () => void;
}

export interface SharedSwitchPorts {
  readonly refusal: () => string | null;
  readonly commandRefused: SharedSessionPorts["refused"];
  readonly settle: () => void;
  readonly prepare?: () => Promise<string | null>;
  readonly ownsEntry?: () => boolean;
  readonly keepOutgoing?: (outgoing: ValidatedDocument) => void;
  readonly detach: () => void;
  readonly reattach?: () => void;
  readonly left?: (landed: boolean) => void;
  readonly common: Pick<CapabilityPort, "edit" | "comment">;
  readonly standalone: CapabilityPort;
  readonly migrate: (raw: unknown) => ValidatedDocument;
  readonly docId: () => string;
  readonly editor: () => string;
  readonly report: ReportPort;
  readonly timers: TimerPort;
  readonly now: () => number;
  readonly opening: Pick<DocumentOpeningActivity, "openingPending">;
}

export type SharedSwitchOutcome = { readonly ok: true; readonly recovered?: true } | { readonly ok: false; readonly reason: string };

export const SHARED_ALREADY = "already-shared";
export const SHARED_NOT_RUNNING = "not-shared";
export const SHARED_NO_DOCUMENT = "no-document";
export const SHARED_ENTER_FAILED = "enter-failed";
export const SHARED_LEAVE_FAILED = "leave-failed";
export const SHARED_SWITCHING = "session-switching";

interface Running {
  readonly ports: SharedSwitchPorts;
  readonly session: SharedDocumentSession;
  readonly backend: SharedEditorBackend;
  readonly kept: Record<string, unknown>;
  readonly stopRoute: () => void;
  readonly end: () => void;
}

export interface SharedEditorBackend {
  readonly importRows?: (command: Command, capability: CapabilityPort) => CommandOutcome;
  readonly setTitle?: (command: Command, capability: CapabilityPort) => CommandOutcome;
  readonly tagCell?: (command: Command) => CommandOutcome;
  readonly renameTag?: (command: Command, capability: CapabilityPort) => CommandOutcome;
  readonly stampStandalone?: (task: Stamp) => CommandOutcome;
  readonly setFileTitle?: (naming: FileTitleChange) => boolean;
  readonly relinkVideoPaths?: (links: readonly BundledPathLink[]) => "applied" | "unchanged" | "refused";
  readonly decideParagraphs?: (task: Replay) => void;
  readonly fillGallery?: (change: (draft: ValidatedDocument) => boolean) => boolean;
  readonly clearUndo?: () => void;
  readonly replica: ReplicaPort;
  readonly undo: (admission: Pick<SharedDocumentSession, "admit">) => SharedUndoRoute;
  readonly bind: (session: SharedDocumentSession) => void;
  readonly unbind: () => void;
  readonly settle: () => string | null;
  readonly flushForCapture?: () => string | null;
  readonly isComposing?: () => boolean;
  readonly beforeDocumentSwitch?: () => string | null;
  readonly beforeExplicitLeave?: () => void;
  readonly unconfirmedEdits?: () => boolean;
  readonly captureSelection?: (entering: boolean) => { readonly dispose: () => void; readonly restore: () => void } | null;
  readonly abandon?: () => void;
  readonly drop?: () => void;
  readonly start: () => void;
  readonly finishEntry?: () => Promise<void>;
  readonly failedEntry?: () => ValidatedDocument | null;
  readonly stopIngress?: () => () => void;
  readonly isClosingOrClosed?: () => boolean;
  readonly landing: () => ValidatedDocument | null;
  readonly live: (on: boolean) => void;
  readonly dispose: (attempt: (step: () => void) => boolean) => void;
  readonly unsupportedCommands: string;
  readonly readOnly?: boolean;
  readonly nativeRecords?: NativeEditorRecords;
  readonly nativeFind?: FindNativeAccess;
  readonly offlineReview?: {
    readonly readBeat: (id: string) => OfflineBeatReading | null;
    readonly readWords: (id: string, text: string) => string | null;
    readonly putBack: (beat: OfflineSavedBeat) => boolean;
  };
  readonly paintIsCurrent?: () => boolean;
  readonly publishHeld?: () => void;
  readonly hasWriterPreview?: (beat: string) => boolean;
  readonly finishShotLine?: (cell: Element, keepsRedo: boolean) => void;
  readonly tagVisual?: (cell: Element) => boolean;
  readonly completeBeatTag?: (cell: Element, pick: TypedTagPick) => boolean;
  readonly changeTag?: (cell: HTMLElement, change: SharedTagChange) => SharedTagChangeResult;
  readonly followWords?: (rowId: string, field: "visualText" | "audioText", from: number, to: number) => (() => TextSpan | null) | null;
  readonly bindWriterPaint?: (root: HTMLElement) => NativeWriterPaintBinding | undefined;
  readonly structure?: (intent: DocumentStructureIntent) => CommandOutcome;
  readonly presenceCarets?: ReturnType<typeof createNativePresenceCarets>;
}

type OpenBackend = (hydration: ValidatedDocument, failedClose: () => boolean, attempt: (step: () => void) => boolean) => SharedEditorBackend;

let running: Running | null = null;
const unconfirmedCopies = new WeakSet<ValidatedDocument>();
const installedBackends: { backend: SharedEditorBackend }[] = [];

export function installNativeBackend(backend: SharedEditorBackend): () => void {
  const entry = { backend };
  installedBackends.push(entry);
  return () => {
    const index = installedBackends.indexOf(entry);
    if (index !== -1) installedBackends.splice(index, 1);
  };
}

export function confirmedMergeBase(): ValidatedDocument | null {
  const base = mergeBase();
  return base && unconfirmedCopies.has(base) ? null : base;
}

export function activeBackend(): SharedEditorBackend | null {
  return sharedSession() ? running?.backend ?? null : projectedSession() ? installedBackends.at(-1)?.backend ?? null : null;
}

export function nativeEditorRecords() {
  return activeBackend()?.nativeRecords ?? null;
}

export function nativeEditorFind() {
  return activeBackend()?.nativeFind ?? null;
}

export function nativeOfflineReview() {
  return running?.backend.offlineReview ?? null;
}

export function nativePresenceCarets() {
  return running?.backend.presenceCarets ?? null;
}

export function nativeEditorActive(): boolean {
  return !!activeBackend()?.stopIngress;
}

export function hasNativeWriterPreview(beat: string): boolean {
  return activeBackend()?.hasWriterPreview?.(beat) ?? false;
}

export function completeSharedBeat(cell: Element, pick: TypedTagPick): boolean {
  return activeBackend()?.completeBeatTag?.(cell, pick) ?? false;
}

export function tagNativeVisual(cell: Element): boolean {
  return activeBackend()?.tagVisual?.(cell) ?? false;
}

export function changeSharedTag(cell: HTMLElement, change: SharedTagChange): SharedTagChangeResult {
  return activeBackend()?.changeTag?.(cell, change) ?? "refused";
}

export function bindNativeWriterPaint(root: HTMLElement): NativeWriterPaintBinding | undefined {
  return activeBackend()?.bindWriterPaint?.(root);
}

// why: the fault model of plan section 4: one guarded step never stops the rest, and the first error is reported first
class Faults {
  readonly errors: unknown[] = [];
  attempt(step: () => void): boolean {
    try { step(); return true; } catch (error) { this.errors.push(error); return false; }
  }
  report(ports: SharedSwitchPorts): void {
    for (const error of this.errors) { try { ports.report(error); } catch { break; } }
  }
}

function captureSelection(backend: SharedEditorBackend, faults: Faults, entering: boolean) {
  const captured: { selection?: ReturnType<NonNullable<SharedEditorBackend["captureSelection"]>> } = {};
  faults.attempt(() => { captured.selection = backend.captureSelection?.(entering) ?? null; });
  return captured.selection ?? null;
}

function refusedNow(ports: SharedSwitchPorts, faults: Faults): string | null {
  if (running || sharedSession()) return SHARED_ALREADY;
  let reason: string | null = null;
  return faults.attempt(() => {
    reason = ports.opening.openingPending() || ports.ownsEntry?.() === false ? "opening-pending" : ports.refusal();
  }) ? reason : SHARED_ENTER_FAILED;
}

function failed(ports: SharedSwitchPorts, faults: Faults, reason: string): SharedSwitchOutcome {
  faults.report(ports);
  return { ok: false, reason };
}

export function settleRunningSession(): string | null {
  const now = running, faults = new Faults();
  let holding: string | null = null;
  if (!now || faults.attempt(() => { holding = now.backend.settle(); })) return holding;
  faults.report(now.ports);
  return SHARED_LEAVE_FAILED;
}

export async function enterSharedSession(ports: SharedSwitchPorts, open: OpenBackend, signal?: AbortSignal): Promise<SharedSwitchOutcome> {
  const holdReason = sessionEntryRefusal();
  if (holdReason) return { ok: false, reason: holdReason };
  // why: document opening must remain available during invitation preparation so it can supersede the invitation
  let release = signal ? undefined : holdSessionCommands(SHARED_SWITCHING, ports.ownsEntry ? "all" : "entries");
  const releaseEntries = () => { release?.(); };
  const holdEntries = () => { release ??= holdSessionCommands(SHARED_SWITCHING, "entries"); };
  try { return await enterAvailableSession(ports, releaseEntries, open, signal, holdEntries); } finally { releaseEntries(); }
}

async function enterAvailableSession(ports: SharedSwitchPorts, releaseEntries: () => void, open: OpenBackend,
  signal: AbortSignal | undefined, holdEntries: () => void): Promise<SharedSwitchOutcome> {
  const faults = new Faults();
  const first = refusedNow(ports, faults);
  if (first) return failed(ports, faults, first);
  if (!faults.attempt(() => { ports.settle(); })) return failed(ports, faults, SHARED_ENTER_FAILED);
  // why: a noteEdit() without a selection flushes on a microtask (undo.ts:162), which must run before the owner swap
  await Promise.resolve();
  if (ports.prepare) {
    let prepared: string | null;
    try {
      signal?.throwIfAborted();
      const work = ports.prepare();
      prepared = await (signal ? waitDuringLifetime(work, signal) : work);
    } catch (error) {
      if (signal?.aborted) return { ok: false, reason: "opening-pending" };
      faults.errors.push(error);
      return failed(ports, faults, SHARED_ENTER_FAILED);
    }
    if (prepared) return failed(ports, faults, prepared);
  }
  if (signal?.aborted) return { ok: false, reason: "opening-pending" };
  if (signal && sessionEntryRefusal()) return { ok: false, reason: SHARED_SWITCHING };
  holdEntries();
  const second = refusedNow(ports, faults);
  if (second) return failed(ports, faults, second);
  if (projectedSession() && !faults.attempt(ports.settle)) return failed(ports, faults, SHARED_ENTER_FAILED);
  const current = currentDocument();
  if (!current) return { ok: false, reason: SHARED_NO_DOCUMENT };
  // why: nothing may be accepted between the capture of the kept copy and the landing of one session or the other
  const releaseCommands = holdSessionCommands(SHARED_SWITCHING);
  let kept: Record<string, unknown>, hydration: ValidatedDocument;
  try {
    kept = cloneState(current);
    hydration = ports.migrate({ ...kept, docId: ports.docId() });
  } catch (error) {
    faults.errors.push(error);
    releaseCommands();
    return failed(ports, faults, SHARED_ENTER_FAILED);
  }
  // why: Version history is refused once the shared session runs, so the outgoing text is stored before the swap
  faults.attempt(() => { ports.keepOutgoing?.(current); });
  return enter(ports, faults, { kept, hydration, releaseCommands, releaseEntries }, open);
}

async function enter(ports: SharedSwitchPorts, faults: Faults, prepared: { readonly kept: Record<string, unknown>; readonly hydration: ValidatedDocument;
  readonly releaseCommands: () => void; readonly releaseEntries: () => void }, open: OpenBackend): Promise<SharedSwitchOutcome> {
  const { kept, hydration, releaseCommands } = prepared, base = mergeBase();
  let alive = true, backend: SharedEditorBackend, entering = true, failedDuringEntry = false;
  try {
    backend = open(hydration, () => {
      if (entering) { failedDuringEntry = true; return false; }
      if (running?.backend !== backend) return false;
      const result = leaveSharedSession(ports, false);
      if (!result.ok) ports.report(new Error(`The failed shared session could not land: ${result.reason}`));
      return true;
    }, step => faults.attempt(step));
  } catch (error) {
    faults.errors.unshift(error);
    releaseCommands();
    return failed(ports, faults, SHARED_ENTER_FAILED);
  }
  const made: { session: SharedDocumentSession | null; swap: OwnerSwap | null; stopRoute: (() => void) | null;
    releaseSession: (() => void) | null; bound: boolean; detaching: boolean } = { session: null, swap: null, stopRoute: null, releaseSession: null,
    bound: false, detaching: false };
  // why: an adoption microtask can interrupt a native transaction and queue another microtask with its terminal bytes
  const entrySettled = backend.failedEntry ? new Promise<void>(resolve => { setTimeout(resolve, 0); }) : null;
  const selection = captureSelection(backend, faults, true);
  try {
    const admission = { admit: () => made.session ? made.session.admit() : { kind: "rejected" as const, reason: SHARED_SWITCHING } };
    // why: replacement listeners may already see the shared owner, so Ctrl+Z must reach its undo owner first
    made.stopRoute = routeSharedUndo(backend.undo(admission));
    const denyEdit = () => ({ allowed: false as const, reason: VIEWER_READ_ONLY });
    const common = {
      edit: () => backend.readOnly ? denyEdit() : ports.common.edit(),
      comment: () => backend.readOnly ? denyEdit() : ports.common.comment()
    };
    made.swap = collectReplacementErrors(faults.errors, () => adoptShared(owner => {
      const shared = createSharedSession({
        replica: backend.replica, entry: owner.entry, undo: { record: () => {} },
        effects: { ...owner.effects, refresh: jobs => { if (alive) owner.refresh(jobs); } },
        report: ports.report, timers: ports.timers, after: owner.after, refused: ports.commandRefused,
        prepareCommand: owner.prepareCommand, unsupportedCommands: backend.unsupportedCommands,
        get readOnlyReason() { return backend.readOnly ? VIEWER_READ_ONLY : undefined; }
      });
      const route = backend.structure;
      const session = route ? { ...shared,
        run: (command: Parameters<SharedDocumentSession["run"]>[0]) => command.structure ? route(command.structure) : shared.run(command)
      } : shared;
      made.session = session;
      made.releaseSession = session.hold(SHARED_SWITCHING);
      return session;
    }, createSessionCapabilities("shared", common)));
    if (!made.session) throw new Error("The shared session was not built");
    running = { ports, session: made.session, backend, kept, stopRoute: made.stopRoute, end: () => { alive = false; } };
    collaborationState().enter();
    holdMergeBase(null);
    made.bound = true;
    backend.bind(made.session);
    backend.start();
    // why: detaching runs once everything else has landed; a rollback that reaches it puts back what it changed
    made.detaching = true;
    ports.detach();
    if (entrySettled) {
      await entrySettled;
      if (failedDuringEntry) throw new Error("The native session closed during entry");
    }
    if (backend.finishEntry) {
      await backend.finishEntry();
      if (failedDuringEntry) throw new Error("The native session closed during entry");
    }
    // why: the D34 reset belongs to a successful entry, so a failed one keeps the standalone history
    undoOwner().adopt(null);
  } catch (error) {
    if (entrySettled && !failedDuringEntry) await entrySettled;
    if (selection) faults.attempt(selection.dispose);
    faults.attempt(stopNativeCaretWait);
    faults.errors.unshift(error);
    running = null;
    faults.attempt(() => { setSharedRetryLocalWrite(null); collaborationState().leave(); });
    // why: a shared callback whose timer cannot be cancelled must still not act once the session is gone
    alive = false;
    // why: the kept standalone owner comes back first, with no migration, and only then do the shared parts go
    if (made.bound) faults.attempt(backend.unbind);
    backend.live(false);
    if (made.swap) { const swap = made.swap; faults.attempt(() => { collectReplacementErrors(faults.errors, swap.restore); }); }
    if (!projectedSession()) faults.attempt(() => { undoOwner().track(); });
    if (made.stopRoute) faults.attempt(made.stopRoute);
    faults.attempt(() => { holdMergeBase(base); });
    let recovered = false;
    if (failedDuringEntry) faults.attempt(() => {
      const snapshot = backend.failedEntry?.();
      if (!snapshot) return;
      const landed = ports.migrate({ ...cloneState(snapshot), docId: ports.docId() });
      collectReplacementErrors(faults.errors, () => adoptReplacement(landed, ports.standalone, false, "recover-shared-entry"));
      recovered = true;
      ports.left?.(true);
    });
    if (!recovered && made.detaching && ports.reattach) faults.attempt(ports.reattach);
    backend.dispose(step => faults.attempt(step));
    releaseCommands();
    return failed(ports, faults, SHARED_ENTER_FAILED);
  }
  const swap = made.swap;
  faults.attempt(() => { swap.commit(); });
  made.releaseSession?.();
  releaseCommands();
  if (backend.failedEntry) prepared.releaseEntries();
  entering = false;
  if (selection) {
    faults.attempt(selection.dispose);
    if (running?.backend === backend && sharedRecoverySession() === made.session) faults.attempt(selection.restore);
  }
  faults.report(ports);
  return { ok: true };
}

function sameDocument(landed: ValidatedDocument): boolean {
  const current = currentDocument();
  return current !== null && JSON.stringify(current) === JSON.stringify(landed);
}

export function leaveRunningSharedSession(explicitLeave = true, fileDocId?: string): SharedSwitchOutcome {
  return running ? leaveSharedSession(running.ports, true, explicitLeave, !explicitLeave, fileDocId) : { ok: false, reason: SHARED_NOT_RUNNING };
}

export function leaveSharedSession(ports: SharedSwitchPorts, preserveSelection = true, explicitLeave = false, documentSwitch = false, fileDocId?: string): SharedSwitchOutcome {
  const holdReason = sessionEntryRefusal();
  if (holdReason) return { ok: false, reason: holdReason };
  const release = holdSessionCommands(SHARED_SWITCHING, "entries");
  try { return leaveAvailableSession(ports, preserveSelection, explicitLeave, documentSwitch, fileDocId); } finally { release(); }
}

function leaveAvailableSession(ports: SharedSwitchPorts, preserveSelection: boolean, explicitLeave: boolean, documentSwitch: boolean, fileDocId?: string): SharedSwitchOutcome {
  const now = running;
  if (!now) return { ok: false, reason: SHARED_NOT_RUNNING };
  ports = now.ports;
  const faults = new Faults();
  let holding: string | null = null;
  if (!faults.attempt(() => { holding = now.backend.settle(); })) return failed(ports, faults, SHARED_LEAVE_FAILED);
  if (holding) return { ok: false, reason: holding };
  if (documentSwitch) {
    if (!faults.attempt(() => { holding = now.backend.beforeDocumentSwitch?.() ?? null; })) return failed(ports, faults, SHARED_LEAVE_FAILED);
    if (holding) return { ok: false, reason: holding };
  }
  const selection = preserveSelection ? captureSelection(now.backend, faults, false) : null;
  const holds: { session: (() => void) | null; commands: (() => void) | null } = { session: null, commands: null };
  let resumeIngress: (() => void) | undefined;
  const keep = (error: unknown): SharedSwitchOutcome => {
    if (selection) faults.attempt(selection.dispose);
    faults.errors.unshift(error);
    now.backend.live(true);
    faults.attempt(() => { now.backend.bind(now.session); });
    resumeIngress?.();
    holds.session?.();
    holds.commands?.();
    return failed(ports, faults, SHARED_LEAVE_FAILED);
  };
  try { now.backend.unbind(); } catch (error) { return keep(error); }
  // why: the restart may still settle typing into the session; from here to the landing nothing more is accepted
  holds.session = now.session.hold(SHARED_SWITCHING);
  holds.commands = holdSessionCommands(SHARED_SWITCHING);
  let landed: ValidatedDocument, unconfirmed = false;
  try {
    resumeIngress = now.backend.stopIngress?.();
    // why: the copy is taken after the bindings settled on restart, and admission stays closed until it has landed
    const current = now.backend.landing();
    landed = ports.migrate(withFilePlaces({ ...(current ? cloneState(current) : now.kept), docId: fileDocId ?? ports.docId() }, explicitLeave));
    if (explicitLeave) {
      // why: leaving erases the copy on this device, so edits the relay never confirmed are then only in this script
      unconfirmed = now.backend.unconfirmedEdits?.() ?? false;
      now.backend.beforeExplicitLeave?.();
    }
  } catch (error) { return keep(error); }
  now.backend.live(false);
  let swap: OwnerSwap;
  try {
    swap = collectReplacementErrors(faults.errors, () => landStandalone(landed, ports.standalone));
  } catch (error) { return keep(error); }
  let same = false;
  faults.attempt(() => { same = sameDocument(landed); });
  if (!same) {
    faults.attempt(() => { collectReplacementErrors(faults.errors, swap.restore); });
    return keep(new Error("The standalone copy did not land as captured"));
  }
  // why: an interrupted write schedules its close notification for a microtask, but disposal removes the listener first
  const recovered = documentSwitch && now.backend.isClosingOrClosed?.();
  let landedDocument = documentReader.current();
  running = null;
  now.end();
  faults.attempt(() => { setSharedRetryLocalWrite(null); collaborationState().leave(); });
  faults.attempt(() => { swap.commit(); });
  faults.attempt(now.stopRoute);
  now.backend.dispose(step => faults.attempt(step));
  if (landedDocument && documentReader.current() === landedDocument) {
    faults.attempt(() => { upgradeStandalone(landed); });
    landedDocument = documentReader.current();
  }
  holds.commands();
  faults.attempt(stopNativeCaretWait);
  if (selection) {
    faults.attempt(selection.dispose);
    if (landedDocument && sessionStarted() && !sharedSession() && documentReader.current() === landedDocument) faults.attempt(selection.restore);
  }
  // why: a copy landed by choice is still in the shared script, and one a failure landed may be the only one there is
  if ((explicitLeave || documentSwitch) && !recovered) faults.attempt(() => {
    holdMergeBase(cloneState(landed));
    const base = mergeBase();
    if (base && unconfirmed && fileDocId === undefined) unconfirmedCopies.add(base);
  });
  const left = ports.left;
  if (left) faults.attempt(() => { left(true); });
  faults.report(ports);
  return recovered ? { ok: true, recovered: true } : { ok: true };
}

function dropRunning(now: Running, reason: string): void {
  const faults = new Faults(), ports = now.ports;
  faults.errors.push(new Error(`The shared session ended without landing a standalone copy: ${reason}`));
  running = null;
  now.end();
  faults.attempt(() => { setSharedRetryLocalWrite(null); collaborationState().leave(); });
  now.backend.live(false);
  faults.attempt(stopNativeCaretWait);
  // why: a dropped session releases every surface first, so the bindings tear down whatever the surfaces held
  faults.attempt(() => { now.backend.drop?.(); });
  faults.attempt(now.backend.unbind);
  faults.attempt(now.stopRoute);
  now.backend.dispose(step => faults.attempt(step));
  const left = ports.left;
  if (left) faults.attempt(() => { left(false); });
  faults.report(ports);
}

export function forceLeaveSharedSession(): SharedSwitchOutcome {
  const now = running;
  if (!now) return { ok: false, reason: SHARED_NOT_RUNNING };
  const first = leaveSharedSession(now.ports, false);
  if (first.ok || running !== now) return first;
  const faults = new Faults();
  faults.attempt(() => { now.backend.abandon?.(); });
  faults.report(now.ports);
  const second = leaveSharedSession(now.ports, false);
  if (second.ok || running !== now) return second;
  dropRunning(now, second.reason);
  return second;
}
