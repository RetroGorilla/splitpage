import { randomHexBytes, randomIds } from "../../adapters/identity/ids.ts";
import { freshBrollIds, takenBrollIds } from "../../application/commands/clipboard.ts";
import type { DocumentShape } from "../../core/document/validated.ts";
import { beatPos, orderedRange, pasteText, withinOneBeat } from "../../core/flow/flow.ts";
import type { FlowDoc, FlowEdit, FlowOutcome, FlowPorts, FlowPos, FlowRange } from "../../core/flow/flow.ts";
import type { DocumentView } from "../../application/session/document-session.ts";
import { copyFlowClipboard, pasteFlowClipboard } from "../../features/clipboard/flow-clip.ts";
import { migrateRows } from "../document-ports.ts";
import { isPlaceCategory } from "../../core/production/places.ts";
import { archivedTagKeys, mentionedTagKeys, separatePlaces } from "../../core/production/separate-places.ts";
import { pastedTagRemovalNotice, pastedTagWords } from "../../core/production/tag-rename.ts";
import type { PastedTagRemoval } from "../../core/production/tag-rename.ts";
import { newBrollShot } from "../../core/document/broll.ts";
import { brollInCell } from "../../core/production/broll.ts";
import { tagsKeptAround } from "../../core/production/tag-word.ts";
import { brollSeedOf } from "../../application/production/broll-records.ts";
import { autoLinkCell } from "../../core/text/links.ts";
import { text as portText } from "./ports/text.ts";
import { flattenCues } from "../../core/text/cues.ts";
import { flattenDirections } from "../../core/text/directions.ts";
import { deleteRange, insertOnOwnLines, replaceText, sliceCell } from "../../core/text/edits.ts";
import { cellLength, cleanText, commentIds, holdsMedia, projection, sameCell, tagIds, tagNameOf, tagStack, withTagStack } from "../../core/text/runs.ts";
import type { Run } from "../../core/text/runs.ts";
import { cellFromClipboard, clipboardOfCell, readCellPaste, unnumberedCell } from "../../features/clipboard/cell-clipboard.ts";
import { readSelection } from "../../features/common/cell-dom.ts";
import { emojiPicturesToText } from "../../features/common/clipboard-html.ts";
import { inheritOpenedTags } from "../../features/common/clipboard-tags.ts";
import type { NativeWriterEdit } from "../../adapters/collab/native/session-edits.ts";
import type { NativeEditorRecords } from "./native-shared-records.ts";
import { inertBody, scriptCellOf } from "../richtext.ts";
import { losesPlainWords, withoutWordNotes } from "../../features/clipboard/plain-words.ts";
import { pastedParagraphs } from "./pasted-paragraphs.ts";

export const PICTURE_NOT_ADDED_AFTER_SWITCH = "The picture finished loading after the script changed, so it was not added.";
const PICTURE_PASTE_UNSUPPORTED = "native-input-unavailable";
const PICTURE_PASTE_STALE = "native-selection-stale";

export interface InlinePaste {
  readonly kind: "paste";
  readonly text: string;
  readonly html: string;
  readonly pictures?: NativeWriterEdit["pastedPictures"];
  readonly videoFiles?: NativeWriterEdit["pastedVideoFiles"];
  readonly revision?: number;
  readonly videoLinks?: boolean;
  readonly drop?: boolean;
  readonly unreadable?: string | undefined;
}

export interface SharedPicturePastePorts {
  readonly target: (cell: Element) => Element | null;
  readonly preparePictures?: NativeEditorRecords["preparePictures"] | undefined;
  readonly native: {
    readonly revision: () => number;
    readonly isClosingOrClosed: () => boolean;
  };
  readonly admissionRefusal: () => string | null;
  readonly refuse: (reason: string) => void;
  readonly isActive: () => boolean;
  readonly canPasteBeats: () => boolean;
  readonly isShared: () => boolean;
  readonly readVideoFiles: (files: readonly File[], html: string) => Promise<NonNullable<NativeWriterEdit["pastedVideoFiles"]>>;
  readonly warn: (message: string) => void;
  readonly inline: (target: Element, edit: InlinePaste) => void;
}

export function htmlWithEmojiText(html: string): string {
  if (!/<img\b/i.test(html)) return html;
  const body = inertBody(html);
  emojiPicturesToText(body);
  return body.innerHTML;
}

function htmlWithoutImages(html: string): string {
  const body = inertBody(html);
  body.querySelectorAll("img").forEach(image => image.remove());
  return body.innerHTML;
}

function hasPastedCaption(html: string, plain: string): boolean {
  const parsed = cellFromClipboard(html ? htmlWithoutImages(html) : "", plain, { extractMedia: true, cleanLinks: true });
  return cellLength(parsed.cell) > 0 || parsed.attach.length > 0;
}

export function hasPastedWords(html: string, plain: string): boolean {
  return cellLength(cellFromClipboard(html, plain, { extractMedia: false }).cell) > 0;
}

export function hasWordsBesidePictures(data: DataTransfer): boolean {
  return Array.from(data.files).every(file => file.type.startsWith("image/")) &&
    hasPastedCaption(data.getData("text/html"), data.getData("text/plain"));
}

export async function pasteSharedPictureCaption(
  cell: Element, files: readonly File[], text: string, html: string, ports: SharedPicturePastePorts
): Promise<void> {
  const target = ports.target(cell);
  const selection = target && readSelection(target, document.getSelection());
  if (!target || !selection || !ports.preparePictures || document.activeElement !== target) {
    ports.refuse(PICTURE_PASTE_UNSUPPORTED);
    return;
  }
  const revision = ports.native.revision();
  const refusal = ports.admissionRefusal();
  if (refusal) { ports.refuse(refusal); return; }
  const video = !ports.isShared() && files.length > 0 && files.every(file => file.type.startsWith("video/"));
  const prepared = video
    ? { refs: undefined, videoFiles: await ports.readVideoFiles(files, html) }
    : await ports.preparePictures(files, html, !hasPastedCaption(html, text));
  if (!prepared) return;
  if (!ports.isActive() || ports.native.isClosingOrClosed()) {
    if (!files.length && prepared.refs?.length === 0 && !hasPastedCaption(html, text)) return;
    ports.warn(PICTURE_NOT_ADDED_AFTER_SWITCH);
    return;
  }
  const current = readSelection(target, document.getSelection());
  if (!ports.canPasteBeats() || ports.native.revision() !== revision || document.activeElement !== target ||
      current?.anchor !== selection.anchor || current.head !== selection.head) {
    ports.refuse(PICTURE_PASTE_STALE);
    return;
  }
  ports.inline(target, {
    kind: "paste", text, html, pictures: prepared.refs,
    videoFiles: "videoFiles" in prepared ? prepared.videoFiles : undefined, revision, videoLinks: true,
    unreadable: "unreadable" in prepared ? prepared.unreadable : undefined
  });
}

export function sharedPastedRecords(doc: DocumentView, next: NonNullable<FlowEdit["clipboard"]>) {
  const copies = next.comments.slice(doc.comments.length);
  const moves: { id: string; from: string; to: string }[] = [];
  for (const [index, original] of doc.comments.entries()) {
    const pasted = next.comments[index];
    if (!pasted || pasted.id !== original.id) return null;
    if (pasted.rowId === original.rowId) continue;
    if (!original.rowId || !pasted.rowId || original.kind === "conflict") return null;
    moves.push({ id: original.id, from: original.rowId, to: pasted.rowId });
  }
  for (const field of ["people", "productionTags", "brollShots"] as const) {
    if (JSON.stringify(next[field].slice(0, doc[field].length)) !== JSON.stringify(doc[field])) return null;
  }
  const people = next.people.slice(doc.people.length), tags = next.productionTags.slice(doc.productionTags.length);
  const shots = next.brollShots.slice(doc.brollShots.length);
  return {
    ...(copies.length || moves.length ? { pastedComments: { copies, moves } } : {}),
    ...(people.length || tags.length || shots.length ? { pastedProduction: { people, tags, shots } } : {})
  };
}

const PASTED_REGISTRIES = ["people", "productionTags", "brollShots"] as const;

export function readSharedWriterPaste(doc: DocumentView, range: FlowRange, data: DataTransfer, ports: FlowPorts,
  stageRecords: (save: () => void) => void, hasBeat: (id: string) => boolean): FlowOutcome | undefined {
  const pending: (() => void)[] = [];
  const stage = (save: () => void) => { pending.push(save); };
  const migrated = new Map<string, { readonly count: number; readonly json: string }>();
  const pasted = pasteFlowClipboard(doc, range, data, ports, inertBody, raw => {
    const state = migrateRows(raw, undefined, undefined, stage);
    for (const field of PASTED_REGISTRIES) migrated.set(field, { count: state[field].length, json: JSON.stringify(state[field]) });
    return state;
  }, stage, true, { hasBeat, stageMove: stage });
  if (!pasted || !("rows" in pasted) || !pasted.clipboard) return pasted;
  stageRecords(() => { for (const save of pending) save(); });
  const next = pasted.clipboard;
  // why: a shot's stored words trail its line until a load refreshes them; that refresh is not the paste's change
  const withoutRefresh = <T>(field: typeof PASTED_REGISTRIES[number], live: readonly T[], after: T[]): T[] => {
    const before = migrated.get(field);
    return before && JSON.stringify(after.slice(0, before.count)) === before.json ? [...live, ...after.slice(before.count)] : after;
  };
  const live = doc as unknown as DocumentShape;
  return { ...pasted, clipboard: {
    comments: next.comments,
    people: withoutRefresh("people", live.people, next.people),
    productionTags: withoutRefresh("productionTags", live.productionTags, next.productionTags),
    brollShots: withoutRefresh("brollShots", live.brollShots, next.brollShots)
  } };
}

export function writeSharedWriterCut(data: DataTransfer, doc: DocumentView, beat: string, from: number, to: number, ports: FlowPorts) {
  copyFlowClipboard(doc, { anchor: beatPos(beat, from), head: beatPos(beat, to) }, data, ports, null, migrateRows);
}

export function writeSharedTextCut(data: DataTransfer, piece: readonly Run[]) {
  if (holdsMedia(piece)) return false;
  const keeps = commentIds(piece).length || piece.some(run => run.atom === "broll") || tagIds(piece).some(id => isPlaceCategory(tagNameOf(id)?.cat ?? ""));
  const nonce = keeps ? randomHexBytes(16) : null;
  const value = clipboardOfCell(piece, { keepComments: true, nonce });
  data.setData("text/html", value.html);
  data.setData("text/plain", value.text);
  return { nonce };
}

export function writeSharedTextCopy(data: DataTransfer, piece: readonly Run[]): boolean {
  if (holdsMedia(piece)) return false;
  const value = clipboardOfCell(piece);
  data.setData("text/html", value.html);
  data.setData("text/plain", value.text);
  return true;
}

function separatePastedPlaces(doc: DocumentShape, rest: readonly Run[], from: number, pasted: readonly Run[], brought?: ReadonlySet<string>) {
  const places = separatePlaces(doc.productionTags,
    () => new Set([...archivedTagKeys(doc), ...mentionedTagKeys(doc.rows.flatMap(row => [scriptCellOf(row.visualText), scriptCellOf(row.audioText)]))]), () => randomIds.id("t"));
  const after = [...sliceCell(rest, 0, from), ...pasted, ...sliceCell(rest, from)];
  const to = from + cellLength(pasted);
  const runs = sliceCell(places.separate(rest, after, brought?.size ? { from, to, keys: brought } : undefined), from, to);
  return places.tags().length ? { runs, tags: places.tags() } : null;
}

function withoutNestedTags(cell: readonly Run[]): readonly Run[] {
  return cell.map(run => run.atom || tagStack(run.marks).length < 2 ? run
    : { ...run, marks: withTagStack(run.marks, tagStack(run.marks).slice(0, 1)) });
}

interface CellPasteSource {
  readonly html: string;
  readonly plain: string;
  readonly cell: Element | null;
  readonly from: number;
  readonly to: number;
  readonly rest: readonly Run[];
  readonly field: "visualText" | "audioText";
  readonly beat: string;
  readonly live: () => DocumentShape;
  readonly nonce: string | null;
  readonly pictures?: boolean;
  readonly videoLinks?: boolean;
  readonly drop?: boolean;
  readonly writer: boolean;
}

function readSharedCellPaste({ html, plain, cell, from, to, rest, field, beat, live, nonce, pictures = false, videoLinks = false, drop = false, writer }: CellPasteSource) {
  const writerVisual = field === "visualText" && !!cell?.closest("#writer");
  const original = html;
  if (!writerVisual && pictures && /<img\b/i.test(html)) {
    html = htmlWithoutImages(html);
  }
  const target = () => ({ rowId: beat, field, rest });
  let pasted = readCellPaste(html, plain, nonce, target, {
    extractMedia: !writerVisual && !writer, cleanLinks: !writerVisual && !drop,
    original: writer ? undefined : original
  });
  // why: words that only the plain text holds must reach the script, even without their formatting
  const compared = () => unnumberedCell(html, plain, { extractMedia: false, cleanLinks: false }, pasted.linked);
  const noted = writer && html.includes("#_msocom_") ? inertBody(html) : null, { script, byAddress } = noted ? withoutWordNotes(noted, plain) : { script: plain, byAddress: false };
  if (writer && pasted.text === null && losesPlainWords(() => noted ?? inertBody(html), script, compared(), byAddress)) {
    pasted = readCellPaste("", byAddress ? script : plain, null, target, { extractMedia: false, cleanLinks: false });
  }
  const videos = pasted.attach.flatMap(item => item.kind === "video" ? [item.href] : []);
  if (pasted.media || pasted.attach.length) {
    if (!videoLinks || !videos.length || videos.length !== pasted.attach.length || pasted.lost
      || inertBody(html).querySelector("img, video, picture")) return null;
  }
  if (!cellLength(pasted.cell)) return videos.length || pictures ? { runs: [], end: from, fromCut: false, videos, brought: undefined, untagged: null } : null;
  const taken: PastedTagRemoval[] = [];
  const words = writer ? withoutNestedTags(pasted.cell) : pasted.cell;
  const named = words.some(run => run.marks.tag) ? pastedTagWords(words, live().productionTags, taken) : words;
  const untagged = pastedTagRemovalNotice(taken);
  let runs = cell ? inheritOpenedTags(cell, { from, to }, named) : named;
  const brought = runs === named ? mentionedTagKeys([named]) : undefined;
  if (runs.some(run => run.atom === "broll")) {
    const taken = takenBrollIds(live(), beat, field, rest, pasted.fromCut, scriptCellOf);
    runs = freshBrollIds(runs, taken, () => randomIds.id("bs")).cell;
  }
  if (field === "visualText" && !writerVisual) runs = flattenCues(flattenDirections(runs));
  if (pasted.lines) {
    const placed = insertOnOwnLines(rest, from, runs, pasted.lines);
    const added = cellLength(placed.cell) - cellLength(rest);
    return { runs: sliceCell(placed.cell, from, from + added), end: placed.end, fromCut: pasted.fromCut, videos, brought, untagged };
  }
  return { runs, end: from + cellLength(runs), fromCut: pasted.fromCut, videos, brought, untagged };
}

interface CellPasteTarget {
  readonly paste: InlinePaste;
  readonly text: string;
  readonly links: readonly string[] | undefined;
  readonly cell: Element;
  readonly model: readonly Run[];
  readonly from: number;
  readonly to: number;
  readonly field: "visualText" | "audioText";
  readonly beat: string;
  readonly writer: boolean;
  readonly live: () => DocumentShape;
  readonly nonce: string | null;
  readonly shared: boolean;
}

export type PreparedInsertion = Extract<ReturnType<typeof prepareCellPaste>, { kind: "insert" }>;

export function prepareCellPaste({ paste, text, links, cell, model, from, to, field, beat, writer, live, nonce, shared }: CellPasteTarget) {
  const { html, pictures, videoFiles, drop } = paste, rest = deleteRange(model, from, to), inWriter = !!cell.closest("#writer");
  let runs: readonly Run[] = text ? [{ text, marks: {} }] : [], end = from + text.length;
  let videos = links?.length ? links : undefined, fromCut = false, brought: ReadonlySet<string> | undefined, untagged: string | null = null;
  if (html) {
    const got = readSharedCellPaste({ html, plain: text, cell, from, to, rest, field, beat, live, nonce,
      pictures: !!pictures, videoLinks: !!paste.videoLinks, drop: !!drop, writer });
    if (!got) return { kind: "unsupported" } as const;
    if (pictures?.length === 0 && !got.runs.length && !got.videos.length) return { kind: "empty" } as const;
    ({ runs, end, fromCut, brought, untagged } = got);
    if (got.videos.length) videos = got.videos;
  } else {
    if (!inWriter) {
      const next = replaceText(model, from, to, text), kept = from < to ? tagsKeptAround(model, from, to) : null;
      end = from + cellLength(next) - cellLength(rest);
      runs = sliceCell(next, from, end);
      if (kept) runs = runs.map(run => run.atom ? run : { ...run, marks: withTagStack(run.marks, kept) });
    }
    if (runs.length) runs = autoLinkCell(runs);
    if (runs.length && !drop && !inWriter) runs = portText.cleanPastedCell(runs);
  }
  // why: replacing identical runs would give them new identities and undo a peer's concurrent deletion.
  if (!pictures && !videos && !videoFiles && !fromCut && from < to &&
    cellLength(runs) === to - from && sameCell(sliceCell(model, from, to), runs)) return { kind: "same", end } as const;
  const placed = !fromCut && runs.length ? separatePastedPlaces(live(), rest, from, runs, brought) : null;
  if (placed) runs = placed.runs;
  const shots = !shared && field === "visualText" && runs.some(run => run.atom === "broll") ? missingShots(live(), beat, runs) : undefined;
  return { kind: "insert", runs, end, fromCut, videos, tags: placed?.tags, shots, untagged } as const;
}

function missingShots(doc: DocumentShape, beat: string, runs: readonly Run[]) {
  const known = new Set(doc.brollShots.map(shot => shot.id)), seed = brollSeedOf(doc.rows.find(row => row.id === beat), portText);
  return brollInCell(runs).filter(shot => shot.id && shot.name && !known.has(shot.id))
    .map(shot => newBrollShot(shot.id, { name: shot.name, desc: shot.desc, ...seed }));
}

export function pasteWriterText(shown: DocumentView, range: FlowRange, clip: { readonly html: string; readonly plain: string }, cell: Element | null,
  ports: FlowPorts, nonce: string | null, moved: () => void): FlowOutcome {
  const live = shown as unknown as DocumentShape, doc = live as FlowDoc, { from, to } = orderedRange(doc, range);
  const cellAt = (pos: FlowPos) => pos.kind === "beat" ? scriptCellOf(shown.rows.find(row => row.id === pos.rowId)?.audioText) : [];
  const beat = from.kind === "beat" ? from.rowId : "", at = from.kind === "beat" ? from.offset : 0;
  const inside = withinOneBeat(range), rest = [...sliceCell(cellAt(from), 0, at), ...inside ? sliceCell(cellAt(to), to.offset) : []];
  const got = readSharedCellPaste({ html: clip.html, plain: clip.plain, cell, from: at, to: inside ? to.offset : at, rest, field: "audioText", beat,
    live: () => live, nonce, writer: true });
  if (!got) return { refused: PICTURE_PASTE_UNSUPPORTED };
  const placed = got.fromCut ? null : separatePastedPlaces(live, rest, at, got.runs, got.brought);
  const paragraphs = pastedParagraphs(placed?.runs ?? got.runs, clip.plain.split(/\n+/).map(cleanText));
  const pasted = pasteText(doc, range, paragraphs.map((piece, index) => index === 0 && from.kind === "heading" ? piece.text : piece.runs), ports);
  if (!pasted || !("rows" in pasted)) return pasted;
  if (got.fromCut) moved();
  const { head } = pasted.selection, notice = [pasted.notice, got.untagged].filter(Boolean).join(" ");
  const ownLine = head.kind === "beat" && got.end < at + cellLength(got.runs) &&
    projection(ports.cells(pasted.rows.find(row => row.id === head.rowId)?.audioText))[head.offset - 1] === "\n";
  const caret = ownLine ? beatPos(head.rowId, head.offset - 1) : head;
  return { ...pasted, selection: { anchor: caret, head: caret }, ...(notice ? { notice } : {}), ...(got.untagged ? { noticeTone: "warn" as const } : {}),
    ...(placed ? { clipboard: { comments: live.comments, people: live.people, productionTags: [...live.productionTags, ...placed.tags], brollShots: live.brollShots } } : {}) };
}
