import type { ExportDocument } from "../../core/document/export-document.ts";

export interface PrintedPdf {
  readonly bytes: Uint8Array;
  readonly unavailablePictures: number;
}

export interface PdfPrinter {
  readonly print: (html: string, doc: ExportDocument) => Promise<PrintedPdf>;
}
