import { fileKindFromName } from "../../../shared/file-names.ts";
import type { LocalFileAccess, LocalFileData, LocalFileHandle } from "../../application/files/local-file-access.ts";
import { makeDesktopHandle } from "../desktop/desktop-handle.ts";
import { checkFileConflict } from "./file-target.ts";

async function decodeImportedText(file: Pick<LocalFileData, "text" | "arrayBuffer">): Promise<string> {
  const text = await file.text();
  const damaged = text.split("\uFFFD").length - 1;
  // why: a UTF-8 file with one damaged byte keeps its other quotes and accents; the code page would garble them all.
  if (!damaged || damaged <= (text.match(/[\u0080-\uFFFC]/g) || []).length) return text;
  const bytes = await file.arrayBuffer();
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    // why: Excel's "CSV (Comma delimited)" and older Windows programs save text in this code page, not in UTF-8.
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

export async function importedFileText(file: Pick<LocalFileData, "name" | "text" | "arrayBuffer">): Promise<string> {
  const text = await decodeImportedText(file);
  const kind = fileKindFromName(file.name);
  return kind === "csv" || kind === "txt" ? text.replace(/\r\n?/g, "\n") : text;
}

export function localFileAccess(window: Window & { readonly showOpenFilePicker?: NonNullable<LocalFileAccess["openPicker"]> }): LocalFileAccess {
  return {
    read: function (handle) { return (handle as LocalFileHandle).getFile(); },
    text: importedFileText,
    permission: function (handle, options) { return (handle as LocalFileHandle).queryPermission(options); },
    get openPicker() { return window.showOpenFilePicker ? function (options: Parameters<NonNullable<LocalFileAccess["openPicker"]>>[0]) { return (window.showOpenFilePicker as NonNullable<LocalFileAccess["openPicker"]>)(options); } : null; },
    desktopHandle: function (entry) { return makeDesktopHandle(entry); },
    checkConflict: function (handle, lastModified) { return checkFileConflict(handle, lastModified); },
    createWritable: function (handle) { return (handle as Required<LocalFileHandle>).createWritable(); }
  };
}
