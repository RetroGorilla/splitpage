import { lstatSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { isSha256Hex } from "../shared/blob-policy.ts";
import { claimBackupLock, openBackupLock } from "./backup.ts";
import { RelayError } from "./config.ts";
import { orphanPicturePaths, removePictureFiles } from "./picture-cleanup.ts";

const DAY_MS = 86_400_000;
const PURGE_TABLES = [
  "history_markers", "history_snapshots", "update_journal", "update_quarantine", "version_editors",
  "versions", "script_pictures", "script_members", "removed_members", "join_requests", "transfer_offers",
  "invitations", "link_passwords", "documents"
] as const;
const SCRIPT_ID_TABLES: ReadonlySet<string> = new Set(["script_members", "removed_members", "join_requests", "transfer_offers"]);
const tableKey = (table: typeof PURGE_TABLES[number]) => table === "documents" ? "name" : SCRIPT_ID_TABLES.has(table) ? "script_id" : "script";

export type PurgeSelection = { script: string } | { olderThanDays: number };

export function purgeDeletedScripts(db: DatabaseSync, directory: string) {
  const status = db.prepare("SELECT status FROM scripts WHERE name = ?");
  const oldScripts = db.prepare(`SELECT s.name FROM scripts s WHERE s.status = 'deleted' AND s.deleted_at < ?
    AND (${PURGE_TABLES.map(table => `EXISTS (SELECT 1 FROM ${table} WHERE ${tableKey(table)} = s.name)`).join(" OR ")})
    ORDER BY s.name`);
  const payloadBytes = db.prepare(`SELECT
    coalesce((SELECT length(state) FROM documents WHERE name = ?1), 0) +
    coalesce((SELECT sum(length(encoded_snapshot)) FROM history_snapshots WHERE script = ?1), 0) +
    coalesce((SELECT sum(octet_length(name)) FROM history_markers WHERE script = ?1), 0) +
    coalesce((SELECT sum(length(chunk.payload)) FROM version_chunks chunk
      JOIN versions ON versions.id = chunk.version_id WHERE versions.script = ?1), 0) +
    coalesce((SELECT sum(length(payload)) FROM update_journal WHERE script = ?1), 0) +
    coalesce((SELECT sum(length(payload)) FROM update_quarantine WHERE script = ?1), 0) AS bytes`);
  const hashes = db.prepare("SELECT sha FROM script_pictures WHERE script = ? ORDER BY sha");
  const references = db.prepare("SELECT script FROM script_pictures WHERE sha = ?");
  const removeChunks = db.prepare("DELETE FROM version_chunks WHERE version_id IN (SELECT id FROM versions WHERE script = ?)");
  const removeRows = PURGE_TABLES.map(table => db.prepare(`DELETE FROM ${table} WHERE ${tableKey(table)} = ?`));
  const pictures = join(directory, "pictures");

  return (selection: PurgeSelection, dryRun: boolean) => {
    using lock = openBackupLock(directory);
    claimBackupLock(lock);
    db.exec(dryRun ? "BEGIN" : "BEGIN IMMEDIATE");
    const files: string[] = [];
    let report;
    try {
      let ids: string[];
      if ("script" in selection) {
        const script = status.get(selection.script);
        if (!script) throw new RelayError("Purge requires an existing script.");
        if (script.status !== "deleted") throw new RelayError("Purge requires a deleted script.");
        ids = [selection.script];
      } else {
        ids = oldScripts.all(Date.now() - selection.olderThanDays * DAY_MS).map(row => String(row.name));
      }
      const scripts = new Map(ids.map(id => [id, {
        id, payloadBytes: Number(payloadBytes.get(id)?.bytes), pictureBytes: 0
      }]));
      const candidateHashes = new Set<string>();
      for (const id of ids) {
        for (const { sha } of hashes.iterate(id)) {
          if (typeof sha !== "string" || !isSha256Hex(sha)) throw new RelayError("Purge found an invalid picture hash.");
          candidateHashes.add(sha);
        }
      }
      let sharedPictureBytes = 0;
      for (const sha of candidateHashes) {
        const refs = references.all(sha);
        if (refs.some(row => !scripts.has(String(row.script)))) continue;
        const path = join(pictures, sha);
        const file = lstatSync(path, { throwIfNoEntry: false });
        if (!file) continue;
        if (!file.isFile()) throw new RelayError("Purge found a picture path that is not a regular file.");
        files.push(path);
        const soleScript = refs.length === 1 ? scripts.get(String(refs[0]?.script)) : undefined;
        if (soleScript) soleScript.pictureBytes += file.size;
        else sharedPictureBytes += file.size;
      }
      let orphanPictureBytes = 0;
      for (const path of orphanPicturePaths(pictures, sha => references.get(sha) !== undefined)) {
        const file = lstatSync(path, { throwIfNoEntry: false });
        if (!file?.isFile()) continue;
        files.push(path);
        orphanPictureBytes += file.size;
      }
      if (!dryRun) {
        for (const id of ids) {
          removeChunks.run(id);
          for (const remove of removeRows) remove.run(id);
        }
      }
      const entries = [...scripts.values()];
      const reclaimableBytes = entries.reduce(
        (sum, entry) => sum + entry.payloadBytes + entry.pictureBytes, sharedPictureBytes + orphanPictureBytes
      );
      report = { dryRun, scripts: entries, sharedPictureBytes, orphanPictureBytes, reclaimableBytes };
      db.exec("COMMIT");
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
    // why: backup snapshots can still depend on files until the backup lock is released.
    if (!dryRun) {
      try {
        removePictureFiles(files);
      } catch {
        throw new RelayError("Purge committed, but some unreferenced picture files could not be removed. Retry the purge.");
      }
    }
    return report;
  };
}
