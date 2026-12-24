import type { OperationContext, Operations } from "../session/operation.ts";
import { createConfirmedRecords } from "./confirmed-records.ts";
import type { FileConflict } from "./file-conflict.ts";

export interface DestinationKey {
  readonly owner: unknown;
  readonly name: string;
  readonly shared?: boolean;
}

export type SaveOutcome =
  | { readonly kind: "saved"; readonly acknowledged: boolean }
  | { readonly kind: "failed"; readonly error?: unknown }
  | { readonly kind: "cancelled" }
  | { readonly kind: "obsolete"; readonly here: boolean }
  | { readonly kind: "refused"; readonly reason: string; readonly conflict?: FileConflict };

export type WriterResult =
  | { readonly kind: "saved"; readonly destination?: unknown }
  | { readonly kind: "failed"; readonly error?: unknown }
  | { readonly kind: "cancelled" }
  | { readonly kind: "refused"; readonly reason: string; readonly conflict?: FileConflict };

export interface SaveLanding {
  readonly current: () => void;
  readonly obsolete: () => void;
}

export interface SaveJob<R> {
  readonly request: R;
  readonly generation: number;
  readonly operation: () => OperationContext;
  readonly owns: () => boolean;
  readonly sameDocument: () => boolean;
  readonly alive: () => boolean;
  readonly moved: () => void;
  readonly writesTo: (identity: unknown, last?: LastWords<R>) => void;
  readonly writesInPlace: (identity: unknown, last?: LastWords<R>) => void;
  readonly landed: (steps: SaveLanding) => void;
}

export interface SaveDestinationPort {
  readonly current: () => unknown;
  readonly keyOf: (identity: unknown) => DestinationKey;
}

export interface SaveWriterPort<R> {
  readonly write: (job: SaveJob<R>) => Promise<WriterResult>;
}

export interface SaveReportPort<R> {
  readonly obsolete: (request: R, here: boolean) => void;
  readonly neverRun?: (request: R) => void;
}

export interface SaveCoordinatorPorts<R> {
  readonly ownership: Operations;
  readonly destination: SaveDestinationPort;
  readonly writer: SaveWriterPort<R>;
  readonly report: SaveReportPort<R>;
  readonly join: (pending: R, next: R) => R | null;
}

export interface Confirmed<B> {
  readonly generation: number;
  readonly baseline: B | null;
}

export interface ActiveWrite {
  readonly identity: unknown;
  readonly settled: Promise<SaveOutcome>;
}

export interface PickedWrite {
  readonly handle: object;
  readonly closing: boolean;
  readonly ofLiveScript: () => boolean;
}

interface LeavableWrite {
  readonly leaving: (automatic: boolean) => boolean;
  readonly stayed: () => void;
}

export interface InPlaceWrite extends ActiveWrite, LeavableWrite {
  readonly generation: number;
}

export interface LastWords<R> {
  readonly take: (waiting: readonly R[], automatic: boolean) => "answered" | "gives way";
  readonly drop: () => void;
}

export type SaveStatusChange = "change" | "clean" | "running";

export interface SaveCoordinator<R, B> {
  readonly onChange: (listener: (change: SaveStatusChange) => void) => () => void;
  readonly request: (request: R) => Promise<SaveOutcome>;
  readonly running: () => boolean;
  readonly writing: () => readonly ActiveWrite[];
  readonly onWritten: (listener: (write: ActiveWrite) => void) => () => void;
  readonly writingInPlace: () => readonly InPlaceWrite[];
  readonly leave: (automatic: boolean) => boolean;
  readonly stayed: () => void;
  readonly startsNow: () => boolean;
  readonly waiting: () => number;
  readonly waitingHere: () => boolean;
  readonly noteChange: () => number;
  readonly changes: () => number;
  readonly confirmClean: () => void;
  readonly markUnsaved: () => void;
  readonly confirmBaseline: (baseline: B | null) => B | null;
  readonly confirmed: (identity?: unknown) => Confirmed<B>;
  readonly dirty: (identity?: unknown) => boolean;
  readonly unsaved: () => boolean;
  readonly stop: () => void;
}

interface Entry<R> {
  request: R;
  readonly epoch: number;
  readonly done: Promise<SaveOutcome>;
  readonly settle: (outcome: SaveOutcome) => void;
}

interface Queue<R> {
  key: DestinationKey;
  readonly also: DestinationKey[];
  readonly entries: Entry<R>[];
  active: boolean;
  writing: ActiveWrite | null;
  inPlace: InPlaceWrite | null;
  leavable: LeavableWrite | null;
  running: (() => boolean) | null;
}

export const NEVER_CONFIRMED = 0;

function sameKey(a: DestinationKey, b: DestinationKey): boolean {
  return a.owner === b.owner && a.name === b.name;
}

function ofWriter(result: WriterResult | null | undefined): WriterResult {
  if (!result || typeof result !== "object" || typeof result.kind !== "string") {
    return { kind: "failed", error: new Error("The save's writer answered nothing it could be judged by") };
  }
  return result;
}

export function createSaveCoordinator<R, B>(ports: SaveCoordinatorPorts<R>): SaveCoordinator<R, B> {
  const listeners = new Set<(change: SaveStatusChange) => void>();
  const writtenListeners = new Set<(write: ActiveWrite) => void>();
  const queues: Queue<R>[] = [];
  const records = createConfirmedRecords<B>(NEVER_CONFIRMED);
  let changes = 0;
  let cleanAt = 0;
  let activeCount = 0;
  let stopped = false;
  const documentLifetime = ports.ownership.documentLifetime ?? (() => ports.ownership.capture().epoch);

  function announce(change: SaveStatusChange): void {
    if (!stopped) Array.from(listeners).forEach(function (listener) { listener(change); });
  }

  function keyNow(): DestinationKey {
    return ports.destination.keyOf(ports.destination.current());
  }

  function keyFor(identity: unknown): DestinationKey {
    return identity === undefined ? keyNow() : ports.destination.keyOf(identity);
  }

  function answers(queue: Queue<R>, key: DestinationKey): boolean {
    return sameKey(queue.key, key) || queue.also.some(function (k) { return sameKey(k, key); });
  }

  function claimed(queue: Queue<R>, key: DestinationKey): boolean {
    for (const q of queues) if (q !== queue && answers(q, key)) return true;
    return false;
  }

  // why: a replaced script's picked save has its own file, so it no longer holds the key all scripts with no file share
  function yields(queue: Queue<R>, key: DestinationKey): boolean {
    return !!key.shared && queue.running?.() === false && queue.also.length > 0 && sameKey(queue.key, key);
  }

  function queueFor(key: DestinationKey): Queue<R> {
    for (const q of queues) {
      if (!answers(q, key)) continue;
      if (!yields(q, key)) return q;
      q.key = q.also.shift() as DestinationKey;
    }
    const made: Queue<R> = { key: key, also: [], entries: [], active: false, writing: null, inPlace: null, leavable: null, running: null };
    queues.push(made);
    return made;
  }

  function drop(queue: Queue<R>): void {
    if (queue.active || queue.entries.length) return;
    const at = queues.indexOf(queue);
    if (at !== -1) queues.splice(at, 1);
  }

  function acknowledge(key: DestinationKey, generation: number): void {
    const record = records.ensure(key);
    if (generation > record.generation) record.generation = generation;
  }

  function judge(entry: Entry<R>, result: WriterResult, operation: OperationContext, decide: (steps: SaveLanding | null) => boolean): SaveOutcome {
    if (result.kind === "failed") return "error" in result ? { kind: "failed", error: result.error } : { kind: "failed" };
    if (result.kind === "cancelled") return { kind: "cancelled" };
    if (result.kind === "refused") {
      return result.conflict ? { kind: "refused", reason: result.reason, conflict: result.conflict } : { kind: "refused", reason: result.reason };
    }
    if (stopped) return { kind: "obsolete", here: false };
    if (!decide(null) || !ports.ownership.stillOwns(operation)) {
      const here = result.kind === "saved" && sameKey(ports.destination.keyOf(result.destination ?? operation.destination), keyNow());
      ports.report.obsolete(entry.request, here);
      return { kind: "obsolete", here: here };
    }
    return { kind: "saved", acknowledged: true };
  }

  function follow(queue: Queue<R>): void {
    const key = keyNow();
    if (sameKey(queue.key, key) || claimed(queue, key)) return;
    queue.key = key;
  }

  // why: a queue that starts its next save as one ends has as many running as before, so nothing repaints
  function runNext(queue: Queue<R>, told = activeCount): void {
    if (queue.active || stopped) return;
    let entry = queue.entries.shift();
    const epoch = ports.ownership.capture().epoch;
    while (entry && entry.epoch !== epoch) {
      ports.report.obsolete(entry.request, false);
      ports.report.neverRun?.(entry.request);
      entry.settle({ kind: "obsolete", here: false });
      entry = queue.entries.shift();
    }
    if (!entry) {
      drop(queue);
      return;
    }
    const current = entry;
    queue.active = true;
    const documentAtStart = ports.ownership.documentLifetime?.() ?? epoch;
    activeCount += 1;
    if (activeCount !== told) announce("running");
    const generation = changes;
    let operation = ports.ownership.capture();
    let decided: boolean | null = null;
    let writing: unknown;
    let ended = false;
    const sameDocument = () => !stopped && documentLifetime() === documentAtStart;
    queue.running = sameDocument;
    const decide = function (steps: SaveLanding | null): boolean {
      if (decided !== null) return decided;
      decided = !stopped && ports.ownership.stillOwns(operation);
      if (!decided) {
        if (steps) steps.obsolete();
        return false;
      }
      acknowledge(ports.destination.keyOf(writing === undefined ? operation.destination : writing), generation);
      if (steps) steps.current();
      return true;
    };
    const leavable = (last?: LastWords<R>): LeavableWrite => {
      const here = () => {
        const now = ports.ownership.capture();
        // why: a history restore starts a new epoch, but this is still the script and the file this save is for
        return !ended && !stopped && now.docId === operation.docId && now.destination === operation.destination ? now : null;
      };
      return queue.leavable = {
        leaving: automatic => {
          const now = here();
          if (!now) return false;
          if (last?.take(queue.entries.filter(entry => entry.epoch === now.epoch).map(entry => entry.request), automatic) !== "gives way") return true;
          // why: a save that gives way must not hold back the last words from the file the script has
          queue.key = queue.also.shift() ?? queue.key;
          return false;
        },
        stayed: () => { if (here()) last?.drop(); }
      };
    };
    const job: SaveJob<R> = Object.freeze({
      request: current.request,
      generation: generation,
      operation: function () { return operation; },
      owns: function () { return !stopped && ports.ownership.stillOwns(operation); },
      sameDocument,
      alive: function () { return !stopped; },
      moved: function () {
        if (!sameDocument()) return;
        operation = ports.ownership.capture();
        follow(queue);
      },
      writesTo: function (identity: unknown, last?: LastWords<R>) {
        if (stopped) return;
        writing = identity;
        if (!ended) {
          queue.writing = Object.freeze({ identity, settled: current.done });
          leavable(last);
        }
        const key = ports.destination.keyOf(identity);
        if (!answers(queue, key) && !claimed(queue, key)) queue.also.push(key);
      },
      writesInPlace: function (identity: unknown, last?: LastWords<R>) {
        if (!stopped && !ended) queue.writing = queue.inPlace = Object.freeze({ identity, generation, settled: current.done, ...leavable(last) });
      },
      landed: function (steps: SaveLanding) { decide(steps); }
    });
    let written: Promise<WriterResult>;
    try {
      written = Promise.resolve(ports.writer.write(job));
    } catch (error) {
      written = Promise.resolve({ kind: "failed", error: error });
    }
    written
      .then(function (result) { return judge(current, ofWriter(result), operation, decide); },
        function (error: unknown): SaveOutcome { return { kind: "failed", error: error }; })
      .then(function (outcome) {
        const write = queue.writing;
        ended = true;
        queue.active = false;
        queue.writing = queue.inPlace = queue.leavable = null;
        queue.running = null;
        if (queue.also.splice(0).length && !stopped) follow(queue);
        const told = activeCount;
        activeCount -= 1;
        runNext(queue, told);
        if (activeCount !== told) announce("running");
        current.settle(outcome);
        // why: a save that no longer owns the script may still have finished writing its file
        if (write && (outcome.kind === "saved" || outcome.kind === "obsolete")) writtenListeners.forEach(listener => listener(write));
      });
  }

  function request(next: R): Promise<SaveOutcome> {
    if (stopped) return Promise.resolve({ kind: "refused", reason: "The save coordinator is stopped" });
    const queue = queueFor(keyNow());
    const epoch = ports.ownership.capture().epoch;
    for (const pending of queue.entries) {
      if (pending.epoch !== epoch) continue;
      const joined = ports.join(pending.request, next);
      if (joined !== null) {
        pending.request = joined;
        return pending.done;
      }
    }
    let settle: (outcome: SaveOutcome) => void = function () {};
    const done = new Promise<SaveOutcome>(function (resolve) { settle = resolve; });
    queue.entries.push({ request: next, epoch: epoch, done: done, settle: settle });
    runNext(queue);
    return done;
  }

  function stop(): void {
    if (stopped) return;
    stopped = true;
    listeners.clear();
    writtenListeners.clear();
    for (const queue of queues.splice(0)) {
      for (const entry of queue.entries.splice(0)) entry.settle({ kind: "cancelled" });
    }
  }

  function confirmClean(): void {
    acknowledge(keyNow(), changes);
    cleanAt = changes;
    announce("clean");
  }

  function markUnsaved(): void {
    // why: counting a change nobody made would make a save that is still writing look older than the script
    cleanAt = Math.min(cleanAt, changes - 1);
    announce("change");
  }

  function confirmBaseline(baseline: B | null): B | null {
    const key = keyNow();
    records.ensure(key).baseline = baseline;
    records.releaseLeft(key, left => queues.some(q => answers(q, left)));
    return baseline;
  }

  function confirmed(identity?: unknown): Confirmed<B> {
    const record = records.find(keyFor(identity));
    return Object.freeze({
      generation: record ? record.generation : NEVER_CONFIRMED,
      baseline: record ? record.baseline : null
    });
  }

  return Object.freeze({
    onChange: function (listener: (change: SaveStatusChange) => void) {
      listeners.add(listener);
      return function () { listeners.delete(listener); };
    },
    request: request,
    running: function () { return activeCount > 0; },
    writing: function () {
      return queues.flatMap(function (q) { return q.active && q.writing ? [q.writing] : []; });
    },
    onWritten: function (listener: (write: ActiveWrite) => void) {
      writtenListeners.add(listener);
      return function () { writtenListeners.delete(listener); };
    },
    writingInPlace: function () {
      return queues.flatMap(function (q) { return q.active && q.inPlace ? [q.inPlace] : []; });
    },
    leave: function (automatic: boolean) { return queues.some(function (q) { return q.leavable?.leaving(automatic) === true; }); },
    stayed: function () { queues.forEach(function (q) { q.leavable?.stayed(); }); },
    startsNow: function () {
      const key = keyNow();
      return !queues.some(function (q) { return q.active && (q.running?.() === true || (answers(q, key) && !yields(q, key))); });
    },
    waiting: function () {
      return queues.reduce(function (n, q) { return n + q.entries.length; }, 0);
    },
    waitingHere: function () {
      const key = keyNow(), epoch = ports.ownership.capture().epoch;
      return queues.some(function (q) { return answers(q, key) && q.entries.some(function (entry) { return entry.epoch === epoch; }); });
    },
    noteChange: function () {
      changes += 1;
      announce("change");
      return changes;
    },
    changes: function () { return changes; },
    confirmClean: confirmClean,
    markUnsaved: markUnsaved,
    confirmBaseline: confirmBaseline,
    confirmed: confirmed,
    dirty: function (identity?: unknown) {
      return changes > confirmed(identity).generation;
    },
    unsaved: function () { return changes > cleanAt; },
    stop: stop
  });
}
