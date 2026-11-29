import * as Y from "yjs";
import { nativeHistoryOutline } from "./pending-edits.ts";
import { readNativeOnce } from "./reader.ts";
import { prepareNativeHistoryRestore } from "./restore.ts";
import type { NativeHistoryRestoreProposal } from "./restore.ts";
import { declareNativeRoots, NATIVE_FORMAT_VERSION } from "./roots.ts";

export type HistoryWorkerRequest =
  | { readonly kind: "legacy"; readonly state: Uint8Array }
  | { readonly kind: "snapshot"; readonly marker: Uint8Array; readonly base?: Uint8Array }
  | { readonly kind: "prepare-restore"; readonly marker: Uint8Array; readonly base: Uint8Array };

function project(doc: Y.Doc) {
  const roots = declareNativeRoots(doc);
  if (roots.meta.get("format") !== NATIVE_FORMAT_VERSION) throw new Error("Invalid shared version.");
  return readNativeOnce(roots, reader => ({
    state: reader.document(), outline: nativeHistoryOutline(reader), hashes: reader.pictureReferences().required
  }));
}

export type HistoryWorkerReply =
  | { readonly kind: "opened"; readonly projection: ReturnType<typeof project> }
  | { readonly kind: "prepared-restore"; readonly proposal: NativeHistoryRestoreProposal }
  | { readonly kind: "need-base" | "failed" };

const port = globalThis as unknown as {
  onmessage: (event: MessageEvent<HistoryWorkerRequest>) => void;
  postMessage: (reply: HistoryWorkerReply, transfer?: Transferable[]) => void;
};

let source: Y.Doc | undefined;

function open(request: Exclude<HistoryWorkerRequest, { kind: "prepare-restore" }>): HistoryWorkerReply {
  const cut = new Y.Doc({ gc: false });
  try {
    declareNativeRoots(cut);
    if (request.kind === "legacy") {
      Y.applyUpdate(cut, request.state);
    } else {
      if (request.base) {
        source?.destroy();
        source = new Y.Doc({ gc: false });
        declareNativeRoots(source);
        Y.applyUpdate(source, request.base);
      }
      if (!source) return { kind: "need-base" };
      const marker = Y.decodeSnapshotV2(request.marker);
      const clocks = Y.decodeStateVector(Y.encodeStateVector(source));
      if ([...marker.sv].some(([client, clock]) => (clocks.get(client) ?? 0) < clock)) return { kind: "need-base" };
      Y.createDocFromSnapshot(source, marker, cut);
      if (!Y.equalSnapshots(Y.snapshot(cut), marker)) throw new Error("Shared version differs from its snapshot.");
    }
    return { kind: "opened", projection: project(cut) };
  } finally { cut.destroy(); }
}

port.onmessage = event => {
  try {
    const request = event.data;
    if (request.kind === "prepare-restore") {
      const proposal = prepareNativeHistoryRestore(request.base, request.marker);
      const transfer = [proposal.expectedSnapshot.buffer, proposal.update?.buffer].filter(buffer => buffer instanceof ArrayBuffer);
      port.postMessage({ kind: "prepared-restore", proposal }, transfer);
    } else port.postMessage(open(request));
  } catch { port.postMessage({ kind: "failed" }); }
};
