import { lstatSync, readdirSync, statfsSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { isSha256Hex } from "../shared/blob-policy.ts";
import { backupGrowthBytes, lastBackupTime } from "./backup.ts";
import { scriptUsageKey } from "./diagnostics.ts";
import type { RelayDiagnosticsSnapshot, RelayLatency, RelayTransferRecord } from "./diagnostics.ts";
import { managementAuthorizer } from "./management-auth.ts";
import { DB_NAME } from "./storage.ts";

const VOLUME_WARNING_RATIO = 0.7;
const RUNWAY_WARNING_DAYS = 30;
const TRANSFER_WARNING_RATIO = 0.75;
const GROWTH_MIN_ELAPSED_MS = 3_600_000;
const DAY_MS = 86_400_000;

export interface RelayScriptUsage {
  readonly key: string;
  readonly liveBytes: number;
  readonly historyBytes: number;
  readonly historyCuts: number;
  readonly historyGaps: number;
  readonly beforeRestoreBytes: number;
  readonly legacyBytes: number;
  readonly growthBytesSinceStart: number;
}

export type RelayCapacityWarning = "volume" | "runway" | "transfer";

export interface RelayCapacity {
  readonly scripts: readonly RelayScriptUsage[];
  readonly storage: {
    readonly databaseBytes: number;
    readonly walBytes: number;
    readonly backupBytes: number;
    readonly pictureBytes: number;
    readonly totalBytes: number;
  };
  readonly disk: { readonly totalBytes: number; readonly freeBytes: number; readonly usedRatio: number } | null;
  readonly growth: { readonly bytesPerDay: number | null; readonly runwayDays: number | null };
  readonly process: { readonly rssBytes: number; readonly heapUsedBytes: number };
  readonly transfer: RelayTransferRecord & { readonly maxPayloadBytes: number };
  readonly latency: { readonly store: RelayLatency; readonly load: RelayLatency };
  readonly warnings: readonly RelayCapacityWarning[];
}

export interface StorageFailureRecord {
  readonly at: string;
  readonly reason: "document-load-failed" | "document-store-failed" | "storage-unavailable";
}

export interface RelayStatusSnapshot {
  readonly connections: {
    readonly total: number;
    readonly authenticated: number;
    readonly documents: number;
  };
  readonly uploadsInFlight: number;
  readonly storedBytes: number;
  readonly headBytes: number;
  readonly snapshotBytes: number;
  readonly backupGrowthBytes: number;
  readonly pictureBytes: number;
  readonly versionBytes: number;
  readonly lastVersionFailure: null;
  readonly lastStorageFailure: StorageFailureRecord | null;
  readonly lastBackupAt: string | null;
  readonly updateQuarantine: readonly { readonly key: string; readonly rows: number; readonly bytes: number }[];
  readonly capacity: RelayCapacity;
}

export interface RelayStatusSources {
  readonly totalConnections: () => number;
  readonly authenticatedConnections: () => number;
  readonly openDocuments: () => number;
  readonly uploadsInFlight: () => number;
  readonly lastStorageFailure: () => StorageFailureRecord | null;
  readonly versionBytes: () => number;
  readonly diagnostics: () => RelayDiagnosticsSnapshot;
  readonly maxPayloadBytes: number;
  readonly now?: () => number;
  readonly memory?: () => Pick<NodeJS.MemoryUsage, "rss" | "heapUsed">;
  readonly disk?: (directory: string) => { readonly blocks: number; readonly bfree: number; readonly bavail: number; readonly bsize: number };
}

function fileBytes(path: string): number {
  return lstatSync(path, { throwIfNoEntry: false })?.size ?? 0;
}

function treeBytes(path: string, depth = 3): number {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry) return 0;
  if (!entry.isDirectory()) return entry.isFile() ? entry.size : 0;
  if (depth === 0) return 0;
  let total = 0;
  for (const name of readdirSync(path)) total += treeBytes(join(path, name), depth - 1);
  return total;
}

function measurePictureBytes(directory: string): number {
  const pictures = join(directory, "pictures");
  let entries;
  try {
    entries = readdirSync(pictures, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
  let total = 0;
  for (const entry of entries) {
    if (!entry.isFile() || !isSha256Hex(entry.name)) continue;
    try {
      total += statSync(join(pictures, entry.name)).size;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return total;
}

export function statusRequests(secret: string | undefined, db: DatabaseSync, directory: string, sources: RelayStatusSources) {
  const authorize = managementAuthorizer(secret);
  const storedBytes = db.prepare("SELECT coalesce(sum(length(state)), 0) AS bytes FROM documents");
  const snapshotBytes = db.prepare("SELECT coalesce(sum(length(encoded_snapshot)), 0) AS bytes FROM history_snapshots");
  const quarantined = db.prepare(`SELECT script, count(*) AS rows, sum(length(payload)) AS bytes
    FROM update_quarantine WHERE verified_at IS NULL GROUP BY script ORDER BY script`);
  const scriptUsage = db.prepare(`SELECT script.name AS id,
    coalesce((SELECT length(state) FROM documents WHERE documents.name = script.name), 0) AS live,
    (SELECT coalesce(sum(length(encoded_snapshot)), 0) FROM history_snapshots AS cut WHERE cut.script = script.name) AS history,
    (SELECT count(*) FROM history_snapshots AS cut WHERE cut.script = script.name) AS cuts,
    (SELECT coalesce(max(sequence), 0) FROM history_snapshots AS cut WHERE cut.script = script.name) AS last,
    (SELECT coalesce(sum(length(cut.encoded_snapshot)), 0) FROM history_markers AS marker
      JOIN history_snapshots AS cut ON cut.script = marker.script AND cut.sequence = marker.sequence
      WHERE marker.script = script.name AND marker.kind = 'before-restore') AS before_restore,
    (SELECT coalesce(sum(bytes), 0) FROM versions WHERE versions.script = script.name AND versions.status = 'published') AS legacy
    FROM scripts AS script WHERE script.status = 'active' ORDER BY script.name`);
  const now = sources.now ?? Date.now;
  const memory = sources.memory ?? (() => process.memoryUsage());
  const disk = sources.disk ?? statfsSync;
  function storage(pictureBytes: number) {
    const databaseBytes = fileBytes(join(directory, DB_NAME)), walBytes = fileBytes(join(directory, DB_NAME + "-wal"));
    const backupBytes = treeBytes(join(directory, "backups"));
    return { databaseBytes, walBytes, backupBytes, pictureBytes, totalBytes: databaseBytes + walBytes + backupBytes + pictureBytes };
  }
  function usageRows() {
    return scriptUsage.all().map(row => ({
      key: scriptUsageKey(String(row.id)), liveBytes: Number(row.live), historyBytes: Number(row.history), historyCuts: Number(row.cuts),
      historyGaps: Number(row.last) - Number(row.cuts), beforeRestoreBytes: Number(row.before_restore), legacyBytes: Number(row.legacy)
    }));
  }
  const storedTotal = (row: ReturnType<typeof usageRows>[number]) => row.liveBytes + row.historyBytes + row.legacyBytes;
  const baseline = { at: now(), bytes: storage(measurePictureBytes(directory)).totalBytes };
  const startBytes = new Map(usageRows().map(row => [row.key, storedTotal(row)]));

  function capacity(pictureBytes: number): RelayCapacity {
    const scripts = usageRows().map(row => ({ ...row, growthBytesSinceStart: storedTotal(row) - (startBytes.get(row.key) ?? 0) }));
    const totals = storage(pictureBytes);
    const at = now();
    const elapsed = at - baseline.at;
    const bytesPerDay = elapsed >= GROWTH_MIN_ELAPSED_MS ? (totals.totalBytes - baseline.bytes) * DAY_MS / elapsed : null;
    let volume: RelayCapacity["disk"];
    try {
      const stats = disk(directory);
      const totalDisk = stats.blocks * stats.bsize, freeBytes = stats.bavail * stats.bsize;
      volume = { totalBytes: totalDisk, freeBytes, usedRatio: totalDisk > 0 ? (totalDisk - stats.bfree * stats.bsize) / totalDisk : 0 };
    } catch {
      volume = null;
    }
    const runwayDays = volume && bytesPerDay !== null && bytesPerDay > 0 ? volume.freeBytes / bytesPerDay : null;
    const { transfer, latency } = sources.diagnostics();
    const largestLive = scripts.reduce((largest, script) => Math.max(largest, script.liveBytes), 0);
    const warnings: RelayCapacityWarning[] = [];
    if (volume && volume.usedRatio >= VOLUME_WARNING_RATIO) warnings.push("volume");
    if (runwayDays !== null && runwayDays < RUNWAY_WARNING_DAYS) warnings.push("runway");
    if (Math.max(transfer.largestIncomingBytes, transfer.largestOutgoingBytes, largestLive) >=
        sources.maxPayloadBytes * TRANSFER_WARNING_RATIO) warnings.push("transfer");
    const { rss, heapUsed } = memory();
    return {
      scripts,
      storage: totals,
      disk: volume,
      growth: { bytesPerDay, runwayDays },
      process: { rssBytes: rss, heapUsedBytes: heapUsed },
      transfer: { ...transfer, maxPayloadBytes: sources.maxPayloadBytes },
      latency,
      warnings
    };
  }

  return (request: IncomingMessage, response: ServerResponse): boolean => {
    const path = (request.url ?? "").split("?")[0] ?? "";
    if (path !== "/api/status") return false;
    response.setHeader("Cache-Control", "no-store");
    if (!authorize(request)) {
      response.writeHead(401, { "Content-Type": "application/json" }).end();
      return true;
    }
    if (request.method !== "GET") {
      response.writeHead(405, { Allow: "GET" }).end();
      return true;
    }
    try {
      const headBytes = Number(storedBytes.get()?.bytes ?? 0);
      const pictureBytes = measurePictureBytes(directory);
      const snapshot: RelayStatusSnapshot = {
        connections: {
          total: sources.totalConnections(),
          authenticated: sources.authenticatedConnections(),
          documents: sources.openDocuments()
        },
        uploadsInFlight: sources.uploadsInFlight(),
        storedBytes: headBytes,
        headBytes,
        snapshotBytes: Number(snapshotBytes.get()?.bytes ?? 0),
        backupGrowthBytes: backupGrowthBytes(directory),
        pictureBytes,
        versionBytes: sources.versionBytes(),
        lastVersionFailure: null,
        lastStorageFailure: sources.lastStorageFailure(),
        lastBackupAt: lastBackupTime(directory),
        updateQuarantine: quarantined.all().map(row => ({
          key: scriptUsageKey(String(row.script)), rows: Number(row.rows), bytes: Number(row.bytes)
        })),
        capacity: capacity(pictureBytes)
      };
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(snapshot));
    } catch {
      response.writeHead(500).end();
    }
    return true;
  };
}
