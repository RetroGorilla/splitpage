import type { ValidatedDocument } from "../../core/document/validated.ts";
import { WHOLE_DOCUMENT, changeSet } from "./change-set.ts";
import type { ChangeSet, SessionChange, TransactionKind } from "./change-set.ts";
import { DISPOSED } from "./document-session.ts";
import type { AbsorbedKind, StandaloneDocumentSession, CommandOutcome, CommonDocumentSession, DocumentView, SessionCounters, SessionListener } from "./document-session.ts";
import { attempt, createEffectScheduler } from "./effects.ts";
import type { RefreshTiming } from "./effects.ts";
import type { DocumentEntry, EffectPort, ReportPort, TimerPort, UndoPort } from "./ports.ts";
import { changesBetween } from "./projection-changes.ts";
import { addListener } from "../listeners.ts";

export type ReplicaOrigin = "local" | "local-command" | "local-undo" | "hydration" | "remote" | "cleanup";

export interface ReplicaFailure { readonly error: unknown }

export interface ReplicaPort {
  readonly revision: () => number;
  readonly isStamp?: () => boolean;
  readonly saveNow?: () => boolean;
  readonly isPeerProjection?: () => boolean;
  readonly project: () => unknown;
  readonly observe: (listener: (origin: ReplicaOrigin | null, failure?: ReplicaFailure) => void) => () => void;
}

export interface SharedSessionPorts {
  readonly replica: ReplicaPort;
  readonly entry: DocumentEntry;
  readonly undo: Pick<UndoPort, "record">;
  readonly effects: EffectPort;
  readonly report: ReportPort;
  readonly timers: TimerPort;
  readonly timing?: RefreshTiming | undefined;
  readonly after?: SessionCounters | undefined;
  readonly refused?: ((reason: string) => void) | undefined;
  readonly prepareCommand?: (() => void) | undefined;
  readonly unsupportedCommands: string;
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
}

export const REENTERED = "reentered";

interface ProjectionStep {
  readonly document: ValidatedDocument;
  readonly changes: ChangeSet;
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
  return { ...session, ...standalone };
}

function createProjection(ports: SharedSessionPorts, initialKind: AbsorbedKind = "adopt") {
  const scheduler = createEffectScheduler(ports.effects, ports.timers, ports.timing);
  const listeners: SessionListener[] = [];
  const admissions: (() => SharedAdmissionAnswer)[] = [];
  let admitting = false;
  const holds: string[] = [];
  let document: ValidatedDocument | null = null;
  let revision = 0;
  let epoch = ports.after ? ports.after.epoch : 0;
  let generation = ports.after ? ports.after.generation : 0;
  const nextEpoch = ports.after?.nextEpoch ?? ((current: number) => current + 1);
  let disposed = false;
  let delivering = false;
  let entered = false;

  function refuse(reason: string): CommandOutcome {
    ports.refused?.(reason);
    return { kind: "rejected", reason, ...(ports.refused ? { notified: true as const } : {}) };
  }

  // why: the change set compares held documents, since the entry port decides what is held
  function projectionStep(previous: ValidatedDocument | null): ProjectionStep {
    const next = ports.entry(ports.replica.project());
    return { document: next, changes: previous ? changesBetween(previous, next) : WHOLE_DOCUMENT };
  }

  function deliver(kind: TransactionKind, changes: ChangeSet, failure: ReplicaFailure | undefined): void {
    const errors: unknown[] = failure ? [failure.error] : [];
    const told = listeners.slice();
    const change: SessionChange = Object.freeze({ kind: kind, epoch: epoch, generation: generation, changes: changes });
    if (kind === "edit") attempt(errors, function () { ports.undo.record(changes); });
    if (kind === "edit" || kind === "replay") scheduler.pass(change).forEach(function (error) { errors.push(error); });
    told.forEach(function (listener) {
      attempt(errors, function () { listener(change); });
    });
    errors.forEach(function (error) { ports.report(error); });
  }

  function receive(origin: ReplicaOrigin | null, failure?: ReplicaFailure): void {
    if (disposed) return;
    const at = ports.replica.revision();
    if (at === revision) {
      if (failure) ports.report(failure.error);
      return;
    }
    let step: ProjectionStep;
    try {
      step = projectionStep(document);
    } catch (error) {
      if (failure) ports.report(failure.error);
      ports.report(error);
      return;
    }
    // why: An unrecognised origin still changed the document; remote is the kind that records and saves nothing.
    const kind = document === null ? initialKind : known(origin) ? ORIGIN_KINDS[origin] : "remote";
    if (!known(origin)) ports.report(new Error(UNRECOGNISED_ORIGIN + ": " + String(origin)));
    document = step.document;
    revision = at;
    if (ports.replica.isStamp?.()) return;
    if (kind === "adopt" || kind === "recovery") epoch = nextEpoch(epoch);
    if (kind === "edit" || kind === "replay") generation++;
    const changes = kind === "adopt" ? WHOLE_DOCUMENT
      : kind === "edit" && ports.replica.saveNow?.() ? changeSet({ ...step.changes, saveNow: true }) : step.changes;
    const outer = delivering;
    delivering = true;
    try {
      deliver(kind, changes, failure);
    } finally {
      delivering = outer;
    }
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

  function run(): CommandOutcome {
    const refused = admit();
    if (refused) return refused;
    entered = true;
    try {
      return refuse(ports.unsupportedCommands);
    } finally {
      entered = false;
    }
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
      deliver("edit", changes, undefined);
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
      return addListener(listeners, listener);
    },
    dispose: function () {
      if (disposed) return;
      disposed = true;
      stop();
      scheduler.dispose();
      listeners.length = 0;
      admissions.length = 0;
      document = null;
    }
  };
  return { session, standalone };
}
