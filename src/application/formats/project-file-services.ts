import type { DocumentOrigin } from "../../core/migrate.ts";
import type { ValidatedDocument } from "../../core/document/validated.ts";
import type { GalleryOverflow, ReportGalleryOverflow } from "../../core/document/gallery.ts";
import type { PreparedImageLookup } from "../../core/document/media.ts";
import type { OpeningTicket } from "../transitions/ports.ts";

export interface OpenedProjectState {
  readonly state: ValidatedDocument;
  readonly kind: string;
  readonly galleryOverflow?: readonly GalleryOverflow[];
  readonly copyBeside?: unknown;
}

export type MarkdownRowChoice = "table" | "keep" | "cancelled";
export interface ProjectReadAdmission {
  readonly signal: OpeningTicket["signal"];
  readonly permitted: () => boolean;
}

export type AfterProjectRead = () => ProjectReadAdmission | null | Promise<ProjectReadAdmission | null>;

export interface InertElement {
  readonly textContent: string | null;
}

export interface InertPage {
  readonly ownerDocument: { readonly getElementById: (id: string) => InertElement | null };
}

export interface ProjectFileServices {
  readonly migrateRows: (raw: unknown) => ValidatedDocument;
  readonly migrateDocument: (raw: unknown, origin: DocumentOrigin, onGalleryOverflow?: ReportGalleryOverflow, pictures?: PreparedImageLookup) => ValidatedDocument;
  readonly sanitizeHtml: (html: string) => string;
  readonly tagFieldOccurrences: (html: string, phrase: string, cat: string, name: string, countOnly: boolean) => { readonly hits: number; readonly html: string };
  readonly inertBody: (html: string) => InertPage;
  readonly askMarkdownRows: (blockRows: number, tableRows: number, admission?: ProjectReadAdmission) => Promise<MarkdownRowChoice>;
}

const SERVICES: readonly (keyof ProjectFileServices)[] = Object.freeze(["migrateRows", "migrateDocument", "sanitizeHtml", "tagFieldOccurrences", "inertBody", "askMarkdownRows"]);

let installed: ProjectFileServices | null = null;

export function installProjectFileServices(services: ProjectFileServices): () => void {
  if (installed) throw new Error("The project file services are already started; stop them first");
  const missing = SERVICES.find((name) => typeof services[name] !== "function");
  if (missing) throw new Error("The project file services have no " + missing + " function");
  const held = Object.freeze({ ...services });
  installed = held;
  return () => {
    if (installed === held) installed = null;
  };
}

export function projectFileServicesStarted(): boolean {
  return installed !== null;
}

export function projectFileServices(): ProjectFileServices {
  if (!installed) throw new Error("The project file services are not started yet");
  return installed;
}
