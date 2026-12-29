import { historyStripMeta } from "../../application/recovery/history.ts";
import type { HistoryExportSource, HistorySnapshotMeta } from "../../application/recovery/history-ports.ts";
import { normalizeDocId } from "../../../shared/doc-id-policy.ts";
import { HISTORY_OLDER_KEY, historyOlderExpired } from "../../../shared/history-policy.ts";
import { projectHistoryBucket, type createHistoryStore, type SharedHistoryBackend } from "../../../shared/history-store.ts";
import type { HistoryBackendAdapter } from "./history-backend-types.ts";

type ExportStore = Pick<ReturnType<typeof createHistoryStore<SharedHistoryBackend>>, "rawIndex" | "get" | "backend">;

export async function historyStoreExportSource(store: ExportStore, now: () => number): Promise<HistoryExportSource> {
  const index = await store.rawIndex();
  const listed = new Map<string, { sha: string; meta: HistorySnapshotMeta }>();
  const key = (bucket: string, id: string) => bucket + "\n" + id;
  function bucketOf(bucket: string) {
    const rec = index[bucket];
    const readable = projectHistoryBucket(rec);
    const expired = bucket === HISTORY_OLDER_KEY && historyOlderExpired(rec, now());
    const metas = expired ? [] : readable.entries.map(({ meta: entry }) => {
      const meta = { ...historyStripMeta(entry) as HistorySnapshotMeta, docId: bucket };
      if (!listed.has(key(bucket, meta.id))) listed.set(key(bucket, meta.id), { sha: entry.sha, meta });
      return meta;
    });
    return { title: rec?.title || "", lastOpenedAt: Number(rec?.lastOpenedAt) || 0, damaged: readable.damaged, metas };
  }
  const ids = Object.keys(index).filter(bucket => bucket !== HISTORY_OLDER_KEY && index[bucket]).sort();
  const docs = ids.map(docId => ({ docId, ...bucketOf(docId) }));
  const older = bucketOf(HISTORY_OLDER_KEY);
  return {
    docs, older: older.metas, olderDamaged: older.damaged,
    read: async wanted => {
      const entries = wanted.map(({ bucket, id }) => listed.get(key(bucket, id)));
      const bodies = await store.backend.exclusive(
        tx => Promise.all(entries.map(async entry => entry ? tx.get(entry.sha) : null)), { write: false }
      ).catch((): null[] => []);
      // why: one unreadable body fails its whole transaction, and a missing one needs the store's repair
      return Promise.allSettled(wanted.map(({ bucket, id }, i) => {
        const entry = entries[i], stateJson = bodies[i];
        return entry && typeof stateJson === "string" ? Promise.resolve({ meta: { ...entry.meta }, stateJson }) : store.get(bucket, id);
      }));
    }
  };
}

export async function historyDesktopExportSource(backend: Pick<HistoryBackendAdapter, "list" | "get">, listDocs: () => Promise<unknown>): Promise<HistoryExportSource | null> {
  const found = await listDocs();
  if (!Array.isArray(found)) return null;
  const known = (found as ({ docId?: unknown; title?: unknown; lastOpenedAt?: unknown } | null)[])
    .flatMap(doc => { const docId = normalizeDocId(doc?.docId); return docId ? [{ docId, title: doc?.title || "", lastOpenedAt: Number(doc?.lastOpenedAt) || 0 }] : []; });
  const [older, docs] = await Promise.all([backend.list(null), Promise.all(known.map(async doc => {
    const list = await backend.list(doc.docId);
    return { ...doc, damaged: list.damaged || 0, metas: list.entries };
  }))]);
  return {
    docs, older: older.older, olderDamaged: older.olderDamaged || 0,
    read: wanted => Promise.allSettled(wanted.map(({ bucket, id }) => backend.get(bucket, id)))
  };
}
