import { createDocumentSession } from "../../application/session/document-session.ts";
import { captureSessionCapabilities } from "../../application/session/capabilities.ts";
import type { AbsorbedKind, Command, CommandOutcome, CommonDocumentSession, DocumentSession, DocumentView, Plan, ReloadedContent, Replay, SessionCounters, SessionListener, SessionPorts, Stamp, StandaloneDocumentSession } from "../../application/session/document-session.ts";
import type { ReportGalleryOverflow } from "../../core/document/gallery.ts";
import type { ChangeSet } from "../../application/session/change-set.ts";
import type { RecordsReconciler } from "../../application/production/broll-records.ts";
import type { CapabilityPort, CellTextPorts, DocumentEntry, EditorPort, EffectPort, ReportPort, StampPorts, TimerPort, UndoPort } from "../../application/session/ports.ts";
import type { SharedDocumentSession } from "../../application/session/shared-session.ts";
import type { EditorFallbackFailure, EditorFallbackRoute } from "../../application/session/editor-fallbacks.ts";
import type { ValidatedDocument } from "../../core/document/validated.ts";
import { cloneState } from "../../core/document/clone.ts";
import { enterSharedDocument } from "../../core/migrate.ts";
import { isPlainObject } from "../../core/document/plain-object.ts";
import type { LiveDocumentPort } from "../../application/transitions/ports.ts";
import { syncCommentAnchors } from "../../core/text/anchors.ts";
import { systemClock } from "../../adapters/identity/ids.ts";
import { cellOf, scriptCellOf } from "../richtext.ts";
import { documentGuardOn, documentView, unwrapped } from "../../application/identity/document-guard.ts";
import { createNumberingReader } from "../../application/session/numbering.ts";
import type { DocumentNumberingReader } from "../../application/session/numbering.ts";
import { timingMarks } from "../../../shared/timing-marks.ts";

declare const SPLITPAGE_TEST_HOOKS: boolean | undefined;

export type SessionReplayRunner = StandaloneDocumentSession["replay"];

export interface SessionUndoPorts {
  readonly adapter: UndoPort;
  readonly route: (run: SessionReplayRunner, stamps: StampPorts, amend: StandaloneDocumentSession["amend"]) => () => void;
}

export interface SessionBridgePorts {
  readonly openSolo?: (doc: ValidatedDocument, capability: CapabilityPort, reload: boolean, kind: ReplacementKind, initialKind?: AbsorbedKind) => "opened" | "skipped" | EditorFallbackFailure;
  readonly editorFallback?: (opening: object, route: EditorFallbackRoute, failure: EditorFallbackFailure) => void;
  readonly entry: SessionPorts["entry"];
  readonly undo: SessionUndoPorts;
  readonly effects: EffectPort;
  readonly capability: CapabilityPort;
  readonly editor: EditorPort;
  readonly records: RecordsReconciler;
  readonly attribution: { readonly attribute: (doc: DocumentView) => Plan | null };
  readonly report: ReportPort;
  readonly timers: TimerPort;
  readonly prepareCommand?: (() => void) | undefined;
}

export interface SharedOwnerPorts {
  readonly entry: DocumentEntry;
  readonly capability: CapabilityPort;
  readonly after: SessionCounters;
  readonly effects: EffectPort;
  readonly refresh: (jobs: ReadonlySet<string>) => void;
  readonly prepareCommand: (() => void) | undefined;
}

export interface ProjectedEditorSession extends SharedDocumentSession {
  readonly flushForCapture?: () => string | null;
  readonly settle?: StandaloneDocumentSession["settle"];
  readonly noteEdit?: StandaloneDocumentSession["noteEdit"];
  readonly stampStandalone?: (task: Stamp) => CommandOutcome;
  readonly suspendInput?: () => () => void;
}

type Owner =
  | { readonly kind: "standalone"; readonly engine: "legacy"; readonly session: DocumentSession }
  | { readonly kind: "standalone" | "shared"; readonly engine: "projected"; readonly session: ProjectedEditorSession; readonly entered: WeakMap<object, ValidatedDocument> };

interface Started {
  readonly numbering: DocumentNumberingReader;
  readonly ports: SessionBridgePorts;
  standaloneCapability: CapabilityPort;
  current: Owner;
  capability: CapabilityPort;
  ended: boolean;
  mergeBase: ValidatedDocument | null;
  documentLifetime: object;
}

let started: Started | null = null;

function running(): Started {
  if (!started) throw new Error("The document session is not started yet");
  return started;
}

export const sessionStamps: StampPorts = Object.freeze({
  clock: systemClock,
  editor: Object.freeze({ name: function () { return running().ports.editor.name(); } })
});

export const sessionTextPorts: CellTextPorts = Object.freeze({
  clock: sessionStamps.clock,
  editor: sessionStamps.editor,
  cells: function (html: string) { return scriptCellOf(html); }
});

interface Hearing {
  readonly listener: SessionListener;
  on: boolean;
}

const changeListeners: Hearing[] = [];
const beatRemovalListeners = new Set<(ids: readonly string[]) => void>();

const refreshListeners: ((jobs: ReadonlySet<string>) => void)[] = [];

const stampListeners: ((changes: ChangeSet) => void)[] = [];

function hearing(entry: Hearing): SessionListener {
  return function (change) {
    if (entry.on) {
      if ((typeof SPLITPAGE_TEST_HOOKS === "undefined" || SPLITPAGE_TEST_HOOKS) && timingMarks.marksOn) performance.mark("measure:render:start");
      try { entry.listener(change); }
      finally { if ((typeof SPLITPAGE_TEST_HOOKS === "undefined" || SPLITPAGE_TEST_HOOKS) && timingMarks.marksOn) performance.mark("measure:render:end"); }
    }
  };
}

function refreshed(ports: SessionBridgePorts): (jobs: ReadonlySet<string>) => void {
  return function (jobs) {
    ports.effects.refresh(jobs);
    refreshListeners.slice().forEach(function (listener) { listener(jobs); });
  };
}

function standaloneEffects(ports: SessionBridgePorts): EffectPort {
  return {
    dirty: change => ports.effects.dirty(change),
    draft: change => ports.effects.draft(change),
    save: change => ports.effects.save(change),
    refresh: refreshed(ports)
  };
}

function createSession(ports: SessionBridgePorts, after: SessionCounters, numbering: DocumentNumberingReader, capability: CapabilityPort, initialKind: AbsorbedKind = "adopt"): DocumentSession {
  const made = createDocumentSession({
    initialKind, entry: ports.entry,
    undo: ports.undo.adapter,
    effects: standaloneEffects(ports),
    capability: capability,
    reconcile: {
      anchors: function (doc) { return syncCommentAnchors(doc, cellOf); },
      records: ports.records
    },
    attribution: ports.attribution,
    report: ports.report,
    timers: ports.timers,
    after: after
  });
  made.subscribe(change => {
    numbering.changed(change.changes);
    if (ports.records.resync) ports.records.resync(made.held(), change.changes);
  });
  changeListeners.forEach(function (entry) { made.subscribe(hearing(entry)); });
  return made;
}

export type ReplacementKind = "document" | "session";

type Announcement = ReplacementKind | "other-script";

const replacedListeners: Array<(kind: Announcement) => void> = [];

let replacementErrors: unknown[] | null = null;

function announceReplaced(kind: Announcement): void {
  const sink = replacementErrors;
  if (!sink) {
    for (const listener of replacedListeners.slice()) listener(kind);
    return;
  }
  for (const listener of replacedListeners.slice()) {
    try { listener(kind); } catch (error) { sink.push(error); }
  }
}

export function collectReplacementErrors<T>(errors: unknown[], run: () => T): T {
  const outer = replacementErrors;
  replacementErrors = errors;
  try { return run(); } finally { replacementErrors = outer; }
}

export interface OwnerSwap {
  readonly commit: () => void;
  readonly restore: () => void;
}

interface SessionCommandHold {
  readonly reason: string;
  readonly scope: "all" | "entries";
  readonly outer: SessionCommandHold | null;
}

let commandHold: SessionCommandHold | null = null;

function heldCommandOutcome(hold: SessionCommandHold): CommandOutcome | null {
  for (let current: SessionCommandHold | null = hold; current; current = current.outer) {
    if (current.scope === "all") return { kind: "rejected", reason: current.reason };
  }
  return null;
}

function heldOutcome(): CommandOutcome | null {
  return commandHold ? heldCommandOutcome(commandHold) : null;
}

export function sessionEntryRefusal(): string | null {
  return commandHold ? commandHold.reason : null;
}

export function holdSessionCommands(reason: string, scope: "all" | "entries" = "all"): () => void {
  const outer = commandHold;
  commandHold = { reason, scope, outer };
  let open = true;
  return function () {
    if (!open) return;
    open = false;
    commandHold = outer;
  };
}

export function onDocumentReplaced(listener: () => void, only?: ReplacementKind): () => void {
  const notify = (kind: Announcement): void => {
    if (kind === "other-script" ? only === "document" : only === undefined || only === kind) listener();
  };
  replacedListeners.push(notify);
  return function () {
    const at = replacedListeners.indexOf(notify);
    if (at !== -1) replacedListeners.splice(at, 1);
  };
}

// why: a joined script replaces the session first; whoever keeps words for one file has to hear of the other script too
export function announceOtherScript(): void {
  announceReplaced("other-script");
}

export function onBeatsRemoving(listener: (ids: readonly string[]) => void): () => void {
  beatRemovalListeners.add(listener);
  return () => { beatRemovalListeners.delete(listener); };
}

export function onRefresh(listener: (jobs: ReadonlySet<string>) => void): () => void {
  refreshListeners.push(listener);
  return function () {
    const at = refreshListeners.indexOf(listener);
    if (at !== -1) refreshListeners.splice(at, 1);
  };
}

export function onStamped(listener: (changes: ChangeSet) => void): () => void {
  stampListeners.push(listener);
  return function () {
    const at = stampListeners.indexOf(listener);
    if (at !== -1) stampListeners.splice(at, 1);
  };
}

export function onSessionChange(listener: SessionListener): () => void {
  const entry: Hearing = { listener: listener, on: true };
  changeListeners.push(entry);
  if (started) started.current.session.subscribe(hearing(entry));
  return function () {
    entry.on = false;
    const at = changeListeners.indexOf(entry);
    if (at !== -1) changeListeners.splice(at, 1);
  };
}

function swept<T>(outcome: T): T {
  if (documentGuardOn()) unwrapped(ownerDocument());
  return outcome;
}

function legacyOnly(kind: Owner["kind"], member: string): string {
  return kind === "shared" ? "standalone only while the session is shared: " + member : "legacy session only: " + member;
}

function owner(): CommonDocumentSession {
  return running().current.session;
}

function standalone(member: string) {
  const now = running().current;
  if (now.engine !== "legacy") throw new Error(legacyOnly(now.kind, member));
  return now.session;
}

function refusedWhileProjected(member: string): CommandOutcome | null {
  const now = running().current;
  return now.engine === "projected" ? now.session.refuse(legacyOnly(now.kind, member)) : null;
}

function soloOwner() {
  const current = running().current;
  return current.kind === "standalone" && current.engine === "projected" ? current.session : null;
}

export function settleSoloInput(): void {
  soloOwner()?.flushForCapture?.();
}

const localListeners = new WeakMap<CommonDocumentSession, Set<Hearing>>();

function subscribeLocal(listener: SessionListener): () => void {
  const current = owner();
  if (!soloOwner()) return current.subscribe(listener);
  const entries = localListeners.get(current) ?? new Set<Hearing>();
  localListeners.set(current, entries);
  const entry = { listener, on: true };
  entries.add(entry);
  const stop = current.subscribe(hearing(entry));
  return () => { entry.on = false; entries.delete(entry); stop(); };
}

function carryListeners(old: CommonDocumentSession, next: CommonDocumentSession): void {
  const entries = localListeners.get(old);
  if (!entries) return;
  localListeners.set(next, entries);
  for (const entry of entries) next.subscribe(hearing(entry));
}

function absorbSolo(kind: Exclude<AbsorbedKind, "adopt">, raw: unknown, overflow?: ReportGalleryOverflow) {
  const now = running();
  if (now.ended) return null;
  settleSoloInput();
  const previous = ownerDocument();
  if (kind === "reload") {
    if (!previous) return null;
    const content = raw as ReloadedContent;
    raw = { ...previous, title: content.title, rows: content.rows };
  }
  if (raw != null && !isPlainObject(raw)) return previous;
  const next = raw == null ? null : now.ports.entry(cloneState(raw), overflow);
  const capability = now.standaloneCapability;
  const attempted = next ? now.ports.openSolo?.(next, capability, true, "session", kind) : undefined;
  if (attempted === "opened") return ownerDocument();
  const old = now.current.session;
  const legacy = createSession(now.ports, { epoch: old.epoch(), generation: old.generation() }, now.numbering, capability, kind);
  now.current = { kind: "standalone", engine: "legacy", session: legacy };
  carryListeners(old, legacy);
  old.dispose();
  const result = legacy.adopt(next);
  announceReplaced("session");
  if (result && typeof attempted === "object" && now.current.session === legacy) {
    now.ports.editorFallback?.(now.documentLifetime, kind, attempted);
  }
  return result;
}

const session: DocumentSession = {
  epoch: function () { return owner().epoch(); },
  generation: function () { return owner().generation(); },
  read: function <T>(select: (doc: DocumentView | null) => T): T { return owner().read(select); },
  held: function () { return standalone("held").held(); },
  adopt: function (raw: unknown) { return standalone("adopt").adopt(unwrapped(raw)); },
  absorbDisk: function (raw: unknown) {
    if (soloOwner() && running().ports.openSolo) return absorbSolo("disk", unwrapped(raw));
    return standalone("absorbDisk").absorbDisk(unwrapped(raw));
  },
  absorbRecovery: function (raw: unknown) {
    if (soloOwner() && running().ports.openSolo) return absorbSolo("recovery", unwrapped(raw));
    return standalone("absorbRecovery").absorbRecovery(unwrapped(raw));
  },
  absorbMerged: function (kind: "disk" | "recovery", merged: ValidatedDocument | null) {
    if (soloOwner() && running().ports.openSolo) return absorbSolo(kind, unwrapped(merged));
    return standalone("absorbMerged").absorbMerged(kind, unwrapped(merged));
  },
  absorbReload: function (content: ReloadedContent, onGalleryOverflow?: ReportGalleryOverflow) {
    if (soloOwner() && running().ports.openSolo) return absorbSolo("reload", unwrapped(content), onGalleryOverflow);
    return standalone("absorbReload").absorbReload(unwrapped(content), onGalleryOverflow);
  },
  settle: function (kind: AbsorbedKind) { (soloOwner()?.settle ?? standalone("settle").settle)(kind); },
  run: function (command: Command) {
    if ((typeof SPLITPAGE_TEST_HOOKS === "undefined" || SPLITPAGE_TEST_HOOKS) && timingMarks.marksOn) performance.mark("measure:input-command:start");
    try {
      const refused = heldOutcome();
      if (refused) return refused;
      const now = running();
      if (now.current.engine === "legacy") now.ports.prepareCommand?.();
      return swept(owner().run(command));
    }
    finally { if ((typeof SPLITPAGE_TEST_HOOKS === "undefined" || SPLITPAGE_TEST_HOOKS) && timingMarks.marksOn) performance.mark("measure:input-command:end"); }
  },
  replay: function (task: Replay) { return refusedWhileProjected("replay") ?? swept(standalone("replay").replay(task)); },
  amend: function (task: Replay) { return refusedWhileProjected("amend") ?? swept(standalone("amend").amend(task)); },
  stamp: function (task: Stamp) {
    const current = running().current;
    if (current.kind === "standalone" && current.engine === "projected" && current.session.stampStandalone) {
      return swept(current.session.stampStandalone(task));
    }
    return refusedWhileProjected("stamp") ?? swept(standalone("stamp").stamp(task));
  },
  noteEdit: function (changes?: ChangeSet) { (soloOwner()?.noteEdit ?? standalone("noteEdit").noteEdit)(changes); swept(null); },
  refresh: function (job: string) { owner().refresh(job); },
  cancelRefresh: function (jobs: readonly string[]) { owner().cancelRefresh(jobs); },
  subscribe: subscribeLocal,
  dispose: function () {
    const now = running();
    now.ended = true;
    now.current.session.dispose();
  }
};

const STALE: CommandOutcome = Object.freeze({ kind: "noop" });

export function startSessionBridge(ports: SessionBridgePorts): () => void {
  if (started) throw new Error("The document session is already started; stop it first");
  const numbering = createNumberingReader();
  const capability = captureSessionCapabilities(ports.capability);
  const mine: Started = { ports: ports, numbering, standaloneCapability: capability, capability, current: { kind: "standalone", engine: "legacy", session: createSession(ports, { epoch: 0, generation: 0 }, numbering, capability) }, ended: false, mergeBase: null, documentLifetime: {} };
  const releases: (() => void)[] = [];
  const release = (): void => {
    if (started === mine) started = null;
    try {
      mine.current.session.dispose();
    } finally {
      while (releases.length) releases.pop()?.();
    }
  };
  started = mine;
  try {
    releases.push(ports.undo.route(function (task) {
      if (started !== mine) return STALE;
      return heldOutcome() ?? refusedWhileProjected("replay") ?? swept(standalone("replay").replay(task));
    }, sessionStamps, function (task) {
      if (started !== mine) return STALE;
      return heldOutcome() ?? refusedWhileProjected("amend") ?? swept(standalone("amend").amend(task));
    }));
  } catch (error) {
    release();
    throw error;
  }
  let stopped = false;
  return function () {
    if (stopped) return;
    stopped = true;
    release();
  };
}

export function sessionStarted(): boolean {
  return started !== null;
}

export function adoptReplacement(doc: ValidatedDocument, capability?: CapabilityPort, reload = false,
  route: "open" | "recover-shared-entry" = "open"): void {
  const now = running();
  if (now.ended) return;
  if (now.current.kind === "shared" && !capability) throw new Error("Leaving a shared session takes the standalone capabilities");
  const nextCapability = capability
    ? captureSessionCapabilities(capability)
    : now.current.engine === "projected" ? now.standaloneCapability : now.capability;
  const attempted = now.ports.openSolo?.(unwrapped(doc), nextCapability, reload, "document");
  if (attempted === "opened") return;
  adoptLegacyReplacement(doc, nextCapability, reload);
  if (typeof attempted === "object" && ownerDocument() === unwrapped(doc)) {
    now.ports.editorFallback?.(now.documentLifetime, route, attempted);
  }
}

export function adoptLegacyReplacement(doc: ValidatedDocument, nextCapability: CapabilityPort, reload = false): void {
  const now = running(), old = now.current.session;
  const next = createSession(now.ports, { epoch: old.epoch(), generation: old.generation() }, now.numbering, nextCapability);
  now.current = { kind: "standalone", engine: "legacy", session: next };
  now.capability = nextCapability;
  now.standaloneCapability = nextCapability;
  if (!reload) now.documentLifetime = {};
  old.dispose();
  next.adopt(unwrapped(doc));
  announceReplaced("document");
}

function swapBack(now: Started, previous: Owner, previousCapability: CapabilityPort, previousLifetime: object, replaced: CommonDocumentSession, previousStandaloneCapability = now.standaloneCapability): () => void {
  return function () {
    if (now.current.session !== replaced) return;
    now.current = previous;
    now.capability = previousCapability;
    now.standaloneCapability = previousStandaloneCapability;
    now.documentLifetime = previousLifetime;
    try { replaced.dispose(); } finally { announceReplaced("session"); }
  };
}

export function upgradeStandalone(doc: ValidatedDocument): void {
  const now = running();
  const attempted = now.ports.openSolo?.(doc, now.standaloneCapability, true, "session");
  if (typeof attempted === "object" && now.current.engine === "legacy" && ownerDocument() === unwrapped(doc)) {
    now.ports.editorFallback?.(now.documentLifetime, "leave-shared", attempted);
  }
}

export function adoptShared(build: (ports: SharedOwnerPorts) => SharedDocumentSession, capability: CapabilityPort): OwnerSwap {
  return adoptProjected("shared", build, capability);
}

export function adoptProjectedStandalone(build: (ports: SharedOwnerPorts) => ProjectedEditorSession, capability: CapabilityPort,
  options?: { reload?: boolean; replacementKind?: ReplacementKind; absorb?: boolean }): OwnerSwap {
  return adoptProjected("standalone", build, capability, options);
}

// why: closures made in one function keep all its variables, so the new session is built without the previous one
function buildProjected(now: Started, kind: Owner["kind"], build: (ports: SharedOwnerPorts) => SharedDocumentSession,
  given: { readonly capability: CapabilityPort; readonly after: SessionCounters; readonly entered: WeakMap<object, ValidatedDocument>;
    readonly deferred: boolean; readonly replacementKind: ReplacementKind | undefined }): SharedDocumentSession {
  const { entered, replacementKind } = given;
  const effects = kind === "standalone" ? standaloneEffects(now.ports)
    : { dirty: () => {}, draft: () => {}, save: () => {}, refresh: refreshed(now.ports) };
  const made = build({
    entry: function (raw) {
      if ((typeof SPLITPAGE_TEST_HOOKS === "undefined" || SPLITPAGE_TEST_HOOKS) && timingMarks.marksOn) performance.mark("measure:document-entry:start");
      try {
        const doc = enterSharedDocument(raw);
        entered.set(doc, doc);
        return doc;
      } finally { if ((typeof SPLITPAGE_TEST_HOOKS === "undefined" || SPLITPAGE_TEST_HOOKS) && timingMarks.marksOn) performance.mark("measure:document-entry:end"); }
    },
    capability: given.capability,
    after: given.after,
    effects,
    refresh: effects.refresh,
    prepareCommand: now.ports.prepareCommand
  });
  if (made.read(doc => doc !== null)) {
    made.dispose();
    throw new Error("A shared owner is adopted before it is hydrated, so the app hears its first document");
  }
  let hydrating = given.deferred;
  made.subscribe(({ kind: changeKind, changes }) => {
    now.numbering.changed(changes);
    if (hydrating) {
      hydrating = false;
      announceReplaced(replacementKind ?? "session");
    }
    // why: the presence publisher must see the old selection before view listeners restore focus.
    if (kind === "shared" && changes.rowsRemoved.length && changeKind === "remote" && made.isPeerProjection()) {
      for (const listener of beatRemovalListeners) listener(changes.rowsRemoved);
    }
  });
  return made;
}

function adoptProjected(kind: Owner["kind"], build: (ports: SharedOwnerPorts) => SharedDocumentSession, capability: CapabilityPort,
  options?: { reload?: boolean; replacementKind?: ReplacementKind; absorb?: boolean }): OwnerSwap {
  const now = running();
  if (now.ended) throw new Error("The document session has ended");
  if (now.current.kind === "shared") throw new Error("The document session is shared already");
  const previous = now.current, previousCapability = now.capability, previousLifetime = now.documentLifetime, old = previous.session;
  const nextCapability = captureSessionCapabilities(capability);
  const entered = new WeakMap<object, ValidatedDocument>();
  const hydrating = kind === "standalone" && options?.replacementKind === "document";
  const made = buildProjected(now, kind, build, {
    capability: nextCapability,
    after: { epoch: old.epoch(), generation: old.generation() },
    entered, deferred: hydrating, replacementKind: options?.replacementKind
  });
  changeListeners.forEach(function (entry) { made.subscribe(hearing(entry)); });
  if (options?.absorb) carryListeners(old, made);
  let resume: (() => void) | undefined;
  try {
    resume = previous.engine === "projected" ? previous.session.suspendInput?.() : undefined;
  } catch (error) {
    made.dispose();
    throw error;
  }
  now.current = { kind, engine: "projected", session: made, entered };
  now.capability = nextCapability;
  const restore = swapBack(now, previous, previousCapability, previousLifetime, made);
  if (options?.replacementKind === "document") now.standaloneCapability = nextCapability;
  if (!options?.reload) now.documentLifetime = {};
  if (!hydrating) announceReplaced(options?.replacementKind ?? "session");
  return {
    commit: () => { if (now.current.session === made) old.dispose(); },
    restore: () => {
      if (now.current.session !== made) return;
      try { restore(); } finally { resume?.(); }
    }
  };
}

export function landStandalone(doc: ValidatedDocument, capability: CapabilityPort): OwnerSwap {
  const now = running();
  if (now.current.kind !== "shared") throw new Error("Only a shared session lands a standalone copy");
  const previous = now.current, previousCapability = now.capability, previousStandaloneCapability = now.standaloneCapability, old = previous.session;
  const nextCapability = captureSessionCapabilities(capability);
  const next = createSession(now.ports, { epoch: old.epoch(), generation: old.generation() }, now.numbering, nextCapability);
  const previousLifetime = now.documentLifetime;
  now.current = { kind: "standalone", engine: "legacy", session: next };
  now.capability = nextCapability;
  now.standaloneCapability = nextCapability;
  now.documentLifetime = {};
  try {
    next.adopt(unwrapped(doc));
  } catch (error) {
    now.current = previous;
    now.capability = previousCapability;
    now.standaloneCapability = previousStandaloneCapability;
    now.documentLifetime = previousLifetime;
    next.dispose();
    throw error;
  }
  announceReplaced("session");
  return { commit: () => { if (now.current.session === next) old.dispose(); }, restore: swapBack(now, previous, previousCapability, previousLifetime, next, previousStandaloneCapability) };
}

export function sharedSession(): boolean {
  return started !== null && started.current.kind === "shared";
}

export function projectedSession(): boolean {
  return started !== null && started.current.engine === "projected";
}

export function sharedPeerProjection(): boolean {
  return started?.current.kind === "shared" && started.current.session.isPeerProjection();
}

export function sharedRecoverySession(): Pick<SharedDocumentSession, "recovery" | "subscribe"> | null {
  return started?.current.kind === "shared" ? started.current.session : null;
}

// why: The shared session hands its projection to readers typed as a view; keeping the entry's own result gives
// the app's readers that same object, and only the core entry may make a validated document.
function ownerDocument(): ValidatedDocument | null {
  if (!started) return null;
  const now = started.current;
  if (now.engine === "legacy") return now.session.held();
  return now.session.read(function (view) {
    if (view === null) return null;
    const doc = now.entered.get(view);
    if (!doc) throw new Error("The shared projection did not come through the bridge's entry");
    return doc;
  });
}

export function heldDocument(): ValidatedDocument | null {
  if (started && started.current.engine !== "legacy") throw new Error(legacyOnly(started.current.kind, "held"));
  return ownerDocument();
}

export function currentDocument(): ValidatedDocument | null {
  const doc = ownerDocument();
  return doc === null ? null : documentView(doc);
}

export function documentNumbering() {
  return running().numbering.read(currentDocument());
}


export const liveDocumentPort: LiveDocumentPort = Object.freeze({
  current: currentDocument,
  assign: (doc: ValidatedDocument, reload?: boolean) => adoptReplacement(doc, undefined, reload)
});

export function saveDocumentLifetime(): object {
  return running().documentLifetime;
}

export function mergeBase(): ValidatedDocument | null {
  return started ? started.mergeBase : null;
}

export function holdMergeBase(base: ValidatedDocument | null): void {
  running().mergeBase = unwrapped(base);
}

export function readSession<T>(select: (doc: DocumentView | null) => T): T {
  return session.read(select);
}

export function runCommand(command: Command): CommandOutcome {
  return session.run(command);
}

export function runDocumentEdit(command: Command): boolean {
  const outcome = runCommand(command);
  if (outcome.kind === "failed") throw outcome.error;
  return outcome.kind === "applied" || outcome.kind === "committed";
}

export function stampDocument(task: Stamp): CommandOutcome {
  const outcome = session.stamp(task);
  if (outcome.kind === "applied") {
    const changes = outcome.changes;
    stampListeners.slice().forEach(function (listener) { listener(changes); });
  }
  return outcome;
}

export function editAllowed(): boolean {
  return running().capability.edit().allowed;
}

export function pendingAttribution(): Plan | null {
  return readSession(doc => doc && running().ports.attribution.attribute(doc));
}

function attribute(): void {
  const outcome = session.stamp({ name: "attribute", plan: function (doc) { return running().ports.attribution.attribute(doc); } });
  if (outcome.kind === "failed") throw outcome.error;
}

export function noteSessionEdit(changes?: ChangeSet): void {
  attribute();
  session.noteEdit(changes);
}

export function noteDiskUpdate(next: unknown): ValidatedDocument | null {
  return session.absorbDisk(next);
}

export function noteRecovery(next: unknown): ValidatedDocument | null {
  return session.absorbRecovery(next);
}

export function noteMerged(kind: "disk" | "recovery", merged: ValidatedDocument | null): ValidatedDocument | null {
  return session.absorbMerged(kind, merged);
}

export function noteReload(content: ReloadedContent, onGalleryOverflow?: ReportGalleryOverflow): ValidatedDocument | null {
  return session.absorbReload(content, onGalleryOverflow);
}

export function noteAbsorbedDirty(kind: AbsorbedKind): void {
  attribute();
  session.settle(kind);
}

export function requestRefresh(job: string): void {
  session.refresh(job);
}

export function cancelRefresh(jobs: readonly string[]): void {
  if (started && !started.ended) started.current.session.cancelRefresh(jobs);
}

export function liveSession(): CommonDocumentSession {
  return session;
}

export function currentCapabilities(): CapabilityPort {
  return running().capability;
}

export function standaloneSession(): StandaloneDocumentSession {
  return session;
}
