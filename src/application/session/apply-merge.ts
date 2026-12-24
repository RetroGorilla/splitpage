import type { ValidatedDocument } from "../../core/document/validated.ts";
import type { MergedStates } from "../../core/merge-states.ts";
import type { MergeInput } from "./merge-incoming.ts";
import type { NoticeKind } from "../effects/ports.ts";

export type MergeKind = "disk" | "recovery";

export interface MergeToast {
  readonly text: string | (() => string);
  readonly tone?: NoticeKind;
  readonly sticky?: boolean;
}

export interface ApplyMergeOptions<T = unknown, B = unknown> {
  readonly base?: unknown;
  readonly mine?: unknown;
  readonly theirs: T;
  readonly source?: string;
  readonly unchanged?: boolean;
  readonly mergeOnly?: boolean;
  readonly recovery?: boolean;
  readonly commentMerge?: MergeInput["commentMerge"];
  readonly undoPoint?: unknown;
  readonly undoPointKept?: UndoPointTicket | null;
  readonly keepLabel?: string | null;
  readonly historyFrom?: string | null;
  readonly newBase?: B | null | (() => B | null) | undefined;
  readonly chips?: boolean;
  readonly report?: boolean;
  readonly noAutoSave?: boolean;
  readonly awaitUndoPoint?: boolean;
  readonly toast?: MergeToast | null;
}

export interface UndoPointTicket {
  readonly id: string;
  readonly docId: string;
  readonly done?: PromiseLike<unknown>;
}

export function undoPointTicket(kept: unknown): UndoPointTicket | null {
  if (!kept || typeof kept !== "object") return null;
  const { id, docId } = kept as Partial<UndoPointTicket>;
  return typeof id === "string" && typeof docId === "string" ? kept as UndoPointTicket : null;
}

export interface MergeUndoRecord {
  readonly id: string;
  readonly docId: string | null | undefined;
  readonly source: string | undefined;
}

export interface MergeOutcome<D = unknown> {
  readonly state: D | null;
  readonly result: MergedStates | null;
  readonly snapshot: UndoPointTicket | null;
  readonly replaced?: true;
  readonly reason?: string;
}

export interface MergeView {
  readonly chips?: () => void;
  readonly report: (result: MergedStates, opts: { readonly noAutoSave: boolean; readonly kind: MergeKind }) => void;
  readonly absorbedDirty: (kind: MergeKind) => void;
  readonly toast: (text: string, tone: NoticeKind, sticky: boolean) => void;
}

export interface ApplyMergePorts<Ctx, D = unknown, B = unknown, T = unknown> {
  readonly isDocument: (raw: unknown) => boolean;
  readonly merge: (input: MergeInput) => MergedStates;
  readonly snapshot: (label: string | undefined, doc: unknown) => UndoPointTicket | null;
  readonly current: () => D | null;
  readonly adopt: (kind: MergeKind, next: D | T | ValidatedDocument | null, merged: boolean) => D | null;
  readonly documentId: (doc: D | null) => string | null | undefined;
  readonly noteHistoryFrom: (prevDocId: string) => void;
  readonly armUndo: (record: MergeUndoRecord | null) => void;
  readonly setBase: (next: B | null, why: string) => void;
  readonly capture: () => Ctx;
  readonly stillOwns: (ctx: Ctx) => boolean;
  readonly view: MergeView;
}

export const UNDO_LABELS: Readonly<Record<string, string>> = Object.freeze({
  "stash": "Before merging your unsaved changes"
});

export function mergeKind(opts: ApplyMergeOptions): MergeKind {
  return opts.recovery ? "recovery" : "disk";
}

export function applyIncomingMerge<Ctx, D, T, B>(opts: ApplyMergeOptions<T, B>, ports: ApplyMergePorts<Ctx, D, B, T>): MergeOutcome<D | T | ValidatedDocument> | Promise<MergeOutcome<D | T | ValidatedDocument>> {
  if (!ports.isDocument(opts.theirs) || (!opts.unchanged && !ports.isDocument(opts.mine))) {
    return { state: ports.current(), result: null, snapshot: null };
  }

  let result: MergedStates | null = null;
  let snap: UndoPointTicket | null = null;
  if (!opts.unchanged) {
    if (opts.undoPointKept !== undefined) snap = opts.undoPointKept;
    else if (opts.undoPoint) snap = ports.snapshot(UNDO_LABELS[opts.source ?? ""], opts.undoPoint);
    if (opts.keepLabel) ports.snapshot(opts.keepLabel, opts.mine);
    result = ports.merge({
      base: opts.base, mine: opts.mine, theirs: opts.theirs,
      ...(opts.commentMerge && { commentMerge: opts.commentMerge })
    });
  }
  let next: D | T | ValidatedDocument | null = result ? result.merged : opts.theirs;

  function armUndoPoint(docId: string | null | undefined): void {
    if (!opts.undoPoint) return;
    ports.armUndo(snap ? { id: snap.id, docId: docId, source: opts.source } : null);
  }

  if (opts.mergeOnly) {
    armUndoPoint(snap?.docId);
    return { state: next, result: result, snapshot: snap };
  }

  const kind = mergeKind(opts);

  function adopt(): MergeOutcome<D | T | ValidatedDocument> {
    next = ports.adopt(kind, next, result !== null);
    if (opts.historyFrom) ports.noteHistoryFrom(opts.historyFrom);
    armUndoPoint(ports.documentId(ports.current()));
    if (opts.newBase !== undefined) {
      const base = typeof opts.newBase === "function" ? (opts.newBase as () => B | null)() : opts.newBase;
      ports.setBase(base, "merge: " + (opts.source || ""));
    }
    if (opts.chips) ports.view.chips?.();
    if (opts.report !== false) {
      if (result) ports.view.report(result, { noAutoSave: !!opts.noAutoSave, kind: kind });
      else ports.view.absorbedDirty(kind);
    }
    if (opts.toast) {
      const said = typeof opts.toast.text === "function" ? opts.toast.text() : opts.toast.text;
      if (said) ports.view.toast(said, opts.toast.tone || "ok", !!opts.toast.sticky);
    }
    return { state: next, result: result, snapshot: snap };
  }

  if (!opts.awaitUndoPoint) return adopt();
  const written = snap?.done ?? null;
  const ctx = ports.capture();
  return Promise.resolve(written).then(null, () => undefined).then((): MergeOutcome<D | T | ValidatedDocument> => {
    if (!ports.stillOwns(ctx)) return { state: ports.current(), result: null, snapshot: snap, replaced: true };
    return adopt();
  });
}
