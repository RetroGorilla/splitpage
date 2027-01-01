import { isPlainObject } from "./plain-object.ts";
import { cappedLongText, cappedText, typedText } from "./text-policy.ts";

export type PublishValue = string | number | boolean;
export type PublishFields = Record<string, PublishValue>;
export type PublishPatch = Readonly<Record<string, PublishValue | null>>;
export type PublishRowKind = "chapter" | "link" | "credit";
export type PublishRowField = "at" | "name" | "role" | "url" | "on" | "own";

export const PUBLISH_TEXT_MAX = 5000;
export const PUBLISH_NAME_MAX = 200;
export const PUBLISH_URL_MAX = 2048;
export const PUBLISH_SECONDS_MAX = 359999;

const ROW_FIELDS: Readonly<Record<PublishRowKind, readonly PublishRowField[]>> = Object.freeze({
  chapter: ["at", "name", "on", "own"], link: ["name", "url", "on", "own"], credit: ["role", "name", "on", "own"]
});
const ROW_KEY_RE = /^(chapter|link|credit)-([A-Za-z0-9_-]{1,200})-(at|name|role|url|on|own)$/;

export interface PublishRowKey {
  readonly kind: PublishRowKind;
  readonly ref: string;
  readonly field: PublishRowField;
}

export function publishKey(kind: PublishRowKind, ref: string, field: PublishRowField): string {
  return kind + "-" + ref + "-" + field;
}

const OWN_ROW = "own-";

export function ownPublishRef(id: string): string {
  return OWN_ROW + id;
}

// why: the ref says a row was added by hand, so any field that outlives a removal or an undo still shows the row
export function isOwnPublishRef(ref: string): boolean {
  return ref.startsWith(OWN_ROW);
}

export function readPublishKey(key: string): PublishRowKey | null {
  const match = ROW_KEY_RE.exec(key);
  if (!match) return null;
  const kind = match[1] as PublishRowKind, field = match[3] as PublishRowField;
  return ROW_FIELDS[kind].includes(field) ? { kind, ref: match[2] as string, field } : null;
}

function oneLine(value: unknown, max: number): string | undefined {
  return typeof value === "string" ? cappedText(typedText(value).replace(/[\r\n\t]+/g, " "), max) || undefined : undefined;
}

function seconds(value: unknown, least: number): number | undefined {
  if (typeof value !== "number" || !isFinite(value)) return undefined;
  const whole = Math.round(value);
  return whole >= least && whole <= PUBLISH_SECONDS_MAX ? whole : undefined;
}

export function publishValue(key: string, value: unknown): PublishValue | undefined {
  if (key === "opening" || key === "ending") return typeof value === "string" ? cappedLongText(typedText(value), PUBLISH_TEXT_MAX) || undefined : undefined;
  if (key === "length") return seconds(value, 1);
  switch (readPublishKey(key)?.field) {
    case "at": return seconds(value, 0);
    case "name": case "role": return oneLine(value, PUBLISH_NAME_MAX);
    case "url": return oneLine(value, PUBLISH_URL_MAX);
    case "on": return typeof value === "boolean" ? value : undefined;
    case "own": return value === true ? true : undefined;
    default: return undefined;
  }
}

export function normalizePublish(value: unknown): PublishFields | undefined {
  if (!isPlainObject(value)) return undefined;
  const out: PublishFields = {};
  Object.keys(value).forEach(function (key) {
    const clean = publishValue(key, value[key]);
    if (clean !== undefined) out[key] = clean;
  });
  return Object.keys(out).length ? out : undefined;
}

export function publishKeyLabel(key: string): string {
  if (key === "opening" || key === "ending") return "Description " + key;
  const row = readPublishKey(key);
  const what = row ? row.kind.charAt(0).toUpperCase() + row.kind.slice(1) : "Description";
  return row ? what + " " + (row.field === "url" ? "address" : row.field) : what;
}
