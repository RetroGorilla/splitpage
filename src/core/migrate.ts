import { normalizeImageRef } from "../../shared/blob-policy.ts";
import { normalizeDocId } from "../../shared/doc-id-policy.ts";
import { BROLL_STATUS_IDS, BROLL_TEXT_MAX, brollStatusId, normalizeBrollProps } from "./document/broll.ts";
import { HTML_CELLS_SCHEMA, SCHEMA_VERSION, STATE_FIELDS, TYPED_TEXT_SCHEMA } from "./document/fields.ts";
import { stripSavedMarkup } from "./document/saved-markup.ts";
import type { StateField } from "./document/fields.ts";
import { gallerySize, normalizeRowGallery } from "./document/gallery.ts";
import type { GalleryOverflow, GalleryRow, ReportGalleryOverflow } from "./document/gallery.ts";
import { normalizeDocumentTitle } from "./document/file-title.ts";
import { deriveDocId, docIdEmbeddedIn } from "./document/ids.ts";
import { createLoadIds } from "./document/load-ids.ts";
import { titleText } from "./document/packaging.ts";
import { mediaComments } from "./document/media.ts";
import type { CellMedia, MediaComment, MediaField, MediaRow } from "./document/media.ts";
import type { IdSource, ImageSource } from "./document/ports.ts";
import { TAG_CATEGORY_IDS, TAG_STATUS_IDS, ensureTagIds, normalizeTagName, tagCategoryId, tagKey, tagStatusId, unmergedTagEdits } from "./document/tags.ts";
import type { TagRecord } from "./document/tags.ts";
import type { ValidatedDocument } from "./document/validated.ts";
import {
  PATH_MAX,
  brokenCutOf,
  cappedLongText,
  cappedName,
  cappedText,
  cleanId,
  legacyMdToHtml,
  plainName,
  plainText,
  safeImageSrc,
  settledNames,
  storedImageHtml,
  textOf,
  typedText,
  withoutLoneSurrogates
} from "./document/text-policy.ts";
import { conflictRecordOf } from "./document/record-conflict.ts";
import { normalizeBeatLength, rowStatusId } from "./document/timing.ts";
import { scenesInOrder, writeScenes } from "./document/scenes.ts";
import { applyBrollRecords, brollCutRenames, brollInStoredField, brollNameJoins, inlineBrollNames, planBrollRecords } from "./production/broll.ts";
import type { BrollShot, LineShotIds } from "./production/broll.ts";
import type { FieldHtml, ProductionReaders, ProductionRow } from "./production/ports.ts";
import { TAG_FIELDS, collectTagsFromRows, cueCutRenames, missingRegistryTags, plainTagNames, retagMarks } from "./production/tags.ts";
import { syncCommentAnchors } from "./text/anchors.ts";
import { toHtml } from "./text/html.ts";
import { toPlainText } from "./text/projections.ts";
import type { DecodeOptions } from "./text/ports.ts";
import type { Run } from "./text/runs.ts";

type MigrateDecoder = (html: string, opts: DecodeOptions) => readonly Run[];

export type LoadOverflow = GalleryOverflow & { readonly cutNote?: { readonly line: "note" | "cuts"; readonly of: string } };

export interface MigratePorts {
  images: ImageSource;
  sanitize: (html: unknown, ids?: IdSource) => string;
  htmlIds?: (html: string) => readonly string[];
  decode: MigrateDecoder;
  videoCardHtml: (href: string) => string;
  readers: ProductionReaders;
  ids: IdSource;
  fields?: readonly StateField[] | undefined;
  brollLines?: LineShotIds | undefined;
  onGalleryOverflow?: ReportGalleryOverflow | undefined;
  readingSpeed?: number | undefined;
}

export interface DocumentOrigin {
  kind: string;
  serverId?: unknown;
  fallbackId?: unknown;
  readingSpeed?: number | undefined;
}

type Bag = Record<string, unknown>;

function isObject(v: unknown): v is Bag {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function objectsIn(value: unknown): Bag[] {
  return Array.isArray(value) ? (value as unknown[]).filter(isObject) : [];
}

function reservedIds(s: Bag, ports: MigratePorts): Set<string> {
  const records = [s.rows, s.comments, s.people, s.productionTags, s.brollShots, s.sections].flatMap(objectsIn);
  const replies = objectsIn(s.comments).flatMap(c => objectsIn(c.replies));
  const all = records.concat(replies);
  const reserved = new Set(all.map(r => cleanId(r.id)).filter(Boolean));
  if (ports.htmlIds) {
    for (const record of all) {
      for (const field of ["visualText", "audioText", "body"]) {
        const html = record[field];
        if (typeof html === "string" && /data-/i.test(html)) {
          ports.htmlIds(html).forEach(id => { const clean = cleanId(id); if (clean) reserved.add(clean); });
        }
      }
    }
  }
  return reserved;
}

export function isDocumentObject(raw: unknown): raw is Record<string, unknown> {
  return isObject(raw);
}

function stampOrNull(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

const MEDIA_FIELDS: readonly MediaField[] = ["visualText", "audioText"];

function moveMediaOutOfCell(row: Bag, field: MediaField, ports: MigratePorts): MediaComment[] {
  const found: CellMedia[] = [];
  const cell = ports.decode(row[field] as string, { onMedia: function (m) { found.push(m); } });
  row[field] = toHtml(cell);
  return mediaComments(row as unknown as MediaRow, field, found, ports.images, ports.videoCardHtml);
}

function textOfName(item: Bag): string {
  return typedText(item.name);
}

function nameKey(name: string): string {
  return normalizeTagName(name);
}

function cueRenamesFor(tags: readonly Bag[], rows: readonly ProductionRow[], readers: ProductionReaders): (string | undefined)[] | undefined {
  if (!tags.some(function (t) { return t.cat === "sound"; })) return undefined;
  const renames = cueCutRenames(rows, readers);
  const claimed: Record<string, boolean> = Object.create(null), used: Record<string, boolean> = Object.create(null);
  tags.forEach(function (t) {
    if (t.cat !== "sound") return;
    claimed[nameKey(textOfName(t))] = true;
    claimed[nameKey(cappedText(t.name, 80))] = true;
  });
  const first: boolean[] = [];
  const wanted = tags.map(function (t) {
    const key = t.cat === "sound" ? nameKey(textOfName(t)) : "";
    first.push(!!key && !used[key]);
    if (!key || used[key]) return undefined;
    used[key] = true;
    const name = renames.byOldCut[key];
    if (name) claimed[nameKey(name)] = true;
    return name;
  });
  return wanted.map(function (name, at) {
    if (name || !first[at]) return name;
    const text = textOfName(tags[at] as Bag);
    const hit = renames.long.find(function (n) { return !claimed[nameKey(n)] && brokenCutOf(text, n, 80); });
    if (hit) claimed[nameKey(hit)] = true;
    return hit;
  });
}

function soundRenames(tags: readonly Bag[], names: readonly string[], wanted: readonly (string | undefined)[] | undefined): Record<string, string> | null {
  if (!wanted) return null;
  const kept: Record<string, boolean> = Object.create(null), out: Record<string, string> = Object.create(null);
  let any = false;
  tags.forEach(function (t, at) {
    if (t.cat === "sound" && names[at]) kept[nameKey(names[at] as string)] = true;
  });
  wanted.forEach(function (name, at) {
    if (!name || names[at] !== name) return;
    const old = nameKey(cappedText((tags[at] as Bag).name, 80));
    if (kept[old]) return;
    out[old] = name;
    any = true;
  });
  return any ? out : null;
}

function retagRenamedSounds(rows: readonly Bag[], renames: Record<string, string> | null, readers: ProductionReaders): void {
  if (!renames) return;
  rows.forEach(function (r) {
    TAG_FIELDS.forEach(function (field) {
      r[field] = retagMarks(r[field] as string, "sound", renames, readers);
    });
  });
}

function shotRenamesFor(shots: readonly Bag[], rows: readonly ProductionRow[], readers: ProductionReaders): (string | undefined)[] | undefined {
  if (!shots.length) return undefined;
  const renames = brollCutRenames(rows, readers, shots.map(function (b) { return b.id as string; }));
  if (!renames.lines.length) return undefined;
  const wanted: (string | undefined)[] = shots.map(function () { return undefined; });
  const texts = shots.map(textOfName), named: Record<string, boolean> = Object.create(null);
  texts.forEach(function (text) {
    named[nameKey(text)] = true;
    named[nameKey(cappedName(text, 200))] = true;
  });
  renames.lines.forEach(function (line) {
    const free = !named[nameKey(line.name)];
    for (let at = 0; at < shots.length; at++) {
      const text = texts[at] as string;
      if (wanted[at] || renames.held[(shots[at] as Bag).id as string]) continue;
      if (!(line.key && nameKey(text) === line.key) && !(free && brokenCutOf(text, line.name, 200))) continue;
      wanted[at] = line.name;
      return;
    }
  });
  return wanted;
}

// why: normalizing drops the later record of a repeated id; rename it the same way on every read.
function separateIds(items: Bag[], reserved: () => Set<string>): void {
  const own = new Set(items.map(item => cleanId(item.id)));
  const used = new Set<string>();
  items.forEach(function (item) {
    let id = cleanId(item.id);
    if (!id) return;
    if (used.has(id)) {
      const taken = reserved();
      let suffix = 0;
      do { suffix++; } while (own.has(id + "-" + suffix) || taken.has(id + "-" + suffix));
      id += "-" + suffix;
      item.id = id;
      taken.add(id);
    }
    used.add(id);
  });
}

// why: a repaired heading must not take a beat from a heading that was readable before the repair.
function repairSceneIds(s: Bag, rows: readonly Bag[], mint: (prefix: string) => string): void {
  const beats = new Set(rows.map(row => row.id));
  const shown = objectsIn(s.sections).filter(scene => cappedText(scene.name, 200) && beats.has(scene.firstSceneId));
  const used = new Set<string>(), held = new Set<unknown>();
  const broken = shown.filter(function (scene) {
    const id = scene.id;
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]+$/.test(id) || used.has(id)) return true;
    used.add(id);
    held.add(scene.firstSceneId);
    return false;
  });
  broken.filter(scene => !held.has(scene.firstSceneId)).forEach(function (scene) {
    scene.id = mint("sc");
    held.add(scene.firstSceneId);
  });
  s.sections = shown;
}

function readPackaging(p: Bag, images: ImageSource, mint: (prefix: string) => string, reserved: () => Set<string>): void {
  objectsIn(p.thumbnails).forEach(function (t) {
    const legacy = safeImageSrc(t.visualImage);
    const ref = legacy ? images.fromDataUrl(legacy) : null;
    if (ref) t.imageRef = ref;
    delete t.visualImage;
    if (!cleanId(t.id)) t.id = mint("pk");
  });
  objectsIn(p.titles).forEach(function (t) { if (!cleanId(t.id)) t.id = mint("pt"); });
  objectsIn(p.pairs).forEach(function (t) { if (!cleanId(t.id)) t.id = mint("pp"); });
  separateIds(objectsIn(p.thumbnails).filter(t => normalizeImageRef(t.imageRef)), reserved);
  separateIds(objectsIn(p.titles).filter(t => titleText(t.text)), reserved);
}

export function migrateRows(input: unknown, ports: MigratePorts, limitMalformedGallery = !!ports.onGalleryOverflow): ValidatedDocument {
  const s: Bag = isDocumentObject(input) ? input : { title: "Untitled Script", rows: [], comments: [] };
  const fields = ports.fields || STATE_FIELDS;
  const ids = ports.ids;
  const legacy = typeof s.schema !== "number" || s.schema < HTML_CELLS_SCHEMA;
  const markupInText = typeof s.schema !== "number" || s.schema < TYPED_TEXT_SCHEMA;
  if (markupInText) stripSavedMarkup(s);

  const hadTagRegistry = "productionTags" in s;

  fields.forEach(function (f) {
    if (!f.def || s[f.key] !== undefined) return;
    s[f.key] = f.key === "wordsPerMinute" && ports.readingSpeed !== undefined ? ports.readingSpeed : f.def();
  });

  if (!Array.isArray(s.rows)) s.rows = [];
  s.rows = (s.rows as unknown[]).filter(isObject);
  const liveCount = (s.rows as Bag[]).length;
  if (Array.isArray(s.archivedBeats)) s.rows = (s.rows as Bag[]).concat(s.archivedBeats.filter(isObject));
  delete s.archivedBeats;
  const originalRowIds = (s.rows as Bag[]).map(function (r) { return cleanId(r.id); });
  const loadIds = createLoadIds(function () { return s; }, function () { return reservedIds(s, ports); });
  const loadedIds: IdSource = { docId: ids.docId, id: loadIds.id };
  function sanitize(html: unknown): string {
    return ports.sanitize(html, loadedIds);
  }
  const usedRowIds = new Set<string>();
  const duplicateRowIds = new Set<string>();
  const rowIdSuffixes = new Map<string, number>();
  const galleryOptions = { limitMalformed: limitMalformedGallery };
  const reportGalleryOverflow = ports.onGalleryOverflow;
  let movedMedia: MediaComment[] = [];
  (s.rows as Bag[]).forEach(function (r, at) {
    let id = originalRowIds[at] || loadIds.id("r");
    if (originalRowIds[at] && usedRowIds.has(id)) {
      duplicateRowIds.add(id);
      const reservedRowIds = loadIds.reserved();
      // why: Disk reloads must repair the same scene identically, or draft recovery mistakes it for a new scene.
      let suffix = rowIdSuffixes.get(id) || 0;
      do { suffix++; } while (reservedRowIds.has(id + "-" + suffix));
      rowIdSuffixes.set(id, suffix);
      id += "-" + suffix;
      reservedRowIds.add(id);
    }
    r.id = id;
    usedRowIds.add(id);
    r.status = rowStatusId(r.status) ? r.status : "todo";
    const setLength = normalizeBeatLength(r.lengthSeconds);
    if (setLength === undefined) delete r.lengthSeconds; else r.lengthSeconds = setLength;
    if (r.paragraphStart !== true) delete r.paragraphStart;
    r.visualText = sanitize(legacy ? legacyMdToHtml(r.visualText || "") : textOf(r.visualText || ""));
    r.audioText = sanitize(legacy ? legacyMdToHtml(r.audioText || "") : textOf(r.audioText || ""));
    if (markupInText) MEDIA_FIELDS.forEach(function (field) { r[field] = plainTagNames(r[field] as string, ports.decode); });
    if (reportGalleryOverflow) {
      const otherNames = new Set<string>();
      const links: NonNullable<GalleryOverflow["links"]>[number][] = [];
      const dropped = normalizeRowGallery(r as GalleryRow, ports.images, {
        ...galleryOptions, otherNames,
        onLinkOverflow: (kept, dropped) => links.push({ kept, dropped })
      });
      if (dropped || links.length || otherNames.size) reportGalleryOverflow({ rowId: id, kept: gallerySize(r), dropped,
        ...(links.length ? { links } : {}), ...(otherNames.size ? { otherNames: [...otherNames] } : {}) });
    } else normalizeRowGallery(r as GalleryRow, ports.images, galleryOptions);
    if (!r.updatedAt) r.updatedAt = "";
    r.updatedBy = r.updatedBy ? plainName(r.updatedBy) : null;
    MEDIA_FIELDS.forEach(function (field) {
      if (/<img|video-embed-card/.test(r[field] as string)) movedMedia = movedMedia.concat(moveMediaOutOfCell(r, field, ports));
    });
  });

  if (!Array.isArray(s.comments)) s.comments = [];
  s.comments = (s.comments as unknown[]).filter(isObject);
  (s.comments as Bag[]).forEach(function (c) {
    c.id = cleanId(c.id) || loadIds.id("c");
  });
  if (movedMedia.length) {
    const haveComment: Record<string, boolean> = Object.create(null);
    (s.comments as Bag[]).forEach(function (c) { haveComment[c.id as string] = true; });
    movedMedia.forEach(function (c) {
      if (haveComment[c.id]) return;
      haveComment[c.id] = true;
      (s.comments as unknown[]).push(c);
    });
  }
  (s.comments as Bag[]).forEach(function (c) {
    if (c.field === "title" || conflictRecordOf(c)) {
      c.rowId = null;
      c.anchorId = null;
    } else {
      c.rowId = cleanId(c.rowId) || loadIds.id("r-orphan");
      c.anchorId = cleanId(c.anchorId) || c.id;
      c.field = (c.field === "visualText" || c.field === "visualImage") ? c.field : "audioText";
    }
    if (!Array.isArray(c.replies)) c.replies = [];
    c.replies = (c.replies as unknown[]).filter(isObject);
    (c.replies as Bag[]).forEach(function (rep) {
      rep.id = cleanId(rep.id) || loadIds.id("rp");
      rep.body = sanitize(textOf(rep.body || ""));
      rep.author = plainName(rep.author);
      if (rep.createdAt !== undefined) rep.createdAt = stampOrNull(rep.createdAt);
    });
    c.body = sanitize(textOf(c.body || ""));
    c.quotedText = withoutLoneSurrogates(typedText(c.quotedText));
    if (typeof c.resolved !== "boolean") c.resolved = false;
    c.author = plainName(c.author);
    if (c.createdAt !== undefined) c.createdAt = stampOrNull(c.createdAt);
    c.updatedAt = stampOrNull(c.updatedAt) || c.createdAt || null;
    if (c.kind !== "conflict") c.kind = "anchor";
    if (c.kind === "conflict" && c.field === "visualImage") {
      const bodyImg = /<img\b[^>]*\sdata-blob="([0-9a-f]{64})"/.exec(c.body as string);
      const bodyRec = bodyImg ? ports.images.known(bodyImg[1] as string) : null;
      c.imageValue = bodyRec || normalizeImageRef(c.imageValue) || null;
      c.body = c.imageValue ? storedImageHtml(c.imageValue) : "";
    } else if ("imageValue" in c) {
      delete c.imageValue;
    }
    if (!c.resolved) {
      c.resolvedBy = null;
      c.resolvedAt = null;
    } else {
      const resolvedByClean = c.resolvedBy ? cappedText(c.resolvedBy, 80) : "";
      c.resolvedBy = resolvedByClean || null;
      c.resolvedAt = (c.resolvedBy && typeof c.resolvedAt === "string" && c.resolvedAt) ? c.resolvedAt : null;
    }
    c.assignee = c.assignee ? cappedText(c.assignee, 80) : "";
  });
  syncCommentAnchors(s as ValidatedDocument, ports.readers.cellOf);

  if (!Array.isArray(s.people)) s.people = [];
  s.people = (s.people as unknown[]).filter(isObject);
  (s.people as Bag[]).forEach(function (p) {
    p.id = cleanId(p.id) || loadIds.id("p");
  });
  const peopleNames = settledNames((s.people as Bag[]).map(textOfName), 60, nameKey);
  (s.people as Bag[]).forEach(function (p, at) { p.name = peopleNames[at]; });
  s.people = (s.people as Bag[]).filter(function (p) { return p.name; });
  const knownPeople: Record<string, boolean> = Object.create(null);
  (s.people as Bag[]).forEach(function (p) { knownPeople[p.id as string] = true; });

  if (!hadTagRegistry || !Array.isArray(s.productionTags)) {
    s.productionTags = collectTagsFromRows(s.rows as ProductionRow[], ports.readers).map(function (t) {
      return { cat: t.catId, name: t.name };
    });
  }
  s.productionTags = (s.productionTags as unknown[]).filter(isObject);
  const tags = s.productionTags as Bag[];
  tags.forEach(function (t) { t.cat = tagCategoryId(t.cat) || TAG_CATEGORY_IDS[0]; });
  const cueWanted = cueRenamesFor(tags, s.rows as ProductionRow[], ports.readers);
  const tagNames = settledNames(tags.map(textOfName), 80, function (name, at) {
    return tagKey((tags[at] as Bag).cat as string, name);
  }, cueWanted);
  retagRenamedSounds(s.rows as Bag[], soundRenames(tags, tagNames, cueWanted), ports.readers);
  function reportCutNote(line: "note" | "cuts", of: unknown, value: unknown): void {
    if ([...typedText(value)].length <= 2000) return;
    const cut: LoadOverflow = { rowId: "", kept: 0, dropped: 0, cutNote: { line, of: typedText(of) } };
    reportGalleryOverflow?.(cut);
  }
  tags.forEach(function (t, at) {
    t.name = tagNames[at];
    reportCutNote("note", t.name, t.notes);
    t.status = tagStatusId(t.status) || TAG_STATUS_IDS[0];
    t.owner = typeof t.owner === "string" && knownPeople[t.owner] ? t.owner : "";
    t.notes = cappedLongText(typedText(t.notes), 2000);
    if (Object.hasOwn(t, "path")) {
      const path = cappedText(t.path, PATH_MAX);
      if (path) t.path = path;
      else delete t.path;
    }
    if (t.sharedFold !== true) delete t.sharedFold;
    if (Object.hasOwn(t, "unmergedEdits")) {
      const edits = unmergedTagEdits(t.unmergedEdits).filter(function (edit) { return edit.field !== "owner" || knownPeople[edit.value]; });
      if (edits.length) t.unmergedEdits = edits;
      else delete t.unmergedEdits;
    }
  });
  s.productionTags = (s.productionTags as Bag[]).filter(function (t) { return t.name; });
  missingRegistryTags(s.rows as ProductionRow[], s.productionTags as TagRecord[], ports.readers).forEach(function (t) {
    (s.productionTags as unknown[]).push(t);
  });
  ensureTagIds(s.productionTags as TagRecord[]);

  if (!Array.isArray(s.brollShots)) s.brollShots = [];
  s.brollShots = (s.brollShots as unknown[]).filter(isObject);
  const shots = s.brollShots as Bag[];
  shots.forEach(function (b) { b.id = cleanId(b.id) || loadIds.id("bs"); });
  const shotNames = settledNames(shots.map(textOfName), 200, nameKey, shotRenamesFor(shots, s.rows as ProductionRow[], ports.readers));
  shots.forEach(function (b, at) {
    b.name = shotNames[at];
    reportCutNote("note", b.name, b.notes);
    reportCutNote("cuts", b.name, b.audioRef);
    b.desc = cappedLongText(typedText(b.desc), BROLL_TEXT_MAX);
    b.status = brollStatusId(b.status) || BROLL_STATUS_IDS[0];
    b.reshoot = b.reshoot === true;
    b.notes = cappedLongText(typedText(b.notes), BROLL_TEXT_MAX);
    b.audioRef = cappedLongText(typedText(b.audioRef), BROLL_TEXT_MAX);
    b.location = cappedText(b.location, 80);
    b.owner = typeof b.owner === "string" && knownPeople[b.owner] ? b.owner : "";
    b.origin = b.origin === "list" ? "list" : "script";
    b.props = normalizeBrollProps(b.props, s.productionTags as TagRecord[]);
  });
  s.brollShots = (s.brollShots as Bag[]).filter(function (b) { return b.name; });
  const readers = ports.readers;
  // why: a saved shot record distinguishes a split shot from an unused label.
  const scriptShotNames = new Map((s.brollShots as BrollShot[]).filter(shot => shot.origin === "script").map(shot => [shot.id, shot.name]));
  const seenKeys = new Set<string>(), repeatedKeys = new Set<string>();
  if (scriptShotNames.size) for (const row of (s as ValidatedDocument).rows) {
    const html = row.visualText;
    if (!html?.includes("data-broll-id=")) continue;
    for (const run of readers.cellOf(html)) {
      if (run.atom !== "broll" || !scriptShotNames.has(run.id)) continue;
      if (seenKeys.has(run.id)) repeatedKeys.add(run.id);
      seenKeys.add(run.id);
    }
  }
  for (const id of repeatedKeys) scriptShotNames.delete(id);
  const storedName = (id: string) => scriptShotNames.get(id);
  const knownShot = (id: string) => scriptShotNames.has(id);
  if (scriptShotNames.size) for (const row of (s as ValidatedDocument).rows) {
    const html = row.visualText;
    if (!html?.includes("data-broll-id=") || !html.includes("<br>")) continue;
    const cell = readers.cellOf(html);
    const joins = brollNameJoins(cell, knownShot);
    if (joins.size) row.visualText = toHtml(inlineBrollNames(cell, joins));
  }
  const shotIds: IdSource = { docId: ids.docId, id: loadIds.id };
  const savedReaders = scriptShotNames.size ? { ...readers, brollInField: (html: FieldHtml) =>
    brollInStoredField(html, readers, storedName) } : readers;
  applyBrollRecords(s.brollShots as BrollShot[], planBrollRecords(s as ValidatedDocument, savedReaders, shotIds, function (html) {
    const words = toPlainText(readers.cellOf(html || ""));
    return markupInText ? plainText(words) : words;
  }, null, ports.brollLines, ports.brollLines ? function () { return loadIds.id("bs"); } : undefined));

  if (isObject(s.packaging)) readPackaging(s.packaging, ports.images, loadIds.id, loadIds.reserved);

  if (duplicateRowIds.size && Array.isArray(s.sections)) {
    s.sections.filter(isObject).forEach(function (scene) {
      const firstSceneId = cleanId(scene.firstSceneId);
      if (duplicateRowIds.has(firstSceneId)) scene.firstSceneId = firstSceneId;
    });
  }
  if (Array.isArray(s.sections)) repairSceneIds(s, (s.rows as Bag[]).slice(0, liveCount), loadIds.id);
  fields.forEach(function (f) {
    if (!f.normalize || !(f.key in s)) return;
    const value = f.normalize(s[f.key]);
    if (value === undefined) Reflect.deleteProperty(s, f.key);
    else s[f.key] = value;
  });

  s.title = normalizeDocumentTitle(s.title, markupInText ? s.titleOrigin : "user");
  if (!Number.isFinite(s.rev)) s.rev = 0;
  const archive = (s.rows as Bag[]).splice(liveCount);
  if (archive.length) s.archivedBeats = archive;
  if ("sections" in s) writeScenes(s, scenesInOrder({ rows: s.rows as { id: string }[], sections: s.sections }));
  s.docId = normalizeDocId(s.docId) || ids.docId();
  s.schema = SCHEMA_VERSION;
  return s as ValidatedDocument;
}

export function enterSharedDocument(projected: unknown): ValidatedDocument {
  if (!isDocumentObject(projected) || !Array.isArray(projected.rows)) throw new TypeError("A shared session enters only a projected document");
  return projected as ValidatedDocument;
}

export function migrateDocument(raw: unknown, origin: DocumentOrigin | null | undefined, ports: MigratePorts): ValidatedDocument {
  const from = origin || { kind: "fresh" };
  const embedded = docIdEmbeddedIn(raw);
  let seed = "";
  if (!embedded) {
    try { seed = String(JSON.stringify(raw)); } catch { seed = ""; }
  }
  const s = migrateRows(raw, from.readingSpeed === undefined ? ports : { ...ports, readingSpeed: from.readingSpeed },
    from.kind === "file" || !!ports.onGalleryOverflow);
  if (embedded) return s;
  if (from.kind === "file") {
    s.docId = deriveDocId("splitpage-file", seed);
  } else if (from.kind === "server") {
    const serverId = from.serverId == null ? "" : String(from.serverId);
    const fallback = normalizeDocId(from.fallbackId);
    if (fallback) s.docId = fallback;
    else if (serverId) s.docId = deriveDocId("splitpage-server-doc", serverId);
  }
  return s;
}
