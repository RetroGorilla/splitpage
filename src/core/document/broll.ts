import { cappedText, hasLoneSurrogate, typedText, settledNames } from "./text-policy.ts";
import { isTagId, normalizeTagName } from "./tags.ts";
import type { TagRecord } from "./tags.ts";
import type { DocumentShot } from "./validated.ts";

export const BROLL_STATUS_IDS = ["unshot", "shot"] as const;

export type BrollStatusId = (typeof BROLL_STATUS_IDS)[number];

export interface BrollProp {
  id: string;
  name: string;
}

interface BrollPropInput {
  id?: unknown;
  name?: unknown;
}

export function brollStatusId(id: unknown): BrollStatusId | null {
  for (const status of BROLL_STATUS_IDS) {
    if (status === id) return status;
  }
  return null;
}

const BROLL_LABEL = /(b[ \t]?-?[ \t]?roll)[ \t]*([:—–-])[ \t]*/;
export const BROLL_MARKER_RE = new RegExp("^[ \\t]*" + BROLL_LABEL.source, "i");
const INLINE_MARKER_RE = new RegExp("(?<![\\p{L}\\p{M}\\p{N}_])" + BROLL_LABEL.source, "iu");

export function brollMarkerOffset(text: string, firstKey = -1): number {
  if (firstKey > 0 && !text.slice(0, firstKey).trim()) return firstKey;
  const typed = BROLL_MARKER_RE.test(text) ? 0 : text.search(INLINE_MARKER_RE);
  if (typed >= 0 && typed < firstKey) {
    const prefix = text.slice(typed, firstKey);
    if (BROLL_MARKER_RE.exec(prefix)?.[0] === prefix) return firstKey;
  }
  return firstKey < 0 || (typed >= 0 && typed < firstKey) ? typed : firstKey;
}

export const BROLL_CLOSERS = ":—–-";

export const BROLL_EDIT_FIELDS = Object.freeze({ name: "Name", desc: "Description", status: "Status", reshoot: "Reshoot",
  notes: "Note", owner: "Assigned", audioRef: "Cuts against", location: "Location", props: "Props" });

export type BrollUnmergedEdit = { readonly field: keyof typeof BROLL_EDIT_FIELDS; readonly value: string };

export const BROLL_NAME_MAX = 200;
export const BROLL_TEXT_MAX = 2000;
export const BROLL_PROP_NAME_MAX = 80;
export const BROLL_PROPS_MAX = 40;

function registryPropName(name: unknown): string {
  const text = typedText(name);
  return hasLoneSurrogate(text) ? text.trim() : cappedText(text, BROLL_PROP_NAME_MAX);
}

export function normalizeBrollProps(list: unknown,registry: readonly (TagRecord | null | undefined)[] | null | undefined): BrollProp[] {
  const out: BrollProp[] = [], seen = new Set<string>();
  for (const prop of resolveBrollProps(list, registry)) {
    if (out.length >= BROLL_PROPS_MAX) break;
    if (!prop) continue;
    const key = brollPropKey(prop.id, prop.name);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(prop);
  }
  return out;
}

export function resolveBrollProps(list: unknown, registry: readonly (TagRecord | null | undefined)[] | null | undefined): (BrollProp | null)[] {
  const byId: Record<string, TagRecord> = Object.create(null), byName: Record<string, TagRecord> = Object.create(null);
  (registry || []).forEach(function (t) {
    if (!t || !t.id || !t.name) return;
    byId[t.id] = t;
    if (t.cat === "prop" && !byName[normalizeTagName(t.name)]) byName[normalizeTagName(t.name)] = t;
  });
  const items: BrollPropInput[] = [];
  (Array.isArray(list) ? list as unknown[] : []).forEach(function (p) {
    if (typeof p === "string") p = { name: p };
    if (p && typeof p === "object") items.push(p as BrollPropInput);
  });
  const names = settledNames(items.map(function (p) { return typedText(p.name); }), BROLL_PROP_NAME_MAX, normalizeTagName);
  return items.map(function (prop, at) {
    let id = isTagId(prop.id) ? prop.id : "";
    let name = names[at] as string;
    if (!id && name && byName[normalizeTagName(name)]) id = (byName[normalizeTagName(name)] as TagRecord).id as string;
    if (id && byId[id]) name = registryPropName((byId[id] as TagRecord).name);
    return name ? { id, name } : null;
  });
}

export function brollPropKey(id: string, name: unknown): string {
  return id ? id : "n:" + normalizeTagName(name);
}

export function newBrollShot(id: string, fields: Readonly<Record<string, unknown>>): DocumentShot {
  const shot: DocumentShot = {
    id: id,
    name: "", desc: "",
    status: BROLL_STATUS_IDS[0],
    reshoot: false,
    notes: "",
    owner: "",
    audioRef: "",
    location: "",
    props: [],
    origin: "script"
  };
  Object.keys(fields).forEach(function (key) { shot[key] = fields[key]; });
  return shot;
}
