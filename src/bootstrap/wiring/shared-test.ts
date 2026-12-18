import { exposeTestHook } from "../../features/common/test-hooks.ts";
import { documentReader } from "./ports/document.ts";
import { openNativeEditor } from "./native-shared-session.ts";
import { createNativeTestPeer } from "./shared-native-test-peer.ts";
import { collaborationState } from "./collaboration-owner.ts";
import type { RetainedSharedScript } from "./retained-shared-script.ts";
import { captureDocumentOpeningLifetime } from "./transition-owners.ts";
import { desktopPort } from "../../adapters/desktop/desktop-port.ts";
import { sharedEntry } from "./shared-entry.ts";
import { createSharedSession } from "../../application/session/shared-session.ts";
import type { SharedDocumentSession } from "../../application/session/shared-session.ts";
import { migrateRows } from "../document-ports.ts";
import {
  adoptProjectedStandalone, adoptReplacement, collectReplacementErrors, currentCapabilities,
  onDocumentReplaced, projectedSession, sharedSession
} from "./session-owner.ts";
import type { OwnerSwap } from "./session-owner.ts";
import { installNativeBackend } from "./shared-session.ts";
import type { SharedEditorBackend, SharedSwitchPorts } from "./shared-session.ts";
import { routeSharedUndo, undoOwner } from "./undo.ts";
import { writerControls } from "./writer.ts";
import { notices } from "./ports/effects.ts";
import { openingStatus } from "./ports/transitions.ts";
import { sharedCommandRefusalNotice } from "./ports/shared-command-notices.ts";
import { getEditorName } from "./preferences-owner.ts";

declare const SPLITPAGE_TEST_HOOKS: boolean | undefined;

type SoloFormat4Outcome = { readonly ok: true } | { readonly ok: false; readonly reason: string };

interface SoloFormat4 {
  readonly backend: SharedEditorBackend;
  readonly session: SharedDocumentSession;
  readonly stopRoute: () => void;
  readonly uninstall: () => void;
  readonly stopReplaced: () => void;
}

function sharedTestBytes(state: string | Uint8Array | ArrayBuffer): Uint8Array {
  if (typeof state === "string") return Uint8Array.from(atob(state), character => character.charCodeAt(0));
  return state instanceof ArrayBuffer ? new Uint8Array(state.slice(0)) : Uint8Array.from(state);
}

function soloFormat4Ports(docId: string): SharedSwitchPorts {
  const report = (error: unknown): void => { console.error(error); };
  const standalone = currentCapabilities();
  return {
    refusal: () => null, commandRefused: sharedCommandRefusalNotice(notices),
    settle: () => {}, detach: () => {},
    common: { edit: standalone.edit, comment: standalone.comment }, standalone,
    migrate: migrateRows, docId: () => docId, editor: getEditorName, report,
    timers: { now: () => Date.now(), start: (run, ms) => setTimeout(run, ms), stop: timer => { clearTimeout(timer as ReturnType<typeof setTimeout>); } },
    now: () => Date.now(),
    opening: openingStatus
  };
}

function runAll(steps: readonly (() => void)[]): unknown[] {
  const errors: unknown[] = [];
  for (const step of steps) { try { step(); } catch (error) { errors.push(error); } }
  return errors;
}

function createSoloFormat4() {
  let active: SoloFormat4 | null = null;

  function release(solo: SoloFormat4, unbind: boolean): unknown[] {
    if (active === solo) active = null;
    return runAll([
      solo.stopReplaced,
      ...(unbind ? [solo.backend.unbind] : []),
      solo.uninstall,
      solo.stopRoute,
      () => { solo.backend.dispose(step => runAll([step]).length === 0); }
    ]);
  }

  function enter(): SoloFormat4Outcome {
    if (active) return { ok: false, reason: "already-solo-format4" };
    if (sharedSession()) return { ok: false, reason: "shared" };
    if (projectedSession()) return { ok: false, reason: "projected" };
    const current = documentReader.read(doc => doc ? migrateRows(JSON.parse(JSON.stringify(doc))) : null);
    if (!current) return { ok: false, reason: "no-document" };
    if (writerControls()?.writerFlowControl()?.settle?.() === false) return { ok: false, reason: "writer-unsettled" };
    undoOwner().flush();
    const ports = soloFormat4Ports(current.docId);
    let backend: SharedEditorBackend;
    try {
      backend = openNativeEditor(ports, current, () => false, undefined, "standalone").backend;
    } catch (error) {
      console.error(error);
      return { ok: false, reason: "enter-failed" };
    }
    const made: { session: SharedDocumentSession | null; swap: OwnerSwap | null; stopRoute: (() => void) | null;
      uninstall: (() => void) | null; bound: boolean } = { session: null, swap: null, stopRoute: null, uninstall: null, bound: false };
    const replacementErrors: unknown[] = [];
    try {
      const admission = { admit: () => made.session ? made.session.admit() : { kind: "rejected" as const, reason: "session-switching" } };
      made.stopRoute = routeSharedUndo(backend.undo(admission));
      made.swap = collectReplacementErrors(replacementErrors, () => adoptProjectedStandalone(owner => {
        const shared = createSharedSession({
          replica: backend.replica, entry: owner.entry, undo: { record: () => {} },
          effects: owner.effects, capability: owner.capability, report: ports.report, timers: ports.timers, after: owner.after,
          refused: sharedCommandRefusalNotice(notices), prepareCommand: owner.prepareCommand,
          ...(backend.unsupportedCommands ? { unsupportedCommands: backend.unsupportedCommands } : {})
        });
        const route = backend.structure;
        const session: SharedDocumentSession = route ? { ...shared,
          run: command => command.structure ? route(command.structure) : shared.run(command)
        } : shared;
        made.session = session;
        return session;
      }, currentCapabilities()));
      if (!made.session) throw new Error("The solo Format 4 session was not built");
      if (replacementErrors.length) throw replacementErrors.shift();
      made.uninstall = installNativeBackend(backend);
      made.bound = true;
      backend.bind(made.session);
      backend.start();
      undoOwner().adopt(null);
      made.swap.commit();
    } catch (error) {
      const swap = made.swap;
      const restoreErrors: unknown[] = [];
      const errors = [...replacementErrors, ...runAll([
        ...(made.bound ? [backend.unbind] : []),
        ...(swap ? [() => { collectReplacementErrors(restoreErrors, swap.restore); }] : []),
        ...(made.uninstall ? [made.uninstall] : []),
        ...(made.stopRoute ? [made.stopRoute] : []),
        () => { undoOwner().track(); },
        () => { backend.dispose(step => runAll([step]).length === 0); }
      ]), ...restoreErrors];
      for (const failure of [error, ...errors]) console.error(failure);
      return { ok: false, reason: "enter-failed" };
    }
    const solo: SoloFormat4 = {
      backend, session: made.session, stopRoute: made.stopRoute, uninstall: made.uninstall,
      stopReplaced: onDocumentReplaced(() => {
        // why: any replacement while this solo owner is active supersedes it, so release its dark backend
        if (active === solo) release(solo, true).forEach(error => { console.error(error); });
      })
    };
    active = solo;
    return { ok: true };
  }

  function leave(): SoloFormat4Outcome {
    const solo = active;
    if (!solo) return { ok: false, reason: "not-solo-format4" };
    const holding = solo.backend.settle(true);
    if (holding) return { ok: false, reason: holding };
    let landed: ReturnType<SharedEditorBackend["landing"]>;
    try {
      solo.backend.unbind();
      landed = solo.backend.landing();
      if (!landed) throw new Error("The solo Format 4 backend has no document to land");
    } catch (error) {
      runAll([() => { solo.backend.bind(solo.session); }]).forEach(failure => { console.error(failure); });
      console.error(error);
      return { ok: false, reason: "leave-failed" };
    }
    active = null;
    const replacementErrors: unknown[] = [];
    const errors = runAll([() => {
      collectReplacementErrors(replacementErrors, () => { adoptReplacement(migrateRows(JSON.parse(JSON.stringify(landed)))); });
    }]);
    errors.push(...replacementErrors, ...release(solo, false));
    errors.forEach(error => { console.error(error); });
    return errors.length ? { ok: false, reason: "leave-failed" } : { ok: true };
  }

  return {
    enter, leave,
    dispose: () => {
      const solo = active;
      if (!solo) return;
      active = null;
      let unbound = false;
      const replacementErrors: unknown[] = [];
      const errors = runAll([
        () => { solo.backend.settle(true); },
        () => { solo.backend.unbind(); unbound = true; },
        () => {
          const landed = solo.backend.landing() ?? documentReader.current();
          if (landed) collectReplacementErrors(replacementErrors, () => { adoptReplacement(migrateRows(JSON.parse(JSON.stringify(landed)))); });
        }
      ]);
      errors.push(...replacementErrors, ...release(solo, !unbound));
      errors.forEach(error => { console.error(error); });
    }
  };
}


function mountHook(invitationStatus: () => { readonly connected: boolean; readonly settled: boolean }) {
  let nativePeer: ReturnType<typeof createNativeTestPeer> | null = null;
  let withdraw = (): void => {};
  const solo = createSoloFormat4();
  const lifetime = new AbortController();
  const stopped = { ok: false, reason: "app-stopped" } as const;
  const entry = () => lifetime.signal.aborted ? undefined : sharedEntry();
  const left = () => {
    nativePeer?.dispose();
    nativePeer = null;
  };

  async function enter(stored?: Uint8Array) {
    let session: ReturnType<typeof openNativeEditor>["native"] | undefined;
    const result = await entry()?.enter(undefined, undefined, undefined, entryPorts => (doc, failedClose) => {
      const { backend, native } = openNativeEditor(entryPorts, doc, failedClose, stored);
      session = native;
      return backend;
    });
    if (result?.ok && session) nativePeer = createNativeTestPeer(session);
    return result ?? stopped;
  }

  const hook = {
    enter: () => enter(),
    enterFrom: (state: string | Uint8Array | ArrayBuffer) => enter(sharedTestBytes(state)),
    snapshot: () => nativePeer?.snapshot(),
    leave: () => entry()?.leave() ?? stopped,
    enterSoloFormat4: (): SoloFormat4Outcome => lifetime.signal.aborted ? stopped : solo.enter(),
    leaveSoloFormat4: (): SoloFormat4Outcome => solo.leave(),
    enterRetained: (retained: RetainedSharedScript, cancellation?: AbortSignal) => {
      const session = entry();
      if (!session) return Promise.resolve(stopped);
      if (desktopPort()) return session.enter(retained);
      const opening = captureDocumentOpeningLifetime();
      return session.enter(retained, AbortSignal.any([
        lifetime.signal, opening.signal, ...(cancellation ? [cancellation] : [])
      ]));
    },
    invitationConnected: () => invitationStatus().connected,
    invitationSettled: () => invitationStatus().settled,
    nativePeer: {
      type: (...args: Parameters<ReturnType<typeof createNativeTestPeer>["type"]>) => nativePeer?.type(...args),
      field: (...args: Parameters<NonNullable<typeof nativePeer>["field"]>) => nativePeer?.field(...args),
      join: (lower: string, upper: string, glue?: string) => nativePeer?.join(lower, upper, glue),
      unjoin: (lower: string) => nativePeer?.unjoin(lower),
      split: (beat: string, offset: number) => nativePeer?.split(beat, offset),
      createFirstBeat: (narration?: string) => nativePeer?.createFirstBeat(narration),
      removeBeat: (id: string) => nativePeer?.removeBeat(id),
      closeBroll: (id: string) => nativePeer?.closeBroll(id),
      replaceAll: (...args: Parameters<ReturnType<typeof createNativeTestPeer>["replaceAll"]>) => nativePeer?.replaceAll(...args),
      undoPeer: () => nativePeer?.undoPeer(),
      redoPeer: () => nativePeer?.redoPeer(),
      titleType: (offset: number, text: string) => nativePeer?.titleType(offset, text),
      titleDelete: (from: number, to: number) => nativePeer?.titleDelete(from, to),
      titleReplace: (from: number, to: number, text: string) => nativePeer?.titleReplace(from, to, text),
      seedReader: () => nativePeer?.seedReader(),
      readLateReader: () => nativePeer?.readLateReader() ?? null,
      typeReader: (...args: Parameters<ReturnType<typeof createNativeTestPeer>["typeReader"]>) =>
        nativePeer?.typeReader(...args) ?? null,
      undoReader: () => nativePeer?.undoReader() ?? null,
      queuedReaderUpdates: () => nativePeer?.queuedReaderUpdates() ?? [],
      deliverReaderUpdates: () => nativePeer?.deliverReaderUpdates() ?? [],
      deliverToReader: (...args: Parameters<ReturnType<typeof createNativeTestPeer>["deliverToReader"]>) =>
        nativePeer?.deliverToReader(...args) ?? false,
      freshSnapshot: (...args: Parameters<ReturnType<typeof createNativeTestPeer>["freshSnapshot"]>) =>
        nativePeer?.freshSnapshot(...args) ?? null,
      moveBeat: (...args: Parameters<NonNullable<typeof nativePeer>["moveBeat"]>) => nativePeer?.moveBeat(...args),
      removeComment: (id: string) => nativePeer?.removeComment(id),
      setting: (...args: Parameters<ReturnType<typeof createNativeTestPeer>["setting"]>) => nativePeer?.setting(...args),
      assignComment: (id: string, name: string) => nativePeer?.assignComment(id, name),
      registry: (...args: Parameters<ReturnType<typeof createNativeTestPeer>["registry"]>) => nativePeer?.registry(...args),
      packaging: (...args: Parameters<ReturnType<typeof createNativeTestPeer>["packaging"]>) => nativePeer?.packaging(...args),
      format: (...args: Parameters<ReturnType<typeof createNativeTestPeer>["format"]>) => nativePeer?.format(...args),
      hold: (mode?: "updates") => nativePeer?.hold(mode),
      queuedUpdates: () => nativePeer?.queuedUpdates(),
      drain: (...args: Parameters<ReturnType<typeof createNativeTestPeer>["drain"]>) => nativePeer?.drain(...args),
      release: (...args: Parameters<ReturnType<typeof createNativeTestPeer>["release"]>) => nativePeer?.release(...args),
      deliver: () => nativePeer?.deliver(),
      reviewOfflineChanges: () => {
        if (nativePeer) collaborationState().setOfflineClashes(nativePeer.offlineNotice());
      },
      step: (direction: "undo" | "redo") => nativePeer?.step(direction),
      delete: (...args: Parameters<ReturnType<typeof createNativeTestPeer>["delete"]>) => nativePeer?.delete(...args)
    },
    read: () => ({ app: documentReader.read(doc => doc ? JSON.parse(JSON.stringify(doc)) as unknown : null), peer: nativePeer?.read() ?? null })
  };
  exposeTestHook("__sharedTest", () => hook, release => { withdraw = release; });
  return {
    left,
    dispose() {
      lifetime.abort();
      solo.dispose();
      left();
      withdraw();
    }
  };
}

export const startSharedTestHook = typeof SPLITPAGE_TEST_HOOKS === "undefined" || SPLITPAGE_TEST_HOOKS ? mountHook : undefined;
