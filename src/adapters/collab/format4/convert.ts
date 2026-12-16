import { archivedBeats, expandArchived, projectArchive } from "../../../core/document/archive.ts";
import { writeGallery } from "./gallery.ts";
import { rowSlots, setRowSlots, videoLinkKey } from "../../../core/document/gallery.ts";
import type { DocumentShape, DocumentRow } from "../../../core/document/validated.ts";
import { toHtml } from "../../../core/text/html.ts";
import { commentIds } from "../../../core/text/runs.ts";
import type { Run } from "../../../core/text/runs.ts";
import { validateJoinUpgradeSource } from "../native/convert-joins.ts";
import { createFormat4Doc, createFormat4Text, trackFormat4Changes } from "../native/format4-runtime.ts";
import type { Format4Doc, Format4Text } from "../native/format4-runtime.ts";
import { nativeFileRun, prepareNativeFileRuns } from "../native/convert.ts";
import type { NativeOutlineEntry } from "../native/reader.ts";
import { writeNativeRuns } from "../native/inline.ts";
import { readNativeOnce } from "../native/reader.ts";
import { declareNativeRoots } from "../native/roots.ts";
import { hasNativeFormat } from "../native/session.ts";
import { encodeNativeValue, NATIVE_GALLERY_FIELDS, sameNativeValue } from "../native/values.ts";
import { beatKey, headingKey } from "./order.ts";
import { get, readBlocks } from "./reader.ts";
import { identity, readRecords, writeRecords } from "./records.ts";
import { declareFormat4Roots, FORMAT4_VERSION } from "./roots.ts";
import type { Format4Roots } from "./roots.ts";
import { attachFormat4Session, createFormat4Session } from "./session.ts";
import type { Format4Session } from "./session.ts";
import { LOCAL } from "./undo-guard.ts";

type Cells = (row: DocumentRow) => { narration: readonly Run[]; visual: readonly Run[] };
type Section = { id: string; firstSceneId: string; name: string };
const namedMeta = ["docId", "rev", "schema", "wordsPerMinute", "targetSeconds"];
const collections = new Set([...namedMeta, "rows", "archivedBeats", "sections", "comments", "people", "productionTags", "brollShots", "packaging", "title"]);
const beatFields = new Set(["id", "audioText", "visualText", "paragraphStart", "status", "lengthSeconds",
  "updatedAt", "updatedBy", ...NATIVE_GALLERY_FIELDS]);

function extras(source: Record<string, unknown>, skip: Set<string>) {
  return Object.fromEntries(Object.entries(source).filter(([key]) => !skip.has(key)));
}

function append(doc: Format4Doc, text: Format4Text, runs: readonly Run[]) {
  const prepared = prepareNativeFileRuns(runs, "Format 4");
  writeNativeRuns(doc, text, text.length, prepared, null);
}

function write(doc: Format4Doc, roots: Format4Roots, source: DocumentShape, cells: Cells, outline?: readonly NativeOutlineEntry[]) {
  const archived = new Set(archivedBeats(source).map(row => row.id));
  source = expandArchived(source);
  roots.meta.set("format", FORMAT4_VERSION);
  roots.meta.set("title", createFormat4Text(source.title));
  for (const key of namedMeta) if (source[key] !== undefined) roots.meta.set(key, encodeNativeValue(source[key]));
  roots.meta.set("extra", encodeNativeValue(extras(source, collections)));
  writeRecords(roots, source);
  const heads = new Map<string, Section>();
  for (const section of (source.sections ?? []) as Section[]) {
    if (heads.has(section.firstSceneId)) throw new Error("Duplicate heading anchor");
    heads.set(section.firstSceneId, section);
  }
  if (source.sections !== undefined) roots.meta.set("sections", true);
  const order: string[] = [];
  const ids = new Set<string>();
  function place(key: string) {
    if (ids.has(key)) throw new Error("Duplicate block identity");
    ids.add(key);
    order.push(key + "#0");
  }
  const sections = new Map([...heads.values()].map(section => [section.id, section]));
  function addHeading(id: string, name: string) {
    const key = headingKey(identity(id));
    place(key);
    roots.headings.set(id, createFormat4Text(name));
    const section = sections.get(id);
    if (section) roots.fields.set(key + "/extra", encodeNativeValue(extras(section, new Set(["id", "name", "firstSceneId"]))));
  }
  if (outline) {
    const rows = new Set(source.rows.map(row => row.id));
    for (const entry of outline) {
      if (entry.kind === "heading") addHeading(entry.id, entry.name);
      else if (rows.has(entry.id)) place(beatKey(entry.id));
    }
  }
  let strand: Format4Text | undefined;
  for (const [index, row] of source.rows.entries()) {
    const id = identity(row.id);
    const heading = heads.get(id);
    if (heading) {
      if (!outline) addHeading(heading.id, heading.name);
      heads.delete(id);
    }
    if (!outline) place(beatKey(id));
    if (!strand || index % 60 === 0) {
      strand = createFormat4Text();
      roots.narration.set("strand/" + id, strand);
    }
    const runs = cells(row);
    strand.insertEmbed(strand.length, { b: id }, {});
    append(doc, strand, runs.narration);
    const visual = createFormat4Text();
    roots.visuals.set(id, visual);
    append(doc, visual, runs.visual);
    const set = (key: string, value: unknown) => {
      if (value !== undefined) roots.fields.set(beatKey(id) + "/" + key, value);
    };
    if (archived.has(id)) set("archived", true);
    set("paraStart", row.paragraphStart);
    set("status", row.status);
    set("duration", row.lengthSeconds);
    const extra = extras(row, beatFields);
    if (Object.keys(extra).length) set("extra", encodeNativeValue(extra));
    if (row.updatedAt !== undefined || row.updatedBy !== undefined) {
      roots.edited.set(id, encodeNativeValue({ updatedAt: row.updatedAt, updatedBy: row.updatedBy }));
    }
    if (row.imageRef === null) set("emptyRef", true);
    rowSlots(row).forEach((slot, rank) => {
      const key = "gallery/" + JSON.stringify([id, rank]);
      writeGallery(roots.fields, key, id, rank, slot);
    });
  }
  if (heads.size) throw new Error("Missing heading anchor");
  roots.order.push(order);
}

function unpack(value: unknown): Record<string, unknown> {
  return typeof value === "string" ? JSON.parse(value) as Record<string, unknown> : {};
}

export function format4ToDocument(s: Format4Session): DocumentShape {
  const { meta, edited } = s.roots;
  const records = readRecords(s.roots);
  const anchors = new Map<string, { rowId: string; field: string }>();
  const rows: DocumentRow[] = [], sections: Section[] = [];
  let heading: { id: string; name: string } | undefined;
  const archived = new Set<string>();
  for (const block of readBlocks(s, true)) {
    const { id } = block;
    if (block.kind === "heading") {
      heading = { ...unpack(get(s, headingKey(id), "extra")), id, name: block.name };
      continue;
    }
    if (heading) sections.push({ ...heading, firstSceneId: id });
    heading = undefined;
    const row: DocumentRow = {
      ...unpack(get(s, beatKey(id), "extra")), ...unpack(edited.get(id)), id,
      audioText: toHtml(block.audioRuns), visualText: toHtml(block.visualRuns),
    };
    if (block.paraStart) row.paragraphStart = true;
    if (block.status !== undefined) row.status = block.status;
    if (block.duration !== undefined) row.lengthSeconds = block.duration;
    if (block.gallery.length || get(s, beatKey(id), "emptyRef")) {
      setRowSlots(row, block.gallery);
      const first = block.gallery[0];
      if (first && Array.isArray(row.imageLinks)) {
        const ranks = new Map(first.links.map((link, index) => [videoLinkKey(link), index]));
        const rank = (link: typeof first.links[number]) => ranks.get(videoLinkKey(link)) ?? ranks.size;
        (row.imageLinks as typeof first.links).sort((a, b) => rank(a) - rank(b));
      }
    }
    if (get(s, beatKey(id), "archived")) archived.add(id);
    else if (records.comments.length) {
      for (const [field, runs] of [["visualText", block.visualRuns], ["audioText", block.audioRuns]] as const) {
        for (const anchor of commentIds(runs)) if (!anchors.has(anchor)) anchors.set(anchor, { rowId: id, field });
      }
    }
    rows.push(row);
  }
  for (const comment of records.comments) {
    if (comment.kind === "conflict" || comment.field === "title") continue;
    const anchor = anchors.get(comment.anchorId || comment.id);
    if (anchor) Object.assign(comment, anchor);
  }
  const fields = unpack(meta.get("extra"));
  for (const key of namedMeta) if (meta.has(key)) fields[key] = JSON.parse(String(meta.get(key))) as unknown;
  const document: DocumentShape = {
    ...fields, title: String(meta.get("title") ?? ""), docId: String(fields.docId ?? ""),
    rev: Number(fields.rev ?? 0), schema: Number(fields.schema ?? 0),
    rows, ...records, ...(sections.length || meta.has("sections") ? { sections } : {}),
  };
  projectArchive(document, archived);
  return document;
}

function convert(source: DocumentShape, cells: Cells, keys?: Iterable<[string, string]>, outline?: readonly NativeOutlineEntry[]) {
  const doc = createFormat4Doc();
  try {
    const roots = declareFormat4Roots(doc);
    let state: Uint8Array | undefined;
    // why: The first transaction on an empty document is the complete update, including the format marker.
    doc.once("update", (update: Uint8Array) => { state = update; });
    doc.transact(() => {
      write(doc, roots, source, cells, outline);
      if (keys) for (const [id, key] of keys) roots.tagKeys.set(id, key);
    });
    const live = attachFormat4Session(doc, roots, trackFormat4Changes(doc, null, LOCAL));
    if (!state || !sameNativeValue(source, format4ToDocument(live))) throw new Error("Format 4 projection changed during conversion");
    const copy = createFormat4Session(state);
    try {
      if (!sameNativeValue(source, format4ToDocument(copy))) throw new Error("Format 4 failed to reopen intact");
      return state;
    } finally { copy.doc.destroy(); }
  } finally { doc.destroy(); }
}

export function documentToFormat4(source: DocumentShape, cells: (html: string) => readonly Run[]): Uint8Array {
  const decoded = new Map<string, ReturnType<Cells>>();
  function decode(row: DocumentRow) {
    const narration = cells(row.audioText ?? ""), visual = cells(row.visualText ?? "");
    decoded.set(row.id, { narration, visual });
    const html = (runs: readonly Run[]) => toHtml(runs.map(run => nativeFileRun(run).run));
    return { ...row, audioText: html(narration), visualText: html(visual) };
  }
  const canonical: DocumentShape = { ...source, rows: source.rows.map(decode) };
  if (source.archivedBeats) canonical.archivedBeats = archivedBeats(source).map(decode);
  return convert(canonical, row => {
    const runs = decoded.get(row.id);
    if (!runs) throw new Error("Missing decoded row");
    return runs;
  });
}

export function upgradeNativeToFormat4(bytes: Uint8Array): Uint8Array {
  if (!hasNativeFormat(bytes)) throw new Error("Incomplete or invalid native script");
  const doc = createFormat4Doc();
  try {
    const roots = declareNativeRoots(doc);
    trackFormat4Changes(doc, bytes, LOCAL).destroy();
    const problems = validateJoinUpgradeSource(roots);
    if (problems.some(problem => problem.kind === "hidden-units")) throw new Error("Malformed native cell");
    const title = roots.meta.get("title") as Format4Text;
    if (title.toDelta().some((item: { insert: unknown }) => typeof item.insert !== "string")) {
      throw new Error("Malformed native title");
    }
    return readNativeOnce(roots, reader => convert(reader.document(), row => {
      const visible = reader.row(row.id);
      if (!visible) throw new Error("Missing native row");
      return visible;
    }, roots.tagKeys, reader.outline()));
  } finally { doc.destroy(); }
}
