import { copyFlowRange, pasteFlowRange } from "../../core/flow/flow.ts";
import type { FlowClipboardSlice } from "../../core/flow/flow.ts";
import type { FlowDoc, FlowOutcome, FlowPorts, FlowRange } from "../../core/flow/flow.ts";
import { cleanText } from "../../core/text/runs.ts";
import type { DocumentScene } from "../../core/document/scenes.ts";
import type { DocumentView } from "../../application/session/document-session.ts";
import type { ValidatedDocument } from "../../core/document/validated.ts";
import { galleryOverflowNotice } from "../../application/effects/gallery-overflow.ts";
import { BEATS_ATTR, BEATS_MIME, beatsOnClipboard, buildBeatPayload, insertBeats, isMove, parseBeatPayload, rememberBeatMove, setLiveCut } from "./beat-clip.ts";

const MIME = "application/x-splitpage-flow";
const ATTR = "data-splitpage-flow";

export function hasFlowClipboardData(data: Pick<DataTransfer, "types" | "getData">): boolean {
  if (data.types.includes(MIME) || data.types.includes(BEATS_MIME)) return true;
  if (!data.types.includes("text/html")) return false;
  const html = data.getData("text/html");
  return html.includes(ATTR) || html.includes(BEATS_ATTR);
}

interface FlowWirePayload {
  readonly format: "splitpage-flow";
  readonly version: 1;
  readonly text: string;
  readonly beats: unknown;
  readonly wholeIds: readonly string[];
  readonly headers: FlowClipboardSlice["headers"];
}

function escape(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function copyFlowClipboard(doc: DocumentView, range: FlowRange, data: Pick<DataTransfer, "setData">, ports: FlowPorts, nonce: string | null,
  migrate: (input: unknown) => ValidatedDocument): boolean {
  const clip = copyFlowRange(doc, range, ports);
  const whole = new Set(clip.wholeIds);
  const rows = clip.rows.map(row => whole.has(row.id) ? row : { ...row, id: ports.newId() });
  const copied = rows.length ? migrate(JSON.parse(JSON.stringify({ ...doc, rows })) as unknown) : null;
  const beats = copied ? buildBeatPayload(copied, rows.map(row => row.id), nonce ? { cut: nonce } : undefined) : null;
  const wire: FlowWirePayload = { format: "splitpage-flow", version: 1, text: clip.text, beats: beats?.payload ?? null,
    wholeIds: clip.wholeIds, headers: clip.headers };
  data.setData("text/plain", clip.text);
  data.setData(MIME, JSON.stringify(wire));
  const lean = beats ? { ...wire, beats: { ...beats.payload, blobs: {}, blobsLeftOut: Object.keys(beats.payload.blobs).concat(beats.leftOut) } } : wire;
  data.setData("text/html", '<span ' + ATTR + '="' + escape(JSON.stringify(lean)) + '">' + escape(clip.text).replace(/\n/g, "<br>") + "</span>");
  if (nonce) setLiveCut(nonce, doc.docId ?? null);
  return !!beats?.leftOut.length;
}

export function pasteFlowClipboard(doc: DocumentView, range: FlowRange, data: Pick<DataTransfer, "getData">, ports: FlowPorts,
  inertBody: (html: string) => ParentNode, migrate: (input: unknown) => ValidatedDocument,
  stagePictures?: (save: () => void) => void, nameMentions = false,
  shared?: { hasBeat: (id: string) => boolean; stageMove: (save: () => void) => void }): FlowOutcome | undefined {
  let wire: unknown;
  const json = data.getData(MIME) || inertBody(data.getData("text/html")).querySelector("[" + ATTR + "]")?.getAttribute(ATTR);
  try { wire = json ? JSON.parse(json) as unknown : null; } catch { return undefined; }
  const parse = (payload: unknown) => parseBeatPayload(payload, stagePictures);
  const legacy = !json ? beatsOnClipboard(type => data.getData(type), parse) : null;
  if (legacy) wire = { format: "splitpage-flow", version: 1, text: data.getData("text/plain"), wholeIds: legacy.rows.map(row => row.id), headers: [] };
  if (!wire || typeof wire !== "object") return undefined;
  const input = wire as Partial<FlowWirePayload>;
  if (input.format !== "splitpage-flow" || input.version !== 1 || typeof input.text !== "string") return undefined;
  const clip = legacy ?? (input.beats ? parse(input.beats) : null);
  if (!legacy && input.beats !== null && !clip) return undefined;
  if (!Array.isArray(input.wholeIds) || !Array.isArray(input.headers)) return undefined;
  const wholeIds: readonly unknown[] = input.wholeIds;
  if (wholeIds.some(id => typeof id !== "string" || !clip?.rows.some(row => row.id === id))) return undefined;
  const headers: { index: number; scene: DocumentScene }[] = [];
  if (Array.isArray(input.headers)) {
    for (const header of input.headers as FlowClipboardSlice["headers"]) {
      if (!header || !Number.isInteger(header.index) || header.index < 0 || header.index > (clip?.rows.length ?? 0)
        || !header.scene || typeof header.scene.name !== "string" || !header.scene.name.trim()
        || Array.from(header.scene.name).length > 200 || headers.some(previous => previous.index >= header.index)) return undefined;
      headers.push({ index: header.index, scene: { id: ports.newId(), name: header.scene.name, firstSceneId: "" } });
    }
  }
  if (!wholeIds.length && !headers.length && !cleanText(input.text)) return undefined;
  const state = migrate(JSON.parse(JSON.stringify(doc)) as unknown);
  const count = state.rows.length;
  const move = isMove(clip, doc, shared?.hasBeat);
  const result = clip ? insertBeats(clip, { state, move, freshRows: !!shared, preserveBrollDetails: true, nameMentions }) : null;
  const rows = state.rows.slice(count);
  const slice: FlowClipboardSlice = { text: input.text, rows, headers, wholeIds: Array.isArray(input.wholeIds) && input.wholeIds.length ? result?.rowIds ?? [] : [] };
  const pasted = pasteFlowRange(doc as FlowDoc, range, slice, ports);
  if (!pasted || !("rows" in pasted) || !slice.wholeIds.length && !headers.length) return pasted;
  if (clip && result && move) shared?.stageMove(() => rememberBeatMove(clip, result.rowIds));
  const notice = [galleryOverflowNotice(pasted, result?.galleryOverflow ?? []), result?.untagged, result?.leftFiles].filter(Boolean).join(" ") || null;
  return { ...pasted, ...(notice ? { notice, noticeTone: "warn" as const } : {}),
    clipboard: { comments: state.comments, people: state.people, productionTags: state.productionTags, brollShots: state.brollShots } };
}
