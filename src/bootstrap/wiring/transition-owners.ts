import type { DocumentView } from "../../application/session/document-session.ts";
import type { LocalFileOpening } from "../../application/transitions/local-files-ports.ts";
import { createOperations, sameScript } from "../../application/session/operation.ts";
import type { OperationContext, Operations } from "../../application/session/operation.ts";
import { createDocumentSources } from "../../application/transitions/sources.ts";
import { createOpeningTickets } from "../../application/transitions/opening-ticket.ts";
import type { DocumentSource, DocumentSources } from "../../application/transitions/sources.ts";
import { createTransitions } from "../../application/transitions/transitions.ts";
import type { Transitions } from "../../application/transitions/transitions.ts";
import type { DestinationPort, DocumentDestination, DocumentOpeningActivity, HistoryPort, IdentityPort, LeavingPort, LiveDocumentPort } from "../../application/transitions/ports.ts";
import { migrateRows } from "../document-ports.ts";
import { currentHome } from "./location-owner.ts";
import { previousNotSaved } from "../../application/save/file-conflict.ts";
import { notices } from "./ports/effects.ts";
import { confirmedGeneration, fileConflicts, saveBeforeLeaving, saveChanges, unsavedChanges } from "./save-owners.ts";
import { holdSessionCommands, liveSession, onDocumentReplaced, sharedSession } from "./session-owner.ts";
import { finishShotLine } from "./finish-shot-line.ts";
import { documentEntry } from "./ports/document-entry.ts";
import { entryCapabilities } from "./ports/capabilities.ts";
import { writeOpenBoxes } from "./ports/open-boxes.ts";
import { forgetCommentDrafts } from "../../features/comments/comments.ts";

export interface LegacyTransitionPorts {
  readonly live: LiveDocumentPort;
  readonly destination: DestinationPort<DocumentDestination>;
  readonly identity: IdentityPort;
  readonly history: HistoryPort;
}

export interface LegacyOpening {
  readonly file?: LocalFileOpening["file"];
  readonly kind: string;
  readonly [field: string]: unknown;
}

export type LegacyDocumentSource = DocumentSource<LegacyOpening>;
export type LegacyDocumentSources = DocumentSources<LegacyOpening>;

interface PendingOpening {
  readonly epoch: number;
  readonly shared: boolean;
  readonly choices: number;
  readonly settled: Promise<void>;
  readonly finish: () => void;
}

interface Started {
  readonly transitions: Transitions<DocumentDestination>;
  readonly operations: Operations;
  readonly sources: LegacyDocumentSources;
  readonly history: HistoryPort;
  readonly settle: () => string | null;
  readonly openings: Set<PendingOpening>;
  readonly tickets: ReturnType<typeof createOpeningTickets>;
  readonly openingLifetime: { controller: AbortController | null };
  readonly beforeFileReplacement: () => void;
}

let started: Started | null = null;

function running(): Started {
  if (!started) throw new Error("The document transitions are not started yet");
  return started;
}

export function startTransitions(ports: LegacyTransitionPorts, beforeFileReplacement?: () => void, settle: Started["settle"] = () => null, leaving?: LeavingPort): () => void {
  if (started) throw new Error("The document transitions are already started; stop them first");
  const operations = createOperations({
    session: {
      epoch: function () { return liveSession().epoch(); },
      generation: function () { return liveSession().generation(); }
    },
    document: {
      id: function () {
        const doc = ports.live.current();
        return doc ? doc.docId : null;
      }
    },
    destination: {
      identity: function (): unknown { return currentHome(); },
      generation: confirmedGeneration
    }
  });
  const original = createTransitions<DocumentDestination>({
    entry: (raw, onGalleryOverflow) => migrateRows(raw, undefined, onGalleryOverflow),
    live: ports.live,
    destination: ports.destination,
    identity: ports.identity,
    history: ports.history,
    leaving: (outgoing, kept) => {
      if (!kept.reloaded && (!kept.sameId || kept.anotherFile)) unblocking(saveBeforeLeaving);
      // why: another script, a second file with the same id too, loses these before it is painted;
      // a reload is the same script even when a file with no id of its own gets a new one
      if (kept.anotherFile || !kept.sameId && !kept.reloaded) unblocking(forgetCommentDrafts);
      return unblocking(() => leaving?.(outgoing, kept)) ?? Promise.resolve(false);
    }
  });
  function unblocking<T>(run: () => T): T | undefined {
    try { return run(); } catch (error) { console.error(error); return undefined; }
  }
  function entered<T>(run: () => T, leaveFirst: boolean, replacing = true): T {
    const shared = leaveFirst && sharedSession();
    const permission = leaveFirst ? null : entryCapabilities.documentEntry();
    const refusal = leaveFirst ? documentEntry.replacing() : permission && !permission.allowed ? { refused: permission.reason } : null;
    if (refusal) throw new Error(refusal.refused);
    if (!leaveFirst) writeOpenBoxes();
    if (!shared) {
      if (replacing && ports.live.current()) {
        finishShotLine(true);
        unblocking(settle);
      }
      return run();
    }
    const release = holdSessionCommands("document-entry");
    try { return run(); } finally { release(); }
  }
  function tellingNotSaved<T>(replace: () => T): T {
    const left = unsavedChanges() ? fileConflicts().current() : null;
    const arrived = replace();
    // why: the replacement closes the changed-on-disk dialog, which may not have been on screen yet
    if (left && !fileConflicts().current()) notices.show(previousNotSaved(left.fileName), "warn");
    return arrived;
  }
  let restoring = false;
  const transitions: Transitions<DocumentDestination> = {
    open: arrival => {
      beforeFileReplacement?.();
      const open = () => {
        const arrived = entered(() => original.open(arrival), true);
        // why: a file chosen earlier in a shared script is over now, even if its read never answers
        const landed = mine.tickets.fileLanded();
        for (const context of mine.openings) if (context.shared && context.choices < landed) context.finish();
        return arrived;
      };
      // why: a reload replaces the script because the writer asked, so nothing went unnoticed
      return arrival.reload || arrival.replacedFile ? open() : tellingNotSaved(open);
    },
    startNew: arrival => tellingNotSaved(() => entered(() => original.startNew(arrival), true)),
    recover: recovery => tellingNotSaved(() => entered(() => original.recover(recovery), false)),
    restore: restoration => {
      restoring = true;
      try { return entered(() => original.restore(restoration), false, false); }
      finally { restoring = false; }
    },
    copyId: original.copyId
  };
  const mine: Started = Object.freeze({
    transitions: transitions,
    operations: operations,
    sources: createDocumentSources<LegacyOpening>(),
    history: ports.history,
    settle,
    openings: new Set<PendingOpening>(),
    tickets: createOpeningTickets(operations, saveChanges, settle, () => new AbortController(), sharedSession),
    openingLifetime: { controller: null },
    beforeFileReplacement: () => { beforeFileReplacement?.(); }
  });
  started = mine;
  const releaseEpoch = onDocumentReplaced(() => {
    if (!restoring) mine.tickets.invalidate();
    invalidateOpeningLifetime(mine);
    const epoch = liveSession().epoch();
    // why: a file chosen in a shared script still lands after Leave, so no other shared script may start before that
    for (const context of mine.openings) if (!context.shared && context.epoch !== epoch) context.finish();
  });
  return function () {
    releaseEpoch();
    mine.tickets.invalidate();
    invalidateOpeningLifetime(mine);
    for (const context of mine.openings) context.finish();
    if (started === mine) started = null;
  };
}

export function documentTransitions(): Transitions<DocumentDestination> {
  return running().transitions;
}

export function captureOperation(): OperationContext {
  return running().operations.capture();
}

export function stillOwns(ctx: OperationContext): boolean {
  return running().operations.stillOwns(ctx);
}

export function stillSameScript(ctx: OperationContext): boolean {
  return sameScript(running().operations, ctx);
}

export function documentSources(): LegacyDocumentSources {
  return running().sources;
}

export function openDocument(opening: LegacyOpening): Promise<unknown> {
  const source = running().sources.taking(opening);
  if (!source) return Promise.resolve(false);
  if (sharedSession()) running().beforeFileReplacement();
  if (documentEntry.before()) return Promise.resolve(false);
  return documentOpenings.track(() => Promise.resolve(source.open(opening)));
}

function invalidateOpeningLifetime(owner: Started): void {
  const previous = owner.openingLifetime.controller;
  owner.openingLifetime.controller = null;
  previous?.abort();
}

export function captureDocumentOpeningLifetime(): { readonly signal: AbortSignal; readonly settled: Promise<unknown> } {
  const owner = running();
  const controller = owner.openingLifetime.controller ??= new AbortController();
  return {
    signal: controller.signal,
    settled: Promise.all(Array.from(owner.openings, context => context.settled))
  };
}

export const documentOpenings: DocumentOpeningActivity = {
  openingPending: () => started !== null && started.openings.size > 0,
  bytesRead: (kind, chosen) => running().tickets.bytesRead(kind, chosen),
  protect: kind => running().tickets.protect(kind),
  track: work => {
    const mine = running();
    let resolveOpening = (): void => {};
    const settled = new Promise<void>(resolve => { resolveOpening = resolve; });
    const context: PendingOpening = {
      epoch: liveSession().epoch(), shared: sharedSession(), choices: mine.tickets.choices(), settled,
      finish: () => { mine.openings.delete(context); resolveOpening(); }
    };
    mine.openings.add(context);
    invalidateOpeningLifetime(mine);
    try {
      const result = work();
      const pending = result !== null && (typeof result === "object" || typeof result === "function") && "then" in result && typeof result.then === "function";
      if (pending) void Promise.resolve(result).then(context.finish, context.finish);
      else context.finish();
      return result;
    } catch (error) { context.finish(); throw error; }
  }
};

export function settleLiveInput(): string | null { return running().settle(); }

export function keepSnapshot(label: string, doc?: DocumentView | null): unknown {
  if (!doc) {
    writeOpenBoxes();
    running().settle();
  }
  return running().history.keep(label, doc);
}
