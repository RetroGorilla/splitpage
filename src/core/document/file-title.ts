import { cappedLongText, plainText, textOf } from "./text-policy.ts";

export interface FileTitleState {
  readonly title: string;
  readonly titleOrigin?: unknown;
  readonly titleVersion?: unknown;
}

export interface FileTitleChange {
  readonly before: FileTitleState;
  readonly title: string;
  readonly titleOrigin: "file";
  readonly titleVersion: string | undefined;
}

export const TITLE_MAX = 300;

export function normalizeDocumentTitle(value: unknown, origin: unknown): string {
  const title = origin === "user"
    ? textOf(value).replace(/\p{Cc}/gu, char => char.charCodeAt(0) >= 32 || "\t\n\r".includes(char) ? char : "")
    : plainText(value);
  return cappedLongText(title, TITLE_MAX);
}

export function titleInsertion(title: string, from: number, to: number, text: string): string {
  const room = Math.max(0, TITLE_MAX - (title.length - (to - from)));
  if (text.length <= room) return text;
  const cutsPair = room > 0 && (text.codePointAt(room - 1) ?? 0) > 0xffff;
  return text.slice(0, cutsPair ? room - 1 : room);
}

export function normalizeTitleOrigin(value: unknown): "file" | "user" | undefined {
  return value === "file" || value === "user" ? value : undefined;
}

export function normalizeTitleVersion(value: unknown): string | undefined {
  return typeof value === "string" && /^v\d+$/i.test(value) ? value.toLowerCase() : undefined;
}

export function isUntitledTitle(title: string): boolean {
  return /^(?:untitled(?: script)?)?$/i.test(title.trim());
}

export function fileTitleChange(doc: FileTitleState, filename: string, firstSave: boolean): FileTitleChange | null {
  const fromFile = doc.titleOrigin === "file";
  if (!fromFile && (!firstSave || doc.titleOrigin === "user" || !isUntitledTitle(doc.title))) return null;
  const stem = filename.replace(/\.[^.]+$/, "").trim();
  if (/^[ _-]*v\d+$/i.test(stem)) return null;
  const version = /[ _-]+v(\d+)$/i.exec(stem);
  const title = fromFile ? doc.title : (version ? stem.slice(0, version.index) : stem).trim().slice(0, TITLE_MAX);
  if (!title) return null;
  const titleVersion = version ? "v" + version[1] : undefined;
  if (fromFile && title === doc.title && titleVersion === doc.titleVersion) return null;
  return {
    before: { title: doc.title, titleOrigin: doc.titleOrigin, titleVersion: doc.titleVersion },
    title,
    titleOrigin: "file",
    titleVersion
  };
}
