import * as Y from "yjs";
import type { SharedHistoryDiff } from "../../../application/collaboration/history-changes.ts";
import { diffNativeSnapshots } from "./history-diff.ts";
import { nativeHistoryOutline } from "./pending-edits.ts";
import { declareHistoryRoots, readHistoryCut } from "./history-reader.ts";
import { prepareNativeHistoryRestore, RestoreClientIdsExhausted } from "./restore.ts";
import type { NativeHistoryRestoreProposal } from "./restore.ts";
import { FORMAT4_VERSION } from "../format4/roots.ts";

export type HistoryWorkerCut =
  | { readonly kind: "legacy"; readonly state: Uint8Array }
  | { readonly kind: "snapshot"; readonly marker: Uint8Array };

export type HistoryWorkerRequest =
  | { readonly kind: "legacy"; readonly state: Uint8Array }
  | { readonly kind: "snapshot"; readonly marker: Uint8Array; readonly base?: Uint8Array }
  | { readonly kind: "compare"; readonly before: HistoryWorkerCut; readonly after: HistoryWorkerCut; readonly base?: Uint8Array }
  | { readonly kind: "prepare-restore"; readonly marker: Uint8Array; readonly base: Uint8Array };

function project(doc: Y.Doc) {
  const current = sources[0]?.doc.getMap("meta"), selected = doc.getMap("meta");
  const beforeUpgrade = current?.get("format") === FORMAT4_VERSION &&
    (selected.get("format") !== FORMAT4_VERSION || selected.get("generation") !== current.get("generation"));
  return readHistoryCut(doc, reader => ({
    beforeUpgrade, state: reader.document(), outline: nativeHistoryOutline(reader), hashes: reader.pictureReferences().required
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

let sources: { doc: Y.Doc; clocks: Map<number, number> }[] = [];

function loadBase(base?: Uint8Array): void {
  if (!base) return;
  for (const { doc } of sources) doc.destroy();
  sources = [];
  function add(bytes: Uint8Array) {
    const doc = new Y.Doc({ gc: false });
    try {
      declareHistoryRoots(doc);
      Y.applyUpdate(doc, bytes);
      sources.push({ doc, clocks: Y.decodeStateVector(Y.encodeStateVector(doc)) });
      return doc.getMap("meta");
    } catch (error) { doc.destroy(); throw error; }
  }
  const meta = add(base), baseline = meta.get("sourceBaseline");
  if (meta.get("format") === FORMAT4_VERSION && baseline instanceof Uint8Array) add(baseline);
}

function resolveCut(cut: HistoryWorkerCut) {
  if (cut.kind === "legacy") return cut;
  const marker = Y.decodeSnapshotV2(cut.marker);
  const source = sources.find(({ clocks }) => [...marker.sv].every(([client, clock]) => (clocks.get(client) ?? 0) >= clock));
  return source && { kind: "snapshot", marker, source: source.doc } as const;
}

function materialize(cut: NonNullable<ReturnType<typeof resolveCut>>): Y.Doc {
  const doc = new Y.Doc({ gc: false });
  try {
    declareHistoryRoots(doc);
    if (cut.kind === "legacy") {
      Y.applyUpdate(doc, cut.state);
    } else {
      Y.createDocFromSnapshot(cut.source, cut.marker, doc);
      if (!Y.equalSnapshots(Y.snapshot(doc), cut.marker)) throw new Error("Shared version differs from its snapshot.");
    }
    return doc;
  } catch (error) {
    doc.destroy();
    throw error;
  }
}

function handle(request: Exclude<HistoryWorkerRequest, { kind: "prepare-restore" }>): HistoryWorkerReply {
  if (request.kind !== "legacy") loadBase(request.base);
  if (request.kind !== "compare") {
    const resolved = resolveCut(request);
    if (!resolved) return { kind: "need-base" };
    const cut = materialize(resolved);
    try { return { kind: "opened", projection: project(cut) }; }
    finally { cut.destroy(); }
  }
  const before = resolveCut(request.before), after = resolveCut(request.after);
  if (!before || !after) return { kind: "need-base" };
  const beforeDoc = materialize(before);
  let afterDoc: Y.Doc | undefined;
  try {
    afterDoc = materialize(after);
    const paired = before.kind === "snapshot" && after.kind === "snapshot" && before.source === after.source &&
      before.source.getMap("meta").get("format") !== FORMAT4_VERSION
      ? { source: before.source, before: before.marker, after: after.marker } : undefined;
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
