import type { DatabaseSync } from "node:sqlite";

export function versionStorage(db: DatabaseSync) {
  const newestFirst = "FROM versions WHERE script = ? AND status = 'published' ORDER BY created_at DESC, id DESC";
  const list = db.prepare(`SELECT id, created_at, bytes, names ${newestFirst}`);
  const find = db.prepare("SELECT bytes, content_hash FROM versions WHERE script = ? AND id = ? AND status = 'published'");
  const chunks = db.prepare("SELECT payload FROM version_chunks WHERE version_id = ? ORDER BY part");
  const total = db.prepare("SELECT coalesce(sum(bytes), 0) AS bytes FROM versions WHERE status = 'published'");
  const removeChunks = db.prepare("DELETE FROM version_chunks WHERE version_id IN (SELECT id FROM versions WHERE status <> 'published')");
  const removeVersions = db.prepare("DELETE FROM versions WHERE status <> 'published'");

  return {
    reclaim(): void {
      removeChunks.run();
      removeVersions.run();
    },
    list(script: string) {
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
    },
    total: () => Number(total.get()?.bytes ?? 0)
  };
}
