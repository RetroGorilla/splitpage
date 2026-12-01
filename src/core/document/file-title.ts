import { cappedLongText, codePointPrefix, plainText, textOf } from "./text-policy.ts";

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

export interface CappedTitleEdit {
  readonly title: string;
  readonly caret: number;
}

function codePoints(s: string): number {
  return [...s].length;
}

export function titleInsertion(title: string, from: number, to: number, text: string): string {
  const room = TITLE_MAX - codePoints(title.slice(0, from) + title.slice(to));
  if (codePoints(text) <= room) return text;
  // why: a title cut on a space would lose that space when the Markdown copy is reopened.
  return codePointPrefix(text, Math.max(0, room)).trimEnd();
}

export function cappedTitleEdit(before: string, after: string): CappedTitleEdit | null {
  if (codePoints(after) <= TITLE_MAX) return null;
  const shorter = Math.min(before.length, after.length);
  let start = 0;
  while (start < shorter && before.charCodeAt(start) === after.charCodeAt(start)) start++;
  if (start > 0 && /[\ud800-\udbff]/.test(after.charAt(start - 1))) start--;
  let end = 0;
  while (end < shorter - start && before.charCodeAt(before.length - 1 - end) === after.charCodeAt(after.length - 1 - end)) end++;
  if (end > 0 && /[\udc00-\udfff]/.test(after.charAt(after.length - end))) end--;
  const inserted = titleInsertion(before, start, before.length - end, after.slice(start, after.length - end));
  return { title: before.slice(0, start) + inserted + before.slice(before.length - end), caret: start + inserted.length };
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
