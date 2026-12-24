import type { HistoryPendingSnapshot } from "./history-instrumentation.ts";
import type { HistorySnapshotMeta, HistorySnapshotReply } from "./history-ports.ts";

export type HistoryExportSnapshot = { meta: HistorySnapshotReply["meta"]; stateJson: HistorySnapshotReply["stateJson"] };
export type HistoryExportDoc = { docId: string; title: unknown; lastOpenedAt: number; damaged?: number; metas: HistorySnapshotMeta[]; snapshots?: HistoryExportSnapshot[] };
export type HistoryExportBundle = { docs: { docId: string; title: unknown; lastOpenedAt: number; snapshots: HistoryExportSnapshot[] }[]; older: HistoryExportSnapshot[]; truncated: boolean; omittedSnapshots?: number; blobs?: Record<string, HistoryImageData>; missingBlobs?: string[] };
export type HistoryImageData = { mime: string; b64: string };

export function historyExportError(code: string, message: string) {
  const e: Error & { code?: string } = new Error(message);
  e.code = code;
  return e;
}

export function historyFlattenForExport(docs: HistoryExportDoc[], olderMetas: HistorySnapshotMeta[]) {
  const flat: { docId: string | null; id: string; atMs: number; sizeBytes: number }[] = [];
  docs.forEach(function (d) {
    (d.metas || []).forEach(function (m) {
      flat.push({ docId: d.docId, id: m.id, atMs: m.atMs, sizeBytes: Number(m.sizeBytes) || 0 });
    });
  });
  (olderMetas || []).forEach(function (m) {
    flat.push({ docId: null, id: m.id, atMs: m.atMs, sizeBytes: Number(m.sizeBytes) || 0 });
  });
  flat.sort(function (a, b) { return (b.atMs - a.atMs) || (a.id < b.id ? 1 : -1); });
  return flat;
}

// why: a version storage refused lives only in this window, so the file may be all that is left of it
export function historyAddUnstored(out: HistoryExportBundle, local: readonly HistoryPendingSnapshot[]) {
  for (const entry of [...local].reverse()) {
    let doc = out.docs.find(d => d.docId === entry.docId);
    if (!doc) out.docs.push(doc = { docId: entry.docId, title: entry.meta.title, lastOpenedAt: entry.meta.atMs, snapshots: [] });
    if (doc.snapshots.some(s => (s.meta as HistorySnapshotMeta).id === entry.meta.id)) continue;
    doc.snapshots.push({ meta: { ...entry.meta }, stateJson: entry.stateJson });
    doc.snapshots.sort((a, b) => (b.meta as HistorySnapshotMeta).atMs - (a.meta as HistorySnapshotMeta).atMs);
  }
  return out;
}

export function historyBlobCost(sha: string, entry: HistoryImageData) {
  return sha.length + entry.mime.length + (entry as { b64: string }).b64.length + 40;
}
