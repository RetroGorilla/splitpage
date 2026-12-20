import type { SharedOperation } from "../../core/collab/operations.ts";
import type { SharedCommandDescription } from "../../core/collab/undo-record.ts";
import type { DocumentShape, ValidatedDocument } from "../../core/document/validated.ts";
import type { ReportGalleryOverflow } from "../../core/document/gallery.ts";
import type { FlowRange, FlowSelectionPair } from "../../core/flow/flow.ts";
import { isDocumentObject } from "../../core/migrate.ts";
import { WHOLE_DOCUMENT, changeSet, combined, isEmpty, needsReconciliation } from "./change-set.ts";
import type { ChangeSet, SessionChange, TransactionKind } from "./change-set.ts";
import { attempt, createEffectScheduler } from "./effects.ts";
import type { RefreshTiming } from "./effects.ts";
import type { CapabilityPort, DocumentEntry, EffectPort, ReconcilePort, RecordsPlan, ReportPort, TextInsertion, TimerPort, UndoPort } from "./ports.ts";

export type DeepReadonly<T> =
  T extends (infer U)[] ? readonly DeepReadonly<U>[]
    : T extends readonly (infer V)[] ? readonly DeepReadonly<V>[]
      : T extends object ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
        : T;

export type DocumentView = DeepReadonly<ValidatedDocument>;

export interface SharedPlan {
  readonly operations: readonly SharedOperation[];
  readonly base?: number;
  readonly undo?: false;
  readonly description?: SharedCommandDescription;
}

export interface Plan {
  readonly selection?: FlowSelectionPair;
  readonly insertion?: TextInsertion;
  readonly changes: ChangeSet;
  readonly apply: (doc: ValidatedDocument) => void;
  readonly shared?: SharedPlan;
}

export interface CommandRefusal {
  readonly refused: string;
}

export interface Command {
  readonly name: string;
  readonly needs: "edit" | "nothing";
  readonly structure?: DocumentStructureIntent;
  readonly plan: (doc: DocumentView, capability: CapabilityPort) => Plan | CommandRefusal | null;
}

export type BeatRemovalStage = (live: DeepReadonly<DocumentShape>, ids: readonly string[], members: readonly string[]) => boolean;

export type DocumentStructureIntent =
  | { readonly kind: "insert-beat"; readonly id: string | null; readonly focus?: "narration" | "visual" }
  | { readonly kind: "paste-beats"; readonly id: string; readonly plan: (doc: DocumentView, hasBeat: (id: string) => boolean) => Plan | null }
  | { readonly kind: "archive-beat"; readonly id: string; readonly restore: boolean }
  | { readonly kind: "remove-beat"; readonly id: string }
  | { readonly kind: "remove-beats"; readonly ids: readonly string[]; readonly stage?: BeatRemovalStage }
  | { readonly kind: "remove-heading"; readonly id: string }
  | { readonly kind: "add-heading"; readonly id: string; readonly beat: string; readonly name: string }
  | { readonly kind: "rename-heading"; readonly id: string; readonly name: string }
  | { readonly kind: "move-heading"; readonly opening?: { readonly beat: string; readonly id: string }; readonly id: string; readonly target: string; readonly after: boolean }
  | { readonly kind: "join-beats"; readonly id: string; readonly selection: FlowRange | null }
  | { readonly kind: "move-beat"; readonly id: string; readonly target: string; readonly after: boolean; readonly intoScene?: string }
  | { readonly kind: "move-beats"; readonly ids: readonly string[]; readonly target: string; readonly after: boolean; readonly intoScene?: string }
  | { readonly kind: "swap-beats"; readonly id: string; readonly direction: -1 | 1 }
  | { readonly kind: "shift-beats"; readonly ids: readonly string[]; readonly direction: -1 | 1 };

export type CommandOutcome =
  | { readonly kind: "applied"; readonly generation: number; readonly changes: ChangeSet }
  | { readonly kind: "committed"; readonly generation: number; readonly changes: ChangeSet; readonly errors: readonly unknown[] }
  | { readonly kind: "noop" }
  | { readonly kind: "rejected"; readonly reason: string; readonly notified?: true }
  | { readonly kind: "failed"; readonly error: unknown };

export interface ReplayPlan {
  readonly changes: ChangeSet;
  readonly apply: (doc: ValidatedDocument) => void;
  readonly settle: () => void;
}

export interface Replay {
  readonly name: string;
  readonly plan: (doc: ValidatedDocument) => ReplayPlan | CommandRefusal | null;
}

export interface Stamp {
  readonly name: string;
  readonly plan: (doc: DocumentView) => Plan | null;
}

export interface AttributionPort {
  readonly attribute: (doc: DocumentView) => Plan | null;
}

export interface SessionPorts {
  entry: (raw: Parameters<DocumentEntry>[0], onGalleryOverflow?: ReportGalleryOverflow) => ReturnType<DocumentEntry>;
  undo: UndoPort;
  effects: EffectPort;
  capability: CapabilityPort;
  reconcile: ReconcilePort;
  attribution: AttributionPort;
  report: ReportPort;
  timers: TimerPort;
  timing?: RefreshTiming | undefined;
  initialKind?: AbsorbedKind;
  after?: SessionCounters | undefined;
}

export interface SessionCounters {
  readonly epoch: number;
  readonly generation: number;
}

export type AbsorbedKind = "disk" |"reload" | "recovery" | "adopt";

export type SessionListener = (change: SessionChange) => void;

export interface ReloadedContent {
  readonly title: unknown;
  readonly rows: unknown;
}

export interface CommonDocumentSession {
  epoch: () => number;
  generation: () => number;
  read: <T>(select: (doc: DocumentView | null) => T) => T;
  run: (command: Command) => CommandOutcome;
  refresh: (job: string) => void;
  cancelRefresh: (jobs: readonly string[]) => void;
  subscribe: (listener: SessionListener) => () => void;
  dispose: () => void;
}

export interface StandaloneDocumentSession {
  held: () => ValidatedDocument | null;
  adopt: (raw: unknown) => ValidatedDocument | null;
  absorbDisk: (raw: unknown) => ValidatedDocument | null;
  absorbRecovery: (raw: unknown) => ValidatedDocument | null;
  absorbMerged: (kind: "disk" | "recovery", merged: ValidatedDocument | null) => ValidatedDocument | null;
  absorbReload: (content: ReloadedContent, onGalleryOverflow?: ReportGalleryOverflow) => ValidatedDocument | null;
  settle: (kind: AbsorbedKind) => void;
  replay: (replay: Replay) => CommandOutcome;
  amend: (amendment: Replay) => CommandOutcome;
  stamp: (stamp: Stamp) => CommandOutcome;
  noteEdit: (changes?: ChangeSet) => void;
}

export type DocumentSession = CommonDocumentSession & StandaloneDocumentSession;

export const NO_DOCUMENT = "no document";

export const DISPOSED = "disposed";

type Restore = () => void;
type Bag = Record<string, unknown>;

function copied(value: unknown): unknown {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function owns(owner: Bag, key: string | null): boolean {
  return Object.prototype.hasOwnProperty.call(owner, key as string);
}

function keepField(owner: Bag, key: string | null): Restore {
  const had = owns(owner, key);
  const value = copied(owner[key as string]);
  const keys = Object.keys(owner);
  const later = had ? keys.slice(keys.indexOf(key as string) + 1) : [];
  return function () {
    if (!had) {
      Reflect.deleteProperty(owner, key as string);
      return;
    }
    const gone = !owns(owner, key);
    owner[key as string] = value;
    if (!gone) return;
    later.forEach(function (next) {
      if (!owns(owner, next)) return;
      const kept = owner[next];
      Reflect.deleteProperty(owner, next);
      owner[next] = kept;
    });
  };
}

function keepWhole(doc: ValidatedDocument): Restore {
  const saved: unknown = JSON.parse(JSON.stringify(doc));
  return function () {
    Object.keys(doc).forEach(function (key) { Reflect.deleteProperty(doc, key); });
    if (saved && typeof saved === "object") Object.assign(doc, saved);
  };
}

function takeInPlace(doc: ValidatedDocument, next: ValidatedDocument): void {
  const taken = new Map<string, unknown>();
  Object.keys(next).forEach(function (key) {
    const was: unknown = Reflect.get(doc, key);
    const value: unknown = Reflect.get(next, key);
    const same = Object.prototype.hasOwnProperty.call(doc, key) && JSON.stringify(was) === JSON.stringify(value);
    taken.set(key, same ? was : value);
  });
  Object.keys(doc).forEach(function (key) { Reflect.deleteProperty(doc, key); });
  taken.forEach(function (value, key) {
    Object.defineProperty(doc, key, { value: value, enumerable: true, writable: true, configurable: true });
  });
}

function rollbackPoint(doc: ValidatedDocument, changes: ChangeSet): Restore {
  if (changes.whole) return keepWhole(doc);
  const undo: Restore[] = [];
  changes.cells.forEach(function (cell) {
    const row = doc.rows.find(function (r) { return r.id === cell.rowId; });
    if (row) undo.push(keepField(row, cell.field));
  });
  changes.docFields.forEach(function (key) { undo.push(keepField(doc, key)); });
  if (changes.rowsInserted.length || changes.rowsRemoved.length || changes.rowsMoved || changes.runsMoved) {
    const rows = doc.rows.slice();
    undo.push(function () {
      for (let at = 0; at === 0 || at < rows.length; at += 1024) doc.rows.splice(at, at ? 0 : doc.rows.length, ...rows.slice(at, at + 1024));
    });
  }
  return function () { undo.reverse().forEach(function (restore) { restore(); }); };
}

function anchorPoint(doc: ValidatedDocument): Restore {
  const comments = doc.comments.slice();
  const places = comments.map(function (c) { return { rowId: c.rowId, field: c.field }; });
  return function () {
    for (let at = 0; at === 0 || at < comments.length; at += 1024) doc.comments.splice(at, at ? 0 : doc.comments.length, ...comments.slice(at, at + 1024));
    comments.forEach(function (c, i) {
      const place = places[i];
      if (place) { c.rowId = place.rowId; c.field = place.field; }
    });
  };
}

export function createDocumentSession(ports: SessionPorts): DocumentSession {
  const scheduler = createEffectScheduler(ports.effects, ports.timers, ports.timing);
  const listeners: SessionListener[] = [];
  let document: ValidatedDocument | null = null;
  let initialKind = ports.initialKind ?? "adopt";
  let epoch = ports.after ? ports.after.epoch : 0;
  let generation = ports.after ? ports.after.generation : 0;
  let disposed = false;

  function enter(raw: unknown): ValidatedDocument | null {
    return raw === null || raw === undefined ? null : ports.entry(raw);
  }

  function refuses(raw: unknown): boolean {
    return raw !== null && raw !== undefined && !isDocumentObject(raw);
  }

  function changeOf(kind: TransactionKind, changes: ChangeSet): SessionChange {
    return Object.freeze({ kind: kind, epoch: epoch, generation: generation, changes: changes });
  }

  function reported(errors: unknown[]): unknown[] {
    errors.forEach(function (error) { ports.report(error); });
    return errors;
  }

  function publish(change: SessionChange, errors: unknown[]): void {
    listeners.slice().forEach(function (listener) {
      attempt(errors, function () { listener(change); });
    });
  }

  function announce(change: SessionChange): void {
    const errors: unknown[] = [];
    publish(change, errors);
    reported(errors);
  }

  function commit(kind: "edit" | "replay" | "amend", changes: ChangeSet, selection?: FlowSelectionPair, insertion?: TextInsertion): { generation: number; errors: unknown[] } {
    generation++;
    const at = generation;
    const errors: unknown[] = [];
    if (kind === "edit") attempt(errors, function () { ports.undo.record(changes, selection, insertion); });
    const change = changeOf(kind, changes);
    scheduler.pass(change).forEach(function (error) { errors.push(error); });
    publish(change, errors);
    return { generation: at, errors: reported(errors) };
  }

  function withRecords(doc: ValidatedDocument, changes: ChangeSet, kept: Restore[], accepted: (() => void)[]): ChangeSet {
    const records = ports.reconcile.records;
    const plan: RecordsPlan | null = records ? records(doc, changes) : null;
    if (!plan) return changes;
    if (plan.commit) accepted.push(plan.commit);
    if (!plan.fields.length) return changes;
    plan.fields.forEach(function (key) { kept.push(keepField(doc as unknown as Bag, key)); });
    plan.apply(doc);
    return combined(changes, changeSet({ docFields: plan.fields }));
  }

  function adopt(raw: unknown): ValidatedDocument | null {
    if (disposed) return null;
    if (refuses(raw)) return document;
    const doc = enter(raw);
    ports.undo.adopt(doc);
    const kind = initialKind;
    initialKind = "adopt";
    if (kind === "adopt" || kind === "recovery") epoch++;
    document = doc;
    announce(changeOf(kind, WHOLE_DOCUMENT));
    return doc;
  }

  function absorb(kind: "disk" | "recovery", raw: unknown): ValidatedDocument | null {
    if (disposed) return null;
    if (refuses(raw)) return document;
    return take(kind, enter(raw));
  }

  function take(kind: "disk" | "recovery", doc: ValidatedDocument | null): ValidatedDocument | null {
    ports.undo.absorbDisk(doc);
    if (kind === "recovery") epoch++;
    document = doc;
    announce(changeOf(kind, WHOLE_DOCUMENT));
    return doc;
  }

  function absorbReload(content: ReloadedContent, onGalleryOverflow?: ReportGalleryOverflow): ValidatedDocument | null {
    const doc = document;
    if (!doc) return null;
    const next = ports.entry(copied({ ...doc, title: content.title, rows: content.rows }), onGalleryOverflow);
    takeInPlace(doc, next);
    ports.undo.absorbReload();
    announce(changeOf("reload", WHOLE_DOCUMENT));
    return doc;
  }

  function settle(kind: AbsorbedKind): void {
    if (disposed) return;
    const errors: unknown[] = [];
    attempt(errors, function () { ports.undo.record(WHOLE_DOCUMENT); });
    scheduler.pass(changeOf(kind, WHOLE_DOCUMENT)).forEach(function (error) { errors.push(error); });
    reported(errors);
  }

  function run(command: Command): CommandOutcome {
    if (disposed) return { kind: "rejected", reason: DISPOSED };
    const doc = document;
    if (!doc) return { kind: "rejected", reason: NO_DOCUMENT };
    if (command.needs === "edit") {
      const can = ports.capability.edit();
      if (!can.allowed) return { kind: "rejected", reason: can.reason };
    }
    let plan: Plan | CommandRefusal | null;
    try {
      plan = command.plan(doc, ports.capability);
    } catch (error) {
      return { kind: "failed", error: error };
    }
    if (!plan) return { kind: "noop" };
    if ("refused" in plan) return { kind: "rejected", reason: plan.refused };
    if (isEmpty(plan.changes)) return { kind: "noop" };
    return transact("edit", doc, plan.changes, plan.apply, null, plan.selection, plan.insertion);
  }

  function replay(task: Replay): CommandOutcome {
    return replayAs("replay", task);
  }

  function replayAs(kind: "replay" | "amend", task: Replay): CommandOutcome {
    if (disposed) return { kind: "rejected", reason: DISPOSED };
    const doc = document;
    if (!doc) return { kind: "rejected", reason: NO_DOCUMENT };
    let plan: ReplayPlan | CommandRefusal | null;
    try {
      plan = task.plan(doc);
    } catch (error) {
      return { kind: "failed", error: error };
    }
    if (!plan) return { kind: "noop" };
    if ("refused" in plan) return { kind: "rejected", reason: plan.refused };
    if (isEmpty(plan.changes)) return { kind: "noop" };
    return transact(kind, doc, plan.changes, plan.apply, plan.settle);
  }

  function transact(kind: "edit" | "replay" | "amend", doc: ValidatedDocument, planned: ChangeSet, apply: (doc: ValidatedDocument) => void, settle: (() => void) | null, selection?: FlowSelectionPair, insertion?: TextInsertion): CommandOutcome {
    let signed: Plan | null;
    try {
      signed = ports.attribution.attribute(doc);
    } catch (error) {
      return { kind: "failed", error: error };
    }
    const sign = signed && !isEmpty(signed.changes) ? signed : null;
    let changes = sign ? combined(planned, sign.changes) : planned;
    const restore = rollbackPoint(doc, changes);
    try {
      apply(doc);
      if (sign) sign.apply(doc);
    } catch (error) {
      restore();
      return { kind: "failed", error: error };
    }
    const unrecord: Restore[] = [];
    const accepted: (() => void)[] = [];
    let unanchor: Restore | null = null;
    try {
      if (kind === "edit") changes = withRecords(doc, changes, unrecord, accepted);
      unanchor = needsReconciliation(changes) ? anchorPoint(doc) : null;
      if (unanchor) ports.reconcile.anchors(doc);
      if (settle) settle();
      accepted.forEach(function (accept) { accept(); });
    } catch (error) {
      if (unanchor) unanchor();
      unrecord.reverse().forEach(function (back) { back(); });
      restore();
      return { kind: "failed", error: error };
    }
    const done = commit(kind, changes, selection, insertion);
    if (done.errors.length) return { kind: "committed", generation: done.generation, changes: changes, errors: done.errors.slice() };
    return { kind: "applied", generation: done.generation, changes: changes };
  }

  function stamp(task: Stamp): CommandOutcome {
    if (disposed) return { kind: "rejected", reason: DISPOSED };
    const doc = document;
    if (!doc) return { kind: "rejected", reason: NO_DOCUMENT };
    let plan: Plan | null;
    try {
      plan = task.plan(doc);
    } catch (error) {
      return { kind: "failed", error: error };
    }
    if (!plan || isEmpty(plan.changes)) return { kind: "noop" };
    const changes = plan.changes;
    const restore = rollbackPoint(doc, changes);
    try {
      plan.apply(doc);
    } catch (error) {
      restore();
      return { kind: "failed", error: error };
    }
    return { kind: "applied", generation: generation, changes: changes };
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    scheduler.dispose();
    listeners.length = 0;
    document = null;
  }

  return {
    epoch: function () { return epoch; },
    generation: function () { return generation; },
    read: function (select) { return select(document); },
    held: function () { return document; },
    adopt: adopt,
    absorbDisk: function (raw) { return absorb("disk", raw); },
    absorbRecovery: function (raw) { return absorb("recovery", raw); },
    absorbMerged: function (kind, merged) {
      if (disposed) return null;
      if (refuses(merged)) return document;
      return take(kind, merged);
    },
    absorbReload: absorbReload,
    settle: settle,
    run: run,
    replay: replay,
    amend: function (task) { return replayAs("amend", task); },
    stamp: stamp,
    noteEdit: function (changes) {
      if (disposed) return;
      let noted = changes || WHOLE_DOCUMENT;
      const errors: unknown[] = [];
      if (document) {
        const doc = document;
        attempt(errors, function () {
          const unrecord: Restore[] = [];
          const accepted: (() => void)[] = [];
          try {
            noted = withRecords(doc, noted, unrecord, accepted);
          } catch (error) {
            unrecord.reverse().forEach(function (back) { back(); });
            throw error;
          }
          accepted.forEach(function (accept) { accept(); });
        });
      }
      reported(errors);
      commit("edit", noted);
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
    dispose: dispose
  };
}
