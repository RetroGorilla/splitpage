import type { Notice } from "../effects/ports.ts";
import type { ValidatedDocument } from "../../core/document/validated.ts";
import type { DocumentView } from "../session/document-session.ts";
import { writingName } from "./kept-writing.ts";

export type NotSavedReason = "open" | "changed" | "not-downloaded" | { readonly failed: string };

export interface NotSavedRefusal {
  readonly fileName: string | undefined;
  readonly why: NotSavedReason;
}

export type NotSavedText = ValidatedDocument | "gone" | "unavailable";

export interface NotSavedOffer {
  readonly key: string | null;
  readonly fileName: string | undefined;
  readonly message: string;
  readonly read: (enter: (raw: unknown) => ValidatedDocument) => Promise<NotSavedText>;
  readonly shown?: (notice: Notice) => void;
  readonly done?: () => void;
}

export function scriptNotSaved(fileName: string | undefined): string {
  return "script that was " + (fileName === undefined ? "never saved to a file" : "not saved to " + fileName);
}

export function writingNamed(doc: DocumentView): string {
  return "“" + writingName(doc) + "”";
}

export function wasNotSaved(doc: DocumentView, fileName?: string): string {
  return writingNamed(doc) + " was " + (fileName === undefined ? "never saved to a file" : "not saved to " + fileName);
}

export function changesNotSaved(doc: DocumentView, fileName: string | undefined): string {
  return writingNamed(doc) + " has changes that were not saved" + (fileName === undefined ? "" : " to " + fileName) + ".";
}

export function refused({ fileName, why }: NotSavedRefusal, doc: DocumentView, who = "The previous script"): string {
  if (why === "not-downloaded") return writingNamed(doc) + " was replaced before it could be downloaded.";
  if (typeof why === "object") {
    return (fileName === undefined ? writingNamed(doc) + " could not be saved" : who + " could not be saved to " + fileName) + " — " + why.failed + ".";
  }
  return who + " was not saved to " + fileName +
    (why === "open" ? " because that file is open now." : " because that file changed after it was chosen.");
}

export function offerText(sentence: string, stored: boolean): string {
  return sentence + (stored
    ? " Its text is kept as a script of its own."
    : " Its text could not be kept, so open it as a new script before closing this notice.");
}
