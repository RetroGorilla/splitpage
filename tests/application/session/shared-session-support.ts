import { createSharedSession } from "../../../src/application/session/shared-session.ts";
import type { ReplicaFailure, ReplicaOrigin, ReplicaPort, SharedDocumentSession } from "../../../src/application/session/shared-session.ts";
import type { SessionChange } from "../../../src/application/session/change-set.ts";
import type { Command, SessionCounters } from "../../../src/application/session/document-session.ts";
import { enterSharedDocument } from "../../../src/core/migrate.ts";
import { expectedProjectionChanges } from "../../collab/projection-changes-oracle.ts";
import { fakeClock } from "../session-fakes.ts";
import type { FakeClock } from "../session-fakes.ts";

export const UNSUPPORTED = "unsupported here";

export interface SharedHarnessHooks {
  refused?: (reason: string) => void;
  record?: () => void;
  effect?: (name: "dirty" | "draft" | "save") => void;
  after?: SessionCounters;
}

export interface SharedHarness {
  session: SharedDocumentSession;
  log: string[];
  published: SessionChange[];
  undo: SessionChange["changes"][];
  refreshes: string[][];
  reported: unknown[];
  clock: FakeClock;
}

export function sharedHarness(replica: ReplicaPort, hooks: SharedHarnessHooks = {}): SharedHarness {
  const log: string[] = [], published: SessionChange[] = [], refreshes: string[][] = [], reported: unknown[] = [];
  const undo: SharedHarness["undo"] = [];
  const clock = fakeClock();
  const session = createSharedSession({
    refused: hooks.refused,
    unsupportedCommands: UNSUPPORTED,
    replica: {
      revision: replica.revision,
      ...(replica.isPeerProjection ? { isPeerProjection: replica.isPeerProjection } : {}),
      ...(replica.saveNow ? { saveNow: replica.saveNow } : {}),
      project: () => { log.push("project"); return replica.project(); },
      changes: replica.changes,
      recovery: replica.recovery,
      observe: replica.observe
    },
    entry: enterSharedDocument,
    undo: { record: changes => { log.push("undo.record"); undo.push(changes); hooks.record?.(); } },
    effects: {
      dirty: change => { log.push("dirty:" + change.generation); hooks.effect?.("dirty"); },
      draft: change => { log.push("draft:" + change.generation); hooks.effect?.("draft"); },
      save: change => { log.push("save:" + change.generation); hooks.effect?.("save"); },
      refresh: jobs => { log.push("refresh"); refreshes.push(Array.from(jobs).sort()); }
    },
    report: error => { log.push("report"); reported.push(error); },
    timers: clock,
    after: hooks.after
  });
  session.subscribe(change => { published.push(change); log.push("publish:" + change.kind); });
  return { session, log, published, undo, refreshes, reported, clock };
}

export interface FakeReplica {
  port: ReplicaPort;
  write: (origin: ReplicaOrigin | null, document: Record<string, unknown>, failure?: ReplicaFailure) => void;
  echo: (origin: ReplicaOrigin | null) => void;
  fail: (error: Error | null) => void;
  observers: () => number;
}

export function fakeReplica(initial: Record<string, unknown> | null = null): FakeReplica {
  const listeners = new Set<Parameters<ReplicaPort["observe"]>[0]>();
  let revision = initial ? 1 : 0, held: Record<string, unknown> = initial ?? {}, failing: Error | null = null;
  let before: Record<string, unknown> | null = null;
  const tell = (origin: ReplicaOrigin | null, failure?: ReplicaFailure): void => { for (const listener of [...listeners]) listener(origin, failure); };
  return {
    port: {
      revision: () => revision,
      project: () => { if (failing) throw failing; return JSON.parse(JSON.stringify(held)) as unknown; },
      changes: () => expectedProjectionChanges(before, held),
      recovery: () => [],
      observe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }
    },
    write: (origin, document, failure) => { before = revision ? held : null; held = document; revision++; tell(origin, failure); },
    echo: tell,
    fail: error => { failing = error; },
    observers: () => listeners.size
  };
}

export function sharedCommand(name: string): Command {
  return { name, needs: "edit", plan: () => { throw new Error("A shared session planned a command"); } };
}
