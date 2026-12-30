import type { SharedScriptIdentity } from "./shared-script.ts";

export interface SharedFileRecord extends SharedScriptIdentity {
  readonly absPath: string;
  readonly docId: string;
  readonly fingerprint: string;
  readonly missing: number;
}

export interface SharedFileInfo {
  readonly name: string;
  readonly docId: string;
  readonly missing: number;
}

export type FileCopyProblem = "changed" | "unavailable" | "missing" | "maybe-original";

export type SharedFileRequest =
  | ["file-copy-status" | "file-copy-read" | "file-copy-stop", name: string]
  | ["file-copy-write", name: string, data: Uint8Array, missing: number, mode: "check" | "overwrite" | "new" | "export", docId: string, readFrom?: string | null]
  | ["file-copy-choice", name: string, problem: FileCopyProblem, reason: "leave" | "stop"];

export type SharedFileResult =
  | { readonly kind: "file-copy"; readonly file: SharedFileInfo | null }
  | { readonly kind: "file-copy-read"; readonly bytes: Uint8Array | null; readonly fingerprint: string | null | undefined }
  | { readonly kind: "file-copy-stale" }
  | { readonly kind: "file-copy-problem"; readonly problem: Exclude<FileCopyProblem, "missing"> }
  | { readonly kind: "file-copy-choice"; readonly choice: "retry" | "new" | "continue" | "cancel" }
  | { readonly kind: "file-copy-written"; readonly file: SharedFileInfo; readonly id: string; readonly lastModified?: number };
