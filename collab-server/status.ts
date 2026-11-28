import { readdirSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { isSha256Hex } from "../shared/blob-policy.ts";
import { lastBackupTime } from "./backup.ts";
import { managementAuthorizer } from "./management-auth.ts";
import type { VersionFailureRecord } from "./history-maintenance.ts";

export interface StorageFailureRecord {
  readonly at: string;
  readonly reason: "document-load-failed" | "document-store-failed";
}

export interface RelayStatusSnapshot {
  readonly connections: {
    readonly total: number;
    readonly authenticated: number;
    readonly documents: number;
  };
  readonly uploadsInFlight: number;
  readonly storedBytes: number;
  readonly pictureBytes: number;
  readonly versionBytes: number;
  readonly history: RelayHistoryTotals;
  readonly lastVersionFailure: VersionFailureRecord | null;
  readonly lastStorageFailure: StorageFailureRecord | null;
  readonly lastBackupAt: string | null;
}

export interface RelayHistoryTotals {
  readonly packets: number;
  readonly archiveBytes: number;
  readonly checkpointBytes: number;
  readonly beforeRestoreBytes: number;
  readonly addedLastDay: number;
  readonly addedLastWeek: number;
}

export interface RelayStatusSources {
  readonly totalConnections: () => number;
  readonly authenticatedConnections: () => number;
  readonly openDocuments: () => number;
  readonly uploadsInFlight: () => number;
  readonly lastStorageFailure: () => StorageFailureRecord | null;
  readonly lastVersionFailure: () => VersionFailureRecord | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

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
  const legacyBytes = db.prepare("SELECT coalesce(sum(bytes), 0) AS bytes FROM versions WHERE status = 'published'");
  const archive = db.prepare(`SELECT coalesce(sum(last_seq - first_seq + 1), 0) AS packets, coalesce(sum(compressed_bytes), 0) AS bytes,
    coalesce(sum(CASE WHEN stored_at >= ?1 THEN compressed_bytes END), 0) AS day,
    coalesce(sum(CASE WHEN stored_at >= ?2 THEN compressed_bytes END), 0) AS week FROM history_blocks`);
  const checkpoints = db.prepare(`SELECT coalesce(sum(CASE WHEN purpose <> 'before-restore' THEN compressed_bytes END), 0) AS bytes,
    coalesce(sum(CASE WHEN purpose = 'before-restore' THEN compressed_bytes END), 0) AS restore,
    coalesce(sum(CASE WHEN created_at >= ?1 THEN compressed_bytes END), 0) AS day,
    coalesce(sum(CASE WHEN created_at >= ?2 THEN compressed_bytes END), 0) AS week FROM history_checkpoints`);

  function historyTotals(now: number): RelayHistoryTotals {
    const blocks = archive.get(now - DAY_MS, now - 7 * DAY_MS);
    const images = checkpoints.get(now - DAY_MS, now - 7 * DAY_MS);
    return {
      packets: Number(blocks?.packets ?? 0),
      archiveBytes: Number(blocks?.bytes ?? 0),
      checkpointBytes: Number(images?.bytes ?? 0),
      beforeRestoreBytes: Number(images?.restore ?? 0),
      addedLastDay: Number(blocks?.day ?? 0) + Number(images?.day ?? 0),
      addedLastWeek: Number(blocks?.week ?? 0) + Number(images?.week ?? 0)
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
      const snapshot: RelayStatusSnapshot = {
        connections: {
          total: sources.totalConnections(),
          authenticated: sources.authenticatedConnections(),
          documents: sources.openDocuments()
        },
        uploadsInFlight: sources.uploadsInFlight(),
        storedBytes: Number(storedBytes.get()?.bytes ?? 0),
        pictureBytes: measurePictureBytes(directory),
        versionBytes: Number(legacyBytes.get()?.bytes ?? 0),
        history: historyTotals(Date.now()),
        lastVersionFailure: sources.lastVersionFailure(),
        lastStorageFailure: sources.lastStorageFailure(),
        lastBackupAt: lastBackupTime(directory)
      };
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(snapshot));
    } catch {
      response.writeHead(500).end();
    }
    return true;
  };
}
