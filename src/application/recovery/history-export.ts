import type { HistoryPendingSnapshot } from "./history-instrumentation.ts";
import type { HistoryExportSource, HistorySnapshotMeta, HistorySnapshotReply } from "./history-ports.ts";
import { HISTORY_OLDER_KEY } from "../../../shared/history-policy.ts";

export type HistoryExportSnapshot = { meta: HistorySnapshotReply["meta"]; stateJson: HistorySnapshotReply["stateJson"] };
export type HistoryExportBundle = { docs: { docId: string; title: unknown; lastOpenedAt: number; snapshots: HistoryExportSnapshot[] }[]; older: HistoryExportSnapshot[]; truncated: boolean; omittedSnapshots?: number; blobs?: Record<string, HistoryImageData>; missingBlobs?: string[] };
export type HistoryImageData = { mime: string; b64: string };

type HistoryExportWanted = { bucket: string; id: string; atMs: number; sizeBytes: number };

const HISTORY_EXPORT_BATCH = 25;
const HISTORY_EXPORT_BATCH_BYTES = 8 * 1024 * 1024;

function historyFlattenForExport(source: HistoryExportSource) {
  const wantedOf = (bucket: string, metas: readonly HistorySnapshotMeta[]) => metas.map((m): HistoryExportWanted =>
    ({ bucket, id: m.id, atMs: m.atMs, sizeBytes: Number(m.sizeBytes) || 0 }));
  const flat = source.docs.flatMap(d => wantedOf(d.docId, d.metas)).concat(wantedOf(HISTORY_OLDER_KEY, source.older));
  return flat.sort(function (a, b) { return (b.atMs - a.atMs) || (a.id < b.id ? 1 : -1); });
}

function historyExportBatches(wanted: readonly HistoryExportWanted[]) {
  const batches: HistoryExportWanted[][] = [];
  let bytes = 0;
  for (const w of wanted) {
    const last = batches.at(-1);
    if (last && last.length < HISTORY_EXPORT_BATCH && bytes + w.sizeBytes <= HISTORY_EXPORT_BATCH_BYTES) { last.push(w); bytes += w.sizeBytes; }
    else { batches.push([w]); bytes = w.sizeBytes; }
  }
  return batches;
}

export async function historyAssembleExport(source: HistoryExportSource, capBytes: () => number, readFailed: (error: unknown) => void): Promise<HistoryExportBundle> {
  let total = 0;
  let omittedSnapshots = source.docs.reduce(function (n, d) { return n + d.damaged; }, source.olderDamaged);
  const older: HistoryExportSnapshot[] = [];
  const docs = source.docs.map(d => ({ docId: d.docId, title: d.title, lastOpenedAt: d.lastOpenedAt, snapshots: [] as HistoryExportSnapshot[] }));
  const byBucket = new Map(docs.map(d => [d.docId, d.snapshots]));
  byBucket.set(HISTORY_OLDER_KEY, older);
  let remaining = historyFlattenForExport(source);
  while (remaining.length) {
    let reserved = total;
    const skipped: HistoryExportWanted[] = [], chosen: HistoryExportWanted[] = [];
    remaining.forEach(function (w) {
      if (reserved > 0 && reserved + w.sizeBytes > capBytes()) { skipped.push(w); return; }
      reserved += w.sizeBytes;
      chosen.push(w);
    });
    if (!chosen.length) break;
    for (const batch of historyExportBatches(chosen)) {
      const reads = await source.read(batch);
      batch.forEach(function (w, i) {
        const read = reads[i];
        if (read?.status === "fulfilled" && read.value) {
          total += w.sizeBytes;
          (byBucket.get(w.bucket) as HistoryExportSnapshot[]).push({ meta: read.value.meta, stateJson: read.value.stateJson });
          return;
        }
        omittedSnapshots++;
        if (read?.status === "rejected") readFailed(read.reason);
      });
    }
    remaining = skipped;
    if (total === reserved) break;
  }
  function newestFirst(a: HistoryExportSnapshot, b: HistoryExportSnapshot) { return (b.meta as HistorySnapshotMeta).atMs - (a.meta as HistorySnapshotMeta).atMs; }
  docs.forEach(function (d) { d.snapshots.sort(newestFirst); });
  older.sort(newestFirst);
  return { docs, older, truncated: remaining.length > 0, ...(omittedSnapshots ? { omittedSnapshots } : {}) };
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
