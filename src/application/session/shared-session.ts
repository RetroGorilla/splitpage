import type { SharedOperation } from "../../core/collab/operations.ts";
import type { SharedCommandDescription } from "../../core/collab/undo-record.ts";
import type { SharedProjectionChanges } from "../../core/collab/projection/changes.ts";
import type { SharedRecoveryEntry } from "../../core/collab/recovery.ts";
import type { ValidatedDocument } from "../../core/document/validated.ts";
import { WHOLE_DOCUMENT, changeSet } from "./change-set.ts";
import type { ChangeSet, SessionChange, TransactionKind } from "./change-set.ts";
import { DISPOSED, NO_DOCUMENT } from "./document-session.ts";
import type { AbsorbedKind, StandaloneDocumentSession, Command, CommandOutcome, CommandRefusal, CommonDocumentSession, DocumentView, Plan, SessionCounters, SessionListener, SharedPlan } from "./document-session.ts";
import { attempt, createEffectScheduler } from "./effects.ts";
import type { RefreshTiming } from "./effects.ts";
import type { CapabilityPort, DocumentEntry, EffectPort, ReportPort, TimerPort, UndoPort } from "./ports.ts";
import { changesBetween } from "./projection-changes.ts";

export type ReplicaOrigin = "local" | "local-command" | "local-undo" | "hydration" | "remote" | "cleanup";

export interface ReplicaFailure { readonly error: unknown }

export type ReplicaExecution = { readonly ok: true } | { readonly ok: false; readonly reason: string };

export interface ReplicaPort {
  readonly renameStandaloneTag?: (command: Command, capability: CapabilityPort) => CommandOutcome;
  readonly revision: () => number;
  readonly isStamp?: () => boolean;
  readonly isPeerProjection?: () => boolean;
  readonly project: () => unknown;
  readonly changes: () => SharedProjectionChanges;
  readonly recovery: () => readonly SharedRecoveryEntry[];
  readonly execute: (operations: readonly SharedOperation[], options: { readonly base: number; readonly description: SharedCommandDescription | null }) => ReplicaExecution;
  readonly observe: (listener: (origin: ReplicaOrigin | null, failure?: ReplicaFailure) => void) => () => void;
}

export interface SharedSessionPorts {
  readonly replica: ReplicaPort;
  readonly entry: DocumentEntry;
  readonly undo: Pick<UndoPort, "record">;
  readonly effects: EffectPort;
  readonly capability: CapabilityPort;
  readonly report: ReportPort;
  readonly timers: TimerPort;
  readonly timing?: RefreshTiming | undefined;
  readonly after?: SessionCounters | undefined;
  readonly refused?: ((reason: string) => void) | undefined;
  readonly prepareCommand?: (() => void) | undefined;
  readonly unsupportedCommands?: string;
  readonly readOnlyReason?: string | undefined;
}

export type SharedAdmissionRefusal = Extract<CommandOutcome, { readonly kind: "rejected" | "failed" }>;

export const SHARED_LISTENER_REFUSAL = "buffer-pending";

export const SHARED_ADMISSION_ANNOUNCED = "announced";

export type SharedAdmissionAnswer = boolean | typeof SHARED_ADMISSION_ANNOUNCED;

export interface SharedDocumentSession extends CommonDocumentSession {
  refuse: (reason: string) => CommandOutcome;
  revision: () => number;
  isPeerProjection: () => boolean;
  admit: () => SharedAdmissionRefusal | null;
  hold: (reason: string) => () => void;
  readAt: <T>(select: (doc: DocumentView | null, revision: number) => T) => T;
  beforeCommand: (listener: () => SharedAdmissionAnswer) => () => void;
  subscribeRows: (listener: ChangedRowsListener) => () => void;
  recovery: () => readonly SharedRecoveryEntry[];
}

export type ChangedRowsListener = (rows: SharedProjectionChanges, change: SessionChange) => void;

export const WHOLE_PROJECTION: SharedProjectionChanges = Object.freeze({
  whole: true,
  added: Object.freeze([]),
  removed: Object.freeze([]),
  moved: Object.freeze([]),
  changed: Object.freeze([]),
  fields: Object.freeze([])
});

export const NOT_SHARED = "not shared";

export const REENTERED = "reentered";

interface ProjectionStep {
  readonly document: ValidatedDocument;
  readonly changes: ChangeSet;
  readonly rows: SharedProjectionChanges;
  readonly recovery: readonly SharedRecoveryEntry[];
}

interface Landed {
  readonly change: SessionChange;
  readonly errors: readonly unknown[];
}

interface Running {
  readonly plan: Plan;
  landed: Landed | null;
  lost: { readonly error: unknown } | null;
}

export const ORIGIN_KINDS: Readonly<Record<ReplicaOrigin, TransactionKind>> = Object.freeze({
  "hydration": "adopt",
  "local": "edit",
  "local-command": "edit",
  "local-undo": "replay",
  "remote": "remote",
  "cleanup": "remote"
});

function known(origin: unknown): origin is ReplicaOrigin {
  return typeof origin === "string" && Object.hasOwn(ORIGIN_KINDS, origin);
}

export const UNRECOGNISED_ORIGIN = "A shared transaction had an origin the session does not recognise";

export function createSharedSession(ports: SharedSessionPorts): SharedDocumentSession {
  return createProjection(ports).session;
}

export function createProjectedStandaloneSession(ports: SharedSessionPorts, initialKind: AbsorbedKind) {
  const { session, standalone } = createProjection(ports, initialKind);
  return { ...session, ...standalone, run: (command: Command) =>
    command.name === "rename-tag" && ports.replica.renameStandaloneTag
      ? ports.replica.renameStandaloneTag(command, ports.capability) : session.run(command) };
}

function createProjection(ports: SharedSessionPorts, initialKind: AbsorbedKind = "adopt") {
  const scheduler = createEffectScheduler(ports.effects, ports.timers, ports.timing);
  const listeners: SessionListener[] = [];
  const admissions: (() => SharedAdmissionAnswer)[] = [];
  const rowListeners: ChangedRowsListener[] = [];
  let admitting = false;
  const holds: string[] = [];
  let missed = false;
  let document: ValidatedDocument | null = null;
  let recovery: readonly SharedRecoveryEntry[] = [];
  let revision = 0;
  let epoch = ports.after ? ports.after.epoch : 0;
  let generation = ports.after ? ports.after.generation : 0;
  let disposed = false;
  let delivering = false;
  let running: Running | null = null;
  let entered = false;

  function refuse(reason: string): CommandOutcome {
    ports.refused?.(reason);
    return { kind: "rejected", reason, ...(ports.refused ? { notified: true as const } : {}) };
  }

  // why: The change set compares held documents, since the entry port decides what is held; the replica's
  // report names rows by the projection's own ids and covers one publication, so a missed one makes it whole.
  function projectionStep(previous: ValidatedDocument | null): ProjectionStep {
    const next = ports.entry(ports.replica.project());
    const rows = previous && !missed ? ports.replica.changes() : WHOLE_PROJECTION;
    return { document: next, changes: previous ? changesBetween(previous, next) : WHOLE_DOCUMENT, rows: rows, recovery: ports.replica.recovery() };
  }

  function deliver(kind: TransactionKind, changes: ChangeSet, rows: SharedProjectionChanges, mine: Running | null, failure: ReplicaFailure | undefined): Landed {
    const errors: unknown[] = failure ? [failure.error] : [];
    const told = listeners.slice(), toldRows = rowListeners.slice();
    const change: SessionChange = Object.freeze({ kind: kind, epoch: epoch, generation: generation, changes: changes });
    // why: assumed rule 29 on #1414: undoing a recovery entry would throw the kept typing away.
    const recorded = mine?.plan.shared?.undo !== false;
    if (kind === "edit") attempt(errors, function () { if (recorded) ports.undo.record(changes, mine?.plan.selection); });
    if (kind === "edit" || kind === "replay") scheduler.pass(change).forEach(function (error) { errors.push(error); });
    told.forEach(function (listener) {
      attempt(errors, function () { listener(change); });
    });
    toldRows.forEach(function (listener) {
      attempt(errors, function () { listener(rows, change); });
    });
    errors.forEach(function (error) { ports.report(error); });
    return { change: change, errors: errors };
  }

  function receive(origin: ReplicaOrigin | null, failure?: ReplicaFailure): void {
    if (disposed) return;
    // why: A failed publication is retried at once below; its rows are reported whole rather than trusting the retry.
    if (failure) missed = true;
    const at = ports.replica.revision();
    if (at === revision) {
      if (failure) ports.report(failure.error);
      return;
    }
    const mine = origin === "local-command" && running && !running.landed && !running.lost ? running : null;
    let step: ProjectionStep;
    try {
      step = projectionStep(document);
    } catch (error) {
      if (mine) mine.lost = { error: error };
      missed = true;
      if (failure) ports.report(failure.error);
      ports.report(error);
      return;
    }
    missed = false;
    // why: An unrecognised origin still changed the document; remote is the kind that records and saves nothing.
    const kind = document === null ? initialKind : known(origin) ? ORIGIN_KINDS[origin] : "remote";
    if (!known(origin)) ports.report(new Error(UNRECOGNISED_ORIGIN + ": " + String(origin)));
    document = step.document;
    recovery = step.recovery;
    revision = at;
    if (ports.replica.isStamp?.()) return;
    if (kind === "adopt" || kind === "recovery") epoch++;
    if (kind === "edit" || kind === "replay") generation++;
    const declared = mine && kind === "edit" ? mine.plan.changes : null;
    const changes = kind === "adopt" ? WHOLE_DOCUMENT
      : declared ? changeSet({ ...step.changes, derive: declared.derive, saveNow: declared.saveNow }) : step.changes;
    const outer = delivering;
    delivering = true;
    try {
      const landed = deliver(kind, changes, kind === "adopt" ? WHOLE_PROJECTION : step.rows, mine, failure);
      if (mine) mine.landed = landed;
    } finally {
      delivering = outer;
    }
  }

  function execute(name: string, plan: Plan, shared: SharedPlan, base: number): CommandOutcome {
    const mine: Running = { plan: plan, landed: null, lost: null };
    running = mine;
    try {
      const described = shared.undo === false ? null : shared.description ?? { label: name, selection: null, typing: null };
      // why: standalone keeps the plan's selection with its undo entry; the shared record keeps it for the replay
      const cells = plan.changes.cells.flatMap(cell => cell.rowId !== null && cell.field !== null ? [{ rowId: cell.rowId, field: cell.field }] : []);
      const description = described ? { ...described, ...plan.selection ? { recorded: plan.selection } : {}, ...cells.length ? { cells } : {} } : described;
      const result = ports.replica.execute(shared.operations, { base: base, description: description });
      if (!result.ok) return { kind: "rejected", reason: result.reason };
    } catch (error) {
      if (!mine.landed) return { kind: "failed", error: error };
      ports.report(error);
      const done = mine.landed.change;
      return { kind: "committed", generation: done.generation, changes: done.changes, errors: mine.landed.errors.concat([error]) };
    } finally {
      running = null;
    }
    if (mine.lost) return { kind: "failed", error: mine.lost.error };
    if (!mine.landed) return { kind: "noop" };
    const done = mine.landed.change;
    if (mine.landed.errors.length) return { kind: "committed", generation: done.generation, changes: done.changes, errors: mine.landed.errors.slice() };
    return { kind: "applied", generation: done.generation, changes: done.changes };
  }

  function admit(): SharedAdmissionRefusal | null {
    if (disposed) return { kind: "rejected", reason: DISPOSED };
    const held = holds.at(-1);
    if (held !== undefined) return { kind: "rejected", reason: held };
    if (ports.readOnlyReason) return { kind: "rejected", reason: ports.readOnlyReason };
    if (entered || delivering) return { kind: "rejected", reason: REENTERED };
    if (admitting) return null;
    admitting = true;
    try {
      ports.prepareCommand?.();
      for (const listener of admissions.slice()) {
        const answer = listener();
        if (answer === true) continue;
        return { kind: "rejected", reason: SHARED_LISTENER_REFUSAL, ...(answer === SHARED_ADMISSION_ANNOUNCED ? { notified: true as const } : {}) };
      }
    } catch (error) { return { kind: "failed", error }; }
    finally { admitting = false; }
    return disposed ? { kind: "rejected", reason: DISPOSED } : null;
  }

  function run(command: Command): CommandOutcome {
    const refused = admit();
    if (refused) return refused;
    entered = true;
    try {
      const outcome = decide(command);
      return outcome.kind === "rejected" ? refuse(outcome.reason) : outcome;
    } finally {
      entered = false;
    }
  }

  function decide(command: Command): CommandOutcome {
    if (ports.unsupportedCommands) return { kind: "rejected", reason: ports.unsupportedCommands };
    const doc = document;
    if (!doc) return { kind: "rejected", reason: NO_DOCUMENT };
    if (command.needs === "edit") {
      const can = ports.capability.edit();
      if (!can.allowed) return { kind: "rejected", reason: can.reason };
    }
    const planned = revision;
    let plan: Plan | CommandRefusal | null;
    try {
      plan = command.plan(doc, ports.capability);
    } catch (error) {
      return { kind: "failed", error: error };
    }
    if (!plan) return { kind: "noop" };
    if ("refused" in plan) return { kind: "rejected", reason: plan.refused };
    if (!plan.shared) return { kind: "rejected", reason: NOT_SHARED };
    if (!plan.shared.operations.length) return { kind: "noop" };
    const shared = plan.shared;
    return execute(command.name, plan, shared, shared.base ?? planned);
  }

  const stop = ports.replica.observe(receive);
  if (ports.replica.revision() !== 0) receive("hydration");

  const standalone: Pick<StandaloneDocumentSession, "settle" | "noteEdit"> = {
    settle(kind) {
      if (disposed) return;
      scheduler.pass(Object.freeze({ kind, epoch, generation, changes: WHOLE_DOCUMENT })).forEach(error => ports.report(error));
    },
    noteEdit(changes = WHOLE_DOCUMENT) {
      if (disposed) return;
      generation++;
      deliver("edit", changes, WHOLE_PROJECTION, null, undefined);
    }
  };
  const session: SharedDocumentSession = {
    epoch: function () { return epoch; },
    generation: function () { return generation; },
    revision: function () { return revision; },
    isPeerProjection: () => ports.replica.isPeerProjection?.() ?? true,
    admit: admit,
    hold: function (reason: string) {
      holds.push(reason);
      let open = true;
      return function () {
        if (!open) return;
        open = false;
        const at = holds.lastIndexOf(reason);
        if (at !== -1) holds.splice(at, 1);
      };
    },
    read: function (select) { return select(document); },
    readAt: function (select) { return select(document, revision); },
    recovery: function () { return recovery; },
    run: run,
    refuse,
    beforeCommand: listener => {
      if (disposed) return () => {};
      admissions.push(listener);
      return () => { const at = admissions.indexOf(listener); if (at !== -1) admissions.splice(at, 1); };
    },
    refresh: function (job) { scheduler.refresh(job); },
    cancelRefresh: function (jobs) { scheduler.cancelRefresh(jobs); },
    subscribe: function (listener) {
      if (disposed) return function () {};
      listeners.push(listener);
      return function () {
        const at = listeners.indexOf(listener);
        if (at !== -1) listeners.splice(at, 1);
      };
    },
    subscribeRows: function (listener) {
      if (disposed) return function () {};
      rowListeners.push(listener);
      return function () {
        const at = rowListeners.indexOf(listener);
        if (at !== -1) rowListeners.splice(at, 1);
      };
    },
    dispose: function () {
      if (disposed) return;
      disposed = true;
      stop();
      scheduler.dispose();
      listeners.length = 0;
      rowListeners.length = 0;
      admissions.length = 0;
      document = null;
      recovery = [];
    }
  };
  return { session, standalone };
}
