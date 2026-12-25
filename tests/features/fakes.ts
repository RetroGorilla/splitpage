import assert from "node:assert/strict";
import { swapBeatsCommand } from "../../src/application/commands/rows.ts";
import { createNumberingReader } from "../../src/application/session/numbering.ts";
import type { OnboardingPorts } from "../../src/features/onboarding/ports.ts";
import type { DocumentPlace } from "../../src/application/location/document-place.ts";
import type { ActionRegistry, ActionSource } from "../../src/application/actions.ts";
import type { PreferenceChanges, PreferenceNotice, Preferences } from "../../src/application/preferences/preferences.ts";
import type { SaveChange, SaveState } from "../../src/application/save/save-state.ts";
import type { Blocker, ScreenState } from "../../src/application/screen.ts";
import type { DocumentDestination } from "../../src/application/transitions/ports.ts";
import type { Arrived, Incoming, Transitions } from "../../src/application/transitions/transitions.ts";
import type { ValidatedDocument } from "../../src/core/document/validated.ts";
import type { PictureStore } from "../../src/application/media/picture-store.ts";
import type { Operations } from "../../src/application/session/operation.ts";
import type { OperationContext } from "../../src/application/session/operation.ts";
import type { ImageRef } from "../../src/core/document/ports.ts";
import type { DocumentReader } from "../../src/application/session/document-reader.ts";
import type { ViewFlags } from "../../src/application/preferences/view-flags.ts";
import type { SidePanels } from "../../src/application/side-panels.ts";
import type { Command, CommandOutcome, DocumentView, SessionListener } from "../../src/application/session/document-session.ts";
import type { UndoControl } from "../../src/application/editing/undo-control.ts";
import type { OpenBoxes } from "../../src/application/editing/open-boxes.ts";
import type { NoticeChoice, NoticeKind, NoticePort } from "../../src/application/effects/ports.ts";
import type { DocumentEdits } from "../../src/application/session/document-edits.ts";
import type { PresenceCaretsPorts, PresenceViewPorts, SharedPopoverPorts } from "../../src/features/collaboration/ports.ts";
import type { FileCopyReads } from "../../src/application/collaboration/file-copy.ts";
import { createPresenceState } from "../../src/application/collaboration/presence.ts";
import type { PresenceClock, PresenceProfile } from "../../src/application/collaboration/presence.ts";
import { createCollaborationState, IDLE_COLLABORATION_SNAPSHOT } from "../../src/application/collaboration/state.ts";
import type { SharedScriptCatalogueStorage } from "../../src/application/collaboration/shared-script-catalogue.ts";
import type { SharedScriptCatalogueEntry } from "../../shared/shared-script.ts";
import { sharedScriptKey } from "../../shared/shared-script.ts";
import type { CollaborationReads } from "../../src/application/collaboration/state.ts";
import type { SharedCommandGuard } from "../../src/application/session/document-edits.ts";
import type { Workspace, WorkspaceChange, WorkspaceId } from "../../src/application/workspace.ts";
import {
  addPairCommand, addThumbnailCommand, addTitleCommand, editTitleCommand, moveThumbnailCommand, moveTitleCommand, removePairCommand,
  removeThumbnailCommand, removeTitleCommand, renameThumbnailCommand, setFavouriteCommand, setLayerMarksCommand, setPairReadyCommand, setThumbnailNoteCommand
} from "../../src/application/commands/packaging.ts";
import { NO_CHANGES } from "../../src/application/session/change-set.ts";
import type { SessionChange } from "../../src/application/session/change-set.ts";
import { normalizePackaging } from "../../src/core/document/packaging.ts";
import { migrateRows } from "../../src/core/migrate.ts";
import { fakeMigration } from "../core/migrate-ports.ts";
import type { Packaging } from "../../src/core/document/packaging.ts";
import type { PackagingPorts, PackagingWriters } from "../../src/features/packaging/ports.ts";

interface RecordedListener {
  target: EventTarget;
  type: string;
  fn: EventListenerOrEventListenerObject | null;
  options: boolean | AddEventListenerOptions | undefined;
}

export function recordListeners(targets: readonly EventTarget[], only?: ReadonlySet<string>) {
  const added: RecordedListener[] = [];
  const removed: RecordedListener[] = [];
  const record = (list: RecordedListener[], entry: RecordedListener): void => {
    if (only && !only.has(entry.type)) return;
    assert.ok(entry.fn);
    list.push(entry);
  };
  for (const target of targets) {
    const add = target.addEventListener.bind(target);
    const remove = target.removeEventListener.bind(target);
    target.addEventListener = (type: string, fn: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions): void => {
      record(added, { target, type, fn, options });
      add(type, fn, options);
    };
    target.removeEventListener = (type: string, fn: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions): void => {
      record(removed, { target, type, fn, options });
      remove(type, fn, options);
    };
  }
  return { added, removed };
}

export function fakeCollaboration(): Pick<CollaborationReads, "snapshot"> {
  return { snapshot: () => IDLE_COLLABORATION_SNAPSHOT };
}

export function fakeOpenBoxes() {
  const state = { open: false, commits: 0 };
  const boxes: Pick<OpenBoxes, "open" | "commit"> = {
    open: () => state.open,
    commit: () => { state.commits++; state.open = false; }
  };
  return { boxes, state };
}

export function fakeFileCopy() {
  let snapshot: ReturnType<FileCopyReads["read"]> = { file: null, problem: null };
  const listeners = new Set<() => void>();
  const reads: FileCopyReads = {
    read: () => snapshot,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; }
  };
  return {
    reads,
    set(next: typeof snapshot) {
      snapshot = next;
      for (const listener of listeners) listener();
    }
  };
}

export const presenceClock: PresenceClock = {
  now: () => Date.now(),
  later: (run, ms) => {
    const timer = setTimeout(run, ms);
    return () => { clearTimeout(timer); };
  }
};

export function fakePresenceView(overrides: Partial<PresenceViewPorts> = {}) {
  const collaboration = createCollaborationState();
  const presence = createPresenceState(presenceClock);
  const published: PresenceProfile[] = [];
  const ports: PresenceViewPorts = {
    collaboration,
    document: { onBeatsRemoving: () => () => {} },
    presence,
    identity: () => ({ name: "Ada", color: "#80BDFB" }),
    onIdentityChange: () => () => {},
    setLocal: profile => { published.push(profile); },
    caret: () => null,
    ...overrides
  };
  return { collaboration, presence, published, ports };
}

export function fakePresenceCarets(overrides: Partial<PresenceCaretsPorts> = {}) {
  const collaboration = createCollaborationState();
  const presence = createPresenceState(presenceClock);
  const { receive } = presence.bind(() => {});
  const resolved: { readonly peer: number; readonly cell: Element; readonly local: number | null }[] = [];
  const ports: PresenceCaretsPorts = {
    collaboration,
    presence,
    resolve: (peer, cell, local) => {
      resolved.push({ peer: peer.clientId, cell, local });
      return null;
    },
    ...overrides
  };
  return { collaboration, presence, receive, resolved, ports };
}

export function fakeSharedPopover(overrides: Partial<SharedPopoverPorts> = {}) {
  const collaboration = createCollaborationState();
  const presence = createPresenceState(presenceClock);
  const { receive: receivePeers } = presence.bind(() => {});
  const management: Parameters<SharedPopoverPorts["manage"]>[] = [];
  const ports: SharedPopoverPorts = {
    presence,
    document: fakeDocument().document,
    revealBeat: () => null,
    collaboration,
    membership: () => null,
    desktopHandoff: () => null,
    inviteLink: async () => null,
    canManage: async () => false,
    manage: async (...args) => { management.push(args); },
    people: async () => null,
    ownership: {
      accountScopeAvailable: () => false,
      read: async () => ({ script: null, owner: null, incoming: null }),
      change: async () => ({ reason: "unavailable" })
    },
    saveCopy: () => {},
    copy: async () => {},
    leave: async () => {},
    open: () => {},
    stopped: () => {},
    confirm: () => true,
    ...overrides
  };
  return { collaboration, ports, management, receivePeers };
}

export function fakeSharedCommands(): SharedCommandGuard {
  return { refuseUnsupported: () => false };
}
const standaloneRefusal = (): never => { throw new Error("a standalone caller reported a shared refusal"); };
export function fakeStandaloneRecords(): EditorRegistryCommands {
  return { native: () => null, refused: standaloneRefusal };
}
export function fakeStandaloneGallery(): SharedGalleryCommands {
  return { editNative: () => null };
}
import type { SharedGalleryCommands } from "../../src/application/commands/gallery.ts";
import type { EditorRegistryCommands } from "../../src/application/commands/registry-editor.ts";
import type { TextServices } from "../../src/application/text/services.ts";
import type { PrompterFeaturePorts } from "../../src/features/prompter/ports.ts";
import type { FindPorts } from "../../src/features/find/ports.ts";
import type { WriterFindAccess } from "../../src/features/common/writer-find.ts";
import type { FlowWriterPorts, WriterFeaturePorts } from "../../src/features/writer/ports.ts";
import { createFlowWriter } from "../../src/features/writer/flow-writer.ts";
import { createWholeFieldTextCommit } from "../../src/application/editing/whole-field-text.ts";
import { createPaintGuard } from "../../src/application/editing/paint-guard.ts";
import { createEditorSelection } from "../../src/application/editing/selection.ts";
import type { PrintDialogPort } from "../../src/application/export/print-dialog.ts";
import type { PdfPrinter } from "../../src/application/export/pdf-printer.ts";
import type { ExportDocument } from "../../src/core/document/export-document.ts";
import type { Capability, CapabilityPort } from "../../src/application/session/ports.ts";

export function fakeCapabilities(overrides: Partial<CapabilityPort> = {}): CapabilityPort {
  const allowed = (): Capability => ({ allowed: true });
  const defaults = {
    edit: allowed,
    comment: allowed,
    saveDestinations: allowed,
    autosave: allowed,
    merge: allowed,
    reload: allowed,
    stash: allowed,
    drafts: allowed,
    history: allowed,
    folders: allowed,
    bundles: allowed,
    moves: allowed
  } satisfies CapabilityPort;
  return { ...defaults, ...overrides };
}

export function fakeFlowCommandEffects() {
  const notices: string[] = [];
  const effects: Pick<FlowWriterPorts, "moveBeat" | "undo" | "caretAfterStep" | "replayPlacement" | "notice" | "changed" | "selectionPlaced" | "selectionMoved" | "plainVisual" | "beatInput" | "typeAtBeatEdge" | "beatKeydown" | "beatSelection" | "leaveBeat" | "newCommentId" | "openComment"> = {
    moveBeat: swapBeatsCommand,
    undo: { step: () => {}, flush: () => {}, breakCoalescing: () => {}, last: () => null, nextRedo: () => null },
    caretAfterStep: () => 0, replayPlacement: () => null, notice: text => { notices.push(text); }, changed: () => {},
    selectionPlaced: () => {}, selectionMoved: () => {},
    plainVisual: () => "", beatInput: () => {}, typeAtBeatEdge: () => false, beatKeydown: () => false,
    beatSelection: () => {}, leaveBeat: () => {}, newCommentId: () => "comment", openComment: () => {}
  };
  return { effects, notices };
}

export function fakePrintDialog() {
  const pages: string[] = [];
  let closed = 0;
  const printDialog: PrintDialogPort = { reserve: () => ({
    ended: new Promise(() => {}),
    print: async (html) => { pages.push(html); return { opened: true, unavailablePictures: 0 }; },
    close: () => { closed++; }
  }) };
  return { printDialog, pages, closed: () => closed };
}

export function fakeTagCategories() {
  const selected: (string | null)[] = [];
  return { selected, renderCategories: (category: string | null) => { selected.push(category); } };
}

export function fakePdfPrinter() {
  const pages: { html: string; doc: ExportDocument }[] = [];
  const pdf = new Uint8Array([37, 80, 68, 70]);
  let unavailablePictures = 0;
  const pdfPrinter: PdfPrinter = { print: async (html, doc) => { pages.push({ html, doc }); return { bytes: pdf, unavailablePictures }; } };
  return { pdfPrinter, pages, pdf, unavailable: (count: number) => { unavailablePictures = count; } };
}

export function fakeWriterBufferEffects() {
  const reports: CommandOutcome[] = [], missing: string[] = [], recovered: string[] = [];
  const effects = {
    missingBase: (rowId: string) => { missing.push(rowId); }, recovered: (rowId: string) => { recovered.push(rowId); }, report: (outcome: CommandOutcome) => { reports.push(outcome); }
  };
  return { effects, reports, missing, recovered };
}

export function fakeWriterPorts(initial: DocumentView) {
  const reader = fakeDocument(initial);
  const notices = fakeNotices();
  const editing = fakeEdits();
  const selection = createEditorSelection<Element, Range, Element>({ epoch: () => 0, order: () => [], keys: () => [] });
  const paint = createPaintGuard();
  const calls: unknown[][] = [];
  const state = { open: false, allowed: true, size: null as number | null, lifetime: 1, serial: 0 };
  const ports: WriterFeaturePorts = {
    flow: { prepareSplit: () => {}, splitReady: () => true, create: (root, selectionMoved, step) => createFlowWriter({
      root, selectionMoved, doc: () => initial, lifetime: { epoch: () => 0 }, heldSelection: selection,
      flow: { cells: html => [{ text: String(html ?? ""), marks: {} }], newId: () => "new", hasVisual: row => !!row.visualText },
      decode: html => [{ text: html, marks: {} }], storedHtml: html => html, run: editing.edits.run, moveBeat: swapBeatsCommand,
      shown: edit => edit(), editingBlocked: () => false, text: { ...editing.edits.stamps, cells: () => [] },
      wholeFieldText: createWholeFieldTextCommit({ run: editing.edits.run, text: { ...editing.edits.stamps, cells: () => [] } }),
      undo: { step, flush: () => {}, breakCoalescing: () => {}, last: () => null, nextRedo: () => null },
      caretAfterStep: () => 0, replayPlacement: () => null, notice: () => {}, changed: () => {}, plainVisual: () => "",
      beatInput: () => {}, typeAtBeatEdge: () => false, beatKeydown: () => false, beatSelection: () => {},
      leaveBeat: () => {}, newCommentId: () => "c", openComment: () => {}
    }) },
    document: reader.document,
    edits: { allowed: () => state.allowed, run: editing.edits.run, text: { ...editing.edits.stamps, cells: () => [] } },
    capability: {
      edit: () => state.allowed ? { allowed: true } : { allowed: false, reason: "Editing is paused." },
      comment: () => ({ allowed: true })
    },
    text: {
      ...fakeTextServices(document).text,
      htmlToPlainText: (html) => String(html ?? ""),
      productionReaders: { cellOf: () => [], tagsInField: () => [], cueNamesInField: () => [], brollInField: () => [], brollPropsInField: () => [], wordCount: () => 0, whoInField: () => ({ names: [], pairs: [] }) }
    },
    editing: {
      selection: () => selection, paint: () => paint
    },
    undo: { breakCoalescing: () => {}, last: () => null, nextRedo: () => null, mark: () => 0, lifetime: () => state.lifetime, serial: () => state.serial },
    panels: () => ({ closeAll: () => { calls.push(["closeAll"]); } }),
    preferences: () => ({ writerSize: () => state.size, setWriterSize: (size) => { state.size = size; } }),
    view: () => ({ writerOpen: () => state.open, findOpen: () => false, setWriterOpen: (open) => { state.open = open; calls.push(["setOpen", open]); } }),
    notices: notices.notices,
    actions: { invoke: (id) => ({ kind: "unknown", id }) },
    formatting: { selection: () => {}, confirmLink: () => {}, cancelLink: () => {} },
    dismissTagGhost: () => { calls.push(["hideGhost"]); },
    scheduleStats: (job) => { calls.push(["schedule", job]); },
    cancelStats: () => { calls.push(["cancelStats"]); }
  };
  return { ports, reader, notices, calls, state };
}

export function fakeFindPresent() {
  const state = { open: false, searching: false };
  const jumps: Range[] = [];
  const listeners = new Set<() => void>();
  const present: FindPorts["present"] = {
    isOpen: () => state.open,
    setSearching: (value) => { state.searching = value; },
    jump: (range) => { jumps.push(range); },
    onViewChange: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }
  };
  return { present, state, jumps, changed: () => { for (const listener of listeners) listener(); } };
}

export function fakeFindSelection(): FindPorts["selection"] {
  return createEditorSelection<Element, Range, Element>({ epoch: () => 0, order: () => [], keys: () => [] });
}

export function fakeFindWriter(initial: WriterFindAccess | null = null) {
  let current = initial;
  const writer: NonNullable<FindPorts["writer"]> = () => current;
  return { writer, set: (value: WriterFindAccess | null) => { current = value; } };
}

export function fakeFindNative(initial: ReturnType<NonNullable<FindPorts["native"]>> = null) {
  let current = initial;
  const native: NonNullable<FindPorts["native"]> = () => current;
  return { native, set: (value: typeof current) => { current = value; } };
}

export function fakePrompterPorts(initial: DocumentView | null = null) {
  const reader = fakeDocument(initial);
  const notices = fakeNotices();
  const calls: unknown[][] = [];
  const state = { open: false, playing: false, skipShot: false, voice: false };
  let textColor = "white";
  const flags = { prompterMirror: false, prompterFlip: false, prompterSceneMode: false };
  const cellOf: TextServices["cellOf"] = (html) => [{ text: String(html ?? ""), marks: {} }];
  const ports: PrompterFeaturePorts = {
    entry: { before: () => null }, openingActivity: { track: work => work() },
    document: reader.document,
    text: { cellOf, productionReaders: {
      wordCount: (html) => String(html ?? "").trim().split(/\s+/).filter(Boolean).length
    } },
    opening: { open: async (opening) => { calls.push(["open", opening]); } },
    startup: { ready: () => null },
    desktop: { running: () => false, canOpen: () => false, open: async () => null },
    voice: {
      available: () => false, known: () => true, load: async () => null,
      createDesktop: () => ({ start() {}, stop() {} }), createRelay: () => ({ start() {}, stop() {} }),
      hasRelay: () => false, setRelay: (value) => { calls.push(["relay", value]); return false; },
      browserRecognition: () => null
    },
    panels: { close: (id) => { calls.push(["close", id]); }, closeAll: () => { calls.push(["closeAll"]); } },
    microphones: {
      support: () => "browser",
      list: async () => ({ options: [], named: false }),
      onChange: () => () => {}
    },
    changes: { onChange: () => () => {} },
    preferences: {
      prompterColor: () => textColor,
      setPrompterColor: (value) => { textColor = value; },
      prompterFlag: (name) => flags[name],
      setPrompterFlag: (name, value) => { flags[name] = value; calls.push([name, value]); },
      skipOnboardingForPrompter: () => { calls.push(["skipOnboarding"]); },
      microphone: () => "",
      setMicrophone: (id) => { calls.push(["microphone", id]); }
    },
    viewFlags: { hideShot: () => false }, notices: notices.notices, focus: { lastRow: () => null },
    state: {
      isOpen: () => state.open, isPlaying: () => state.playing, skipsShot: () => state.skipShot,
      voiceFollowing: () => state.voice, setOpen: (value) => { state.open = value; calls.push(["setOpen", value]); },
      setPlaying: (value) => { state.playing = value; calls.push(["setPlaying", value]); },
      setSkipShot: (value) => { state.skipShot = value; }, setVoiceFollowing: (value) => { state.voice = value; }
    },
    files: { parse: async (file) => { calls.push(["parse", file]); return { state: initial, kind: "splitpage", docIdEmbedded: true }; } },
    installTagEntityContainer: (id, rootClick) => { calls.push(["installTagEntityContainer", id, rootClick]); return () => { calls.push(["removeTagEntityContainer", id]); }; }
  };
  return { ports, reader, notices, calls, state, flags };
}

export function fakeTextServices(document: Document) {
  const calls: { method: string; html: unknown }[] = [];
  const inertBody = (html: unknown): HTMLElement => {
    const body = document.createElement("div");
    body.innerHTML = String(html ?? "");
    return body;
  };
  const text: Pick<TextServices<HTMLElement>, "fromHtml" | "inertBody" | "cleanPastedCell" | "sanitizeHtml" | "storedHtmlFromDom"> = {
    cleanPastedCell: (cell) => {
      calls.push({ method: "cleanPastedCell", html: cell });
      return cell.map((run) => ({ ...run }));
    },
    fromHtml: (html) => {
      calls.push({ method: "fromHtml", html });
      return [{ text: inertBody(html).textContent ?? "", marks: {} }];
    },
    inertBody: (html) => {
      calls.push({ method: "inertBody", html });
      return inertBody(html);
    },
    sanitizeHtml: (html) => {
      calls.push({ method: "sanitizeHtml", html });
      return String(html ?? "");
    },
    storedHtmlFromDom: (html) => {
      calls.push({ method: "storedHtmlFromDom", html });
      return html;
    }
  };
  return { text, calls };
}

export function fakeNotices() {
  const shown: { message: string; kind: NoticeKind | undefined; label?: string; action?: () => void; also?: NoticeChoice; sticky: boolean | undefined; notice: ReturnType<typeof notice> }[] = [];
  function notice() {
    let connected = true;
    const clicks = new Set<() => void>();
    return {
      get isConnected() { return connected; },
      dismiss: () => { connected = false; },
      addEventListener: (_type: "click", listener: () => void) => { clicks.add(listener); },
      removeEventListener: (_type: "click", listener: () => void) => { clicks.delete(listener); },
      click: () => { for (const listener of [...clicks]) listener(); },
      listenerCount: () => clicks.size
    };
  }
  const notices: NoticePort = {
    show: (message, kind, sticky) => {
      const item = notice();
      shown.push({ message, kind, sticky, notice: item });
      return item;
    },
    showAction: (message, kind, label, action, sticky, also) => {
      const item = notice();
      shown.push({ message, kind, label, action, sticky, notice: item, ...(also ? { also } : {}) });
      return item;
    }
  };
  return { notices, shown };
}

export function fakeTourPreferences() {
  let finished = 0;
  const preferences: Pick<Preferences, "tourFinished"> = { tourFinished: () => { finished++; } };
  return { preferences, finished: () => finished };
}

export function fakeTourFlags() {
  let open = false;
  const viewFlags: Pick<ViewFlags, "setTourOpen" | "tourOpen"> = {
    setTourOpen: (value) => { open = value; },
    tourOpen: () => open
  };
  return viewFlags;
}

export function fakeSidePanels() {
  let closed = 0;
  const closedPanels: string[] = [];
  const sidePanels: Pick<SidePanels, "close" | "closeAll" | "closeIfOverlayingScript"> = {
    close: id => { closedPanels.push(id); }, closeAll: () => { closed++; }, closeIfOverlayingScript: () => {}
  };
  return { sidePanels, closed: () => closed, closedPanels };
}

export function fakeScreen(initial: Partial<ScreenState> = {}) {
  const state: Record<Blocker, boolean> = {
    loading: false, dialog: false, launcher: false, tour: false, newtab: false, prompter: false, writer: false, shotlist: false,
    ...initial
  };
  const screen = (): ScreenState => ({ ...state });
  return { state, screen };
}

export function fakeActions(registry?: ActionRegistry) {
  const calls: { id: string | null; source: ActionSource; input?: unknown }[] = [];
  const actions: Pick<ActionRegistry, "invoke" | "view"> = {
    invoke: (id, source, input) => {
      calls.push(input === undefined ? { id, source } : { id, source, input });
      return registry ? registry.invoke(id, source, input) : { kind: "ran", id };
    },
    view: (id, source) => registry?.view(id, source)
  };
  return { actions, calls };
}

export function fakePreferenceChanges() {
  const listeners = new Set<(change: PreferenceNotice) => void>();
  const changes: PreferenceChanges = {
    onChange: (listener, hearing) => {
      const heard = hearing?.elsewhere === false
        ? (change: PreferenceNotice): void => { if (!change.elsewhere) listener(change); }
        : listener;
      listeners.add(heard);
      return () => { listeners.delete(heard); };
    }
  };
  return {
    changes,
    listenerCount: (): number => listeners.size,
    emit: (change: PreferenceNotice): void => { for (const listener of [...listeners]) listener(change); }
  };
}

export function fakePreferences(initialScale = 1) {
  const notices = fakePreferenceChanges();
  const writes: (string | null)[] = [];
  let value = initialScale;
  const preferences: Pick<Preferences, "scriptScale" | "setScriptScale" | "clearScriptScale"> = {
    scriptScale: () => value,
    setScriptScale: (scale) => {
      value = Math.round(scale * 100) / 100;
      const stored = String(value);
      writes.push(stored);
      notices.emit({ name: "scriptScale", value: stored, elsewhere: false });
    },
    clearScriptScale: () => {
      value = 1;
      writes.push(null);
      notices.emit({ name: "scriptScale", value: null, elsewhere: false });
    }
  };
  return {
    preferences, writes, ...notices,
    changeElsewhere: (scale: number, announced: string | null = String(scale)): void => {
      value = scale;
      notices.emit({ name: "scriptScale", value: announced, elsewhere: true });
    }
  };
}

export function fakeTransitions(arriving: (from: Incoming) => ValidatedDocument) {
  const calls: { kind: "open" | "startNew" | "restore" | "recover"; reason: string | null; destination: DocumentDestination | undefined }[] = [];
  const arrive = (from: Incoming): Arrived => ({ document: arriving(from), forkedFrom: null, kept: Promise.resolve(false) });
  const transitions: Transitions<DocumentDestination> = {
    open: (opening) => {
      calls.push({ kind: "open", reason: opening.reason, destination: opening.destination });
      return arrive(opening.from);
    },
    startNew: (arrival) => {
      calls.push({ kind: "startNew", reason: arrival.reason, destination: arrival.destination });
      return arrive(arrival.from);
    },
    restore: (restoration) => {
      calls.push({ kind: "restore", reason: null, destination: undefined });
      return arrive(restoration.from);
    },
    recover: (recovery) => {
      calls.push({ kind: "recover", reason: recovery.reason, destination: recovery.destination });
      return arrive(recovery.from);
    },
    copyId: () => "d" + "0".repeat(32)
  };
  return { transitions, calls };
}

function listenerSet<L>() {
  const listeners = new Set<L>();
  return {
    listeners,
    add: (listener: L): (() => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    }
  };
}

export function fakeDocument<Current extends DocumentView = DocumentView>(initial: Current | null = null) {
  let held = initial;
  let epoch = 0;
  const changes = listenerSet<SessionListener>();
  const replaced = listenerSet<() => void>();
  let switching = false;
  const refreshes = listenerSet<(jobs: ReadonlySet<string>) => void>();
  const numbering = createNumberingReader();
  const document: DocumentReader<Current> = {
    numbering: () => numbering.read(held),
    current: () => held,
    read: (select) => select(held),
    onChange: changes.add,
    onBeatsRemoving: () => () => {},
    onReplaced: replaced.add,
    onRefresh: refreshes.add
  };
  return {
    document,
    sessions: { switching: () => switching },
    lifetime: { epoch: () => epoch },
    replace: (doc: Current | null): void => {
      held = doc;
      epoch++;
      for (const listener of [...replaced.listeners]) listener();
    },
    edit: (doc: Current | null): void => {
      held = doc;
    },
    switchSession: (doc: Current | null, during: () => void): void => {
      switching = true;
      try {
        held = doc;
        epoch++;
        during();
      } finally { switching = false; }
    },
    refresh: (jobs: readonly string[]): void => {
      for (const listener of [...refreshes.listeners]) listener(new Set(jobs));
    },
    listenerCount: (): number => changes.listeners.size + replaced.listeners.size + refreshes.listeners.size
  };
}

export function fakeEdits(answer: CommandOutcome = { kind: "noop" }) {
  const ran: Command[] = [];
  let outcome = answer;
  const edits: Pick<DocumentEdits, "run" | "edit" | "stamps"> = {
    run: (command) => {
      ran.push(command);
      return outcome;
    },
    edit: (command) => {
      ran.push(command);
      return outcome.kind === "applied" || outcome.kind === "committed";
    },
    stamps: { clock: { nowIso: () => "2026-01-01T00:00:00.000Z" }, editor: { name: () => "Tester" } }
  };
  return { edits, ran, answer: (next: CommandOutcome): void => { outcome = next; } };
}

export function fakeUndo() {
  const calls: string[] = [];
  const undo: Pick<UndoControl, "undo" | "redo"> = {
    undo: () => { calls.push("undo"); },
    redo: () => { calls.push("redo"); }
  };
  return { undo, calls };
}

export function fakeSaveState(initial: { unsaved?: boolean; busy?: boolean } = {}) {
  const listeners = new Set<(change: SaveChange) => void>();
  const asked: ("dueNow" | "resume")[] = [];
  const state = { unsaved: !!initial.unsaved, busy: !!initial.busy, autoSaveEnabled: true };
  const saves: SaveState = {
    unsaved: () => state.unsaved,
    busy: () => state.busy,
    busyHere: () => state.busy,
    onChange: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    dueNow: () => { asked.push("dueNow"); },
    resume: () => { asked.push("resume"); },
    setAutoSaveEnabled: (on) => { state.autoSaveEnabled = on; }
  };
  return {
    saves, state, asked,
    listenerCount: (): number => listeners.size,
    emit: (change: SaveChange): void => { for (const listener of [...listeners]) listener(change); }
  };
}

export function fakeOwnership() {
  let epoch = 1;
  const ownership: Operations = {
    capture: (): OperationContext => Object.freeze({
      epoch, docId: "doc", destination: null, destinationGeneration: 0, generation: 0, connection: null, revision: null
    }),
    stillOwns: (ctx) => ctx.epoch === epoch
  };
  return { ownership, replace: (): void => { epoch++; } };
}

export function fakePictures() {
  const held = new Map<string, { ref: ImageRef; bytes: Uint8Array | null }>();
  const persisted: string[] = [];
  let next = 0;
  const add = (bytes: Uint8Array | null, mime: string): ImageRef => {
    const ref: ImageRef = { sha256: (++next).toString(16).padStart(64, "0"), width: 1, height: 1, mime };
    held.set(ref.sha256, { ref, bytes });
    return ref;
  };
  const pictures: PictureStore = {
    has: (sha) => !!held.get(sha)?.bytes,
    intern: (bytes) => bytes.length ? add(bytes, "image/png") : null,
    internDataUrl: (dataUrl) => dataUrl.startsWith("data:image/") ? add(new Uint8Array([1]), dataUrl.slice(5, dataUrl.indexOf(";"))) : null,
    recordFor: (sha) => held.get(sha)?.ref ?? null,
    bytesFor: (sha) => held.get(sha)?.bytes ?? null,
    urlFor: (sha) => held.get(sha)?.bytes ? "blob:" + sha : null,
    dataUrlFor: (sha) => held.get(sha)?.bytes ? "data:" + held.get(sha)?.ref.mime + ";base64,AQ==" : null,
    isDurable: (sha) => persisted.includes(sha),
    queuePersist: (shas) => { persisted.push(...shas); },
    persist: (shas) => {
      persisted.push(...shas);
      return Promise.resolve([]);
    },
    ensureBytes: (shas) => Promise.resolve(shas.filter((sha) => !held.get(sha)?.bytes)),
    imgHtml: (ref, className) => `<img${className ? ` class="${className}"` : ""} data-blob="${ref.sha256}" alt="">`
  };
  return {
    pictures,
    persisted,
    forget: (sha: string): void => {
      const entry = held.get(sha);
      if (entry) entry.bytes = null;
    }
  };
}

export function fakeOnboardingPorts() {
  const state = {
    desktop: false, seed: true, pending: false, firstTab: true,
    prior: false, intent: { type: "blank" }, draft: false, last: null as unknown,
    invited: false, sharedHere: false as boolean | Error,
    home: { kind: "none" } as ReturnType<DocumentPlace["home"]>
  };
  const actions = fakeActions();
  const panels = fakeSidePanels();
  let record: ReturnType<Preferences["onboarding"]> = null;
  const recorded: boolean[] = [];
  const choices = new Set<() => void>();
  const ports: OnboardingPorts = {
    startup: { ready: () => null },
    desktop: () => state.desktop,
    actions: actions.actions, sidePanels: panels.sidePanels,
    preferences: {
      onboarding: () => record,
      recordOnboarding: (skipped, at) => { recorded.push(skipped); record = { v: 1, done: true, skipped, at }; }
    },
    place: { home: () => state.home },
    draftResume: { restorePending: () => state.pending },
    seedCheck: { passes: () => state.seed },
    launchFacts: {
      firstTabOfLaunch: () => state.firstTab, hadPriorSession: () => state.prior,
      launchIntent: () => state.intent, hasDraftToRestore: () => state.draft
    },
    lastFile: { load: async () => state.last },
    sharedScripts: {
      invited: () => state.invited,
      onThisDevice: async () => { if (state.sharedHere instanceof Error) throw state.sharedHere; return state.sharedHere; }
    },
    onFileMenuChoice: (listener) => { choices.add(listener); return () => { choices.delete(listener); }; }
  };
  return { ports, state, actions, panels, recorded, choices };
}
export function fakeSharedScriptCatalogue(initial: readonly SharedScriptCatalogueEntry[] = []): SharedScriptCatalogueStorage {
  const entries = new Map(initial.map(entry => [sharedScriptKey(entry), entry]));
  return {
    list: async () => Array.from(entries.values()),
    note: async entry => { entries.set(sharedScriptKey(entry), entry); }
  };
}
export const noSharedHistory = null;

export function fakeWorkspace(initial: WorkspaceId = "split") {
  let stored: WorkspaceId = initial;
  let writer = false;
  const listeners = new Set<(change: WorkspaceChange) => void>();
  const sets: WorkspaceId[] = [];
  const tell = (): void => { for (const listener of [...listeners]) listener({ step: writer ? "write" : stored, stored }); };
  const workspace: Pick<Workspace, "current" | "stored" | "set" | "onChange"> = {
    current: () => writer ? "write" : stored,
    stored: () => stored,
    set: (next) => { sets.push(next); if (next === stored) return; stored = next; tell(); },
    onChange: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }
  };
  return { workspace, sets, listenerCount: (): number => listeners.size, setWriter: (open: boolean): void => { writer = open; tell(); } };
}

export function fakePackagingPorts(window: Window & typeof globalThis, packaging: unknown = undefined) {
  const migration = fakeMigration().ports;
  let held = migrateRows({ title: "Script", rows: [], packaging }, migration);
  const capabilities = fakeCapabilities();
  let generation = 0;
  let nextId = 0;
  let refusing = false;
  const changes = listenerSet<SessionListener>();
  const replaced = listenerSet<() => void>();
  const written: [string, ...unknown[]][] = [];
  const compressed: [string, number, number][] = [];
  const pictures = fakePictures();
  const notices = fakeNotices();
  const ownership = fakeOwnership();
  const collaboration = createCollaborationState();
  const ids = { id: (prefix: string): string => prefix + (++nextId) };
  const copied: string[] = [];
  let clipboardWorks = true;
  function run(name: string, args: readonly unknown[], command: Command): boolean {
    written.push([name, ...args]);
    return apply(command);
  }
  function apply(command: Command): boolean {
    if (refusing) return false;
    const plan = command.plan(held, capabilities);
    if (!plan || "refused" in plan) return false;
    plan.apply(held);
    generation++;
    const change = { kind: "edit", epoch: 1, generation, changes: { ...NO_CHANGES, docFields: ["packaging"] } } as unknown as SessionChange;
    for (const listener of [...changes.listeners]) listener(change);
    return true;
  }
  const writers: PackagingWriters = {
    addThumbnail: (picture, name) => run("addThumbnail", [picture.sha256, name], addThumbnailCommand({ imageRef: picture, name }, ids)),
    removeThumbnail: (id) => run("removeThumbnail", [id], removeThumbnailCommand(id)),
    moveThumbnail: (id, to) => run("moveThumbnail", [id, to], moveThumbnailCommand(id, to)),
    renameThumbnail: (id, name) => run("renameThumbnail", [id, name], renameThumbnailCommand(id, name)),
    setThumbnailNote: (id, note) => run("setThumbnailNote", [id, note], setThumbnailNoteCommand(id, note)),
    setFavourite: (id, on) => run("setFavourite", [id, on], setFavouriteCommand(id, on)),
    saveMarkup: (id, person, marks, note) => {
      written.push(["saveMarkup", id, person, marks ? marks.length : null, note]);
      if (marks && !apply(setLayerMarksCommand(id, person, marks))) return false;
      return note === null || apply(setThumbnailNoteCommand(id, note));
    },
    addTitle: (text) => run("addTitle", [text], addTitleCommand(text, ids)),
    editTitle: (id, text) => run("editTitle", [id, text], editTitleCommand(id, text)),
    removeTitle: (id) => run("removeTitle", [id], removeTitleCommand(id)),
    moveTitle: (id, to) => run("moveTitle", [id, to], moveTitleCommand(id, to)),
    addPair: (thumb, title) => run("addPair", [thumb, title], addPairCommand(thumb, title, ids)),
    removePair: (id) => run("removePair", [id], removePairCommand(id)),
    setPairReady: (id, on) => run("setPairReady", [id, on], setPairReadyCommand(id, on))
  };
  const ports: PackagingPorts = {
    window,
    document: {
      current: () => held,
      onChange: changes.add,
      onReplaced: replaced.add
    },
    writers,
    person: () => "Ada",
    pictures: {
      internDataUrl: pictures.pictures.internDataUrl,
      urlFor: (sha) => "blob:" + sha,
      ensureBytes: () => Promise.resolve([]),
      onArrived: () => () => {},
      store: (picture) => { pictures.persisted.push(picture.sha256); return Promise.resolve(picture); }
    },
    compress: (file, maxDim, quality) => {
      compressed.push([(file as File).name, maxDim, quality]);
      return Promise.resolve("data:image/jpeg;base64,AQ==");
    },
    ownership: ownership.ownership,
    collaboration,
    notices: notices.notices,
    clipboard: { copyText: (text) => { copied.push(text); return Promise.resolve(clipboardWorks); } },
    readSeconds: () => 522
  };
  return {
    ports, written, compressed, notices, ownership, pictures, collaboration, copied,
    clipboardFails: (): void => { clipboardWorks = false; },
    packaging: (): Packaging | undefined => normalizePackaging(held.packaging),
    refuse: (on: boolean): void => { refusing = on; },
    replace: (next: unknown): void => {
      held = migrateRows({ title: "Other", rows: [], packaging: next }, migration);
      ownership.replace();
      for (const listener of [...replaced.listeners]) listener();
    },
    listenerCount: (): number => changes.listeners.size + replaced.listeners.size,
    restore: (beforeSequence: number, next: unknown): void => {
      held = migrateRows({ title: "Script", rows: [], packaging: next }, migration);
      generation++;
      const change = { kind: "remote", epoch: 1, generation, changes: { ...NO_CHANGES, docFields: ["packaging"] } } as unknown as SessionChange;
      for (const listener of [...changes.listeners]) listener(change);
      collaboration.noteRestore(beforeSequence);
    }
  };
}

export function fakeSidekickPanels(document: Document) {
  const opened: string[] = [];
  const closed: string[] = [];
  const panels: Pick<SidePanels, "open" | "close"> = {
    open: (id) => {
      opened.push(id);
      for (const other of ["beat-panel", "comments-panel"]) { const el = document.getElementById(other); if (el) el.hidden = other !== id; }
    },
    close: (id) => { closed.push(id); const el = document.getElementById(id); if (el) el.hidden = true; }
  };
  return { panels, opened, closed };
}

export function fakeAnimations(window: Window, reduced = false) {
  type Played = { target: Element; keyframes: Keyframe[]; options: KeyframeAnimationOptions; id: string; cancelled: boolean; cancel: () => void };
  const played: Played[] = [];
  const proto = (window as Window & typeof globalThis).Element.prototype as Element & Record<string, unknown>;
  Object.defineProperty(proto, "animate", { configurable: true, writable: true, value: function (this: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions) {
    const run: Played = { target: this, keyframes, options, id: "", cancelled: false, cancel: () => { run.cancelled = true; } };
    played.push(run);
    return run;
  } });
  Object.defineProperty(proto, "getAnimations", { configurable: true, writable: true, value: function (this: Element) {
    return played.filter((run) => run.target === this && !run.cancelled);
  } });
  Object.defineProperty(window, "matchMedia", { configurable: true, writable: true, value: (query: string) => ({ matches: reduced && query.includes("prefers-reduced-motion: reduce"), media: query }) });
  return {
    played,
    live: (): Played[] => played.filter((run) => !run.cancelled),
    shifts: (runs: readonly Played[]): (string | undefined)[] => runs.map((run) => run.keyframes[0]?.transform as string | undefined),
    clear: (): void => { played.length = 0; }
  };
}

export function fakeTagSelectionLabels(count = 0) {
  const calls: { kind: "everywhere" | "occurrence"; words: string; cat: TagCategoryId; name: string; target?: TagOccurrenceTarget }[] = [];
  const changes: TagOccurrenceChange[] = [];
  let changed = true;
  const labels: TagSelectionLabels = {
    count: () => count,
    everywhere: (words, cat, name) => { calls.push({ kind: "everywhere", words, cat, name }); return count; },
    occurrence: (target, cat, name) => { calls.push({ kind: "occurrence", words: target.words, cat, name, target }); return true; },
    change: change => { changes.push(change); return changed; }
  };
  return { labels, calls, changes, answerChange: (result: boolean) => { changed = result; } };
}

export function fakeTagFieldPorts(items: readonly TagFieldItem[], accept = true) {
  const applied: { pick: TagFieldPick; all: boolean }[] = [];
  const closed: boolean[] = [];
  let now = 0;
  const ports: TagFieldPorts = {
    items: () => items,
    apply: (pick, all) => { applied.push({ pick, all }); return accept; },
    close: (restore) => { closed.push(restore); },
    memory: createTagFieldMemory(),
    clock: () => ++now
  };
  return { ports, applied, closed };
}
import type { TagCategoryId } from "../../src/core/document/tags.ts";
import type { TagOccurrenceChange, TagOccurrenceTarget, TagSelectionLabels } from "../../src/features/tags/ports.ts";
import { createTagFieldMemory } from "../../src/features/tags/tag-field.ts";
import type { TagFieldItem, TagFieldPick, TagFieldPorts } from "../../src/features/tags/tag-field.ts";
