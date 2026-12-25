import type { SharedProjectionGalleryOverflow } from "../../core/collab/projection/gallery.ts";
import type { ValidatedDocument } from "../../core/document/validated.ts";
import { WHOLE_DOCUMENT, changeSet } from "./change-set.ts";
import type { ChangeSet, SessionChange, TransactionKind } from "./change-set.ts";
import { DISPOSED } from "./document-session.ts";
import type { AbsorbedKind, StandaloneDocumentSession, CommandOutcome, CommonDocumentSession, DocumentView, SessionCounters, SessionListener } from "./document-session.ts";
import { attempt, createEffectScheduler } from "./effects.ts";
import type { RefreshTiming } from "./effects.ts";
import type { DocumentEntry, EffectPort, ReportPort, TimerPort, UndoPort } from "./ports.ts";
import { changesBetween } from "./projection-changes.ts";

export interface SharedProjectionRowChange {
  readonly id: string;
  readonly fields: readonly string[];
}

export interface SharedProjectionChanges {
  readonly whole: boolean;
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly moved: readonly string[];
  readonly changed: readonly SharedProjectionRowChange[];
  readonly fields: readonly string[];
}

export type SharedProjectionFragmentReason = "missing-boundary" | "invalid-prefix" | "missing-beat" | "wrong-shape-beat" | "unowned-beat" | "foreign-segment" | "duplicate-boundary" | "invalid-beat-id";

export interface SharedBufferRecoveryMetadata {
  readonly bufferSourceOwner: string;
  readonly bufferPaintedBase: number;
}

export interface SharedRemovalBufferSource { readonly beat: string; readonly metadata: SharedBufferRecoveryMetadata }

export interface SharedTagProjectionRejection {
  readonly kind: "crossing-tag" | "deleted-tag";
  readonly occurrence: string;
  readonly tag: string;
  readonly from: number;
  readonly to: number;
  readonly words: string;
}

export interface SharedRecoveryRemoval {
  readonly ids: readonly string[];
  readonly by: string;
  readonly edited: readonly { readonly client: number; readonly clock: number }[];
}

export type SharedRecoveryEntry =
  | (SharedTagProjectionRejection & { readonly rowId: string; readonly field: "audioText" | "visualText"; readonly start: string | null })
  | (SharedProjectionGalleryOverflow & { readonly kind: "gallery-overflow"; readonly rowId: string })
  | { readonly kind: "removed-beat"; readonly row: Readonly<Record<string, unknown>>; readonly members: readonly string[]; readonly removal?: SharedRecoveryRemoval;
    readonly buffer?: readonly SharedRemovalBufferSource[]; readonly splitBy?: string; readonly comments?: readonly string[] }
  | { readonly kind: "comment-without-words"; readonly comment: string; readonly rowId: string | null; readonly field: string | null }
  | { readonly kind: "reply-without-comment"; readonly reply: string; readonly commentId: string }
  | { readonly kind: "unprojectable-fragment"; readonly reason: SharedProjectionFragmentReason; readonly owner: string | null; readonly segment: string;
    readonly field: "audioText" | "heading"; readonly from: number; readonly to: number; readonly html: string; readonly start: string | null }
  | { readonly kind: "scene-with-no-beats"; readonly heading: Readonly<Record<string, unknown>>; readonly beforeRowId: string | null }
  | { readonly kind: "removed-heading"; readonly heading: Readonly<Record<string, unknown>>; readonly removal?: SharedRecoveryRemoval }
  | { readonly kind: "deleted-person"; readonly person: string; readonly name: string; readonly by: string;
    readonly owners: readonly { readonly collection: "tags" | "shots"; readonly record: string }[]; readonly mentions: readonly string[] }
  | SharedDeletedRecordEntry;

export interface SharedDeletedRecordEntry {
  readonly kind: "deleted-record";
  readonly collection: "comments" | "replies" | "people" | "tags" | "shots" | "gallery";
  readonly record: string;
  readonly field: "props" | "links" | null;
  readonly entry: string | null;
  readonly fields: Readonly<Record<string, unknown>>;
  readonly by: string;
  readonly changed: readonly string[];
  readonly state: string;
}

export type ReplicaOrigin = "local" | "local-command" | "local-undo" | "hydration" | "remote" | "cleanup";

export interface ReplicaFailure { readonly error: unknown }

export interface ReplicaPort {
  readonly revision: () => number;
  readonly isStamp?: () => boolean;
  readonly saveNow?: () => boolean;
  readonly isPeerProjection?: () => boolean;
  readonly project: () => unknown;
  readonly changes: () => SharedProjectionChanges;
  readonly recovery: () => readonly SharedRecoveryEntry[];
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

export const REENTERED = "reentered";

interface ProjectionStep {
  readonly document: ValidatedDocument;
  readonly changes: ChangeSet;
  readonly rows: SharedProjectionChanges;
  readonly recovery: readonly SharedRecoveryEntry[];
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

  function deliver(kind: TransactionKind, changes: ChangeSet, rows: SharedProjectionChanges, failure: ReplicaFailure | undefined): void {
    const errors: unknown[] = failure ? [failure.error] : [];
    const told = listeners.slice(), toldRows = rowListeners.slice();
    const change: SessionChange = Object.freeze({ kind: kind, epoch: epoch, generation: generation, changes: changes });
    if (kind === "edit") attempt(errors, function () { ports.undo.record(changes); });
    if (kind === "edit" || kind === "replay") scheduler.pass(change).forEach(function (error) { errors.push(error); });
    told.forEach(function (listener) {
      attempt(errors, function () { listener(change); });
    });
    toldRows.forEach(function (listener) {
      attempt(errors, function () { listener(rows, change); });
    });
    errors.forEach(function (error) { ports.report(error); });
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
    let step: ProjectionStep;
    try {
      step = projectionStep(document);
    } catch (error) {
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
    const changes = kind === "adopt" ? WHOLE_DOCUMENT
      : kind === "edit" && ports.replica.saveNow?.() ? changeSet({ ...step.changes, saveNow: true }) : step.changes;
    const outer = delivering;
    delivering = true;
    try {
      deliver(kind, changes, kind === "adopt" ? WHOLE_PROJECTION : step.rows, failure);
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
      deliver("edit", changes, WHOLE_PROJECTION, undefined);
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
