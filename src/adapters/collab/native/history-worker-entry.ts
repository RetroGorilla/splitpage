import * as Y from "yjs";
import type { SharedHistoryDiff } from "../../../application/collaboration/history-changes.ts";
import { diffNativeSnapshots } from "./history-diff.ts";
import { nativeHistoryOutline } from "./pending-edits.ts";
import { readNativeOnce } from "./reader.ts";
import { prepareNativeHistoryRestore, RestoreClientIdsExhausted } from "./restore.ts";
import type { NativeHistoryRestoreProposal } from "./restore.ts";
import { declareNativeRoots, readableNativeFormat } from "./roots.ts";

export type HistoryWorkerCut =
  | { readonly kind: "legacy"; readonly state: Uint8Array }
  | { readonly kind: "snapshot"; readonly marker: Uint8Array };

export type HistoryWorkerRequest =
  | { readonly kind: "legacy"; readonly state: Uint8Array }
  | { readonly kind: "snapshot"; readonly marker: Uint8Array; readonly base?: Uint8Array }
  | { readonly kind: "compare"; readonly before: HistoryWorkerCut; readonly after: HistoryWorkerCut; readonly base?: Uint8Array }
  | { readonly kind: "prepare-restore"; readonly marker: Uint8Array; readonly base: Uint8Array };

function project(doc: Y.Doc) {
  const roots = declareNativeRoots(doc);
  if (!readableNativeFormat(roots.meta.get("format"))) throw new Error("Invalid shared version.");
  return readNativeOnce(roots, reader => ({
    state: reader.document(), outline: nativeHistoryOutline(reader), hashes: reader.pictureReferences().required
  }));
}

export type HistoryWorkerReply =
  | { readonly kind: "opened"; readonly projection: ReturnType<typeof project> }
  | { readonly kind: "compared"; readonly diff: SharedHistoryDiff; readonly hashes: readonly string[] }
  | { readonly kind: "prepared-restore"; readonly proposal: NativeHistoryRestoreProposal }
  | { readonly kind: "need-base" | "failed" | "restore-limit" };

const port = globalThis as unknown as {
  onmessage: (event: MessageEvent<HistoryWorkerRequest>) => void;
  postMessage: (reply: HistoryWorkerReply, transfer?: Transferable[]) => void;
};

let source: Y.Doc | undefined;

function loadBase(base?: Uint8Array): void {
  if (!base) return;
  source?.destroy();
  source = new Y.Doc({ gc: false });
  declareNativeRoots(source);
  Y.applyUpdate(source, base);
  const meta = source.getMap("meta");
  const baseline = meta.get("sourceBaseline");
  if (meta.get("format") === 4 && baseline instanceof Uint8Array) {
    source.destroy();
    source = new Y.Doc({ gc: false });
    declareNativeRoots(source);
    Y.applyUpdate(source, baseline);
  }
}

function covers(clocks: Map<number, number>, marker: Y.Snapshot): boolean {
  return ![...marker.sv].some(([client, clock]) => (clocks.get(client) ?? 0) < clock);
}

function materialize(cut: HistoryWorkerCut, decoded?: Y.Snapshot): Y.Doc {
  const doc = new Y.Doc({ gc: false });
  try {
    declareNativeRoots(doc);
    if (cut.kind === "legacy") {
      Y.applyUpdate(doc, cut.state);
    } else {
      if (!source || !decoded) throw new Error("Missing shared history base.");
      Y.createDocFromSnapshot(source, decoded, doc);
      if (!Y.equalSnapshots(Y.snapshot(doc), decoded)) throw new Error("Shared version differs from its snapshot.");
    }
    return doc;
  } catch (error) {
    doc.destroy();
    throw error;
  }
}

function handle(request: Exclude<HistoryWorkerRequest, { kind: "prepare-restore" }>): HistoryWorkerReply {
  if (request.kind === "legacy") {
    const cut = materialize(request);
    try { return { kind: "opened", projection: project(cut) }; }
    finally { cut.destroy(); }
  }
  loadBase(request.base);
  if (request.kind === "snapshot") {
    if (!source) return { kind: "need-base" };
    const marker = Y.decodeSnapshotV2(request.marker);
    if (!covers(Y.decodeStateVector(Y.encodeStateVector(source)), marker)) return { kind: "need-base" };
    const cut = materialize(request, marker);
    try { return { kind: "opened", projection: project(cut) }; }
    finally { cut.destroy(); }
  }
  const beforeMarker = request.before.kind === "snapshot" ? Y.decodeSnapshotV2(request.before.marker) : undefined;
  const afterMarker = request.after.kind === "snapshot" ? Y.decodeSnapshotV2(request.after.marker) : undefined;
  if (beforeMarker || afterMarker) {
    if (!source) return { kind: "need-base" };
    const clocks = Y.decodeStateVector(Y.encodeStateVector(source));
    if ((beforeMarker && !covers(clocks, beforeMarker)) || (afterMarker && !covers(clocks, afterMarker))) {
      return { kind: "need-base" };
    }
  }
  const beforeDoc = materialize(request.before, beforeMarker);
  let afterDoc: Y.Doc | undefined;
  try {
    afterDoc = materialize(request.after, afterMarker);
    const paired = source && beforeMarker && afterMarker ? { source, before: beforeMarker, after: afterMarker } : undefined;
    const { diff, hashes } = diffNativeSnapshots(beforeDoc, afterDoc, paired);
    return { kind: "compared", diff, hashes };
  } finally {
    afterDoc?.destroy();
    beforeDoc.destroy();
  }
}

port.onmessage = event => {
  try {
    const request = event.data;
    if (request.kind === "prepare-restore") {
      const proposal = prepareNativeHistoryRestore(request.base, request.marker);
      const transfer = [proposal.expectedSnapshot.buffer, proposal.update?.buffer].filter(buffer => buffer instanceof ArrayBuffer);
      port.postMessage({ kind: "prepared-restore", proposal }, transfer);
    } else port.postMessage(handle(request));
  } catch (error) { port.postMessage({ kind: error instanceof RestoreClientIdsExhausted ? "restore-limit" : "failed" }); }
};
