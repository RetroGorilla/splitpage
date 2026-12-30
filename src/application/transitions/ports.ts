import type { HomeFields } from "../location/document-location.ts";
import type { DocumentView } from "../session/document-session.ts";
import type { DocumentReader } from "../session/document-reader.ts";
import type { ValidatedDocument } from "../../core/document/validated.ts";
import type { StandaloneDocumentSession } from "../session/document-session.ts";
import type { DocumentEntry } from "../session/ports.ts";
import type { ReportGalleryOverflow } from "../../core/document/gallery.ts";

export interface DocumentDestination {
  readonly kind: string;
  readonly fields?: HomeFields | undefined;
}

export const NO_DESTINATION: DocumentDestination = Object.freeze({ kind: "none" });

export interface LiveDocumentPort {
  readonly current: DocumentReader["current"];
  readonly assign: (doc: NonNullable<ReturnType<StandaloneDocumentSession["adopt"]>>, reload?: boolean) => void;
}

export interface DestinationPort<D> {
  readonly set: (destination: D) => void;
  readonly confirm: (baseline: ValidatedDocument | null, reason: string) => void;
}

export interface IdentityPort {
  readonly mint: () => string;
  readonly writtenOut: () => boolean;
  readonly markWrittenOut: (writtenOut: boolean) => void;
}

export interface HistoryPort {
  readonly keep: (label: string, doc?: DocumentView | null) => unknown;
}

export interface KeptOnLeaving {
  readonly reloaded?: true;
  readonly sameId?: true;
  readonly anotherFile?: true;
  readonly ticket: unknown;
  readonly carried: { readonly docId: string; readonly ticket: unknown } | null;
}

export type LeavingPort = (outgoing: DocumentView, kept: KeptOnLeaving) => Promise<boolean>;

export interface DocumentEntryAdmission {
  readonly before: (landing?: string) => { readonly refused: string } | null;
  // why: this ends a shared session, so it is asked only when the next script is ready to take its place
  readonly replacing: (landing?: string) => { readonly refused: string } | null;
}

export interface DocumentOpeningActivity {
  readonly track: <T>(work: () => T) => T;
  readonly openingPending: () => boolean;
  readonly bytesRead: (kind?: "automatic") => OpeningTicket;
  readonly chosen: () => () => boolean;
  readonly protect: (kind?: "automatic", endsLaterSession?: () => boolean) => OpeningProtection;
}

export interface OpeningTicket {
  readonly signal: {
    readonly aborted: boolean;
    readonly addEventListener: (type: "abort", listener: () => void, options: { readonly once: true }) => void;
    readonly removeEventListener: (type: "abort", listener: () => void) => void;
  };
}

export interface OpeningProtection {
  (): "superseded" | "edited" | null;
  readonly endsLaterSession?: () => boolean;
}

export interface TransitionPorts<D> {
  readonly entry: (raw: Parameters<DocumentEntry>[0], onGalleryOverflow?: ReportGalleryOverflow) => ReturnType<DocumentEntry>;
  readonly live: LiveDocumentPort;
  readonly destination: DestinationPort<D>;
  readonly identity: IdentityPort;
  readonly history: HistoryPort;
  readonly leaving?: LeavingPort | undefined;
}
