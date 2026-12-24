import type * as Y from "yjs";
import { nativeBrollMarkerAt } from "./broll-claims.ts";
import { nativeCellView, nativeStoredOffset } from "./inline.ts";
import type { NativeDeltaItem } from "./inline.ts";
import type { GalleryJoinRefusal } from "../../../core/document/gallery.ts";
import { NativeScriptReader } from "./reader.ts";
import type { NativeWatch } from "./reader.ts";
import { declareNativeRoots } from "./roots.ts";
import type { NativeRoots } from "./roots.ts";
import { nativeUnmarkedShotLines } from "./unmarked-shots.ts";

interface NativeUnitId { readonly client: number; readonly clock: number }

interface NativeRangePoint {
  readonly type: NativeUnitId;
  readonly item: NativeUnitId | null;
  readonly tname: null;
  readonly assoc: number;
}

export interface NativeRangeData {
  readonly target: { readonly beat: string; readonly cell: "narration" | "visual" | "name" | "title" };
  readonly from: NativeRangePoint;
  readonly to: NativeRangePoint | null;
  readonly seen: ReadonlyMap<number, number>;
}

export interface NativeScript {
  readonly galleryOwnership?: undefined | {
    readonly join: (upper: string, lower: string) => (() => void) | GalleryJoinRefusal | "stored";
    readonly removal: (beat: string) => () => void;
    readonly occupied: (beat: string) => boolean;
  };
  readonly doc: Y.Doc;
  readonly roots: NativeRoots;
  readonly reader: NativeScriptReader;
  readonly origin: object;
  readonly busy: () => boolean;
  readonly closed: () => boolean;
  readonly close: () => void;
  readonly guardSharedCallback: (call: () => void) => void;
  readonly sizeRefusal?: (adds?: boolean) => "full" | null;
  readonly prepareWrite?: () => void;
}

export interface StrandEditingScript extends Omit<NativeScript, "roots" | "reader" | "origin"> {
  readonly followCommentCopies: (range: NativeRangeData) => NativeRangeData | null;
  readonly standalone?: boolean;
  readonly preserveTagSource?: (row: string, visual: boolean) => void;
  readonly syncVisualOwners?: (beats: readonly string[], removed?: readonly string[]) => void;
  readonly shotsNamed?: (ids: readonly string[]) => void;
  readonly updateShotNamesAfterReplace?: (beats: readonly string[]) => void;
  readonly keepCueItems: (beats: readonly string[], removed?: readonly string[]) => (() => void) | undefined;
  readonly origin: string;
  readonly roots: Pick<NativeRoots, "meta" | "visuals" | "comments" | "replies" | "people" | "tags" | "tagKeys" |
    "shots" | "packaging" | "edited">;
  readonly reader: Pick<NativeScriptReader, "isClosed" | "document" | "rows" | "row" | "tagGroup" | "brollClaims" |
    "commentAnchor" | "hasBeatMarker" | "rowMembers" | "projectedCaret" | "projectedSeams" | "narrationCaret" |
    "visualCaret" | "visualPoint" | "narrationOffset" | "narrationOwner" | "visualOwner" | "joinedNarrationNeighbor" |
    "showsHeading" | "narrationPieces" | "visualItems" | "shotAlternatives" | "pictureReferences" | "noticeBeat" |
    "historyBeat" | "refreshNotice" | "outline" | "rankedOrder" | "narrationPaint"> & {
    readonly beatBoundary: (id: string) => boolean;
    readonly visualCells: (id: string) => readonly NativeEditingCell[];
  };
  readonly isStoredScript: () => boolean;
  readonly mendNarration: (beat: string) => void;
  readonly removedBeat: (id: string) => boolean;
  readonly strandCells: (beat: string, cell: "narration" | "visual" | "name") => NativeEditingCell[];
}

export interface NativeEditingCell {
  readonly text: Y.Text;
  readonly start: number;
  readonly end: number;
  readonly items: readonly NativeDeltaItem[];
}

export type NativeEditingScript = NativeScript | StrandEditingScript;

interface PressObservation { readonly origin: object; changed: boolean }

interface DocumentState {
  press: PressObservation | null;
  open: boolean;
  commanding: boolean;
  destroyed: boolean;
  readonly handles: Set<() => void>;
  readonly beforeWrite: Set<() => void>;
  readonly beforeChange: Set<() => void>;
  readonly failures: unknown[];
}

const DOCUMENTS = new WeakMap<Y.Doc, DocumentState>();

// why: a throw inside the library's cleanup would surface from a transaction that already committed;
// it is kept and thrown by the next command before that command writes anything
function guardSharedCallback(state: DocumentState, call: () => void): void {
  try { call(); } catch (error) {
    if (!state.open && !state.commanding) throw error;
    state.failures.push(error);
  }
}

// why: the transaction state belongs to the document, so a handle opened during a transaction still sees it
function documentState(doc: Y.Doc): DocumentState {
  const known = DOCUMENTS.get(doc);
  if (known) return known;
  const state: DocumentState = { press: null, open: false, commanding: false, destroyed: false, handles: new Set(), beforeWrite: new Set(), beforeChange: new Set(), failures: [] };
  DOCUMENTS.set(doc, state);
  doc.on("beforeAllTransactions", () => guardSharedCallback(state, () => {
    state.open = true;
    for (const capture of state.beforeWrite) guardSharedCallback(state, capture);
  }));
  doc.on("beforeTransaction", transaction => {
    if (transaction.local) return;
    const open = state.open;
    // why: an outside change has not been applied yet, so listeners may read what was there before it
    state.open = false;
    for (const listener of state.beforeChange) {
      try { listener(); } catch (error) { state.failures.push(error); }
    }
    state.open = open;
  });
  doc.on("afterAllTransactions", (_, transactions) => guardSharedCallback(state, () => {
    const press = state.press;
    // why: the completed transaction carries the same clock and deletion changes Yjs uses to emit an update
    if (press && !press.changed) press.changed = transactions.some(transaction => transaction.origin === press.origin && (
      transaction.deleteSet.clients.size > 0 || [...transaction.afterState].some(([client, clock]) => transaction.beforeState.get(client) !== clock)
    ));
    state.open = false;
  }));
  doc.on("destroy", () => guardSharedCallback(state, () => {
    state.destroyed = true;
    for (const close of [...state.handles]) close();
  }));
  return state;
}

export function withNativeCommand<T>(script: NativeEditingScript, run: () => T): T {
  const state = documentState(script.doc);
  state.commanding = true;
  try { return run(); } finally { state.commanding = false; }
}

export function beforeOutsideChange(doc: Y.Doc, listener: () => void): () => void {
  const { beforeChange } = documentState(doc);
  beforeChange.add(listener);
  return () => { beforeChange.delete(listener); };
}

export function beforeNativeWrite(script: NativeEditingScript, capture: () => void): () => void {
  const { beforeWrite } = documentState(script.doc);
  beforeWrite.add(capture);
  return () => { beforeWrite.delete(capture); };
}

export function observeNativePress<T>(script: NativeEditingScript, origin: object, run: () => T): { result: T; changed: boolean } {
  const state = documentState(script.doc), press = { origin, changed: false };
  state.press = press;
  try {
    const result = withNativeCommand(script, run);
    return { result, changed: press.changed };
  } finally { state.press = null; }
}

export function transactNativeCommand<T>(script: NativeEditingScript, run: (transaction: Y.Transaction) => T, origin: unknown = script.origin): T {
  return withNativeCommand(script, () => {
    script.prepareWrite?.();
    return script.doc.transact(run, origin);
  });
}

export function transactPreparedNativeCommand<Input, Result>(
  script: NativeEditingScript,
  prepare: () => Input,
  write: (input: Input, transaction: Y.Transaction) => Result,
  refuse: (reason: "full" | "closed") => Result,
  adds?: (input: Input) => boolean,
  requireOpen = false
): Result {
  const admit = script.sizeRefusal;
  if (!admit && !requireOpen) return transactNativeCommand(script, transaction => write(prepare(), transaction));
  return withNativeCommand(script, () => {
    const input = prepare(), reason = admit?.(adds?.(input));
    if (requireOpen && (script.closed() || script.reader.isClosed())) return refuse("closed");
    if (reason) return refuse(reason);
    script.prepareWrite?.();
    return script.doc.transact(transaction => write(input, transaction), script.origin);
  });
}

export function throwNativeFailures(script: NativeEditingScript): void {
  const failures = DOCUMENTS.get(script.doc)?.failures.splice(0) ?? [];
  if (failures.length === 1) throw failures[0];
  if (failures.length) throw new AggregateError(failures, "Callbacks of the shared script failed");
}

export function nativeBusy(doc: Y.Doc): boolean {
  const state = documentState(doc);
  return state.commanding || (state.open && !state.destroyed);
}

export function nativeCallbackGuard(doc: Y.Doc): NativeScript["guardSharedCallback"] {
  const state = documentState(doc);
  return call => guardSharedCallback(state, call);
}

export function openNativeScript(doc: Y.Doc): NativeScript {
  const state = documentState(doc), roots = declareNativeRoots(doc);
  const watch: NativeWatch = (type, listener) => {
    const guarded: typeof listener = events => guardSharedCallback(state, () => listener(events));
    type.observeDeep(guarded);
    return () => { type.unobserveDeep(guarded); };
  };
  const reader = new NativeScriptReader(roots, watch);
  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    state.handles.delete(close);
    reader.close();
  };
  state.handles.add(close);
  if (state.destroyed) close();
  return Object.freeze({
    doc, roots, reader, origin: Object.freeze({ script: doc.guid }),
    busy: () => state.commanding || (state.open && !state.destroyed), closed: () => closed, close,
    guardSharedCallback: (call: () => void) => guardSharedCallback(state, call)
  });
}

export function closeNativeScript(script: NativeEditingScript): void {
  script.close();
}

export function nativeBrollLines({ reader }: Pick<NativeEditingScript, "reader">) {
  return {
    brollClaimState: (id: string) => reader.brollClaims().get(id)?.state,
    brollClaimSource: (id: string) => reader.brollClaims().get(id)?.source,
    unmarkedShotLines: (ids: readonly string[]) => nativeUnmarkedShotLines(reader, ids),
    brollMarkerAt(row: string, offset: number): string | undefined {
      const at = reader.visualCaret(row, offset), items = at ? reader.visualItems(at.beat) : [];
      return at ? nativeBrollMarkerAt(items, nativeStoredOffset(nativeCellView(items), at.offset + 1) - 1) : undefined;
    }
  };
}
