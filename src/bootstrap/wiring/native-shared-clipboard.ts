import { randomHexBytes, randomIds } from "../../adapters/identity/ids.ts";
import { freshBrollIds, takenBrollIds } from "../../application/commands/clipboard.ts";
import type { DocumentShape } from "../../core/document/validated.ts";
import { beatPos } from "../../core/flow/flow.ts";
import type { FlowPorts, FlowRange } from "../../core/flow/flow.ts";
import type { DocumentView } from "../../application/session/document-session.ts";
import { copyFlowClipboard, pasteFlowClipboard } from "../../features/clipboard/flow-clip.ts";
import { migrateRows } from "../document-ports.ts";
import { flattenCues } from "../../core/text/cues.ts";
import { flattenDirections } from "../../core/text/directions.ts";
import { cellLength, commentIds, holdsMedia } from "../../core/text/runs.ts";
import type { Run } from "../../core/text/runs.ts";
import { clipboardOfCell, readCellPaste } from "../../features/clipboard/cell-clipboard.ts";
import { inheritOpenedTags } from "../../features/common/clipboard-tags.ts";
import { inertBody, scriptCellOf } from "../richtext.ts";

export function readSharedWriterPaste(doc: DocumentView, range: FlowRange, data: DataTransfer, ports: FlowPorts,
  stagePictures: (save: () => void) => void) {
  const pictures: (() => void)[] = [];
  const stage = (save: () => void) => { pictures.push(save); };
  const pasted = pasteFlowClipboard(doc, range, data, ports, inertBody, raw => migrateRows(raw, undefined, undefined, stage), stage);
  if (pasted && "rows" in pasted && pasted.clipboard) {
    for (const field of ["comments", "people", "productionTags", "brollShots"] as const) {
      if (JSON.stringify(pasted.clipboard[field]) !== JSON.stringify(doc[field])) return { refused: "native-input-unavailable" };
    }
    stagePictures(() => { for (const save of pictures) save(); });
  }
  return pasted;
}

export function writeSharedWriterCut(data: DataTransfer, doc: DocumentView, beat: string, from: number, to: number, ports: FlowPorts) {
  copyFlowClipboard(doc, { anchor: beatPos(beat, from), head: beatPos(beat, to) }, data, ports, null, migrateRows);
}

export function writeSharedTextCut(data: DataTransfer, piece: readonly Run[]) {
  if (holdsMedia(piece)) return false;
  const nonce = commentIds(piece).length || piece.some(run => run.atom === "broll") ? randomHexBytes(16) : null;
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

export function readSharedCellPaste(html: string, plain: string, cell: Element, from: number, to: number, rest: readonly Run[],
  field: "visualText" | "audioText", beat: string, live: () => DocumentShape, nonce: string | null) {
  const pasted = readCellPaste(html, plain, nonce, () => ({ rowId: beat, field, rest }));
  if (pasted.media || pasted.attach.length || !cellLength(pasted.cell)) return null;
  let runs = inheritOpenedTags(cell, { from, to }, pasted.cell);
  if (runs.some(run => run.atom === "broll")) {
    const taken = takenBrollIds(live(), beat, field, rest, pasted.fromCut, scriptCellOf);
    runs = freshBrollIds(runs, taken, () => randomIds.id("bs")).cell;
  }
  if (field === "visualText" && !cell.closest("#writer")) runs = flattenCues(flattenDirections(runs));
  return { runs, fromCut: pasted.fromCut };
}
