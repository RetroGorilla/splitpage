import type { DatabaseSync } from "node:sqlite";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { applyUpdate, decodeSnapshotV2, Doc, emptySnapshot, encodeSnapshotV2, equalSnapshots, snapshot } from "yjs";

const FORMAT = "yjs-v2+zstd";

export function historyStorage(db: DatabaseSync) {
  const load = db.prepare("SELECT state FROM documents WHERE name = ?");
  const latest = db.prepare(`SELECT sequence, encoded_snapshot, format FROM history_snapshots
    WHERE script = ? ORDER BY sequence DESC LIMIT 1`);
  const writeHead = db.prepare(`INSERT INTO documents (name, state, version_generation)
    SELECT name, ?, 1 FROM scripts WHERE name = ? AND status = 'active'
    ON CONFLICT(name) DO UPDATE SET state = excluded.state, version_generation = documents.version_generation + 1`);
  const insert = db.prepare(`INSERT INTO history_snapshots
    (script, sequence, created_at, format, encoded_snapshot, editors, kind) VALUES (?, ?, ?, ?, ?, ?, ?)`);

  return {
    load(script: string): Uint8Array | null {
      return (load.get(script)?.state as Uint8Array | undefined) ?? null;
    },
    store(script: string, document: Doc, state: Uint8Array, editors: ReadonlySet<string> | undefined, reconnect: boolean): void {
      const current = snapshot(document);
      const last = latest.get(script);
      let previous: ReturnType<typeof snapshot> | undefined = emptySnapshot;
      let baseline: ReturnType<typeof snapshot> | undefined;
      if (last) {
        try {
          previous = last.format === FORMAT ? decodeSnapshotV2(zstdDecompressSync(last.encoded_snapshot as Uint8Array)) : undefined;
        } catch {
          previous = undefined;
        }
      } else {
        const saved = load.get(script)?.state as Uint8Array | undefined;
        if (saved) {
          const base = new Doc({ gc: false });
          try {
            applyUpdate(base, saved);
            baseline = snapshot(base);
            previous = baseline;
          } finally { base.destroy(); }
        }
      }
      const encoded = previous && equalSnapshots(current, previous) ? null : zstdCompressSync(encodeSnapshotV2(current));
      db.exec("BEGIN IMMEDIATE");
      try {
        if (writeHead.run(state, script).changes && encoded) {
          const now = Date.now();
          let sequence = Number(last?.sequence ?? 0) + 1;
          if (baseline) {
            insert.run(script, sequence++, now, FORMAT, zstdCompressSync(encodeSnapshotV2(baseline)), "[]", "store");
          }
          insert.run(script, sequence, now, FORMAT, encoded,
            JSON.stringify([...(editors ?? [])].sort()), reconnect ? "reconnect" : "store");
        }
        db.exec("COMMIT");
      } catch (error) {
        if (db.isTransaction) db.exec("ROLLBACK");
        throw error;
      }
    }
  };
}
