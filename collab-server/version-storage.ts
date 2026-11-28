import type { DatabaseSync } from "node:sqlite";
import type { VersionListEntry } from "./history-storage.ts";

export function versionStorage(db: DatabaseSync) {
  const list = db.prepare(`SELECT id, created_at, bytes, names FROM versions WHERE script = ? AND status = 'published'
    ORDER BY created_at DESC, id DESC`);
  const find = db.prepare("SELECT bytes, content_hash FROM versions WHERE script = ? AND id = ? AND status = 'published'");
  const chunks = db.prepare("SELECT payload FROM version_chunks WHERE version_id = ? ORDER BY part");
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
    read(script: string, id: string) {
      const row = find.get(script, id);
      if (!row) return;
      const parts = chunks.all(id).map(chunk => chunk.payload as Uint8Array);
      if (parts.reduce((sum, part) => sum + part.length, 0) !== row.bytes) throw new Error("Version payload size differs.");
      return { compressed: Buffer.concat(parts), hash: row.content_hash as Uint8Array };
    }
  };
}
