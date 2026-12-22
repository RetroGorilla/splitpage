import type { AbsorbedKind } from "../../application/session/document-session.ts";
import type { EditorFallbackFailure } from "../../application/session/editor-fallbacks.ts";
import type { ValidatedDocument } from "../../core/document/validated.ts";
import type { CapabilityPort } from "../../application/session/ports.ts";
import { openNativeStandaloneEditor } from "./native-shared-session.ts";
import { createProjectedStandaloneSession } from "../../application/session/shared-session.ts";
import type { SharedDocumentSession } from "../../application/session/shared-session.ts";
import { migrateRows } from "../document-ports.ts";
import { adoptProjectedStandalone, collectReplacementErrors, projectedSession } from "./session-owner.ts";
import type { ReplacementKind, OwnerSwap, ProjectedEditorSession } from "./session-owner.ts";
import { installNativeBackend } from "./shared-session.ts";
import type { SharedSwitchPorts } from "./shared-session.ts";
import { routeSharedUndo, undoOwner } from "./undo.ts";
import { notices } from "./ports/effects.ts";
import { openingStatus } from "./ports/transitions.ts";
import { sharedCommandRefusalNotice } from "./ports/shared-command-notices.ts";
import { getEditorName } from "./preferences-owner.ts";
import { rebindNativeWriterPaint } from "./writer.ts";

let override: boolean | null = null;

export function setSoloFormat4Enabled(enabled: boolean | null): void {
  override = enabled;
}

export function soloFormat4Enabled(): boolean {
  if (override !== null) return override;
  if (typeof window === "undefined") return false;
  const query = new URLSearchParams(window.location.search).get("solo-format4");
  if (query === "0") return false;
  if (query === "1") return true;
  try { return window.localStorage.getItem("splitpage-solo-format4") !== "0"; }
  catch { return true; }
}

export function trySoloFormat4(doc: ValidatedDocument, capability: CapabilityPort, reload: boolean, kind: ReplacementKind, initialKind?: AbsorbedKind): "opened" | "skipped" | EditorFallbackFailure {
  return initialKind || soloFormat4Enabled() ? openSoloFormat4Document(doc, capability, reload, kind, initialKind) : "skipped";
}

function soloFormat4Ports(docId: string, standalone: CapabilityPort): SharedSwitchPorts {
  const report = (error: unknown): void => { console.error(error); };
  return {
    refusal: () => null, commandRefused: sharedCommandRefusalNotice(notices, () => false),
    settle: () => {}, detach: () => {},
    common: { edit: standalone.edit, comment: standalone.comment }, standalone,
    migrate: migrateRows, docId: () => docId, editor: getEditorName, report,
    timers: { now: () => Date.now(), start: (run, ms) => setTimeout(run, ms), stop: timer => { clearTimeout(timer as ReturnType<typeof setTimeout>); } },
    now: () => Date.now(),
    opening: openingStatus
  };
}

export function openSoloFormat4Document(doc: ValidatedDocument, capability: CapabilityPort, reload: boolean, replacementKind: ReplacementKind, initialKind: AbsorbedKind = "adopt"): "opened" | EditorFallbackFailure {
  const errors: unknown[] = [];
  const attempt = (step: () => void) => {
    try { step(); return true; } catch (error) { errors.push(error); return false; }
  };
  let rollback: (() => void) | undefined, close: (() => void) | undefined, committed = false;
  let stage: EditorFallbackFailure["stage"] = "preparing";
  try {
    const ports = soloFormat4Ports(doc.docId, capability);
    const { backend } = openNativeStandaloneEditor(ports, doc, () => false);
    const made: { session: SharedDocumentSession | null } = { session: null };
    let bound = false, disposed = false;
    const stops: (() => void)[] = [];
    const release = () => {
      if (disposed) return;
      disposed = true;
      if (bound) attempt(backend.unbind);
      for (const stop of stops) attempt(stop);
      backend.dispose(attempt);
      for (const error of errors.splice(0)) console.error(error);
    };
    close = release;
    const admission = { admit: () => made.session ? made.session.admit() : { kind: "rejected" as const, reason: "session-switching" } };
    stops.push(routeSharedUndo(backend.undo(admission)));
    stops.unshift(installNativeBackend(backend));
    const swap: OwnerSwap = collectReplacementErrors(errors, () => adoptProjectedStandalone(owner => {
      const shared = createProjectedStandaloneSession({
        replica: backend.replica, entry: owner.entry, undo: { record: () => {} },
        effects: owner.effects, capability: owner.capability, report: ports.report, timers: ports.timers, after: owner.after,
        refused: sharedCommandRefusalNotice(notices, () => false), prepareCommand: owner.prepareCommand,
        ...(backend.unsupportedCommands ? { unsupportedCommands: backend.unsupportedCommands } : {})
      }, initialKind);
      const route = backend.structure;
      const session: ProjectedEditorSession = {
        ...shared,
        flushForCapture: () => backend.flushForCapture ? backend.flushForCapture() : backend.settle(false),
        ...(backend.stampStandalone && { stampStandalone: backend.stampStandalone }),
        run: command => {
          if (backend.setTitle && command.name === "set-title") return backend.setTitle(command, owner.capability);
          if (backend.importRows && (command.name === "import-append-rows" || command.name === "import-replace-rows")) {
            return backend.importRows(command, owner.capability);
          }
          if (backend.renameTag && command.name === "rename-tag") {
            return backend.renameTag(command, owner.capability);
          }
          return route && command.structure ? route(command.structure) : shared.run(command);
        },
        suspendInput: () => {
          bound = false;
          try { backend.unbind(); } catch (error) {
            bound = true;
            try { backend.bind(session); rebindNativeWriterPaint(); } catch (rebindError) { ports.report(rebindError); }
            throw error;
          }
          return () => {
            bound = true;
            backend.bind(session);
            rebindNativeWriterPaint();
          };
        },
        dispose: () => { try { release(); } finally { shared.dispose(); } }
      };
      made.session = session;
      return session;
    }, capability, { reload, replacementKind, absorb: initialKind !== "adopt" }));
    rollback = swap.restore;
    if (errors.length) throw errors.shift();
    if (!made.session) throw new Error("The solo Format 4 session was not built");
    stage = "binding";
    bound = true;
    backend.bind(made.session);
    stage = "starting";
    undoOwner().adopt(null);
    collectReplacementErrors(errors, backend.start);
    if (errors.length) throw errors.shift();
    committed = true;
    swap.commit();
    return "opened";
  } catch (error) {
    const restore = committed ? undefined : rollback;
    if (restore) attempt(() => collectReplacementErrors(errors, restore));
    if (!projectedSession()) attempt(() => { undoOwner().track(); });
    if (close) attempt(close);
    console.error("Solo Format 4 open failed; falling back to legacy engine:", error);
    for (const failure of errors) console.error(failure);
    return { error, stage };
  }
}
