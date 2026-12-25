import { sessionMergePorts, stampRow, setBaseState, documentDestinationPort, documentHistoryPort, stopSessionMergeOwner } from "./wiring/session-merge.ts";
import { documentGuardAsked } from "../adapters/page/document-guard-query.ts";
import { documentIdentityOwner, documentIdentityPort } from "./wiring/document-identity.ts";
import { migrateDocument, adoptRestoredState } from "./startup/document-entry.ts";
import { standaloneHtmlFor } from "../adapters/page/standalone-html.ts";
import { stopDocumentIdentityOwner } from "./wiring/document-identity.ts";
import { startDocumentGuard } from "../application/identity/document-guard.ts";
import { stopHistoryOwner } from "./wiring/history.ts";
import { stopScreenStateOwner } from "./wiring/screen-state.ts";
import { wireTagProduction } from "./wiring/production-tags.ts";
import { importDocumentSource } from "./wiring/imports.ts";
import { wireProjectFiles } from "./wiring/project-files.ts";
import { sessionEffects } from "./wiring/session-effects.ts";
import type { SessionEffects } from "../application/save/session-effects.ts";
import { wireProductionIndex } from "./wiring/production-index.ts";
import type { ExportKit } from "../application/save/export-kit.ts";
import { wireExportKit } from "./wiring/export-kit.ts";
import { importSaveDestination, projectFileSource, stopLocalFilesFeature } from "./wiring/local-files.ts";
import { wireFileSaving } from "./wiring/file-saving.ts";
import type { BulkTagPorts } from "../application/commands/bulk-tags.ts";
import { registerBuiltInExporters } from "./wiring/exporters.ts";
import { startProductionEditing } from "./wiring/production-editing-owners.ts";
import type { ActionRegistry } from "../application/actions.ts";
import { createExportRegistry } from "../application/export/registry.ts";
import type { ExportRegistry } from "../application/export/registry.ts";
import { installExportServices } from "../application/export/services.ts";
import { installProjectFileServices } from "../application/formats/project-file-services.ts";
import type { ProjectFileServices } from "../application/formats/project-file-services.ts";
import type { CommonDocumentSession, DocumentView } from "../application/session/document-session.ts";
import type { ChangeSet, SessionChange } from "../application/session/change-set.ts";
import type { ValidatedDocument } from "../core/document/validated.ts";
import type { ReportGalleryOverflow } from "../core/document/gallery.ts";
import type { Capability, ReportPort, TimerPort } from "../application/session/ports.ts";
import { createSessionCapabilities } from "../application/session/capabilities.ts";
import type { Operations } from "../application/session/operation.ts";
import { startPageEffects } from "./effects.ts";
import { legacyExportServices } from "./export-services.ts";
import { createAppActions, installAppActions } from "./wiring/ports/actions.ts";
import { installExportFormats } from "./wiring/export-registry.ts";
import { startEditor } from "./wiring/editor-owners.ts";
import { startLocation } from "./wiring/location-owner.ts";
import { getEditorName, startPreferences } from "./wiring/preferences-owner.ts";
import { shotHidingPorts, startShotHiding } from "./wiring/shot-hiding.ts";
import { startMerge } from "./wiring/document-merge.ts";
import type { LegacyMergePorts } from "./wiring/document-merge.ts";
import { startRecovery } from "./wiring/recovery-owners.ts";
import type { LegacyRecoveryPorts } from "./wiring/recovery-owners.ts";
import { openBoxes, saveDestinations, startSaves } from "./wiring/save-owners.ts";
import type { LegacySaveDestination, LegacySavePorts } from "./wiring/save-owners.ts";
import { keepLeavingScript } from "./wiring/not-saved-copies.ts";
import { settleBeforeCapture } from "./wiring/settle-document-input.ts";
import { trySoloFormat4 } from "./wiring/solo-format4.ts";
import { createEditorFallbacks } from "../application/session/editor-fallbacks.ts";
import { showAdvisory } from "./wiring/effects-owner.ts";
import { liveDocumentPort, liveSession, saveDocumentLifetime, startSessionBridge } from "./wiring/session-owner.ts";
import type { SessionBridgePorts, SessionUndoPorts } from "./wiring/session-owner.ts";
import type { RecordsReconciler } from "../application/production/broll-records.ts";
import { captureOperation, documentSources, startTransitions, stillOwns } from "./wiring/transition-owners.ts";
import type { LegacyDocumentSource, LegacyTransitionPorts } from "./wiring/transition-owners.ts";
import { routeUndoReplays, sharedUndoRoute, startUndo, undoOwner, undoPorts, undoSessionPort } from "./wiring/undo.ts";
import { exposeTestHook } from "../features/common/test-hooks.ts";
import { capabilities, entryCapabilities } from "./wiring/ports/capabilities.ts";
import { finishRuledTagEdit } from "./wiring/plain-tags.ts";

export interface WiringDeps {
  readonly entry: SessionBridgePorts["entry"];
  readonly effects: SessionEffects;
  readonly editorName: () => string;
  readonly refresh: (jobs: ReadonlySet<string>) => void;
  readonly records: RecordsReconciler;
  readonly bulkTags: BulkTagPorts;
  readonly saves: (ownership: Operations) => LegacySavePorts;
  readonly destinations: () => readonly LegacySaveDestination[];
  readonly transitions: TransitionDeps;
  readonly sources: () => readonly LegacyDocumentSource[];
  readonly merge: () => LegacyMergePorts;
  readonly recovery: () => LegacyRecoveryPorts;
  readonly projectFiles: () => ProjectFileServices;
  readonly keyTarget: EventTarget;
  readonly actions?: (() => ActionRegistry) | undefined;
  readonly exporters?: ((registry: ExportRegistry) => () => void) | undefined;
  readonly undo?: SessionUndoPorts | undefined;
  readonly timers?: TimerPort | undefined;
  readonly report?: ReportPort | undefined;
}

export interface Wiring {
  readonly captureExportDocument: ExportKit["captureExportDocument"];
  readonly actions: ActionRegistry;
  readonly exports: ExportRegistry;
  readonly session: CommonDocumentSession;
  readonly keyTarget: EventTarget;
  readonly dispose: () => void;
}

export class WiringError extends Error {
  readonly step: string;

  constructor(step: string, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "WiringError";
    this.step = step;
  }
}

export const WIRING_STEPS = Object.freeze([
  "location",
  "page effects",
  "action registry",
  "export services",
  "project file services",
  "export registry",
  "built-in exporters",
  "undo",
  "session",
  "saves",
  "save destinations",
  "transitions",
  "document sources",
  "merge",
  "recovery",
  "editor",
  "production editing",
  "preferences",
  "shot hiding",
  "export capture"
] as const);

export type WiringStep = (typeof WIRING_STEPS)[number];

export type TransitionDeps = Omit<LegacyTransitionPorts, "live">;

function registerAll<T>(list: readonly T[], register: (item: T) => () => void): () => void {
  const drops: (() => void)[] = [];
  try {
    for (const item of list) drops.push(register(item));
  } catch (error) {
    drain(drops);
    throw error;
  }
  return () => { drain(drops); };
}

const SYSTEM_TIMERS: TimerPort = Object.freeze({
  now: function () { return Date.now(); },
  start: function (run: () => void, ms: number) { return setTimeout(run, ms); },
  stop: function (handle: unknown) { clearTimeout(handle as number); }
});

const LEGACY_UNDO: Omit<SessionUndoPorts, "adapter"> = Object.freeze({ route: routeUndoReplays });

const COMMENT_ALLOWED: Capability = Object.freeze({ allowed: true });

function reportError(error: unknown): void {
  console.error(error);
}

export type SessionPortDeps = Pick<WiringDeps, "entry" | "effects" | "editorName" | "refresh" | "records" | "undo" | "timers" | "report">;

export function legacySessionPorts(deps: SessionPortDeps): SessionBridgePorts {
  const effects = deps.effects;
  return Object.freeze({
    entry: function (raw: unknown, onGalleryOverflow?: ReportGalleryOverflow) { return deps.entry(raw, onGalleryOverflow); },
    undo: deps.undo ?? Object.freeze({ adapter: undoSessionPort(), ...LEGACY_UNDO }),
    effects: Object.freeze({
      dirty: function (change: SessionChange) { effects.dirty(change); },
      draft: function (change: SessionChange) { effects.draft(change); },
      save: function (change: SessionChange) { effects.save(change); },
      refresh: function (jobs: ReadonlySet<string>) { deps.refresh(jobs); }
    }),
    capability: createSessionCapabilities("standalone", { edit: function () { return effects.edit(); }, comment: function () { return COMMENT_ALLOWED; } }),
    editor: Object.freeze({ name: function () { return deps.editorName(); } }),
    records: Object.assign(function (doc: ValidatedDocument, changes: ChangeSet) { return deps.records(doc, changes); }, {
      resync: function (doc: ValidatedDocument | null) { if (deps.records.resync) deps.records.resync(doc); }
    }),
    attribution: Object.freeze({ attribute: function (doc: DocumentView) { return effects.attribute(doc); } }),
    report: deps.report ?? reportError,
    timers: deps.timers ?? SYSTEM_TIMERS,
    prepareCommand: finishRuledTagEdit
  });
}

function drain(disposers: (() => void)[]): unknown[] {
  const failures: unknown[] = [];
  while (disposers.length) {
    try {
      disposers.pop()?.();
    } catch (error) {
      failures.push(error);
    }
  }
  return failures;
}

export function wireLegacyApp(deps: Omit<WiringDeps, "editorName" | "projectFiles" | "effects" | "saves" | "refresh" | "bulkTags" | "transitions" | "merge" | "destinations" | "sources">): Wiring {
  const tags = wireTagProduction();
  const fileSaving = wireFileSaving({ setBaseline: setBaseState, copyHistory: (from, to) => documentIdentityOwner().copyDocHistorySafe(from, to), syncIdentity: () => documentIdentityOwner().syncDocIdentity() });
  return wireApp({
    ...deps,
    transitions: { destination: documentDestinationPort, history: documentHistoryPort, identity: documentIdentityPort },
    merge: () => ({ ...sessionMergePorts(), capability: capabilities, entryCapability: entryCapabilities }),
    effects: sessionEffects(),
    refresh: tags.refresh,
    bulkTags: { cell: tags.bulkCell, stamp: stampRow },
    projectFiles: () => wireProjectFiles({ replaceSyncBase: setBaseState, prepareDocument: migrateDocument, restoreDocument: adoptRestoredState, changeDocumentId: (to, options) => documentIdentityOwner().reassignDocId(to, options), identityEvents: () => documentIdentityOwner().docIdEvents(), connectIdentity: (factory) => documentIdentityOwner().initDocIdentityChannel(factory), standaloneHtml: standaloneHtmlFor, tagOccurrences: tags.tagOccurrences }).services,
    saves: fileSaving.savePorts,
    sources: () => [projectFileSource(), importDocumentSource()],
    destinations: () => [fileSaving.destination(), importSaveDestination()],
    editorName: getEditorName
  });
}

export function wireApp(deps: WiringDeps): Wiring {
  const disposers: (() => void)[] = [stopScreenStateOwner];
  const build = <T>(step: WiringStep, construct: () => T, release: (built: T) => () => void): T => {
    try {
      const built = construct();
      disposers.push(release(built));
      return built;
    } catch (error) {
      const failures = drain(disposers);
      const message = "Wiring: the " + step + " step failed" + (failures.length ? ", and undoing the steps before it also failed" : "");
      throw new WiringError(step, message, failures.length ? new AggregateError([error, ...failures], message) : error);
    }
  };
  build("location", () => startLocation(), (stop) => stop);
  build("page effects", () => startPageEffects(window), (stop) => stop);
  const actions = build("action registry", () => (deps.actions ?? createAppActions)(), installAppActions);
  build("export services", () => legacyExportServices(), installExportServices);
  build("project file services", () => deps.projectFiles(), installProjectFileServices);
  const exports = build("export registry", () => createExportRegistry(), installExportFormats);
  build("built-in exporters", () => (deps.exporters ?? registerBuiltInExporters)(exports), (drop) => drop);
  build("undo", () => {
    const stop = startUndo(undoPorts());
    exposeTestHook("__undoTest", () => ({
      sizes: () => {
        const route = sharedUndoRoute();
        return route?.depth && route.redoDepth ? { undo: route.depth(), redo: route.redoDepth() } : undoOwner().sizes();
      },
      flush: settleBeforeCapture
    }), () => undefined);
    return stop;
  }, (stop) => stop);
  build("session", () => {
    const stopIndex = wireProductionIndex(deps.bulkTags);
    const stopGuard = startDocumentGuard(documentGuardAsked(window.location.search), console.error);
    try {
      const editorFallback = createEditorFallbacks({
        storage: () => window.localStorage,
        now: () => new Date(),
        version: () => window.document.querySelector('meta[name="splitpage-version"]')?.getAttribute("content") ?? "unknown",
        notice: showAdvisory
      });
      const stopSession = startSessionBridge({ ...legacySessionPorts(deps), openSolo: trySoloFormat4, editorFallback });
      return () => {
        try { stopSession(); } finally { stopGuard(); stopIndex(); }
      };
    } catch (error) {
      stopGuard();
      stopIndex();
      throw error;
    }
  }, (stop) => stop);
  build("saves", () => startSaves(deps.saves({ capture: captureOperation, stillOwns, documentLifetime: saveDocumentLifetime }), deps.timers ?? SYSTEM_TIMERS), (stop) => stop);
  build("save destinations", () => registerAll(deps.destinations(), (item) => saveDestinations().register(item)), (drop) => drop);
  build("transitions", () => startTransitions({ ...deps.transitions, live: liveDocumentPort }, openBoxes.commit, settleBeforeCapture, keepLeavingScript), (stop) => stop);
  build("document sources", () => registerAll(deps.sources(), (item) => documentSources().register(item)), (drop) => drop);
  build("merge", () => startMerge(deps.merge()), (stop) => stop);
  build("recovery", () => startRecovery(deps.recovery()), (stop) => stop);
  disposers.push(stopDocumentIdentityOwner);
  disposers.push(stopHistoryOwner);
  disposers.push(stopSessionMergeOwner);
  disposers.push(stopLocalFilesFeature);
  build("editor", () => startEditor(liveDocumentPort), (stop) => stop);
  build("production editing", () => startProductionEditing(deps.timers ?? SYSTEM_TIMERS), (stop) => stop);
  build("preferences", () => startPreferences(), (stop) => stop);
  build("shot hiding", () => startShotHiding(shotHidingPorts(deps.timers ?? SYSTEM_TIMERS)), (stop) => stop);
  const capture = build("export capture", () => wireExportKit(deps.entry), (built) => built.stop);
  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    const failures = drain(disposers);
    if (failures.length) throw new AggregateError(failures, failures.length + " of the wiring's release steps failed; the rest still ran");
  };
  return Object.freeze({ captureExportDocument: capture.owner.captureExportDocument, actions: actions, exports: exports, session: liveSession(), keyTarget: deps.keyTarget, dispose: dispose });
}
