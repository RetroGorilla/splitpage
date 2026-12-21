import { projectArchive } from "../../../core/document/archive.ts";
import * as Y from "yjs";
import { refsIn } from "../../../../shared/blob-policy.ts";
import { projectSharedGalleryFields } from "../../../core/collab/projection/fields.ts";
import { nativeGalleryGroups } from "./gallery-inventory.ts";
import { usesNativeGalleryItems, retainedGalleryPictures } from "./gallery-items.ts";
import { nativeGalleryView } from "./gallery-view.ts";
import { normalizeNativeGallery, readNativeGallery } from "./gallery.ts";
import { projectSharedJoinedFields } from "../../../core/collab/projection/joins.ts";
import { galleryJoinRefusal, rowSlots } from "../../../core/document/gallery.ts";
import type { GalleryJoinRefusal } from "../../../core/document/gallery.ts";
import type { DocumentShape } from "../../../core/document/validated.ts";
import { toHtml } from "../../../core/text/html.ts";
import type { Run } from "../../../core/text/runs.ts";
import { hideRemovedNativeCommentMarks, nativeBlockOf, nativeCellView, nativeItemLength, nativeRunsOf, nativeSeparatorItem, nativeStoredOffset, nativeUnitCounts, removedNativeCommentAnchors } from "./inline.ts";
import { NativeVisualSpans } from "./visual-spans.ts";
import type { NativeDeltaItem } from "./inline.ts";
import { isNativeSeparatorKey, NATIVE_JOIN, SPLIT_FROM, SPLIT_SOURCE, nativeJoinOf, nativeSeparatorOf, nativeSeparatorRetained, nativeSeparatorTags, storedNativeSeparator } from "./join-separators.ts";
import { readNativePackaging, readNativePackagingRecords } from "./packaging-records.ts";
import { compareNativeRankedIds } from "./rank.ts";
import { NativeRegistryLabels } from "./registry-labels.ts";
import { foldNativeBrollRecords, nativeShotLinePlan, nativeShotLinesChanged, projectNativeRegistries, projectNativeTags } from "./registry-projection.ts";
import { nativeBrollClaims, nativeBrollClaimField, projectNativeBrollCell, readNativeBrollLayout } from "./broll-claims.ts";
import type { NativeBrollCellLayout } from "./broll-claims.ts";
import { orderVisualPrefixes, visualPrefixOf, VISUAL_PREFIX } from "./visual-prefix.ts";
import type { NativeRejoinedPrefix } from "./visual-prefix.ts";
import { hasInlineJoins, originalBeatStart, readJoinedItem } from "./joined-text.ts";
import type { NativeRoots } from "./roots.ts";
import { NATIVE_SHOT_PROPS, OBSOLETE_SHOT_PROPS, nativeShotPropEntries } from "./shot-props.ts";
import {
  NATIVE_BEAT_FIELDS, NATIVE_FIELD_PREFIX, NATIVE_GALLERY_FIELDS, NATIVE_GALLERY_KEY, decodeNativeValue, deepFrozen,
  isNativeBeatExtra, isNativeBeatField, nativeFieldKey, nativeFieldName, nativeGalleryOf, sameNativeValue
} from "./values.ts";

type CommentCell = "visualText" | "audioText";
export type NativeNarrationSeams = readonly (readonly [start: number, end: number])[];

export type NativeOutlineEntry = { readonly kind: "heading"; readonly id: string; readonly name: string } | { readonly kind: "row"; readonly id: string };

export interface NativeJoinedRowPaint {
  readonly members: readonly string[];
  readonly seams: NativeNarrationSeams;
}

export interface NativeReadRow {
  readonly id: string;
  readonly members: readonly string[];
  readonly narration: readonly Run[];
  readonly visual: readonly Run[];
  readonly audioText: string;
  readonly visualText: string;
  readonly fields: Readonly<Record<string, unknown>>;
}

export interface NativeReadChanges {
  readonly rows: readonly string[];
  readonly gone: readonly string[];
  readonly headings: readonly string[];
  readonly outline: boolean;
}

export interface NativeReadBeat {
  readonly id: string;
  readonly row: string;
  readonly narration: readonly Run[];
  readonly visual: readonly Run[];
  readonly fields: Readonly<Record<string, unknown>>;
  readonly joined: Readonly<{ into: string; glue: string; visualGlue?: string }> | null;
}

export type NativeUnplacedReason = "no-order";

export interface NativeUnplacedSpan {
  readonly segment: string;
  readonly reason: NativeUnplacedReason;
  readonly length: number;
}

export type NativeProblemKind = "no-text" | "hidden-units" | "unknown-embed" | "unshown-marks" | "bad-value" | "bad-key" | "heading-without-row" | "join-not-read" | "missing-beat-record" | "missing-visual" | "missing-heading-record" | "missing-name" | "no-order" | "no-segment" | "joined-field-not-shown";

export interface NativeReaderProblem {
  readonly kind: NativeProblemKind;
  readonly where: string;
}

export interface NativeReaderCounts {
  readonly parses: number;
  readonly rowsBuilt: number;
  readonly structures: number;
}

export interface NativeSpanPlace {
  readonly segment: string;
  readonly span: number;
}

export interface NativeSpanContent {
  readonly rejoinedOwner?: string;
  readonly emptySource?: string;
  readonly prefixLead?: string;
  readonly prefixBase?: NativeDeltaItem;
  readonly key: string | null;
  readonly start: number;
  readonly end: number;
  readonly items: readonly NativeDeltaItem[];
}

export interface NativeNarrationPiece {
  readonly prefixBase?: NativeDeltaItem;
  readonly member: string;
  readonly text: Y.Text;
  readonly start: number;
  readonly items: readonly NativeDeltaItem[];
  readonly from: number;
  readonly until: number;
  readonly projectedFrom: number;
  readonly projectedTo: number;
  readonly empty?: { readonly beat: string; readonly place: NativeSpanPlace; readonly source: string };
}

export interface NativeRankedBlock {
  readonly kind: "beat" | "heading";
  readonly id: string;
  readonly head: string | null;
  readonly rank: string;
  readonly bound: string | null;
}

interface ParsedSpan extends NativeSpanContent { readonly content: string }

interface ParsedSegment {
  readonly hasText: boolean;
  readonly spans: readonly ParsedSpan[];
}

function markerOnly(span: ParsedSpan): boolean {
  // why: beat order determines separator visibility, so it cannot depend on the previous view.
  return span.items.every(item => item.beatStart !== undefined || item.separator !== undefined);
}

function prefixPlaceholder(span: ParsedSpan): boolean {
  // why: replacing a later separator leaves ordinary text before its end marker, still owned by the suffix.
  for (let index = span.items.length - 1; index >= 0; index--) {
    const item = span.items[index];
    if (!item) continue;
    if (typeof item.insert !== "string" && item.insert.joinEnd === true) return true;
    if (!item.beatStart && !item.separator) return false;
  }
  return true;
}

function samePlacement(left: ParsedSegment, right: ParsedSegment, inline: boolean): boolean {
  return left.hasText === right.hasText && left.spans.length === right.spans.length && left.spans.every((span, index) => {
    const other = right.spans[index];
    return other && span.key === other.key && span.prefixLead === other.prefixLead && span.rejoinedOwner === other.rejoinedOwner &&
      (!inline || markerOnly(span) === markerOnly(other) && prefixPlaceholder(span) === prefixPlaceholder(other));
  });
}

interface UnplacedRef extends NativeSpanPlace { readonly reason: NativeUnplacedReason }
interface StoredBlock { readonly kind: "b" | "h"; readonly id: string; readonly shown: boolean; readonly spans: NativeSpanPlace[] }
interface PreviewBeat { readonly id: string; readonly fields: ReadonlyMap<string, unknown> }
interface RankedBlock { readonly block: StoredBlock; readonly rank: string; readonly bound: string | null; readonly index: number }
type DeepListener = (events: Y.YEvent<Y.AbstractType<unknown>>[]) => void;
export type NativeWatch = <Event>(type: Y.AbstractType<Event>, listener: DeepListener) => () => void;
type Problems = NativeReaderProblem[] | null;
type Registries = Pick<DocumentShape, "people" | "productionTags" | "brollShots">;

const META_FIELDS = ["docId", "schema", "wordsPerMinute", "targetSeconds"];
const PRIMARY_GALLERY_FIELDS = { imageRef: "imageRef", imageName: "name", imageAnnotation: "annotation", imageLinks: "links" };

function fieldBag(value: unknown): value is Readonly<Record<string, unknown>> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function galleryLink(value: unknown): value is Readonly<Record<string, unknown>> {
  return fieldBag(value) && (typeof value.href === "string" && !!value.href
    || (!value.href && typeof value.name === "string" && (value.size == null || typeof value.size === "number")));
}

function gallerySlots(fields: Readonly<Record<string, unknown>>): { readonly path: string; readonly slot: Readonly<Record<string, unknown>> }[] {
  const primary = Object.fromEntries(Object.entries(PRIMARY_GALLERY_FIELDS).flatMap(([key, name]) =>
    Object.hasOwn(fields, key) && (key !== "imageRef" || fields[key] != null) ? [[name, fields[key]]] : []));
  const slots = Object.keys(primary).length ? [{ path: "image", slot: primary }] : [];
  const more = fields.moreImages;
  if (Array.isArray(more)) more.forEach((value: unknown, index) => {
    if (fieldBag(value)) slots.push({ path: "moreImages/" + index, slot: value });
  });
  return slots;
}

function projectJoinedFields(root: Record<string, unknown>, members: readonly { id: string; fields: Record<string, unknown> }[]) {
  const galleries = members.map(member => gallerySlots(member.fields));
  const records = galleries.flatMap((slots, member) => slots.map(({ slot }, index) => {
    const { links, ...picture } = slot;
    return { key: String(index).padStart(10, "0"), fields: {
      beat: members[member]?.id, picture, links: Array.isArray(links) ? links.filter(galleryLink).map(fields => ({ fields })) : []
    } };
  }));
  return { ...projectSharedJoinedFields(root, members.map(member => ({ ...member.fields, id: member.id })), records), galleries };
}

function gallerySlotShown(source: Readonly<Record<string, unknown>>, output: Readonly<Record<string, unknown>>): boolean {
  return Object.entries(source).every(([key, value]) => {
    if (key !== "links" || !Array.isArray(value)) return sameNativeValue(value, output[key]);
    const links = Array.isArray(output.links) ? output.links : [];
    return value.every((link: unknown) => fieldBag(link) && links.some((shown: unknown) => fieldBag(shown)
      && Object.entries(link).every(([name, field]) => sameNativeValue(field, shown[name]))));
  });
}

export function nativeSegmentSpans(segment: unknown, active?: ReadonlyMap<string, string>): NativeSpanContent[] | null {
  if (!(segment instanceof Y.Map)) return null;
  const text = segment.get("text");
  if (!(text instanceof Y.Text)) return null;
  const inline = hasInlineJoins(text.doc);
  const spans: { key: string | null; start: number; end: number; items: NativeDeltaItem[]; emptySource?: string;
    prefixLead?: string; prefixBase?: NativeDeltaItem; rejoinedOwner?: string }[] = [];
  let current: typeof spans[number] = { key: nativeBlockOf(segment.get("head")), start: 0, end: 0, items: [] }, index = 0;
  let carried: unknown;
  spans.push(current);
  const delta = text.toDelta() as NativeDeltaItem[];
  let permanent: Set<string> | undefined;
  for (const item of delta) {
    const boundary = typeof item.insert === "string" ? null : nativeBlockOf(item.insert);
    if (inline && boundary && typeof item.insert !== "string" && item.insert.leadOnly === true) {
      // why: Undo of the original Visual can leave the peer's split in place without that Visual.
      permanent ??= new Set(delta.flatMap(({ insert }) => {
        const key = typeof insert !== "string" && !insert.leadOnly && nativeBlockOf(insert);
        return key ? [key] : [];
      }));
      if (!permanent.has(boundary)) {
        current.items.push({ ...item, folded: true });
        current.end = ++index;
        continue;
      }
    }
    index += nativeItemLength(item);
    if (boundary) {
      if (inline && typeof item.insert !== "string" && typeof item.insert.b === "string") {
        const owner = item.insert.prefixOwner, source = item.insert.carriedFrom;
        let slot = -1;
        const joined = typeof owner === "string" || typeof source === "string"
          ? current.items.findLastIndex(part => typeof part.insert !== "string" && part.insert.joinEnd === true) : -1;
        if (typeof owner === "string") {
          const end = current.items[joined];
          if (end && originalBeatStart(text, end, owner)) current.rejoinedOwner = owner;
          const original = current.key === "b:" + owner;
          const marker = current.items.findLastIndex(part => part.beatStart === owner);
          slot = original ? marker + 1 : marker;
          const base = current.items[marker];
          if (base && (original || current.emptySource === owner)) {
            if (original) current.prefixBase = base;
            // why: a concurrent insertion may fall before the replacement marker at the same selected start.
            const prefix = item.insert.b;
            const word = current.items.findIndex((part, index) => index > joined && !part.beatStart &&
              (!part.separator || part.separatorBeat === prefix));
            if (word >= 0 && word < marker) slot = word;
          }
        } else if (typeof source === "string" && current.key === "b:" + source) {
          // why: the lower member's concurrent rejoin can precede the split boundary in storage.
          const end = current.items.length - 1;
          if (current.items[end]?.beatStart === source) {
            let begin = end;
            while (begin > joined + 1 && current.items[begin - 1]?.separatorBeat === source) begin--;
            if (begin < end) slot = begin;
          }
          const base = current.items.find(part => part.beatStart === source);
          if (base) current.prefixBase = base;
        }
        if (slot >= 0 && slot < current.items.length) {
          const items = current.items.splice(slot), end = current.end;
          for (const part of items) current.end -= nativeItemLength(part);
          const base = current.prefixBase;
          spans.push({ key: null, start: current.end, end, items, prefixLead: item.insert.b,
            ...(base && items.includes(base) && { prefixBase: base }) });
        }
      }
      carried = typeof item.insert !== "string" && item.insert.carriedJoins;
      const source = typeof item.insert !== "string" && item.insert.emptySource;
      current = { key: boundary, start: index, end: index, items: [], ...(typeof source === "string" && { emptySource: source }) };
      spans.push(current);
    }
    else {
      if (inline && text.doc) readJoinedItem(current.items, item, text.doc, active, carried);
      else current.items.push(item);
      current.end = index;
    }
  }
  return spans;
}

function parseSegment(segment: unknown, active: ReadonlyMap<string, string>): ParsedSegment {
  const spans = nativeSegmentSpans(segment, active);
  if (!spans) return { hasText: false, spans: [] };
  return { hasText: true, spans: spans.map(span => ({ ...span, content: JSON.stringify(span.items) })) };
}

function decoded(record: Y.Map<unknown>, key: string, where: string, problems: Problems): { readonly value: unknown } | null {
  if (!record.has(key)) return null;
  const value = decodeNativeValue(record.get(key));
  if (!value) problems?.push({ kind: "bad-value", where: where + "/" + key });
  return value;
}

function beatExtraEntries(record: Y.Map<unknown>, where: string, problems: Problems,
  gallery?: Readonly<Record<string, unknown>>, items = false): [string, unknown][] {
  const entries: [string, unknown][] = [];
  if (gallery) for (const entry of Object.entries(gallery)) entries.push(entry);
  record.forEach((stored, key) => {
    if (key === "rank" || key === NATIVE_JOIN || isNativeSeparatorKey(key) || isNativeBeatField(key)) return;
    // why: restoring a pre-upgrade snapshot keeps newer beat records even while the temporary copy has the old format.
    if (key === VISUAL_PREFIX || key === SPLIT_FROM || key === SPLIT_SOURCE) return;
    if (items && key.startsWith("g:")) return;
    if (key === NATIVE_GALLERY_KEY) {
      if (items) { problems?.push({ kind: "bad-key", where: where + "/" + key }); return; }
      if (gallery) return;
      const value = readNativeGallery(stored);
      if (value) for (const entry of Object.entries(value)) entries.push(entry);
      else problems?.push({ kind: "bad-value", where: where + "/" + key });
      return;
    }
    const name = nativeFieldName(key);
    if (name === null || !isNativeBeatExtra(name) || nativeFieldKey(name) !== key) {
      problems?.push({ kind: "bad-key", where: where + "/" + key });
      return;
    }
    const value = decodeNativeValue(stored);
    if (value) entries.push([name, value.value]);
    else problems?.push({ kind: "bad-value", where: where + "/" + key });
  });
  if (entries.length > 1) entries.sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
  return entries;
}

function fileFieldEntries(record: Y.Map<unknown>, where: string, problems: Problems, skip?: string): [string, unknown][] {
  const entries: [string, unknown][] = [];
  for (const key of [...record.keys()].sort()) {
    if (!key.startsWith(NATIVE_FIELD_PREFIX)) continue;
    const name = nativeFieldName(key);
    if (name === null) { problems?.push({ kind: "bad-key", where: where + "/" + key }); continue; }
    if (name === skip) continue;
    const value = decoded(record, key, where, problems);
    if (value) entries.push([name, value.value]);
  }
  return entries;
}

function fileFields(record: Y.Map<unknown>, where: string, problems: Problems): Record<string, unknown> {
  return Object.fromEntries(fileFieldEntries(record, where, problems));
}

function namedFields(record: Y.Map<unknown>, names: readonly string[], where: string, problems: Problems): [string, unknown][] {
  const entries: [string, unknown][] = [];
  for (const name of names) { const value = decoded(record, name, where, problems); if (value) entries.push([name, value.value]); }
  return entries;
}

function metaFields(record: Y.Map<unknown>, problems: Problems): Record<string, unknown> {
  const entries = namedFields(record, META_FIELDS, "meta", problems), extra = decoded(record, "extra", "meta", problems);
  if (extra) {
    if (fieldBag(extra.value)) {
      for (const entry of Object.entries(extra.value)) entries.push(entry);
    }
    else problems?.push({ kind: "bad-value", where: "meta/extra" });
  }
  return Object.fromEntries(entries);
}

function rankOf(record: unknown): string | null {
  const rank = record instanceof Y.Map ? record.get("rank") : undefined;
  return typeof rank === "string" ? rank : null;
}

function byRank(map: Y.Map<Y.Map<unknown>>): [string, Y.Map<unknown>][] {
  const entries = [...map].filter((entry): entry is [string, Y.Map<unknown>] => entry[1] instanceof Y.Map);
  return entries.sort(([leftId, left], [rightId, right]) => compareNativeRankedIds(leftId, rankOf(left), rightId, rankOf(right)));
}

function visibleRecords(root: Y.Map<Y.Map<unknown>>, name: string, problems: Problems): Record<string, unknown>[] {
  return byRank(root).filter(([, record]) => record.get("removed") !== true)
    .map(([id, record]) => {
      const where = name + "/" + id;
      if (name === "shots") {
        const fields = Object.fromEntries(fileFieldEntries(record, where, problems, NATIVE_SHOT_PROPS));
        const map = record.get(NATIVE_SHOT_PROPS);
        const entries = map instanceof Y.Map ? nativeShotPropEntries(map, problems
          ? key => { problems.push({ kind: "bad-value", where: where + "/" + NATIVE_SHOT_PROPS + "/" + key }); } : undefined) : null;
        if (problems && (!entries || record.has(OBSOLETE_SHOT_PROPS))) problems.push({ kind: "bad-value", where: where + "/" + NATIVE_SHOT_PROPS });
        return { ...fields, id, props: entries?.filter(entry => !entry.removed).map(entry => entry.prop) ?? [] };
      }
      return { ...fileFields(record, where, problems), id };
    });
}

// why: a run's shape is known, so it is frozen field by field instead of by a walk over every value
function frozenRuns(runs: Run[]): readonly Run[] {
  for (const run of runs) {
    const marks = run.marks;
    if (marks.cmt) Object.freeze(marks.cmt);
    if (marks.innerTags) Object.freeze(marks.innerTags);
    Object.freeze(marks);
    if (run.atom === "image") deepFrozen(run.ref);
    Object.freeze(run);
  }
  return Object.freeze(runs);
}

interface RowMember {
  readonly id: string;
  readonly glue: string;
  readonly visualGlue: string;
  readonly keepGlue?: boolean;
  readonly keepVisualGlue?: boolean;
  readonly glueTags?: readonly string[];
  readonly visualGlueTags?: readonly string[];
}

export interface NativeProjectedSeam {
  readonly member: string;
  readonly start: number;
  readonly end: number;
  readonly glue: string;
  readonly attributes?: NativeDeltaItem["attributes"];
}

type SeamEntry = Omit<NativeProjectedSeam, "start" | "end">;
export interface NativeRemovedHeading { readonly id: string; readonly name: string }

function sameSpans(left: readonly NativeSpanPlace[], right: readonly NativeSpanPlace[] | undefined): boolean {
  return left.length === right?.length && left.every((ref, at) => ref.segment === right[at]?.segment && ref.span === right[at]?.span);
}

const EMPTY_SPANS: readonly NativeSpanPlace[] = Object.freeze([]);

export class NativeScriptReader {
  private readonly roots: NativeRoots;
  private readonly parsed = new Map<string, ParsedSegment>();
  private readonly dirtySegments = new Set<string>();
  private readonly dirtyBeats = new Set<string>();
  private readonly dirtyHeadings = new Set<string>();
  private memberFields = new Map<string, Record<string, unknown>>();
  private itemFields = new Map<string, Record<string, unknown>>();
  private readonly itemPictures = new Set<string>();
  private readonly invalidGalleries = new Set<string>();
  private galleriesChanged = false;
  private structural = true;
  private closed = false;
  private outlineEntries: readonly NativeOutlineEntry[] = Object.freeze([]);
  private readonly headingIndex = new Map<string, number>();
  private places = new Map<string, NativeSpanPlace>();
  private headingPlaces = new Map<string, NativeSpanPlace>();
  private candidates: UnplacedRef[] = [];
  private archiveLayout: { entries: readonly NativeOutlineEntry[]; visible: string[]; archivedBeats: unknown; sections?: unknown } | undefined;
  private readonly rowCache = new Map<string, NativeReadRow>();
  private pictureRefsByRow?: WeakMap<NativeReadRow, readonly string[]>;
  private readonly joinedPaint = new Map<string, NativeJoinedRowPaint>();
  private readonly narrationSeamsByRow = new Map<string, readonly NativeProjectedSeam[]>();
  private readonly visualSeamsByRow = new Map<string, readonly NativeProjectedSeam[]>();
  private registryCache: { readonly records: Registries;
    readonly groups: ReadonlyMap<string, readonly string[]>;
    readonly shotAlternatives: ReturnType<typeof projectNativeRegistries>["shotAlternatives"] } | null = null;
  private tagProjection: ReturnType<typeof projectNativeTags> | null = null;
  private registryLabels: NativeRegistryLabels | undefined;
  private shotLines: { readonly plan: ReturnType<typeof nativeShotLinePlan>; readonly seeded: ReadonlySet<string> } | undefined;
  private closeClaims: ReturnType<typeof nativeBrollClaims> | undefined;
  private shotFold?: ReturnType<typeof foldNativeBrollRecords> | undefined;
  private readonly visualSpans = new NativeVisualSpans();
  private readonly dirtyVisuals: Set<string>;
  private readonly visualLayouts = new WeakMap<Y.Text, NativeBrollCellLayout>();
  private readonly visualClaimRows = new Set<string>();
  private removedCommentAnchors?: ReadonlySet<string>;
  private readonly anchorsByRow = new Map<string, Set<string>>();
  private readonly rowsByAnchor = new Map<string, Map<string, CommentCell>>();
  private narration = new Map<string, readonly NativeSpanPlace[]>();
  private readonly builtNarration = new Map<string, string>();
  private readonly movedSegments = new Set<string>();
  private spanOwners = new Map<string, string[]>();
  private groups = new Map<string, RowMember[]>();
  private groupHeads = new Map<string, string>();
  // why: a stored join can outlive the adjacency that made it effective
  private readonly removedJoins = new Map<string, { readonly row: string; readonly previous: string }>();
  private storedBlocks: readonly StoredBlock[] = [];
  private rankedBlocks: readonly RankedBlock[] = [];
  private removedHeadings: readonly string[] = [];
  private structuralProblems: NativeReaderProblem[] = [];
  private stray: string | null = null;
  private readonly pendingRows = new Set<string>();
  private readonly pendingGone = new Set<string>();
  private noticeBeats: Set<string> | null = null;
  private noticeLayout = false;
  private readonly pendingHeadings = new Set<string>();
  private pendingOutline = false;
  private readonly detach: (() => void)[] = [];
  private inlineJoins = new Map<string, string>();
  private prefixJoins = new Map<string, string>();
  private rejoined = new Map<string, NativeRejoinedPrefix>();
  private parses = 0;
  private rowsBuilt = 0;
  private structures = 0;

  constructor(roots: NativeRoots, watch: NativeWatch) {
    this.roots = roots;
    this.dirtyVisuals = new Set(roots.visuals.keys());
    const observe = <Event>(type: Y.AbstractType<Event>, listener: DeepListener): void => { this.detach.push(watch(type, listener)); };
    observe(roots.segments, events => {
      for (const event of events) {
        const [segment] = event.path;
        if (typeof segment === "string") { this.dirtySegments.add(segment); if (event.path.length === 1) this.structural = true; }
        else for (const key of event.keys.keys()) { this.dirtySegments.add(key); this.structural = true; }
      }
    });
    observe(roots.order, () => { this.structural = true; });
    observe(roots.meta, events => {
      if (events.some(event => event.keys.has("format"))) this.structural = true;
    });
    observe(roots.beats, events => {
      for (const event of events) {
        const [beat] = event.path;
        if (typeof beat !== "string") { this.structural = true; for (const key of event.keys.keys()) this.dirtyBeats.add(key); continue; }
        this.dirtyBeats.add(beat);
        if ([...event.keys.keys()].some(key => key.startsWith("g:"))) this.galleriesChanged = true;
        if (event.path.length === 1 && (event.keys.has("rank") || event.keys.has(SPLIT_FROM) || event.keys.has(SPLIT_SOURCE)
          || event.keys.has(VISUAL_PREFIX) || event.keys.has(NATIVE_JOIN)
          || [...event.keys.keys()].some(isNativeSeparatorKey))) this.structural = true;
      }
    });
    observe(roots.visuals, events => {
      for (const event of events) {
        const [beat] = event.path;
        if (typeof beat === "string") this.dirtyVisuals.add(beat);
        else {
          this.structural = true;
          for (const key of event.keys.keys()) this.dirtyVisuals.add(key);
        }
      }
    });
    observe(roots.headings, () => { this.structural = true; });
    observe(roots.names, events => {
      for (const event of events) {
        const [heading] = event.path;
        if (typeof heading === "string") this.dirtyHeadings.add(heading); else this.structural = true;
      }
    });
    observe(roots.edited, events => { for (const event of events) for (const key of event.keys.keys()) this.dirtyBeats.add(key); });
    observe(roots.comments, events => {
      const before = this.removedCommentAnchors;
      if (!before || !events.some(event => event.path.length === 0 || event.path.length === 1 &&
        (event.keys.has("removed") || event.keys.has(nativeFieldKey("anchorId"))))) return;
      const after = removedNativeCommentAnchors(roots.comments);
      this.removedCommentAnchors = after;
      for (const anchor of new Set([...before, ...after])) {
        if (before.has(anchor) === after.has(anchor)) continue;
        for (const row of this.rowsByAnchor.get(anchor)?.keys() ?? []) this.dirtyBeats.add(row);
      }
    });
    const invalidateTags = () => { this.registryCache = null; this.tagProjection = null; this.shotFold = undefined; };
    for (const root of [roots.people, roots.tags]) observe(root, invalidateTags);
    observe(roots.tagKeys, invalidateTags);
    observe(roots.shots, events => {
      this.registryCache = null;
      this.shotFold = undefined;
      this.shotLines = undefined;
      if (!events.some(event => event.path.length === 0 || event.path.length === 1 && [...event.keys.keys()].some(nativeBrollClaimField))) return;
      this.closeClaims = undefined;
      for (const beat of this.visualClaimRows) this.dirtyVisuals.add(beat);
    });
  }

  close(): void {
    this.closed = true;
    for (const stop of this.detach.splice(0)) stop();
  }

  isClosed(): boolean {
    return this.closed;
  }

  counts(): NativeReaderCounts {
    return Object.freeze({ parses: this.parses, rowsBuilt: this.rowsBuilt, structures: this.structures });
  }

  refresh(): NativeReadChanges {
    this.sync();
    const changes = Object.freeze({
      rows: Object.freeze([...this.pendingRows]), gone: Object.freeze([...this.pendingGone]),
      headings: Object.freeze([...this.pendingHeadings]), outline: this.pendingOutline
    });
    this.pendingRows.clear(); this.pendingGone.clear(); this.pendingHeadings.clear(); this.pendingOutline = false;
    return changes;
  }

  refreshNotice(): { beats: readonly string[]; layout: boolean } {
    this.noticeBeats ??= new Set();
    this.refresh();
    const changes = { beats: [...this.noticeBeats], layout: this.noticeLayout };
    this.noticeBeats.clear();
    this.noticeLayout = false;
    return changes;
  }

  private refreshGalleries(): void {
    const previous = this.itemFields, next = new Map<string, Record<string, unknown>>();
    const saved = new Map<string, Record<string, unknown>>();
    this.invalidGalleries.clear();
    this.itemPictures.clear();
    if (usesNativeGalleryItems(this.roots.meta)) {
      for (const record of this.roots.beats.values()) {
        if (record instanceof Y.Map) for (const hash of retainedGalleryPictures(record)) this.itemPictures.add(hash);
      }
      const { rows, members } = nativeGalleryGroups(this.roots.beats, this.groupHeads);
      for (const [id, { fields }] of rows) {
        const tiles = nativeGalleryView(id, fields, () => this.invalidGalleries.add(id));
        if (!tiles) this.invalidGalleries.add(id);
        else if (tiles.length) next.set(id, projectSharedGalleryFields({ imageRef: null }, tiles.map(({ item }) => ({ ...item }))));
      }
      if (members) for (const [id, { fields }] of members) {
        if ((this.groups.get(this.groupHeads.get(id) ?? "")?.length ?? 0) < 2) continue;
        const tiles = nativeGalleryView(id, fields);
        if (tiles?.length) saved.set(id, projectSharedGalleryFields({ imageRef: null }, tiles.map(({ item }) => ({ ...item }))));
      }
    }
    for (const id of new Set([...this.memberFields.keys(), ...saved.keys()])) {
      if (!sameNativeValue(this.memberFields.get(id), saved.get(id))) this.dirtyBeats.add(id);
    }
    this.memberFields = saved;
    for (const id of new Set([...previous.keys(), ...next.keys()])) {
      if (!sameNativeValue(previous.get(id), next.get(id))) this.dirtyBeats.add(id);
    }
    this.itemFields = next;
    this.galleriesChanged = false;
  }

  private sync(): void {
    if (this.closed) throw new Error("The script reader is closed");
    if (this.dirtyVisuals.size) {
      for (const beat of this.dirtyVisuals) this.parseVisual(beat);
      this.dirtyVisuals.clear();
    }
    if (!this.structural && !this.dirtySegments.size && !this.dirtyBeats.size && !this.dirtyHeadings.size) return;
    this.reparse();
    const refresh = this.structural || this.galleriesChanged;
    if (this.structural) {
      this.registryCache = null;
      this.registryLabels = undefined;
      this.shotLines = undefined;
      this.restructure();
    }
    if (refresh) this.refreshGalleries();
    const dirtyRows = new Set<string>();
    for (const beat of this.dirtyBeats) {
      this.noticeBeats?.add(beat);
      const head = this.groupHeads.get(beat);
      if (head !== undefined) dirtyRows.add(head);
    }
    for (const id of dirtyRows) {
      const previous = this.rowCache.get(id), row = this.buildRow(id);
      if (this.registryLabels?.update(row, previous)) this.registryCache = null;
      if (this.shotLines && previous && nativeShotLinesChanged(this.shotLines.seeded, previous, row, this.brollClaims())) {
        this.registryCache = null;
        this.shotLines = undefined;
      }
      if (row.fields.beatArchived === true || previous?.fields.beatArchived === true) this.archiveLayout = undefined;
      this.rowCache.set(id, row);
      if (!previous || JSON.stringify(previous) !== JSON.stringify(row)) {
        this.pendingGone.delete(id); this.pendingRows.add(id);
      }
    }
    for (const id of this.dirtyHeadings) {
      const index = this.headingIndex.get(id), entry = index === undefined ? undefined : this.outlineEntries[index];
      if (index === undefined || entry?.kind !== "heading") continue;
      const name = this.nameOf(id);
      if (name === entry.name) continue;
      this.outlineEntries = Object.freeze(this.outlineEntries.map((value, at) => at === index ? Object.freeze({ kind: "heading" as const, id, name }) : value));
      this.pendingHeadings.add(id);
    }
    this.dirtyBeats.clear(); this.dirtyHeadings.clear();
  }

  private reparse(): void {
    for (const key of this.dirtySegments) {
      const old = this.parsed.get(key), record = this.roots.segments.get(key);
      if (record === undefined) {
        if (this.parsed.delete(key)) this.structural = true;
        continue;
      }
      const next = parseSegment(record, this.inlineJoins);
      this.parses++;
      this.parsed.set(key, next);
      if (!old || !samePlacement(old, next, hasInlineJoins(this.roots.meta.doc))) {
        this.structural = true;
        this.movedSegments.add(key);
        continue;
      }
      const owners = this.spanOwners.get(key);
      next.spans.forEach((span, index) => {
        if (span.content === old?.spans[index]?.content) return;
        const owner = owners?.[index];
        if (owner !== undefined) this.dirtyBeats.add(owner);
      });
      if (this.stray !== null && owners?.includes(this.stray)) this.structural = true;
    }
    this.dirtySegments.clear();
  }

  private segment(key: string): ParsedSegment | null {
    const cached = this.parsed.get(key);
    if (cached) return cached;
    const record = this.roots.segments.get(key);
    if (record === undefined) return null;
    const parsed = parseSegment(record, this.inlineJoins);
    this.parses++;
    this.parsed.set(key, parsed);
    return parsed;
  }

  private layout(ordered: ReadonlySet<string>, segmentAt: (key: string) => ParsedSegment | null, newKey?: string) {
    const seen = new Set<string>(), blocks: StoredBlock[] = [], places = new Map<string, NativeSpanPlace>();
    const top: NativeSpanPlace[] = [], problems: NativeReaderProblem[] = [], headingPlaces = new Map<string, NativeSpanPlace>();
    const positions = new Map<string, number>();
    let previousBeat: StoredBlock | undefined;
    for (const segment of ordered) {
      positions.set(segment, positions.size);
      const parsed = segmentAt(segment);
      if (!parsed) { problems.push({ kind: "no-segment", where: "segments/" + segment }); continue; }
      const leading: NativeSpanPlace[] = [];
      let previous: StoredBlock | undefined, firstBeat: StoredBlock | undefined, lastBeat = previousBeat;
      parsed.spans.forEach((span, index) => {
        const ref = Object.freeze({ segment, span: index }), key = span.key;
        if (key === null || seen.has(key)) { (previous?.spans ?? leading).push(ref); return; }
        seen.add(key);
        const kind = key.startsWith("h:") ? "h" : "b", id = key.slice(2);
        if (kind === "b") {
          const hasRecord = key === newKey || this.roots.beats.get(id) instanceof Y.Map;
          const hasVisual = key === newKey || this.roots.visuals.get(id) instanceof Y.Text;
          if (!hasRecord) problems.push({ kind: "missing-beat-record", where: "beats/" + id });
          if (!hasVisual) problems.push({ kind: "missing-visual", where: "visuals/" + id });
          if (!hasRecord || !hasVisual) { (previous?.spans ?? leading).push(ref); return; }
          places.set(id, ref);
          // why: letters typed at the start before a peer's Visual arrived belong with that Visual.
          const prior = previous?.spans ?? leading, lead = prior.at(-1);
          const displaced = lead && lead.segment === segment && parsed.spans[lead.span]?.prefixLead === id;
          if (displaced) prior.pop();
          previous = { kind, id, shown: true, spans: displaced && lead ? [lead, ref] : [ref] };
          firstBeat ??= previous;
          lastBeat = previous;
        } else if (key === newKey) {
          previous = { kind, id, shown: true, spans: [ref] };
        } else {
          const record = this.roots.headings.get(id), hasName = this.roots.names.get(id) instanceof Y.Text;
          if (!(record instanceof Y.Map)) problems.push({ kind: "missing-heading-record", where: "headings/" + id });
          if (!hasName) problems.push({ kind: "missing-name", where: "names/" + id });
          if (record instanceof Y.Map && hasName) headingPlaces.set(id, ref);
          previous = { kind, id, shown: record instanceof Y.Map && hasName && record.get("removed") !== true, spans: [ref] };
        }
        blocks.push(previous);
      });
      const destination = firstBeat?.spans ?? previousBeat?.spans ?? top;
      for (const span of leading) destination.push(span);
      previousBeat = lastBeat;
    }
    const below: (StoredBlock | undefined)[] = [];
    let nextBeat: StoredBlock | undefined;
    for (let at = blocks.length - 1; at >= 0; at--) {
      below[at] = nextBeat;
      if (blocks[at]?.kind === "b") nextBeat = blocks[at];
    }
    if (nextBeat) for (const span of top) nextBeat.spans.push(span);
    previousBeat = undefined;
    for (const [at, block] of blocks.entries()) {
      if (block.kind === "b") { previousBeat = block; continue; }
      const next = blocks[at + 1];
      const owner = next?.kind === "b" ? next : previousBeat ?? below[at];
      const destination = owner?.spans ?? top;
      for (const span of block.spans) destination.push(span);
    }
    return { seen, blocks, places, top, problems, headingPlaces, positions };
  }

  private restructure(): void {
    this.structures++;
    const ordered = new Set(this.roots.order.toArray().filter((key): key is string => typeof key === "string"));
    const { seen, blocks, places, top, problems, headingPlaces, positions } = this.layout(ordered, key => this.segment(key));
    this.stray = null;
    if (!places.size && top.length) {
      let id = "~stray";
      while (seen.has("b:" + id) || this.roots.beats.has(id) || this.roots.visuals.has(id)) id += "~";
      this.stray = id;
    }
    const narration = new Map<string, readonly NativeSpanPlace[]>(), owners = new Map<string, string[]>();
    const assign = (id: string, spans: NativeSpanPlace[]): void => {
      if (spans.length > 1) spans.sort((a, b) => (positions.get(a.segment) ?? 0) - (positions.get(b.segment) ?? 0) || a.span - b.span);
      if ((!sameSpans(spans, this.narration.get(id)) || spans.some(ref => this.movedSegments.has(ref.segment)))
        && this.narrationContent(spans) !== this.builtNarration.get(id)) this.dirtyBeats.add(id);
      narration.set(id, Object.freeze(spans));
      for (const ref of spans) {
        const refs = owners.get(ref.segment) ?? [];
        refs[ref.span] = id;
        owners.set(ref.segment, refs);
      }
    };
    for (const block of blocks) if (block.kind === "b") assign(block.id, block.spans);
    if (this.stray !== null) assign(this.stray, top);
    for (const id of this.narration.keys()) if (!narration.has(id)) this.builtNarration.delete(id);
    this.movedSegments.clear();
    this.places = places;
    this.headingPlaces = headingPlaces;
    this.narration = narration;
    this.spanOwners = owners;
    this.structuralProblems = problems;
    this.candidates = [];
    for (const key of [...this.roots.segments.keys()].sort()) {
      if (!ordered.has(key)) this.segment(key)?.spans.forEach((_, index) => { this.candidates.push({ segment: key, span: index, reason: "no-order" }); });
    }
    this.storedBlocks = blocks;
    const projected = this.ranked(blocks);
    this.rankedBlocks = projected.rows;
    this.prefixJoins = projected.joinedAfter;
    this.rejoined = projected.rejoined;
    this.updateOutline(this.rankedBlocks, blocks);
    this.structural = false;
  }

  private refreshInlineJoins(groups: ReadonlyMap<string, RowMember[]>, heads: ReadonlyMap<string, string>): void {
    const next = new Map<string, string>();
    for (const group of groups.values()) for (const [index, member] of group.entries()) {
      if (!index) continue;
      const join = nativeJoinOf(this.roots.beats.get(member.id));
      if (!join?.inline || !join.occurrence) continue;
      if (join.afterBeat && heads.get(join.afterBeat) !== heads.get(member.id) &&
          !group.slice(0, index).some(({ id }) => this.narration.get(id)?.some(ref => {
            const span = this.spanAt(ref);
            return span && !markerOnly(span);
          }))) continue;
      next.set(member.id, join.occurrence);
    }
    if (this.inlineJoins.size === next.size && [...next].every(([key, value]) => this.inlineJoins.get(key) === value)) return;
    this.inlineJoins = next;
    for (const [key, segment] of this.parsed) {
      if (!segment.spans.some(span => span.items.some(item => item.separator))) continue;
      this.parsed.set(key, parseSegment(this.roots.segments.get(key), next));
      for (const id of this.spanOwners.get(key) ?? []) if (id) this.dirtyBeats.add(id);
    }
  }

  private updateOutline(ranked: readonly RankedBlock[], stored: readonly StoredBlock[]): void {
    const outline: NativeOutlineEntry[] = [], groups = new Map<string, RowMember[]>(), heads = new Map<string, string>();
    const start = (id: string): RowMember[] => {
      outline.push(Object.freeze({ kind: "row", id }));
      const group = [{ id, glue: "", visualGlue: "" }];
      groups.set(id, group);
      heads.set(id, id);
      return group;
    };
    const stray = this.stray;
    if (stray !== null && this.narration.get(stray)?.some(ref => (this.spanAt(ref)?.items.length ?? 0) > 0)) start(stray);
    let previous: RowMember[] | undefined;
    for (const { block } of ranked) {
      const id = block.id;
      if (block.kind === "h") {
        outline.push(Object.freeze({ kind: "heading", id, name: this.nameOf(id) }));
        previous = undefined;
        continue;
      }
      this.removedJoins.delete(id);
      const record = this.roots.beats.get(id), joined = nativeJoinOf(record), head = previous?.[0];
      const above = previous?.at(-1)?.id;
      const prior = above && this.roots.beats.get(above);
      let sameSplit = !!joined?.tailOf && !!prior && prior.get(SPLIT_FROM) === joined.tailOf;
      // why: a split at the parent's rank can end in its own tail directly above a displaced one.
      // When the latter's head moved above the parent, joining it here would absorb a separate row.
      if (sameSplit && joined?.tailOf && head && prior && head.id !== joined.tailOf &&
          heads.get(joined.into) === joined.into && nativeJoinOf(prior)?.into === head.id) {
        const parent = rankOf(this.roots.beats.get(joined.tailOf)), moved = rankOf(this.roots.beats.get(joined.into));
        const end = rankOf(prior), tail = rankOf(record);
        if (parent && moved && end && tail && moved < parent && parent === rankOf(this.roots.beats.get(head.id)) &&
            parent <= end && end < tail) sameSplit = false;
      }
      if (head && previous && above && record instanceof Y.Map && joined &&
          (joined.into === above || this.prefixJoins.get(id) === above || sameSplit)) {
        const glue = nativeSeparatorOf(record, joined, false), visualGlue = nativeSeparatorOf(record, joined, true);
        const glueTags = glue ? nativeSeparatorTags(record, joined, false) : [], visualGlueTags = visualGlue ? nativeSeparatorTags(record, joined, true) : [];
        previous.push({ id, glue, visualGlue,
          ...(glue && nativeSeparatorRetained(record, joined, false) && { keepGlue: true }),
          ...(visualGlue && nativeSeparatorRetained(record, joined, true) && { keepVisualGlue: true }),
          ...(glueTags.length && { glueTags }), ...(visualGlueTags.length && { visualGlueTags }) });
        heads.set(id, head.id);
      } else previous = start(id);
    }
    for (const id of this.groups.keys()) {
      if (groups.has(id)) continue;
      this.dropCommentAnchors(id);
      this.rowCache.delete(id); this.pendingRows.delete(id); this.pendingGone.add(id);
      this.dropSeams(id);
    }
    for (const [id, group] of groups) {
      const before = this.groups.get(id);
      if (group.length === 1 && before && before.length > 1) this.dropSeams(id);
      if (group.length !== before?.length || group.some((member, index) => member.id !== before[index]?.id
        || member.glue !== before[index]?.glue || member.visualGlue !== before[index]?.visualGlue
        || member.keepGlue !== before[index]?.keepGlue || member.keepVisualGlue !== before[index]?.keepVisualGlue
        || String(member.glueTags) !== String(before[index]?.glueTags) || String(member.visualGlueTags) !== String(before[index]?.visualGlueTags))) {
        if (before) for (const [index, member] of before.entries()) {
          const prior = before[index - 1];
          if (prior && !heads.has(member.id)) this.removedJoins.set(member.id, { row: id, previous: prior.id });
        }
        this.dirtyBeats.add(id);
      }
    }
    if (this.noticeBeats) {
      this.noticeLayout = true;
      for (const [id, head] of this.groupHeads) if (heads.get(id) !== head) this.noticeBeats.add(id);
    }
    if (hasInlineJoins(this.roots.meta.doc)) this.refreshInlineJoins(groups, heads);
    this.groups = groups;
    this.groupHeads = heads;
    this.removedHeadings = stored.flatMap(block => block.kind === "h" && !block.shown
      && this.roots.headings.get(block.id)?.get("removed") === true && this.roots.names.get(block.id) instanceof Y.Text ? [block.id] : []);
    if (outline.length !== this.outlineEntries.length || outline.some((entry, at) => {
      const before = this.outlineEntries[at];
      return entry.kind !== before?.kind || entry.id !== before.id || (entry.kind === "heading" && before.kind === "heading" && entry.name !== before.name);
    })) this.pendingOutline = true;
    this.outlineEntries = Object.freeze(outline);
    this.headingIndex.clear();
    outline.forEach((entry, index) => { if (entry.kind === "heading") this.headingIndex.set(entry.id, index); });
  }

  private ranked(blocks: readonly StoredBlock[], overrides?: ReadonlyMap<string, string>, blank?: PreviewBeat) {
    let previous: string | null = null, bound: string | null = null;
    const keyed = blocks.map((block, index) => {
      const record = block.kind === "h" ? this.roots.headings.get(block.id) : this.roots.beats.get(block.id);
      const override = overrides?.get(block.kind + ":" + block.id);
      const rank = override ?? rankOf(record);
      if (rank !== null) { previous = rank; bound = rank; }
      else if (record instanceof Y.Map && record.has("rank")) bound = "";
      return { block, rank: previous ?? "", bound, index };
    });
    keyed.sort((left, right) => left.rank < right.rank ? -1 : left.rank > right.rank ? 1 : left.index - right.index);
    const rows = this.visualSpans.orderTies(keyed).filter(({ block }) => block.shown);
    if (!hasInlineJoins(this.roots.meta.doc)) {
      return { rows, joinedAfter: new Map<string, string>(), rejoined: new Map<string, NativeRejoinedPrefix>() };
    }
    const roots = blank ? { beats: { get: (id: string) => id === blank.id ? blank.fields : this.roots.beats.get(id) } } : this.roots;
    return orderVisualPrefixes(roots, rows, (id, prefix) => this.narration.get(id)?.every(ref => {
      const span = this.spanAt(ref);
      return !!span && (prefix ? prefixPlaceholder(span) : markerOnly(span));
    }) ?? false, (id, owner) => this.narration.get(id)?.some(ref => this.spanAt(ref)?.rejoinedOwner === owner) ?? false);
  }

  private nameOf(id: string): string {
    const cell = this.roots.names.get(id);
    return cell instanceof Y.Text ? cell.toString() : "";
  }

  private spanAt(place: NativeSpanPlace): ParsedSpan | null {
    return this.parsed.get(place.segment)?.spans[place.span] ?? null;
  }

  private narrationContent(spans: readonly NativeSpanPlace[]): string {
    const content: string[] = [];
    for (const ref of spans) {
      const span = this.spanAt(ref);
      if (span?.items.length) content.push(span.content);
    }
    return content.length === 1 ? content[0] ?? "" : JSON.stringify(content);
  }

  private beatFields(id: string, problems: Problems, gallery?: Readonly<Record<string, unknown>>): Record<string, unknown> {
    const record = this.roots.beats.get(id), entries: [string, unknown][] = [];
    if (record instanceof Y.Map) {
      const where = "beats/" + id;
      for (const name of NATIVE_BEAT_FIELDS) {
        const value = decoded(record, name, where, problems);
        if (value) entries.push([name, value.value]);
      }
      const items = usesNativeGalleryItems(this.roots.meta);
      if (this.invalidGalleries.has(id)) problems?.push({ kind: "bad-value", where: where + "/gallery" });
      for (const entry of beatExtraEntries(record, where, problems, gallery, items)) entries.push(entry);
      if (problems && record.has("joined") && this.groupHeads.get(id) === id) problems.push({ kind: "join-not-read", where });
    }
    const edited = this.roots.edited.get(id);
    if (edited && typeof edited === "object") {
      for (const [field, name] of [["updatedAt", "at"], ["updatedBy", "by"]] as const) {
        const stored = (edited as Record<string, unknown>)[name];
        if (stored === undefined) continue;
        const value = decodeNativeValue(stored);
        if (value) entries.push([field, value.value]); else problems?.push({ kind: "bad-value", where: "edited/" + id + "/" + name });
      }
    } else if (edited !== undefined) problems?.push({ kind: "bad-value", where: "edited/" + id });
    return Object.fromEntries(entries);
  }

  private rowFields(id: string, problems: Problems, replacement?: ReadonlyMap<string, Readonly<Record<string, unknown>>>): Record<string, unknown> {
    const root = this.beatFields(id, null, replacement?.get(id)), group = this.groups.get(id);
    if (usesNativeGalleryItems(this.roots.meta)) {
      const row = group && group.length > 1 ? projectJoinedFields(root, group.map(member => ({
        id: member.id, fields: member.id === id ? root : this.beatFields(member.id, null)
      }))).row : root;
      return { ...row, imageRef: null, ...this.itemFields.get(id) };
    }
    if (!group || group.length < 2) return root;
    const members = group.map(member => ({
      id: member.id, fields: member.id === id ? root : this.beatFields(member.id, null, replacement?.get(member.id))
    }));
    const { row: projected, overflow, galleries } = projectJoinedFields(root, members);
    // why: previewing a write checks whether the assembled gallery would change on reload; reading keeps only what
    // reload keeps
    const row = replacement ? projected : normalizeNativeGallery(projected);
    if (problems) {
      const shown = gallerySlots(row).map(({ slot }) => slot);
      members.forEach((member, index) => {
        const where = "beats/" + member.id + "/";
        for (const [key, value] of Object.entries(member.fields)) {
          if (!NATIVE_GALLERY_FIELDS.has(key) && JSON.stringify(value) !== JSON.stringify(row[key])) problems.push({ kind: "joined-field-not-shown", where: where + key });
        }
        const more = member.fields.moreImages;
        if (more !== undefined && (!Array.isArray(more) || more.some(value => !fieldBag(value)))) {
          problems.push({ kind: "joined-field-not-shown", where: where + "moreImages" });
        }
        for (const { path, slot } of galleries[index] ?? []) {
          if (!shown.some(output => gallerySlotShown(slot, output)) || overflow.some(entry => entry.beat === member.id && gallerySlotShown(slot, entry.slot))) {
            problems.push({ kind: "joined-field-not-shown", where: where + path });
          }
        }
      });
    }
    return row;
  }

  private dropSeams(id: string): void {
    this.joinedPaint.delete(id);
    this.narrationSeamsByRow.delete(id);
    this.visualSeamsByRow.delete(id);
  }

  private buildRow(id: string): NativeReadRow {
    this.rowsBuilt++;
    const group = this.groups.get(id) ?? [], audio: NativeDeltaItem[] = [], visual: NativeDeltaItem[] = [];
    const audioSeams = group.length > 1 ? new Map<number, SeamEntry>() : null;
    const visualSeams = audioSeams && new Map<number, SeamEntry>();
    for (const member of group) {
      const refs = this.narration.get(member.id) ?? EMPTY_SPANS;
      this.builtNarration.set(member.id, this.narrationContent(refs));
      const items = this.narrationItems(refs);
      if (member.keepGlue || audio.length && items.length) {
        const separator = member.glue ? nativeSeparatorItem(member.glue, member.glueTags, audio, items) : null;
        audioSeams?.set(audio.length, { member: member.id, glue: member.glue, ...(separator?.attributes && { attributes: separator.attributes }) });
        if (separator) audio.push(separator);
      }
      for (const item of items) audio.push(item);
      const delta = this.visualItems(member.id);
      if (member.keepVisualGlue || visual.length && delta.length) {
        const separator = member.visualGlue ? nativeSeparatorItem(member.visualGlue, member.visualGlueTags, visual, delta) : null;
        visualSeams?.set(visual.length, { member: member.id, glue: member.visualGlue, ...(separator?.attributes && { attributes: separator.attributes }) });
        if (separator) visual.push(separator);
      }
      for (const item of delta) visual.push(item);
    }
    const audioRuns = this.projectCell(id, audio, audioSeams, this.narrationSeamsByRow);
    const projectedVisual = this.projectCell(id, visual, visualSeams, this.visualSeamsByRow);
    this.indexCommentAnchors(id, projectedVisual, audioRuns);
    const narration = this.projectCommentMarks(audioRuns);
    const visualRuns = this.projectCommentMarks(projectedVisual);
    const members = Object.freeze(id === this.stray ? [] : group.map(member => member.id));
    if (audioSeams) {
      const seams = Object.freeze((this.narrationSeamsByRow.get(id) ?? []).map(({ start, end }) => Object.freeze([start, end] as const)));
      this.joinedPaint.set(id, Object.freeze({ members, seams }));
    }
    return Object.freeze({
      id, members,
      narration: frozenRuns(narration), visual: frozenRuns(visualRuns), audioText: toHtml(narration), visualText: toHtml(visualRuns),
      fields: deepFrozen(this.rowFields(id, null))
    });
  }

  private projectCommentMarks(runs: Run[]): Run[] {
    const removed = this.removedCommentAnchors ??= removedNativeCommentAnchors(this.roots.comments);
    return hideRemovedNativeCommentMarks(runs, removed);
  }

  private projectCell(id: string, items: readonly NativeDeltaItem[], boundaries: Map<number, SeamEntry> | null,
    stored: Map<string, readonly NativeProjectedSeam[]>): Run[] {
    const seams: NativeProjectedSeam[] = [];
    let offset = 0;
    const runs = nativeRunsOf(items, boundaries?.size ? (index, width) => {
      const seam = boundaries.get(index);
      if (seam) seams.push(Object.freeze({ ...seam, start: offset, end: offset + (seam.glue ? width : 0) }));
      offset += width;
    } : undefined);
    if (boundaries) stored.set(id, Object.freeze(seams));
    return runs;
  }

  private narrationItems(refs: readonly NativeSpanPlace[]): readonly NativeDeltaItem[] {
    return refs.length === 1 && refs[0] ? this.spanAt(refs[0])?.items ?? [] : refs.flatMap(ref => this.spanAt(ref)?.items ?? []);
  }

  liveSegmentSpans(segment: unknown) {
    this.sync();
    return nativeSegmentSpans(segment, this.inlineJoins);
  }

  historyBeat(id: string): NativeReadBeat | null {
    const beat = this.noticeBeat(id);
    if (!beat?.joined || !hasInlineJoins(this.roots.meta.doc)) return beat;
    const record = this.roots.beats.get(id), join = nativeJoinOf(record);
    if (!record || !join?.inline) return beat;
    const items = this.narrationItems(this.narration.get(id) ?? EMPTY_SPANS), first = items[0];
    // why: history compares beat wording and its separator separately across the format change.
    if (!this.inlineJoins.has(id) || join.suppressed && first?.beatStart === id) {
      return deepFrozen({ ...beat, joined: { ...beat.joined, glue: storedNativeSeparator(record, join, false) } });
    }
    if (!first?.separator || first.separator !== this.inlineJoins.get(id) || typeof first.insert !== "string" ||
        Object.keys(first.attributes ?? {}).some(key => !key.startsWith("t:")) || !items.some(item => item.beatStart === id)) return beat;
    return deepFrozen({ ...beat, joined: { ...beat.joined, glue: first.insert }, narration: frozenRuns(this.projectCommentMarks(nativeRunsOf(items.slice(1)))) });
  }

  noticeBeat(id: string): NativeReadBeat | null {
    this.sync();
    const row = this.groupHeads.get(id);
    if (row === undefined || id === this.stray) return null;
    const single = this.groups.get(row)?.length === 1 ? this.rowCache.get(row) : undefined;
    const record = this.roots.beats.get(id), join = nativeJoinOf(record);
    const joined = record instanceof Y.Map && join && {
      into: join.into, glue: nativeSeparatorOf(record, join, false), visualGlue: nativeSeparatorOf(record, join, true)
    };
    return Object.freeze({
      id, row,
      narration: single?.narration ?? frozenRuns(this.projectCommentMarks(nativeRunsOf(this.narrationItems(this.narration.get(id) ?? EMPTY_SPANS)))),
      visual: single?.visual ?? frozenRuns(this.projectCommentMarks(nativeRunsOf(this.visualItems(id)))),
      fields: single?.fields ?? deepFrozen(this.beatFields(id, null, this.memberFields.get(id))),
      joined: joined ? deepFrozen(joined.visualGlue === "\n" ? { into: joined.into, glue: joined.glue } : joined) : null
    });
  }

  outline(): readonly NativeOutlineEntry[] {
    this.sync();
    return this.outlineEntries;
  }

  brollClaims() { return this.closeClaims ??= nativeBrollClaims(this.roots.shots); }

  private parseVisual(beat: string): void {
    const text = this.roots.visuals.get(beat);
    if (!(text instanceof Y.Text)) {
      this.visualClaimRows.delete(beat);
      this.visualSpans.update(beat, undefined, [], this.dirtyBeats);
      return;
    }
    const stored = text.toDelta() as NativeDeltaItem[];
    const layout = readNativeBrollLayout(stored, this.visualLayouts.get(text));
    this.visualLayouts.set(text, layout);
    const items = projectNativeBrollCell(stored, this.brollClaims(), layout);
    if (layout.embeds.length) this.visualClaimRows.add(beat);
    else this.visualClaimRows.delete(beat);
    if (this.visualSpans.update(beat, text, items, this.dirtyBeats)) this.structural = true;
  }

  visualCells(beat: string) {
    this.sync();
    return this.visualSpans.cells(beat);
  }

  visualOwner(text: Y.AbsolutePosition["type"], index: number, assoc: number) {
    this.sync();
    return this.visualSpans.owner(text, index, assoc);
  }

  visualItems(beat: string): readonly NativeDeltaItem[] {
    const cells = this.visualSpans.cells(beat);
    return cells.length === 1 && cells[0] ? cells[0].items : cells.flatMap(cell => cell.items);
  }

  projectedSeams(row: string, visual: boolean): readonly NativeProjectedSeam[] {
    this.sync();
    return (visual ? this.visualSeamsByRow : this.narrationSeamsByRow).get(row) ?? [];
  }

  projectedCaret(row: string, offset: number, visual: boolean, right = false): { readonly beat: string; readonly offset: number } | null {
    const at = (offset: number, right = false) => visual ? this.visualCaret(row, offset, right) : this.narrationCaret(row, offset, right);
    const seam = this.projectedSeams(row, visual).find(({ start, end }) => start < offset && offset < end);
    return seam ? at(seam.start) : at(offset, right);
  }

  row(id: string): NativeReadRow | null {
    this.sync();
    return this.rowCache.get(id) ?? null;
  }

  narrationCaret(row: string, offset: number, right = false): { readonly beat: string; readonly offset: number } | null {
    this.sync();
    if (row === this.stray || !Number.isInteger(offset)) return null;
    const members = this.groups.get(row) ?? [];
    let length = 0, hasItems = false, seam: { beat: string; offset: number } | null = null;
    for (const [index, { id, glue, keepGlue }] of members.entries()) {
      const spans = this.narration.get(id) ?? EMPTY_SPANS;
      const items = spans.flatMap(span => this.spanAt(span)?.items ?? []);
      if (keepGlue || hasItems && items.length) length += glue.length;
      if (offset < length) return seam;
      const width = nativeCellView(items).length;
      if ((width || keepGlue || members[index + 1]?.keepGlue) && offset <= length + width) {
        const point = { beat: id, offset: offset - length };
        if (!right || offset < length + width) return point;
        seam = point;
      }
      length += width;
      hasItems ||= !!keepGlue || items.length > 0;
    }
    if (seam || length || offset !== 0) return seam;
    const member = this.emptyNarrationMember(members);
    return member ? { beat: member.id, offset: 0 } : null;
  }

  private emptyNarrationMember(members: readonly RowMember[]) {
    // why: typing into an empty remainder must follow its cut. The old start still belongs to the prefix above.
    if (members.length < 2 || !hasInlineJoins(this.roots.meta.doc)) return members[0];
    const cut = members.findLast(({ id }) => visualPrefixOf(this.roots.beats.get(id)?.get(VISUAL_PREFIX))?.kind === "cut");
    if (cut) return cut;
    const owned = (id: string) => (this.narration.get(id) ?? EMPTY_SPANS).some(ref => this.spanAt(ref)?.prefixBase);
    return members[0] && owned(members[0].id) ? members.findLast(({ id }) => !owned(id)) ?? members[0] : members[0];
  }

  private visualMembersOnScreen(row: string) {
    this.sync();
    const members = this.groups.get(row) ?? [];
    let offset = 0, hasItems = false;
    return members.map(({ id, visualGlue, keepVisualGlue }, index) => {
      const items = this.visualItems(id);
      if (keepVisualGlue || hasItems && items.length) offset += visualGlue.length;
      const part = { id, offset, length: nativeCellView(items).length, hasItems: !!(items.length || keepVisualGlue || members[index + 1]?.keepVisualGlue) };
      offset += part.length;
      hasItems ||= part.hasItems;
      return part;
    });
  }

  visualCaret(row: string, offset: number, right = false): { readonly beat: string; readonly offset: number } | null {
    this.sync();
    if (row === this.stray || !Number.isSafeInteger(offset) || offset < 0) return null;
    if (this.groups.get(row)?.length === 1) return { beat: row, offset };
    const parts = this.visualMembersOnScreen(row);
    const matches = (part: (typeof parts)[number]) => part.hasItems && offset >= part.offset && offset <= part.offset + part.length;
    const part = right ? parts.findLast(matches) : parts.find(matches);
    if (part) return { beat: part.id, offset: offset - part.offset };
    const first = parts[0];
    return first && offset === 0 && !parts.some(part => part.hasItems) ? { beat: first.id, offset } : null;
  }

  visualPoint(beat: string, offset: number): { readonly row: string; readonly offset: number } | null {
    this.sync();
    const row = this.groupHeads.get(beat);
    if (row === undefined) return null;
    if (this.groups.get(row)?.length === 1) return { row, offset };
    const parts = this.visualMembersOnScreen(row);
    const part = parts.find(part => part.id === beat);
    if (!part || offset < 0 || offset > part.length) return null;
    const visible = part.hasItems ? part : parts.slice(parts.indexOf(part) + 1).find(item => item.hasItems) ?? part;
    return { row, offset: visible.offset + offset };
  }

  private narrationSpansOnScreen(row: string) {
    this.sync();
    let length = 0, hasItems = false;
    const shown: { member: string; text: Y.Text; span: ParsedSpan; offset: number; view: ReturnType<typeof nativeCellView>; retained: boolean }[] = [];
    const members = this.groups.get(row) ?? [];
    for (const [index, { id, glue, keepGlue }] of members.entries()) {
      const spans = (this.narration.get(id) ?? EMPTY_SPANS).flatMap(ref => {
        const span = this.spanAt(ref), segment = this.roots.segments.get(ref.segment);
        return span ? [{ span, text: segment?.get("text") }] : [];
      });
      const hasMember = spans.some(({ span }) => span.items.length > 0);
      const retained = !hasMember && !!(keepGlue || members[index + 1]?.keepGlue);
      if (keepGlue || hasItems && hasMember) length += glue.length;
      for (const { span, text } of spans) {
        const view = nativeCellView(span.items);
        if (text instanceof Y.Text) shown.push({ member: id, text, span, offset: length, view, retained });
        length += view.length;
      }
      hasItems ||= !!keepGlue || hasMember;
    }
    return shown;
  }

  // why: a displaced member or an intervening cut could send the rejoined separator to a different row.
  private canDivideRejoinedSuffix(row: string, members: readonly RowMember[], group: NativeRejoinedPrefix, at: number, single: boolean) {
    if (members.at(-1)?.id !== group.cut) return false;
    const root = members.findIndex(member => member.id === group.root);
    if (root < 1) return false;
    const point = this.narrationCaret(row, at);
    if (!point) return false;
    let distinctRanks = false;
    if (!members.slice(0, root).some(member => member.id === point.beat)) {
      if (members.length === root + 3 && members[root + 1]?.id === group.last) {
        // why: cutting into the owner's separator can detach its old cut, exposing an empty row.
        const next = this.narrationCaret(row, at, true);
        const beforeSeparator = single && point.beat === group.root && next?.beat === group.last && next.offset === 0;
        if (!beforeSeparator && next?.beat !== group.root && next?.beat !== group.cut) return false;
      } else {
        // why: a single split can carry a longer Visual chain intact once a move has separated the tied ranks.
        distinctRanks = true;
        const prefix = visualPrefixOf(this.roots.beats.get(point.beat)?.get(VISUAL_PREFIX));
        if (!single || prefix?.root !== group.root || prefix.kind === "cut" || prefix.last !== group.last) return false;
      }
    }
    let prior = "";
    for (const [index, { id }] of members.entries()) {
      const record = this.roots.beats.get(id), rank = rankOf(record);
      if (!record || !rank || rank < prior || index > 0 && nativeJoinOf(record)?.into !== members[index - 1]?.id) return false;
      if (distinctRanks && index > root && rank === prior) return false;
      if (index < root && (record.has(SPLIT_FROM) || record.has(SPLIT_SOURCE))) return false;
      if (index < root && record.has(VISUAL_PREFIX)) {
        // why: the head's own cut holds its remaining words. A cut from another row can displace the later join.
        const prefix = visualPrefixOf(record.get(VISUAL_PREFIX));
        if (index !== 1 || rank !== prior || prefix?.kind !== "cut" || prefix.owner !== row || prefix.last !== row) return false;
      }
      prior = rank;
    }
    return true;
  }

  unsafeJoinBoundary(row: string, dividesText: boolean, at?: number, single = false): boolean {
    this.sync();
    const members = this.groups.get(row) ?? [];
    for (const { id } of members) {
      for (const ref of this.narration.get(id) ?? []) {
        const span = this.spanAt(ref);
        if (!span?.prefixBase) continue;
        let visible = false;
        for (const item of span.items) {
          if (visible && typeof item.insert !== "string" && item.insert.joinEnd === true) {
            const group = this.rejoined.get(id);
            if (!dividesText || !group ||
                !members.some(member => member.id === group.last) || !members.some(member => member.id === group.cut)) return true;
            if (row !== group.root && row !== id &&
                (at === undefined || !this.canDivideRejoinedSuffix(row, members, group, at, single))) return true;
          }
          if (!item.folded) visible = true;
        }
      }
    }
    return false;
  }

  narrationOffset(row: string, position: Y.AbsolutePosition): number | null {
    for (const { text, span: { start, end }, offset, view } of this.narrationSpansOnScreen(row)) {
      if (text === position.type && position.index >= start && position.index <= end) {
        return offset + view.ends.filter(unit => unit <= position.index - start).length;
      }
    }
    return null;
  }

  narrationPieces(row: string, from: number, to: number,
    emptyAfter?: { readonly text: Y.Text; readonly start: number; readonly includeEnd: boolean }): NativeNarrationPiece[] {
    if (row === this.stray) return [];
    const spans = this.narrationSpansOnScreen(row);
    const after = emptyAfter ? spans.findIndex(({ text, span }) => text === emptyAfter.text && span.start === emptyAfter.start) : -1;
    return spans.flatMap<NativeNarrationPiece>(({ member, text, span, offset, view }, index) => {
      const { start, end, items, key } = span;
      const first = Math.max(from - offset, 0), last = Math.min(to - offset, view.length);
      if (first < last) return [{ member, text, start, items, ...(span.prefixBase && { prefixBase: span.prefixBase }),
        from: start + nativeStoredOffset(view, first), until: start + nativeStoredOffset(view, last),
        projectedFrom: offset + first, projectedTo: offset + last }];
      if (!emptyAfter || after < 0 || index <= after || offset < from
        || (emptyAfter.includeEnd ? offset > to : offset >= to) || !key?.startsWith("b:")) return [];
      const beat = key.slice(2), place = this.places.get(beat);
      if (start !== end && (view.length || !items.some(item => item.beatStart === beat))) return [];
      return place && this.spanAt(place) === span
        ? [{ member, text, start, items, from: start, until: start, projectedFrom: offset, projectedTo: offset, empty: { beat, place, source: span.emptySource ?? beat } }] : [];
    });
  }

  narrationPaint(row: string, retain: boolean) {
    const shown = this.narrationSpansOnScreen(row), visible = shown.filter(part => part.view.length || part.retained);
    const fallback = !visible.length && this.emptyNarrationMember(this.groups.get(row) ?? []);
    const spans = fallback ? shown.filter(part => part.member === fallback.id).slice(0, 1) : visible;
    const reverse = spans.toReversed();
    const point = (part: (typeof spans)[number], offset: number, assoc: 0 | -1) =>
      Y.createRelativePositionFromTypeIndex(part.text, part.span.start + nativeStoredOffset(part.view, offset - part.offset), assoc);
    const at = (offset: number, assoc: 0 | -1): Y.RelativePosition | null => {
      const span = (assoc === 0 ? reverse : spans).find(part => offset >= part.offset && offset <= part.offset + part.view.length);
      return span ? point(span, offset, assoc) : null;
    };
    if (!retain) return at;
    const starts = new Map<number, Y.RelativePosition | null>(), ends = new Map<number, Y.RelativePosition | null>();
    for (const span of spans) for (let unit = span.offset; unit <= span.offset + span.view.length; unit++) {
      starts.set(unit, point(span, unit, 0));
      if (!ends.has(unit)) ends.set(unit, point(span, unit, -1));
    }
    return (offset: number, assoc: 0 | -1) => (assoc === 0 ? starts : ends).get(offset) ?? null;
  }

  rows(): readonly NativeReadRow[] {
    return Object.freeze(this.outline().flatMap(entry => {
      const row = entry.kind === "row" ? this.rowCache.get(entry.id) : undefined;
      return row ? [row] : [];
    }));
  }

  private dropCommentAnchors(id: string): void {
    for (const anchor of this.anchorsByRow.get(id) ?? []) {
      const rows = this.rowsByAnchor.get(anchor);
      rows?.delete(id);
      if (!rows?.size) this.rowsByAnchor.delete(anchor);
    }
    this.anchorsByRow.delete(id);
  }

  // why: the file reattaches an anchor to its first projected row and checks the visual cell before narration
  private indexCommentAnchors(id: string, visual: readonly Run[], narration: readonly Run[]): void {
    this.dropCommentAnchors(id);
    const anchors = new Set<string>();
    for (const [field, runs] of [["visualText", visual], ["audioText", narration]] as const) {
      for (const run of runs) for (const anchor of run.marks.cmt ?? []) {
        if (anchors.has(anchor)) continue;
        anchors.add(anchor);
        const rows = this.rowsByAnchor.get(anchor) ?? new Map<string, CommentCell>();
        rows.set(id, field);
        this.rowsByAnchor.set(anchor, rows);
      }
    }
    if (anchors.size) this.anchorsByRow.set(id, anchors);
  }

  commentAnchor(id: string, visibleOnly = false): { readonly rowId: string; readonly field: CommentCell } | null {
    this.sync();
    const rows = this.rowsByAnchor.get(id);
    if (!rows) return null;
    const visible = (row: string) => !visibleOnly || this.rowCache.get(row)?.fields.beatArchived !== true;
    const first = rows.size === 1 ? rows.keys().next().value :
      this.outlineEntries.find(entry => entry.kind === "row" && rows.has(entry.id) && visible(entry.id))?.id;
    if (first !== undefined && !visible(first)) return null;
    const field = first === undefined ? undefined : rows.get(first);
    return first !== undefined && field !== undefined ? Object.freeze({ rowId: first, field }) : null;
  }

  beatBoundary(beat: string): NativeSpanPlace | null {
    this.sync();
    return this.places.get(beat) ?? null;
  }

  narrationOwner(text: Y.AbsolutePosition["type"], index: number, assoc: number): { readonly beat: string; readonly inside: boolean } | null {
    this.sync();
    for (const [segment, owners] of this.spanOwners) {
      if (this.roots.segments.get(segment)?.get("text") !== text) continue;
      const spans = this.parsed.get(segment)?.spans;
      const at = spans?.findIndex(({ start, end }) => index >= start && index <= end) ?? -1;
      const span = spans?.[at], beat = owners[at];
      return span && beat !== undefined ? { beat, inside: assoc < 0 ? index > span.start : index < span.end } : null;
    }
    return null;
  }

  rowMembers(beat: string): readonly Readonly<RowMember>[] {
    this.sync();
    const head = this.groupHeads.get(beat);
    const members = head === undefined ? undefined : this.groups.get(head);
    if (!members) return [];
    return Object.freeze(members.map(member => Object.freeze({ ...member })));
  }

  joinedNarrationNeighbor(beat: string): { readonly beat: string; readonly offset: number } | null {
    this.sync();
    let member = beat;
    let row = this.groupHeads.get(member);
    if (row === undefined) {
      const previous = this.removedJoinPredecessor(beat);
      if (!previous) return null;
      member = previous.member;
      row = previous.row;
    }
    if (row === undefined) return null;
    const members = this.groups.get(row);
    if (!members || (member === beat && members.length < 2)) return null;
    const index = members.findIndex(({ id }) => id === member);
    const width = (id: string) => nativeCellView(this.narrationItems(this.narration.get(id) ?? EMPTY_SPANS)).length;
    if (member === beat && width(beat)) return null;

    const before = member === beat ? index : index + 1;
    for (const { id } of members.slice(0, before).reverse()) {
      const offset = width(id);
      if (offset) return { beat: id, offset };
    }
    for (const { id } of members.slice(index + 1)) {
      if (width(id)) return { beat: id, offset: 0 };
    }
    return { beat: row, offset: 0 };
  }

  private removedJoinPredecessor(beat: string): { readonly member: string; readonly row: string } | null {
    const row = this.removedJoins.get(beat)?.row;
    const rank = rankOf(this.roots.beats.get(beat));
    if (row === undefined || rank === null) return null;
    const visited = new Set<string>();
    let member = beat;
    while (!this.groupHeads.has(member) && !visited.has(member)) {
      visited.add(member);
      const proof = this.removedJoins.get(member);
      if (proof?.row !== row || nativeJoinOf(this.roots.beats.get(member))?.into !== proof.previous) return null;
      member = proof.previous;
    }
    if (this.groupHeads.get(member) !== row) return null;
    // why: a move can invalidate the last visible join in the same update that removes its member
    const next = this.rankedBlocks.findIndex(block => block.rank >= rank);
    if (next === 0 || (next >= 0 && this.rankedBlocks[next]?.rank === rank)) return null;
    const prior = this.rankedBlocks.at(next < 0 ? -1 : next - 1);
    return prior?.block.kind === "b" && prior.block.id === member ? { member, row } : null;
  }

  showsHeading(heading: string): boolean {
    this.sync();
    return this.outlineEntries.some((entry, index) =>
      entry.kind === "heading" && entry.id === heading && this.outlineEntries[index + 1]?.kind === "row");
  }

  previewJoinedGallery(beat: string, gallery: Readonly<Record<string, unknown>>): Record<string, unknown> | null {
    return this.previewJoinedGalleries(beat, new Map([[beat, gallery]]));
  }

  previewJoinedGalleries(beat: string, galleries: ReadonlyMap<string, Readonly<Record<string, unknown>>>): Record<string, unknown> | null {
    this.sync();
    const head = this.groupHeads.get(beat);
    if (head === undefined || (this.groups.get(head)?.length ?? 0) < 2) return null;
    return nativeGalleryOf(this.rowFields(head, null, galleries));
  }

  joinGalleryRefusal(upper: string, lower: string): GalleryJoinRefusal | null {
    this.sync();
    const upperHead = this.groupHeads.get(upper), lowerHead = this.groupHeads.get(lower);
    if (upperHead === undefined || lowerHead === undefined || upperHead === lowerHead) return null;
    const members = [...this.groups.get(upperHead) ?? [], ...this.groups.get(lowerHead) ?? []]
      .map(({ id }) => ({ id, fields: this.beatFields(id, null) }));
    const root = members[0];
    if (!root) return null;
    const { row, overflow } = projectJoinedFields(root.fields, members);
    return galleryJoinRefusal(rowSlots(row), overflow.length);
  }

  rankedOrder(): readonly NativeRankedBlock[] {
    this.sync();
    return Object.freeze(this.rankedBlocks.map(({ block, rank, bound }) => Object.freeze({
      kind: block.kind === "h" ? "heading" as const : "beat" as const,
      id: block.id,
      head: block.kind === "b" ? this.groupHeads.get(block.id) ?? null : null,
      rank,
      bound
    })));
  }

  previewMoveOrder(ranks: ReadonlyMap<string, string>): readonly { readonly kind: "beat" | "heading"; readonly id: string }[] {
    this.sync();
    return Object.freeze(this.ranked(this.storedBlocks, ranks).rows.map(({ block }) => Object.freeze({
      kind: block.kind === "h" ? "heading" as const : "beat" as const,
      id: block.id
    })));
  }

  ranksAboveBeat(beat: string): { readonly before: string | null; readonly after: string | null } | null {
    this.sync();
    if (this.groupHeads.get(beat) !== beat) return null;
    const index = this.rankedBlocks.findIndex(({ block }) => block.kind === "b" && block.id === beat);
    const target = this.rankedBlocks[index];
    if (!target) return null;
    const left = this.rankedBlocks[index - 1], before = left?.bound ?? null, after = target.bound;
    // why: a first rankless beat inherits the new heading's rank, beneath it and before the next ranked block
    if (!left && after === null) return Object.freeze({ before: null, after: this.rankedBlocks.find(entry => entry.bound !== null)?.bound ?? null });
    return Object.freeze({ before, after: after ?? "" });
  }

  headingPlacement(beat: string, id: string, rank: string, overrides?: ReadonlyMap<string, string>): { readonly segment: string; readonly at: number | null } | null {
    this.sync();
    const own = this.places.get(beat), first = this.narrationSpans(beat)[0];
    if (!own || !first) return null;
    const key = "h:" + id, ranks = new Map(overrides).set(key, rank);
    const boundary = this.previewMarker(beat, key, ranks, own, "before");
    return boundary ?? (first === own ? null : this.previewMarker(beat, key, ranks, first, "prefix"));
  }

  blankPlacement(beat: string, blank: PreviewBeat, rank: string, neighbour: string, side: "before" | "after") {
    this.sync();
    const place = this.places.get(neighbour), key = "b:" + blank.id;
    return place ? this.previewMarker(beat, key, new Map([[key, rank]]), place, side, blank) : null;
  }

  acceptsBlankBefore(beat: string, id: string, rank: string, overrides?: ReadonlyMap<string, string>): boolean {
    this.sync();
    const place = this.places.get(beat), key = "b:" + id;
    return !!place && !!this.previewMarker(beat, key, new Map(overrides).set(key, rank), place, "append");
  }

  // why: a marker can redirect recovered text even when it leaves every narration item untouched
  private previewMarker(beat: string, key: string, ranks: ReadonlyMap<string, string>, place: NativeSpanPlace,
    side: "before" | "prefix" | "after" | "append", blank?: PreviewBeat) {
    const segment = this.parsed.get(place.segment), span = segment?.spans[place.span];
    if (!segment || !span) return null;
    const prefix = side === "prefix", standalone = side === "append" || side === "before" && place.span === 0;
    const marker: ParsedSpan = prefix ? { ...span, key } : { key, start: 0, end: 0, items: [], content: "[]" };
    const order = this.roots.order.toArray();
    const ordered = new Set(side === "append" ? [...order, key] :
      order.flatMap(entry => entry === place.segment && standalone ? [key, entry] : [entry]));
    const proposed = [...segment.spans];
    if (prefix) proposed.splice(place.span, 1, { ...span, end: span.start, items: [], content: "[]" }, marker);
    else if (!standalone) proposed.splice(place.span + (side === "after" ? 1 : 0), 0, marker);
    const segmentAt = (entry: string): ParsedSegment | null => {
      if (standalone && entry === key) return { hasText: true, spans: [marker] };
      if (entry === place.segment) return { hasText: true, spans: proposed };
      return this.parsed.get(entry) ?? null;
    };
    const { blocks } = this.layout(ordered, segmentAt, key);
    const ranked = this.ranked(blocks, ranks, blank).rows;
    const index = ranked.findIndex(({ block }) => block.kind + ":" + block.id === key);
    const target = ranked[index + 1]?.block;
    if (index < 0 || target?.kind !== "b" || target.id !== beat) return null;
    ranked.splice(index, 1);
    if (ranked.length !== this.rankedBlocks.length || ranked.some(({ block }, at) => {
      const prior = this.rankedBlocks[at]?.block;
      return prior?.id !== block.id || prior.kind !== block.kind;
    })) return null;

    const owners = new Map<ParsedSpan, string>();
    for (const block of blocks) if (block.kind === "b") {
      for (const ref of block.spans) {
        const item = segmentAt(ref.segment)?.spans[ref.span];
        if (item?.items.length) owners.set(prefix && item === marker ? span : item, block.id);
      }
    }
    for (const [segment, previous] of this.spanOwners) {
      const spans = this.parsed.get(segment)?.spans ?? [];
      if (spans.some((item, at) => item.items.length && owners.get(item) !== previous[at])) return null;
    }
    return Object.freeze({ segment: place.segment, at: standalone ? null : prefix ? span.start : side === "after" ? span.end : span.start - 1 });
  }

  hasHeadingMarker(id: string): boolean {
    return this.hasMarker("h:" + id);
  }

  hasBeatMarker(id: string): boolean {
    return this.hasMarker("b:" + id);
  }

  private hasMarker(key: string): boolean {
    this.sync();
    for (const { spans } of this.parsed.values()) if (spans.some(span => span.key === key)) return true;
    return false;
  }

  headingBoundary(heading: string, removed: boolean): NativeSpanPlace | null {
    this.sync();
    const place = this.headingPlaces.get(heading);
    return place && (this.roots.headings.get(heading)?.get("removed") === true) === removed ? place : null;
  }

  narrationSpans(beat: string): readonly NativeSpanPlace[] {
    this.sync();
    if (beat === this.stray && !this.groupHeads.has(beat)) return EMPTY_SPANS;
    const spans = this.narration.get(beat) ?? EMPTY_SPANS, own = this.places.get(beat);
    return spans.length < 2 ? spans : Object.freeze(spans.filter(ref => ref === own || this.spanAt(ref)?.items.length));
  }

  recovery(): readonly NativeRemovedHeading[] {
    this.sync();
    return Object.freeze(this.removedHeadings.map(id => Object.freeze({ id, name: this.nameOf(id) })));
  }

  unplaced(): readonly NativeUnplacedSpan[] {
    this.sync();
    return Object.freeze(this.candidates.flatMap(ref => {
      const span = this.spanAt(ref);
      return span && span.end > span.start ? [Object.freeze({ segment: ref.segment, reason: ref.reason, length: span.end - span.start })] : [];
    }));
  }

  problems(): readonly NativeReaderProblem[] {
    const entries = this.outline(), problems: NativeReaderProblem[] = [...this.structuralProblems];
    for (const key of [...this.roots.segments.keys()].sort()) {
      const parsed = this.segment(key);
      if (!parsed) continue;
      if (!parsed.hasText) { problems.push({ kind: "no-text", where: "segments/" + key }); continue; }
      parsed.spans.forEach((span, index) => this.cellProblems(span.items, "segments/" + key + "#" + index, problems));
    }
    for (const id of this.places.keys()) {
      const visual = this.roots.visuals.get(id);
      if (visual instanceof Y.Text) this.cellProblems(this.visualItems(id), "visuals/" + id, problems);
      this.beatFields(id, problems);
    }
    for (const id of this.roots.beats.keys()) if (!this.places.has(id)) this.beatFields(id, problems);
    for (const [id, group] of this.groups) if (group.length > 1) this.rowFields(id, problems);
    for (const id of this.headingPlaces.keys()) {
      const name = this.roots.names.get(id);
      if (name && name.toString().length !== name.length) problems.push({ kind: "bad-value", where: "names/" + id });
    }
    entries.forEach((entry, index) => { if (entry.kind === "heading" && entries[index + 1]?.kind !== "row") problems.push({ kind: "heading-without-row", where: "headings/" + entry.id }); });
    for (const span of this.unplaced()) problems.push({ kind: "no-order", where: "segments/" + span.segment });
    this.collect(problems);
    this.storedRegistries(problems);
    return deepFrozen(problems);
  }

  private cellProblems(items: readonly NativeDeltaItem[], where: string, problems: NativeReaderProblem[]): void {
    if (!items.length) return;
    const counts = nativeUnitCounts(items);
    if (counts.unknown) problems.push({ kind: "unknown-embed", where });
    if (counts.hidden > counts.unknown) problems.push({ kind: "hidden-units", where });
    if (counts.unshown) problems.push({ kind: "unshown-marks", where });
  }

  private collect(problems: Problems): Pick<DocumentShape, "title" | "docId" | "rev" | "schema" | "comments"> & Record<string, unknown> {
    const meta = this.roots.meta, storedTitle = meta.get("title");
    const title = storedTitle instanceof Y.Text ? storedTitle.toString() : "";
    const fields = metaFields(meta, problems);
    // why: shared titles are plain text. Protect literal brackets from file-title cleanup without putting
    // unrelated metadata in the title edit's Undo transaction.
    const opening = title.indexOf("<");
    if (opening >= 0 && title.includes(">", opening + 1)) fields.titleOrigin = "user";
    // why: packaging lives only in its root; a meta.extra copy from a pre-root conversion is never surfaced
    const packaging = readNativePackaging(this.roots.packaging, problems);
    if (packaging) fields.packaging = packaging;
    else delete fields.packaging;
    const replies = new Map<string, Record<string, unknown>[]>();
    for (const [key, record] of byRank(this.roots.replies)) {
      if (record.get("removed") === true) continue;
      const ids = decodeNativeValue(key)?.value, commentId = record.get("commentId");
      if (!Array.isArray(ids) || ids.length !== 2 || typeof ids[0] !== "string" || typeof ids[1] !== "string" || ids[0] !== commentId) {
        problems?.push({ kind: "bad-key", where: "replies/" + key });
        continue;
      }
      const list = replies.get(ids[0]) ?? [];
      list.push({ ...fileFields(record, "replies/" + key, problems), id: ids[1] });
      replies.set(ids[0], list);
    }
    return {
      ...fields,
      title,
      docId: typeof fields.docId === "string" ? fields.docId : "",
      rev: typeof fields.rev === "number" ? fields.rev : 0,
      schema: typeof fields.schema === "number" ? fields.schema : 0,
      comments: visibleRecords(this.roots.comments, "comments", problems).map(comment => ({ ...comment, replies: replies.get(String(comment.id)) ?? [] })) as DocumentShape["comments"]
    };
  }

  private storedRegistries(problems: Problems,
    tags = visibleRecords(this.roots.tags, "tags", problems) as DocumentShape["productionTags"]): Registries {
    return {
      people: visibleRecords(this.roots.people, "people", problems) as DocumentShape["people"],
      productionTags: tags,
      brollShots: visibleRecords(this.roots.shots, "shots", problems) as DocumentShape["brollShots"]
    };
  }

  private fileLayout(entries: readonly NativeOutlineEntry[]) {
    const read = (id: string) => {
      const row = this.rowCache.get(id);
      return row ? [{ id: row.id, ...row.fields, visualText: row.visualText, audioText: row.audioText }] : [];
    };
    if (this.archiveLayout?.entries === entries) {
      const { visible, archivedBeats, sections } = this.archiveLayout;
      return { rows: visible.flatMap(read), ...(sections ? { sections } : {}), archivedBeats };
    }
    this.archiveLayout = undefined;
    const rows = entries.flatMap(entry => entry.kind === "row" ? read(entry.id) : []);
    const sections = entries.flatMap((entry, index) => {
      const next = entries[index + 1], record = entry.kind === "heading" ? this.roots.headings.get(entry.id) : undefined;
      if (entry.kind !== "heading" || next?.kind !== "row") return [];
      return [{ ...record instanceof Y.Map ? fileFields(record, "headings/" + entry.id, null) : {}, id: entry.id, name: entry.name, firstSceneId: next.id }];
    });
    const document: { rows: typeof rows; sections?: unknown; archivedBeats?: unknown } = { rows, ...sections.length ? { sections } : {} };
    const archived = new Set<string>();
    for (const row of rows) {
      if (!("beatArchived" in row) || row.beatArchived !== true) continue;
      delete row.beatArchived;
      archived.add(row.id);
    }
    if (archived.size) {
      projectArchive(document, archived);
      this.archiveLayout = { entries, visible: document.rows.map(row => row.id), archivedBeats: document.archivedBeats, sections: document.sections };
    }
    return document;
  }

  // why: the file holds one heading per row, so only a heading directly above a row is saved; problems() lists the rest
  document(joinedNarration?: (joins: ReadonlyMap<string, NativeJoinedRowPaint>) => void): DocumentShape {
    const entries = this.outline();
    joinedNarration?.(new Map(this.joinedPaint));
    const document = { ...this.collect(null), ...this.fileLayout(entries) };
    for (const comment of document.comments) {
      if (comment.kind === "conflict" || comment.field === "title") continue;
      const location = this.commentAnchor(comment.anchorId || comment.id, true);
      if (location) {
        comment.rowId = location.rowId;
        comment.field = location.field;
      } else if (comment.rowId) {
        comment.rowId = this.groupHeads.get(comment.rowId) ?? comment.rowId;
      }
    }
    if (this.registryCache) return deepFrozen({ ...document, ...this.registryCache.records });
    const snapshot = { ...document, ...this.storedRegistries(null, this.tagProjection?.stored) };
    let visible: readonly NativeReadRow[] | undefined;
    const rowsForRegistry = () => visible ??= this.rows();
    const claims = this.brollClaims();
    const { groups, shotAlternatives } = projectNativeRegistries(snapshot, this.roots, rowsForRegistry, {
      claims,
      tags: (tags, people) => this.tagProjection ??= projectNativeTags(tags, this.roots, people),
      shots: (records, people, claims) => this.shotFold ??= foldNativeBrollRecords(records, people, claims),
      derivedTags: published => (this.registryLabels ??= new NativeRegistryLabels(rowsForRegistry())).derive(published),
      shotLines: document => {
        if (!this.shotLines) {
          const plan = nativeShotLinePlan(document, rowsForRegistry(), claims);
          this.shotLines = { plan, seeded: new Set(plan.create.map(shot => shot.id)) };
        }
        return this.shotLines.plan;
      }
    });
    const { people, productionTags, brollShots } = snapshot;
    this.registryCache = { groups, shotAlternatives, records: deepFrozen({ people, productionTags, brollShots }) };
    return deepFrozen(snapshot);
  }

  tagGroup(id: string): readonly string[] | undefined {
    if (!this.registryCache) this.document();
    return this.registryCache?.groups.get(id);
  }

  shotAlternatives() {
    if (!this.registryCache) this.document();
    return this.registryCache?.shotAlternatives;
  }

  pictureReferences() {
    const byRow = this.pictureRefsByRow ??= new WeakMap();
    const { comments: collected, packaging } = this.collect(null);
    const required = new Set(refsIn({ comments: collected, packaging }));
    for (const row of this.rows()) {
      let refs = byRow.get(row);
      if (!refs) {
        refs = refsIn({ rows: [{ ...row.fields, visualText: row.visualText, audioText: row.audioText }] });
        byRow.set(row, refs);
      }
      for (const sha of refs) required.add(sha);
    }
    const rows = Array.from(this.roots.beats.values(), beat =>
      beat instanceof Y.Map ? readNativeGallery(beat.get(NATIVE_GALLERY_KEY)) : null);
    const comments = Array.from(this.roots.comments, ([id, record]) =>
      record instanceof Y.Map ? fileFields(record, "comments/" + id, null) : null);
    const replies = Array.from(this.roots.replies, ([id, record]) =>
      record instanceof Y.Map ? fileFields(record, "replies/" + id, null) : null);
    const thumbnails = readNativePackagingRecords(this.roots.packaging).map(record => ({ imageRef: record.fields.imageRef }));
    const retained = refsIn({ rows, comments: [...comments, { replies }], packaging: { thumbnails } });
    return { required: [...required], tracked: [...new Set([...required, ...retained, ...this.itemPictures])] };
  }
}

export function readNativeOnce<T>(roots: NativeRoots, read: (reader: NativeScriptReader) => T): T {
  const reader = new NativeScriptReader(roots, () => () => undefined);
  try { return read(reader); } finally { reader.close(); }
}
