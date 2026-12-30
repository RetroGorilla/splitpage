import type { ImageRef } from "../../core/document/ports.ts";
import type { DocumentRow, ValidatedDocument } from "../../core/document/validated.ts";
import type { LocalFileAccess } from "../files/local-file-access.ts";

export type ImportIntoNewDocument = (rows: DocumentRow[], scan: (doc: ValidatedDocument) => void) => boolean | undefined;

export interface ImportTextRow {
  readonly visualText?: string | null | undefined;
  readonly audioText?: string | null | undefined;
}

export interface ImportedRow extends DocumentRow {
  id: string;
  visualText: string;
  audioText: string;
  imageRef: ImageRef | null;
}

export type LeftOutColumns = (names: readonly string[]) => void;

export interface ImportFormats {
  readonly text: LocalFileAccess["text"];
  readonly parse: (text: string, mode: string, leftOut?: LeftOutColumns) => ImportTextRow[] | null;
  readonly detect: (text: string) => string | null;
  readonly normalize: (rows: readonly ImportTextRow[] | null, sanitize: (html: string) => string) => ImportedRow[];
  readonly csv: (text: string, leftOut?: LeftOutColumns) => DocumentRow[];
  readonly docx: (file: { arrayBuffer: () => Promise<ArrayBuffer> }, afterRead?: () => boolean, leftOut?: LeftOutColumns) => Promise<{ title: string | null; rows: ImportedRow[] }>;
  readonly anchorBroll: (doc: ValidatedDocument, rows: readonly DocumentRow[]) => number;
  readonly declineBroll: (rows: readonly DocumentRow[]) => void;
}
