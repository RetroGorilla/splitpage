import { randomHexBytes, randomIds } from "../../adapters/identity/ids.ts";
import { freshBrollIds, takenBrollIds } from "../../application/commands/clipboard.ts";
import type { DocumentShape } from "../../core/document/validated.ts";
import { beatPos } from "../../core/flow/flow.ts";
import type { FlowEdit, FlowPorts, FlowRange } from "../../core/flow/flow.ts";
import type { DocumentView } from "../../application/session/document-session.ts";
import { copyFlowClipboard, pasteFlowClipboard } from "../../features/clipboard/flow-clip.ts";
import { migrateRows } from "../document-ports.ts";
import { isPlaceCategory } from "../../core/production/places.ts";
import { mentionedTagKeys, separatePlaces } from "../../core/production/separate-places.ts";
import { pastedTagRemovalNotice, pastedTagWords } from "../../core/production/tag-rename.ts";
import type { PastedTagRemoval } from "../../core/production/tag-rename.ts";
import { flattenCues } from "../../core/text/cues.ts";
import { flattenDirections } from "../../core/text/directions.ts";
import { insertOnOwnLines, sliceCell } from "../../core/text/edits.ts";
import { cellLength, commentIds, holdsMedia, tagIds, tagNameOf } from "../../core/text/runs.ts";
import type { Run } from "../../core/text/runs.ts";
import { clipboardOfCell, readCellPaste } from "../../features/clipboard/cell-clipboard.ts";
import { inheritOpenedTags } from "../../features/common/clipboard-tags.ts";
import { inertBody, scriptCellOf } from "../richtext.ts";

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

export function readSharedWriterPaste(doc: DocumentView, range: FlowRange, data: DataTransfer, ports: FlowPorts,
  stageRecords: (save: () => void) => void, hasBeat: (id: string) => boolean) {
  const pending: (() => void)[] = [];
  const stage = (save: () => void) => { pending.push(save); };
  const pasted = pasteFlowClipboard(doc, range, data, ports, inertBody, raw => migrateRows(raw, undefined, undefined, stage),
    stage, true, { hasBeat, stageMove: stage });
  if (pasted && "rows" in pasted && pasted.clipboard) stageRecords(() => { for (const save of pending) save(); });
  return pasted;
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

export function separatePastedPlaces(doc: DocumentShape, rest: readonly Run[], from: number, pasted: readonly Run[], brought?: ReadonlySet<string>) {
  const places = separatePlaces(doc.productionTags,
    () => mentionedTagKeys(doc.rows.flatMap(row => [scriptCellOf(row.visualText), scriptCellOf(row.audioText)])), () => randomIds.id("t"));
  const after = [...sliceCell(rest, 0, from), ...pasted, ...sliceCell(rest, from)];
  const to = from + cellLength(pasted);
  const runs = sliceCell(places.separate(rest, after, brought?.size ? { from, to, keys: brought } : undefined), from, to);
  return places.tags().length ? { runs, tags: places.tags() } : null;
}

export function readSharedCellPaste(html: string, plain: string, cell: Element, from: number, to: number, rest: readonly Run[],
  field: "visualText" | "audioText", beat: string, live: () => DocumentShape, nonce: string | null,
  options: { pictures: boolean; videoLinks: boolean; drop: boolean }) {
  const writerVisual = field === "visualText" && !!cell.closest("#writer");
  if (!writerVisual && options.pictures && /<img\b/i.test(html)) {
    const body = inertBody(html);
    body.querySelectorAll("img").forEach(image => image.remove());
    html = body.innerHTML;
  }
  const pasted = readCellPaste(html, plain, nonce, () => ({ rowId: beat, field, rest }), {
    extractMedia: !writerVisual, cleanLinks: !writerVisual && !options.drop
  });
  const videos = pasted.attach.flatMap(item => item.kind === "video" ? [item.href] : []);
  if (pasted.media || pasted.attach.length) {
    if (!options.videoLinks || !videos.length || videos.length !== pasted.attach.length || pasted.lost
      || inertBody(html).querySelector("img, video, picture")) return null;
  }
  if (!cellLength(pasted.cell)) return videos.length || options.pictures ? { runs: [], end: from, fromCut: false, videos, brought: undefined, untagged: null } : null;
  const taken: PastedTagRemoval[] = [];
  const named = pasted.cell.some(run => run.marks.tag) ? pastedTagWords(pasted.cell, live().productionTags, taken) : pasted.cell;
  const untagged = pastedTagRemovalNotice(taken);
  let runs = inheritOpenedTags(cell, { from, to }, named);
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
