import * as Y from "yjs";
import { NATIVE_BROLL_GAP } from "./inline.ts";
import type { NativeDeltaItem } from "./inline.ts";
import { decodeNativeValue, nativeClock, nativeFieldKey, sameNativeValue } from "./values.ts";
import type { NativeRoots } from "./roots.ts";

export const NATIVE_BROLL_SOURCE = "brollSource";
const NATIVE_BROLL_MARKER = "brollMarker";

export function nativeBrollMarkerAt(items: readonly NativeDeltaItem[], index: number): string | undefined {
  let at = 0;
  for (const item of items) {
    at += typeof item.insert === "string" ? item.insert.length : 1;
    if (index >= at) continue;
    const marker = item.attributes?.[NATIVE_BROLL_MARKER];
    return typeof marker === "string" && /^[a-z0-9]+-[a-z0-9]+$/.test(marker) ? marker : undefined;
  }
  return undefined;
}

// why: a line that still has its marker is there, whoever deleted another copy of it; a gap only spaces a label
function standingLine({ insert, attributes, folded }: NativeDeltaItem): string {
  const marker = attributes?.[NATIVE_BROLL_MARKER];
  return typeof insert === "string" && !folded && !attributes?.[NATIVE_BROLL_GAP] && typeof marker === "string" ? marker : "";
}

export function nativeBrollLineHeld(items: readonly NativeDeltaItem[], source: string): boolean {
  return items.some(item => standingLine(item) === source);
}

export function nativeBrollSource({ client, clock }: Y.ID): string {
  return `${client.toString(36)}-${clock.toString(36)}`;
}

const markerFormats = new WeakMap<Y.Doc, Map<number, Set<number>>>();

export function nativeBrollUndoFilter(doc: Y.Doc): (item: Y.Item) => boolean {
  const formats = markerFormats.get(doc) ?? new Map<number, Set<number>>();
  markerFormats.set(doc, formats);
  return ({ id }) => !formats.get(id.client)?.has(id.clock);
}

export function writeNativeBrollMarker(doc: Y.Doc, text: Y.Text, delimiter: number, marker: string, length: number): void {
  const formats = markerFormats.get(doc), client = doc.clientID;
  const first = formats ? nativeClock(doc) : 0;
  // why: the following space keeps the formatting span live while the delimiter is replaced; without one, the name's
  // whole first character carries it, since the gap that takes the space's place belongs to the label
  text.format(delimiter, length, { [NATIVE_BROLL_MARKER]: marker });
  if (!formats) return;
  const end = nativeClock(doc);
  const clocks = formats.get(client) ?? new Set<number>();
  formats.set(client, clocks);
  // why: keep only the delimiter's identity through Undo, including after another copy opens that state
  for (let clock = first; clock < end; clock++) clocks.add(clock);
}

interface Claim {
  readonly source: string;
  readonly state: "removed" | "unnamed" | "named";
  readonly lineRemoved?: "unnamed" | "named";
}

const NAME = nativeFieldKey("name");
export const NATIVE_BROLL_LINE_REMOVED = "brollLineRemoved";
const PRIORITY = { removed: 0, unnamed: 1, named: 2 } as const;

export function nativeBrollClaims(root: NativeRoots["shots"]): ReadonlyMap<string, Claim> {
  const claims = new Map<string, Claim>();
  for (const [id, record] of root) {
    if (!(record instanceof Y.Map)) continue;
    const source = record.get(NATIVE_BROLL_SOURCE);
    if (typeof source !== "string" || !source) continue;
    const name = decodeNativeValue(record.get(NAME))?.value, named = typeof name === "string" && name ? "named" : "unnamed";
    claims.set(id, { source, state: record.get("removed") === true ? "removed" : named,
      ...(record.get(NATIVE_BROLL_LINE_REMOVED) === true && { lineRemoved: named }) });
  }
  return claims;
}

interface RemovedLabel { readonly id: string; readonly priority: number }

const removedLines = new WeakMap<Claims, ReadonlyMap<string, readonly RemovedLabel[]>>();

export function nativeRemovedBrollLines(claims: Claims): ReadonlyMap<string, readonly RemovedLabel[]> {
  let lines = removedLines.get(claims);
  if (!lines) {
    const bySource = new Map<string, RemovedLabel[]>();
    for (const [id, { source, lineRemoved }] of claims) {
      if (lineRemoved) bySource.set(source, [...bySource.get(source) ?? [], { id, priority: PRIORITY[lineRemoved] }]);
    }
    removedLines.set(claims, lines = bySource);
  }
  return lines;
}

// why: a single label is read again only when a deleted line could hide it, so linking a line stays cheap
export function nativeBrollBeatsToReread(labels: ReadonlyMap<string, number>, before: Claims | undefined, now: Claims): readonly string[] {
  const all = !before || !sameNativeValue([...nativeRemovedBrollLines(before)], [...nativeRemovedBrollLines(now)]);
  return [...labels].flatMap(([beat, count]) => all || count > 1 ? [beat] : []);
}

// why: one line's records show under the lowest id, which must be the label's own and not a shot an undone close left
export function nativeBrollShotId(source: string, rest: string, claims: Claims): string {
  let prefix = `bs-visual-${source}-`;
  const kept = [...claims.keys()].filter(id => id.startsWith(prefix));
  while (kept.some(id => id <= prefix + rest)) prefix += "-";
  return prefix + rest;
}

export function nativeBrollMembers(claims: Claims): ReadonlyMap<string, readonly string[]> {
  const named = new Map<string, string[]>(), unnamed = new Map<string, string[]>();
  for (const [id, { source, state }] of claims) {
    if (state === "removed") continue;
    const members = state === "named" ? named : unnamed;
    members.set(source, [...members.get(source) ?? [], id]);
  }
  return new Map([...unnamed, ...named]);
}

export function nativeBrollClaimField(key: string): boolean {
  return key === NAME || key === NATIVE_BROLL_SOURCE || key === NATIVE_BROLL_LINE_REMOVED || key === "removed";
}

type StoredEmbed = Readonly<Record<string, unknown>>;

type Claims = ReturnType<typeof nativeBrollClaims>;

interface NativeBrollHidden {
  readonly embeds: ReadonlySet<StoredEmbed>;
  readonly gaps: ReadonlySet<string>;
}

export interface NativeBrollCellLayout {
  readonly objects: readonly StoredEmbed[];
  readonly embeds: readonly StoredEmbed[];
  claimFold?: { readonly claims: Claims; readonly standing: string; readonly hidden: NativeBrollHidden };
}

function hiddenByClaims(embeds: readonly StoredEmbed[], claims: Claims, standing: string): NativeBrollHidden {
  const winners = new Map<string, { id: string; priority: number; embed: StoredEmbed }>();
  const hidden = new Set<StoredEmbed>(), gaps = new Set<string>();
  const here = new Set(embeds.map(embed => embed.k)), lines = standing.split(","), removed = nativeRemovedBrollLines(claims);
  for (const embed of embeds) {
    const { k: id, [NATIVE_BROLL_SOURCE]: source } = embed;
    if (typeof id !== "string" || typeof source !== "string") continue;
    const stored = claims.get(id), priority = stored?.source === source ? PRIORITY[stored.state] : 0, winner = winners.get(source);
    // why: a co-writer's label for a line someone deleted belongs to that line, whichever of the two arrived first
    if (!lines.includes(source) && removed.get(source)?.some(other => !here.has(other.id) && other.priority >= priority)) {
      hidden.add(embed);
      gaps.add(id);
    } else if (!winner || priority > winner.priority || priority === winner.priority && id < winner.id) {
      if (winner) { hidden.add(winner.embed); gaps.add(winner.id); }
      winners.set(source, { id, priority, embed });
    } else {
      hidden.add(embed);
      gaps.add(id);
    }
  }
  return { embeds: hidden, gaps };
}

const NO_EMBEDS: readonly StoredEmbed[] = Object.freeze([]);

export function readNativeBrollLayout(items: readonly NativeDeltaItem[], previous?: NativeBrollCellLayout): NativeBrollCellLayout {
  const prior = previous?.objects ?? NO_EMBEDS;
  let count = 0, changed: StoredEmbed[] | undefined;
  for (const { insert } of items) {
    if (typeof insert === "string") continue;
    if (!changed && prior[count] !== insert) changed = prior.slice(0, count);
    changed?.push(insert);
    count++;
  }
  if (previous && !changed && count === prior.length) return previous;
  const objects = changed ?? (count ? prior.slice(0, count) : NO_EMBEDS);
  const embeds = objects.length ? objects.filter(embed => typeof embed[NATIVE_BROLL_SOURCE] === "string" &&
    typeof embed.k === "string" && typeof embed.label === "string") : NO_EMBEDS;
  return { objects, embeds };
}

export function projectNativeBrollCell(items: readonly NativeDeltaItem[], claims: Claims, layout: NativeBrollCellLayout): readonly NativeDeltaItem[] {
  if (!layout.embeds.length || layout.embeds.length < 2 && !nativeRemovedBrollLines(claims).size) return items;
  const standing = items.map(standingLine).filter(Boolean).join();
  if (layout.claimFold?.claims !== claims || layout.claimFold.standing !== standing) {
    layout.claimFold = { claims, standing, hidden: hiddenByClaims(layout.embeds, claims, standing) };
  }
  const { embeds, gaps } = layout.claimFold.hidden;
  if (!embeds.size) return items;
  return items.map(item => {
    const gap = item.attributes?.[NATIVE_BROLL_GAP];
    const folded = typeof item.insert === "string" ? typeof gap === "string" && gaps.has(gap) : embeds.has(item.insert);
    return folded ? { ...item, folded: true } : item;
  });
}
