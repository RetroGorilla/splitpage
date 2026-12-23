import { createUndo } from "../../application/editing/undo/undo.ts";
import type { ReplayRunner, Undo, UndoDirection, UndoHooks, UndoPorts } from "../../application/editing/undo/undo.ts";
import type { SharedUndoActions, SharedUndoOutcome } from "../../application/editing/undo/shared-undo.ts";
import { sharedUndoNotice } from "../../application/editing/undo/shared-undo-notice.ts";
import type { StampPorts, UndoPort } from "../../application/session/ports.ts";
import type { UndoHold } from "../../application/editing/undo-control.ts";
import { COVERS_THE_SCRIPT, inFront } from "../../application/screen.ts";
import { galleryAllowsStep } from "../../features/gallery/overlay.ts";
import { fromHtml } from "../richtext.ts";
import { screen } from "./ports/screen.ts";
import { heldDocument, liveSession, projectedSession } from "./session-owner.ts";
import { timingMarks } from "../../../shared/timing-marks.ts";

declare const SPLITPAGE_TEST_HOOKS: boolean | undefined;

const WITH_MEDIA = Object.freeze({ media: true });

let started: Undo | null = null;

export interface WriterUndoMarks {
  readonly ready: () => boolean;
  readonly last: () => { readonly n: number } | null;
  readonly nextRedo: () => { readonly n: number } | null;
  readonly lifetime: () => number;
  readonly mark: () => number;
  readonly serial: () => number;
}

export interface SharedUndoRoute {
  readonly writerMarks?: WriterUndoMarks;
  readonly depth?: () => number;
  readonly redoDepth?: () => number;
  readonly actions: SharedUndoActions;
  readonly breakGroup: () => void;
  readonly replay?: (direction: UndoDirection) => void;
  readonly latest?: () => unknown;
  readonly hold?: () => UndoHold;
}

const routes: { route: SharedUndoRoute }[] = [];
const routeChanges = new Set<() => void>();

export function routeSharedUndo(route: SharedUndoRoute): () => void {
  const entry = { route };
  routes.push(entry);
  routeChanges.forEach(changed => { changed(); });
  return function () {
    const at = routes.indexOf(entry);
    if (at !== -1) routes.splice(at, 1);
    if (at !== -1) routeChanges.forEach(changed => { changed(); });
  };
}

export function sharedUndoRoute(): SharedUndoRoute | null {
  return routes.at(-1)?.route ?? null;
}

export function stepSharedUndo(route: SharedUndoRoute, direction: UndoDirection, warn: (message: string) => void): SharedUndoOutcome {
  if ((typeof SPLITPAGE_TEST_HOOKS === "undefined" || SPLITPAGE_TEST_HOOKS) && timingMarks.marksOn) performance.mark("measure:input-command:start");
  try {
    const outcome = direction === "undo" ? route.actions.undo() : route.actions.redo();
    const notice = sharedUndoNotice(outcome, direction);
    if (notice) warn(notice);
    return outcome;
  } finally { if ((typeof SPLITPAGE_TEST_HOOKS === "undefined" || SPLITPAGE_TEST_HOOKS) && timingMarks.marksOn) performance.mark("measure:input-command:end"); }
}

export function historyAllowed(direction: UndoDirection): boolean {
  const cover = inFront(COVERS_THE_SCRIPT, screen());
  return cover === undefined || cover === "dialog" && galleryAllowsStep(direction);
}

const HOLDS_EVERYTHING: UndoHold = Object.freeze({ allows: () => false, release: () => {} });

function holdCurrentHistory(): UndoHold {
  const route = sharedUndoRoute();
  if (route) return route.hold?.() ?? HOLDS_EVERYTHING;
  const owner = undoOwner(), at = owner.mark(), redo = owner.nextRedo()?.n, redone = new Set<number>();
  return Object.freeze({
    allows(direction: UndoDirection) {
      if (direction === "undo") {
        const last = owner.last()?.n;
        return last !== undefined && (last > at || redone.has(last));
      }
      const next = owner.nextRedo()?.n;
      if (next === undefined || next === redo) return false;
      redone.add(next);
      return true;
    },
    release: () => {}
  });
}

export function holdHistory(): UndoHold {
  let hold = holdCurrentHistory(), open = true;
  // why: the route changes in the middle of a session switch, so the new history is read once the switch has run
  const changed = () => queueMicrotask(() => {
    if (!open) return;
    hold.release();
    hold = holdCurrentHistory();
  });
  routeChanges.add(changed);
  return Object.freeze({
    allows: (direction: UndoDirection) => hold.allows(direction),
    release() {
      open = false;
      routeChanges.delete(changed);
      hold.release();
    }
  });
}

export function replaySharedIfAllowed(direction: UndoDirection): void {
  if (historyAllowed(direction)) sharedUndoRoute()?.replay?.(direction);
}

export function breakUndoGroup(): void {
  const sharedRoute = sharedUndoRoute();
  if (sharedRoute) sharedRoute.breakGroup();
  else undoOwner().breakCoalescing();
}

function announceCleared(count: number): void {
  if (typeof document === "undefined") return;
  const Ctor = (document.defaultView && document.defaultView.CustomEvent) || (typeof CustomEvent === "function" ? CustomEvent : null);
  if (Ctor) document.dispatchEvent(new Ctor("undo-owner-cleared", { detail: { count: count } }));
}

export function undoPorts(): UndoPorts {
  return Object.freeze({
    held: () => projectedSession() ? null : heldDocument(),
    epoch: () => liveSession().epoch(),
    runs: function (html: unknown) { return fromHtml(html == null ? "" : html, WITH_MEDIA); },
    now: function () { return Date.now(); },
    cleared: announceCleared
  });
}

export function startUndo(ports: UndoPorts): () => void {
  if (started) throw new Error("Undo is already started; stop it first");
  const mine = createUndo(ports);
  started = mine;
  return function () {
    if (started === mine) started = null;
  };
}

export function undoStarted(): boolean {
  return started !== null;
}

export function undoOwner(): Undo {
  if (!started) throw new Error("Undo is not started yet");
  return started;
}

export function configureUndo(hooks: UndoHooks): () => void {
  return undoOwner().configure(hooks);
}

export function routeUndoReplays(run: ReplayRunner, stamps: StampPorts | null, amend?: ReplayRunner): () => void {
  return undoOwner().routeReplays(run, stamps, amend);
}

export function undoSessionPort(): UndoPort {
  return {
    adopt: function (doc) { undoOwner().adopt(doc); },
    record: function (_changes, selection, insertion) { undoOwner().noteEdit(selection, insertion); },
    absorbDisk: function (doc) { undoOwner().noteRemote(doc); },
    absorbReload: function () { undoOwner().absorbRemote(); }
  };
}
