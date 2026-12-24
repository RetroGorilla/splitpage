import type { DatabaseSync } from "node:sqlite";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { applyUpdate, decodeSnapshotV2, Doc, emptySnapshot, encodeSnapshotV2, equalSnapshots, snapshot } from "yjs";
import type { Snapshot } from "yjs";
import { encodeJournalHead } from "./update-journal.ts";
import type { updateJournal } from "./update-journal.ts";

const FORMAT = "yjs-v2+zstd";
const RESTORE_PROMINENCE_MS = 7 * 86_400_000;
type RestoreMarker = { targetSequence: number; targetName: string | null; restoredBy: string; restoredByAccount?: string };

export interface RestoreActor {
  readonly name: string;
  readonly accountId?: string;
}

function publicMarker({ restoredByAccount, ...marker }: RestoreMarker, prominent: boolean, viewerAccount?: string) {
  return { ...marker, prominent, ...(viewerAccount !== undefined && { restoredByYou: restoredByAccount === viewerAccount }) };
}

function decodedCut(row: Record<string, unknown> | undefined): Snapshot | undefined {
  try {
    return row?.format === FORMAT ? decodeSnapshotV2(zstdDecompressSync(row.encoded_snapshot as Uint8Array)) : undefined;
  } catch {
    return undefined;
  }
}

export function historyStorage(db: DatabaseSync, journal: ReturnType<typeof updateJournal>) {
  const load = db.prepare("SELECT state FROM documents WHERE name = ?");
  const loadHead = (script: string) => (load.get(script)?.state as Uint8Array | undefined) ?? null;
  const latest = db.prepare(`SELECT sequence, encoded_snapshot, format FROM history_snapshots
    WHERE script = ? ORDER BY sequence DESC LIMIT 1`);
  const writeHead = db.prepare(`INSERT INTO documents (name, state, version_generation)
    SELECT name, ?, 1 FROM scripts WHERE name = ? AND status = 'active'
    ON CONFLICT(name) DO UPDATE SET state = excluded.state, version_generation = documents.version_generation + 1`);
  const insert = db.prepare(`INSERT INTO history_snapshots
    (script, sequence, created_at, format, encoded_snapshot, editors, kind) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const list = db.prepare(`SELECT cut.sequence, created_at, editors, cut.kind,
    (SELECT name FROM history_markers AS marker
      WHERE marker.script = cut.script AND marker.sequence = cut.sequence AND marker.kind = 'named'
      ORDER BY id DESC LIMIT 1) AS name,
    (SELECT named_by FROM history_markers AS marker
      WHERE marker.script = cut.script AND marker.sequence = cut.sequence AND marker.kind = 'named'
      ORDER BY id DESC LIMIT 1) AS named_by,
    marker.name AS before_restore, marker.protected_until
    FROM history_snapshots AS cut LEFT JOIN history_markers AS marker
      ON marker.script = cut.script AND marker.sequence = cut.sequence AND marker.kind = 'before-restore'
    WHERE cut.script = ? ORDER BY created_at DESC, cut.sequence DESC`);
  const find = db.prepare("SELECT encoded_snapshot FROM history_snapshots WHERE script = ? AND sequence = ? AND format = ?");
  const exists = db.prepare("SELECT 1 FROM history_snapshots WHERE script = ? AND sequence = ?");
  const rename = db.prepare(`INSERT OR REPLACE INTO history_markers (id, script, sequence, kind, name, named_by)
    VALUES ((SELECT id FROM history_markers WHERE script = :script AND sequence = :sequence AND kind = 'named'),
      :script, :sequence, 'named', :name, :namedBy)`);
  const unname = db.prepare("DELETE FROM history_markers WHERE script = ? AND sequence = ? AND kind = 'named'");
  const target = db.prepare(`SELECT (SELECT name FROM history_markers AS marker
    WHERE marker.script = cut.script AND marker.sequence = cut.sequence AND marker.kind = 'named') AS name
    FROM history_snapshots AS cut WHERE cut.script = ? AND cut.sequence = ? AND cut.format = ?`);
  const markRestore = db.prepare(`INSERT INTO history_markers (script, sequence, kind, name, protected_until)
    VALUES (?, ?, 'before-restore', ?, ?)`);
  const latestRestore = db.prepare(`SELECT sequence FROM history_markers
    WHERE script = ? AND kind = 'before-restore' ORDER BY id DESC LIMIT 1`);
  const pack = (cut: Snapshot) => zstdCompressSync(encodeSnapshotV2(cut));

  return {
    list(script: string, viewerAccount?: string) {
      const now = Date.now();
      return list.all(script).map(row => ({
        sequence: Number(row.sequence), createdAt: Number(row.created_at),
        editors: JSON.parse(String(row.editors)) as string[], kind: row.kind as "store" | "reconnect",
        name: row.name as string | null,
        ...(typeof row.named_by === "string" && { namedBy: row.named_by }),
        ...(typeof row.before_restore === "string" && {
          beforeRestore: publicMarker(JSON.parse(row.before_restore) as RestoreMarker, Number(row.protected_until) > now, viewerAccount)
        })
      }));
    },
    read(script: string, sequence: number): Uint8Array | undefined {
      return find.get(script, sequence, FORMAT)?.encoded_snapshot as Uint8Array | undefined;
    },
    name(script: string, sequence: number, name: string | null, namedBy?: string): boolean {
      if (!exists.get(script, sequence)) return false;
      if (name === null) unname.run(script, sequence);
      else rename.run({ script, sequence, name, namedBy: namedBy ?? null });
      return true;
    },
    load: loadHead,
    verifyStoredRecovery(script: string, appliedThrough: number): void {
      if (!journal.quarantined(script)) return;
      const head = loadHead(script);
      if (!head) return;
      const stored = new Doc({ gc: false });
      try {
        applyUpdate(stored, head);
        journal.verifyReturningRecovery(script, snapshot(stored), appliedThrough);
      } finally {
        stored.destroy();
      }
    },
    restoreTarget(script: string, sequence: number): { name: string | null } | undefined {
      const row = target.get(script, sequence, FORMAT);
      return row && { name: row.name as string | null };
    },
    latestRestore(script: string): number {
      return Number(latestRestore.get(script)?.sequence ?? 0);
    },
    commitRestore(
      script: string, before: Snapshot, after: Snapshot, state: Uint8Array, marker: RestoreMarker,
      editors: ReadonlySet<string> | undefined, reconnect: boolean, appliedThrough: number
    ): number {
      const last = latest.get(script);
      const lastCut = decodedCut(last);
      const beforeBytes = lastCut && equalSnapshots(lastCut, before) ? null : pack(before);
      const afterBytes = pack(after);
      const now = Date.now();
      let sequence = Number(last?.sequence ?? 0);
      const needsVerification = appliedThrough > 0 && journal.quarantined(script);
      db.exec("BEGIN IMMEDIATE");
      try {
        if (!writeHead.run(state, script).changes) throw new Error("Restore head could not be stored.");
        if (beforeBytes) {
          insert.run(script, ++sequence, now, FORMAT, beforeBytes, JSON.stringify([...(editors ?? [])].sort()),
            reconnect ? "reconnect" : "store");
        }
        markRestore.run(script, sequence, JSON.stringify(marker), now + RESTORE_PROMINENCE_MS);
        insert.run(script, sequence + 1, now, FORMAT, afterBytes, JSON.stringify([marker.restoredBy]), "store");
        if (needsVerification) journal.verifyReturningRecovery(script, after, appliedThrough);
        journal.settle(script, after, appliedThrough);
        db.exec("COMMIT");
        return sequence;
      } catch (error) {
        if (db.isTransaction) db.exec("ROLLBACK");
        throw error;
      }
    },
    store(
      script: string, document: Doc, state: Uint8Array, editors: ReadonlySet<string> | undefined, reconnect: boolean,
      appliedThrough: number, quarantine?: Parameters<typeof journal.settle>[3], pendingHead?: Uint8Array
    ): boolean {
      const current = snapshot(document);
      if (!quarantine) state = encodeJournalHead(document, current, pendingHead, state);
      const last = latest.get(script);
      let previous: ReturnType<typeof snapshot> | undefined = emptySnapshot;
      let baseline: ReturnType<typeof snapshot> | undefined;
      if (last) {
        previous = decodedCut(last);
      } else {
        const saved = loadHead(script);
        if (saved) {
          const base = new Doc({ gc: false });
          try {
            applyUpdate(base, saved);
            baseline = snapshot(base);
            previous = baseline;
          } finally { base.destroy(); }
        }
      }
      const encoded = previous && equalSnapshots(current, previous) ? null : pack(current);
      const needsVerification = appliedThrough > 0 && journal.quarantined(script);
      const saved = !encoded ? loadHead(script) : null;
      const unchanged = !encoded && saved !== null && Buffer.compare(saved, state) === 0;
      if (unchanged && appliedThrough === 0) return false;
      db.exec("BEGIN IMMEDIATE");
      let stored: boolean;
      try {
        stored = unchanged || writeHead.run(state, script).changes > 0;
        if (stored && encoded) {
          const now = Date.now();
          let sequence = Number(last?.sequence ?? 0) + 1;
          if (baseline) {
            insert.run(script, sequence++, now, FORMAT, pack(baseline), "[]", "store");
          }
          insert.run(script, sequence, now, FORMAT, encoded,
            JSON.stringify([...(editors ?? [])].sort()), reconnect ? "reconnect" : "store");
        }
        if (stored) {
          if (needsVerification) journal.verifyReturningRecovery(script, current, appliedThrough);
          journal.settle(script, current, appliedThrough, quarantine);
        }
        db.exec("COMMIT");
      } catch (error) {
        if (db.isTransaction) db.exec("ROLLBACK");
        throw error;
      }
      return stored && encoded !== null;
    }
  };
}

export function storeAndNotifyHistory(store: () => boolean, storageFailed: (error: unknown) => never, notify: () => void): void {
  let stored: boolean;
  try { stored = store(); } catch (error) { return storageFailed(error); }
  if (!stored) return;
  try { notify(); } catch { process.stderr.write("Could not send a version history notification.\n"); }
}
