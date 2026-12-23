import type { ValidatedDocument } from "../../core/document/validated.ts";
import type { TransitionPorts } from "./ports.ts";
import type { ReportGalleryOverflow } from "../../core/document/gallery.ts";

export type Incoming =
  | { readonly document: ValidatedDocument }
  | { readonly raw: unknown };

export interface Arrival<D> {
  readonly from: Incoming;
  readonly reason: string;
  readonly destination?: D | undefined;
  readonly keep?: string | undefined;
}

export interface CarryingArrival<D> extends Arrival<D> {
  readonly carry?: boolean | undefined;
}

export interface NewArrival<D> extends CarryingArrival<D> {
  readonly baseline?: null;
}

export interface Opening<D> extends Arrival<D> {
  readonly writtenOut?: boolean | undefined;
  readonly reload?: boolean;
  readonly replacedFile?: boolean;
  readonly anotherFile?: boolean;
  readonly onGalleryOverflow?: ReportGalleryOverflow;
}

export interface Restoration {
  readonly from: Incoming;
}

export interface Recovery<D> extends CarryingArrival<D> {
  readonly detached: boolean;
  readonly baseline: ValidatedDocument | null;
  readonly writtenOut?: boolean | undefined;
}

export interface Arrived {
  readonly document: ValidatedDocument;
  readonly forkedFrom: string | null;
  readonly kept: Promise<boolean>;
}

export interface Transitions<D> {
  readonly open: (opening: Opening<D>) => Arrived;
  readonly startNew: (arrival: NewArrival<D>) => Arrived;
  readonly restore: (restoration: Restoration) => Arrived;
  readonly recover: (recovery: Recovery<D>) => Arrived;
  readonly copyId: () => string;
}

export function createTransitions<D>(ports: TransitionPorts<D>): Transitions<D> {
  function enter(from: Incoming, onGalleryOverflow?: ReportGalleryOverflow): ValidatedDocument {
    return "document" in from ? from.document : ports.entry(from.raw, onGalleryOverflow);
  }

  function leave(arrival: CarryingArrival<D>, next: ValidatedDocument, reload = false, anotherFile = false): Promise<boolean> {
    const live = ports.live.current();
    if (!live) return Promise.resolve(false);
    const label = live.rows.length ? arrival.keep : undefined;
    const ticket = label === undefined ? null : ports.history.keep(label) || null;
    // why: a script with no file has an id nothing opens again, so its text must also be in the next script's history
    const carried = ticket && arrival.carry
      ? { docId: next.docId, ticket: ports.history.keep(label as string, Object.assign({}, live, { docId: next.docId })) }
      : null;
    const sameId = live.docId === next.docId;
    return ports.leaving?.(live, { ticket, carried, ...(reload ? { reloaded: true } : {}), ...(sameId ? { sameId } : {}),
      ...(anotherFile ? { anotherFile } : {}) }) ?? Promise.resolve(false);
  }

  function arrive(doc: ValidatedDocument, forkedFrom: string | null, kept: Promise<boolean>, reload?: boolean): Arrived {
    ports.live.assign(doc, reload);
    return Object.freeze({ document: doc, forkedFrom: forkedFrom, kept: kept });
  }

  function settle<T>(arrival: Arrival<D>, baseline: ValidatedDocument | null, writtenOut: boolean | undefined, arrived: T): T {
    if (arrival.destination !== undefined) ports.destination.set(arrival.destination);
    ports.destination.confirm(baseline, arrival.reason);
    if (writtenOut !== undefined) ports.identity.markWrittenOut(writtenOut);
    return arrived;
  }

  function open(opening: Opening<D>): Arrived {
    const doc = enter(opening.from, opening.onGalleryOverflow);
    const kept = leave(opening, doc, opening.reload || opening.replacedFile, opening.anotherFile);
    return settle(opening, doc, opening.writtenOut, arrive(doc, null, kept, opening.reload));
  }

  function startNew(arrival: NewArrival<D>): Arrived {
    const doc = enter(arrival.from);
    const kept = leave(arrival, doc);
    return settle(arrival, arrival.baseline === null ? null : doc, false, arrive(doc, null, kept));
  }

  function restore(restoration: Restoration): Arrived {
    const doc = enter(restoration.from);
    const live = ports.live.current();
    if (live) doc.docId = live.docId;
    return arrive(doc, null, Promise.resolve(false));
  }

  function recover(recovery: Recovery<D>): Arrived {
    const doc = enter(recovery.from);
    const forkedFrom = recovery.detached ? doc.docId : null;
    if (recovery.detached) doc.docId = ports.identity.mint();
    const kept = leave(recovery, doc);
    const writtenOut = recovery.detached ? false : recovery.writtenOut;
    return settle(recovery, recovery.baseline, writtenOut, arrive(doc, forkedFrom, kept));
  }

  function copyId(): string {
    const live = ports.live.current();
    if (!live || ports.identity.writtenOut()) return ports.identity.mint();
    return live.docId;
  }

  return Object.freeze({
    open: open,
    startNew: startNew,
    restore: restore,
    recover: recover,
    copyId: copyId
  });
}
