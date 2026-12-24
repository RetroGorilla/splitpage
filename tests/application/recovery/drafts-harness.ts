import type { MalformedDesktopReply } from "../../../src/adapters/desktop/desktop-port.ts";
import type { DesktopDraftStore } from "../../../src/application/recovery/ports.ts";
import assert from "node:assert/strict";
import { startDrafts } from "../../../src/application/recovery/drafts.ts";
import type { DraftsMount, DraftsPorts } from "../../../src/application/recovery/drafts-ports.ts";
import { createDraftResume } from "../../../src/application/recovery/draft-resume.ts";
import { createSessionCapabilities } from "../../../src/application/session/capabilities.ts";
import { migrateRows } from "../../../src/core/migrate.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";

type IncompleteDraftWriteFixture = { ok: boolean; code?: string };

export interface Timer { run: () => void; ms: number; live: boolean }

const COMMON = { edit: () => ({ allowed: true }) as const, comment: () => ({ allowed: true }) as const };
const MODES = { standalone: createSessionCapabilities("standalone", COMMON), shared: createSessionCapabilities("shared", COMMON) };

export function harness(start: { running?: boolean; unsaved?: boolean; hasDraft?: boolean; writes?: IncompleteDraftWriteFixture[] } = {}) {
  const timers: Timer[] = [];
  const log: string[] = [];
  const written: Record<string, unknown>[] = [];
  const discarded: number[] = [];
  const toasts: { message: string; kind: string | undefined; sticky: boolean | undefined; dismissed: boolean }[] = [];
  const recovered: unknown[] = [];
  const restoreDone: string[] = [];
  const answers = [...(start.writes ?? [])];
  const resume = createDraftResume();
  const doc = migrateRows({ title: "Pilot", docId: "d0123456789abcdef0123456789abcdef", rows: [] }, fakeMigration().ports);
  const state = { unsaved: start.unsaved ?? true, editSeq: 1, now: 1000, base: null as unknown, current: doc, mode: "standalone" as keyof typeof MODES };
  const desktop = {
    writable: () => true,
    canDiscard: () => true,
    write: (payload: unknown) => {
      written.push(payload as Record<string, unknown>);
      return Promise.resolve((answers.shift() ?? { ok: true }) as MalformedDesktopReply<Awaited<ReturnType<DesktopDraftStore["write"]>>>);
    },
    discard: (seq: number) => { discarded.push(seq); return Promise.resolve({ ok: true } as const); },
    taker: (): ReturnType<DesktopDraftStore["taker"]> => () => Promise.resolve(null),
    restoreDone: (outcome: string) => { restoreDone.push(outcome); },
    hasDraftToRestore: () => start.hasDraft ?? false
  };
  const ports: DraftsPorts = {
    capability: { drafts: () => MODES[state.mode].drafts() },
    entryCapability: { drafts: () => MODES[state.mode].drafts() },
    running: () => start.running ?? true,
    clock: { now: () => state.now },
    timers: {
      set: (run, ms) => { const t = { run, ms, live: true }; timers.push(t); return t; },
      clear: (handle) => { (handle as Timer).live = false; }
    },
    report: (error) => { log.push("report:" + String(error)); },
    document: { current: () => state.current },
    session: { mergeBase: () => state.base, noteAbsorbedDirty: (reason) => { log.push("absorbed:" + reason); state.editSeq++; } },
    place: {
      fileHome: () => null,
      importHome: () => null,
      writtenOut: () => false
    },
    markWrittenOut: (on) => { log.push("writtenOut:" + on); },
    saves: { unsaved: () => state.unsaved, editSeq: () => state.editSeq },
    notices: {
      show: (message, kind, sticky) => {
        const toast = { message, kind, sticky, dismissed: false };
        toasts.push(toast);
        return { isConnected: true, dismiss: () => { toast.dismissed = true; }, addEventListener: () => {}, removeEventListener: () => {} };
      }
    },
    entry: { migrate: (raw) => migrateRows(raw, fakeMigration().ports), cell: () => [] },
    identity: { copyHistory: (fromId, toId) => { log.push("copy:" + fromId + ">" + toId); }, sync: () => { log.push("sync"); } },
    history: { keep: () => null },
    transitions: {
      recover: (recovery) => {
        recovered.push(recovery);
        log.push("recover");
        assert.ok("document" in recovery.from);
        state.current = recovery.from.document;
        return { document: state.current, forkedFrom: null, kept: Promise.resolve(false) };
      },
      restore: () => ({ document: doc, forkedFrom: null, kept: Promise.resolve(false) })
    },
    documents: { open: () => Promise.resolve(true) },
    writeOpenBoxes: () => true,
    openBoxNames: () => ["the length of beat 1"],
    resetProductionPanel: () => { log.push("resetPanel"); },
    pictures: { persist: () => Promise.resolve([]), inline: (json) => json },
    files: { handle: () => ({ getFile: () => Promise.reject(new Error("no file")) }), parse: () => Promise.resolve(null) },
    recovery: {
      draftResume: () => resume,
      desktopDrafts: () => desktop,
      protectOpening: () => {
        const edits = state.editSeq;
        return () => edits !== state.editSeq ? "edited" : null;
      },
      bytesRead: () => ({ signal: new AbortController().signal }),
      applyStashedWork: () => { throw new Error("no stash"); }
    },
    documentState: { notify: () => { log.push("notify"); } }
  };
  return { ports, timers, log, written, discarded, toasts, recovered, restoreDone, resume, state, desktop };
}

export async function settle() {
  for (let i = 0; i < 12; i++) await Promise.resolve();
}

export function fireDue(timers: Timer[]) {
  const due = timers.filter((t) => t.live);
  for (const t of due) { t.live = false; t.run(); }
}

export function mount(ports: DraftsPorts): DraftsMount {
  return startDrafts(ports) as DraftsMount;
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

export type HeldWrite = { payload: Record<string, unknown>; answer: (reply: unknown) => void; fail: (error: Error) => void };

export const RESTORE_DOC_ID = "d0123456789abcdef0123456789abcdef";

export function restoreVersion(title: string) {
  return migrateRows({ title, docId: RESTORE_DOC_ID, rows: [] }, fakeMigration().ports);
}

export type TakenWire = Awaited<ReturnType<NonNullable<ReturnType<DesktopDraftStore["taker"]>>>>;
