import { readdirSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { isSha256Hex } from "../shared/blob-policy.ts";
import { backupGrowthBytes, lastBackupTime } from "./backup.ts";
import { managementAuthorizer } from "./management-auth.ts";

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
  readonly headBytes: number;
  readonly snapshotBytes: number;
  readonly backupGrowthBytes: number;
  readonly pictureBytes: number;
  readonly versionBytes: number;
  readonly lastVersionFailure: null;
  readonly lastStorageFailure: StorageFailureRecord | null;
  readonly lastBackupAt: string | null;
}

export interface RelayStatusSources {
  readonly totalConnections: () => number;
  readonly authenticatedConnections: () => number;
  readonly openDocuments: () => number;
  readonly uploadsInFlight: () => number;
  readonly lastStorageFailure: () => StorageFailureRecord | null;
  readonly versionBytes: () => number;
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
        pictureBytes: measurePictureBytes(directory),
        versionBytes: sources.versionBytes(),
        lastVersionFailure: null,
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
