import type { DatabaseSync } from "node:sqlite";
import type { HistoryReadPlan, VersionListEntry } from "./history-storage.ts";
import { legacyCost } from "./history-storage.ts";

export function versionStorage(db: DatabaseSync) {
  const list = db.prepare(`SELECT id, created_at, bytes, names FROM versions WHERE script = ? AND status = 'published'
    ORDER BY created_at DESC, id DESC`);
  const find = db.prepare("SELECT 1 FROM versions WHERE script = ? AND id = ? AND status = 'published'");
  const unpublished = db.prepare("SELECT id FROM versions WHERE status <> 'published' ORDER BY id LIMIT 1");
  const removeChunk = db.prepare(`DELETE FROM version_chunks WHERE version_id = ? AND part =
    (SELECT min(part) FROM version_chunks WHERE version_id = ?)`);
  const removeVersion = db.prepare("DELETE FROM versions WHERE id = ?");

  return {
    reclaim(): boolean {
      const id = unpublished.get()?.id;
      if (typeof id !== "string") return false;
      if (removeChunk.run(id, id).changes === 0) removeVersion.run(id);
      return true;
    },
    list(script: string): VersionListEntry[] {
      return list.all(script).map(row => ({
        id: String(row.id), createdAt: Number(row.created_at), bytes: Number(row.bytes), names: JSON.parse(String(row.names)) as string[]
      }));
    },
    plan(script: string, id: string, limit: number): HistoryReadPlan | undefined {
      if (!find.get(script, id)) return;
      return { source: { kind: "legacy", version: id, limit }, cost: legacyCost(limit) };
    }
  };
}
