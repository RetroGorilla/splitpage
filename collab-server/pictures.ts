import { createHash } from "node:crypto";
import { closeSync, createReadStream, fsyncSync, mkdirSync, openSync, renameSync, rmSync, statSync } from "node:fs";
import { open, readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { pipeline } from "node:stream/promises";
import type { Doc } from "yjs";
import { imageDims, isSha256Hex, sniffImageMime } from "../shared/blob-policy.ts";
import { PICTURES_IN_USE_FULL } from "../shared/collaboration-transfer.ts";
import type { scriptAccess } from "./access.ts";
import { BackupLockBusy, claimBackupLock, openBackupLock } from "./backup.ts";
import { RETRY_AFTER_SECONDS } from "./limits.ts";
import { orphanPicturePaths, removePictureFiles } from "./picture-cleanup.ts";
import { RequestError } from "./request-body.ts";
import { scriptPictures } from "./used-pictures.ts";

const PICTURE_BYTES = 16 * 1024 * 1024;
const SCRIPT_BYTES = 200 * 1024 * 1024;
const STORED_SCRIPT_BYTES = 1024 * 1024 * 1024;
const UPLOAD_SLOTS = 4;
const UPLOAD_TIMEOUT_MS = 60_000;

function respond(response: ServerResponse, status: number, body?: string): void {
  if (!response.destroyed) response.writeHead(status).end(body);
}

function sweepOrphanPictures(directory: string, pictures: string, isReferenced: (sha: string) => boolean): void {
  try {
    using lock = openBackupLock(directory, 0);
    claimBackupLock(lock);
    removePictureFiles(orphanPicturePaths(pictures, isReferenced, true));
  } catch (error) {
    if (!(error instanceof BackupLockBusy)) throw error;
  }
}

export function pictureApi(
  db: DatabaseSync,
  directory: string,
  access: ReturnType<typeof scriptAccess>,
  origins: ReadonlySet<string>,
  maxUploads = UPLOAD_SLOTS,
  openDocument: (script: string) => Doc | undefined = () => undefined
) {
  const pictures = join(directory, "pictures");
  mkdirSync(pictures, { recursive: true, mode: 0o700 });
  const find = db.prepare("SELECT bytes, mime FROM script_pictures WHERE script = ? AND sha = ?");
  const total = db.prepare("SELECT coalesce(sum(bytes), 0) AS bytes FROM script_pictures WHERE script = ? AND sha <> ?");
  const sizes = db.prepare("SELECT sha, bytes FROM script_pictures WHERE script = ? AND sha <> ?");
  const usedPictures = scriptPictures(db, openDocument);
  const referenced = db.prepare("SELECT 1 FROM script_pictures WHERE sha = ? LIMIT 1");
  const record = db.prepare(`INSERT INTO script_pictures VALUES (?, ?, ?, ?)
    ON CONFLICT(script, sha) DO UPDATE SET bytes = excluded.bytes, mime = excluded.mime`);
  sweepOrphanPictures(directory, pictures, sha => referenced.get(sha) !== undefined);
  const slots = Array.from({ length: maxUploads }, (_, index) => {
    const path = join(pictures, "upload-" + index);
    return { path, active: false, needsCleanup: statSync(path, { throwIfNoEntry: false }) !== undefined };
  });
  const transfers = new Map<IncomingMessage, Promise<void>>();
  let closed = false;

  function cleanSlot(slot: (typeof slots)[number]): boolean {
    try {
      rmSync(slot.path, { force: true });
      slot.needsCleanup = false;
    } catch {
      slot.needsCleanup = true;
    }
    return !slot.needsCleanup;
  }

  function overLimit(script: string, sha: string, bytes: number): "in-use" | "stored" | null {
    const stored = Number(total.get(script, sha)?.bytes) + bytes;
    // why: pictures in use never exceed what is stored, so most uploads need no look at the script
    if (stored <= SCRIPT_BYTES) return null;
    const used = stored > STORED_SCRIPT_BYTES ? null : usedPictures(script);
    if (!used) return "stored";
    let inUse = bytes;
    for (const row of sizes.iterate(script, sha)) if (used.has(String(row.sha))) inUse += Number(row.bytes);
    return inUse > SCRIPT_BYTES ? "in-use" : null;
  }

  function syncPicturesDirectory(): void {
    if (process.platform === "win32") return;
    const folder = openSync(pictures, "r");
    try {
      fsyncSync(folder);
    } finally {
      closeSync(folder);
    }
  }

  async function upload(request: IncomingMessage, response: ServerResponse, script: string, sha: string, invitation: string) {
    if (Number(request.headers["content-length"]) > PICTURE_BYTES) return respond(response, 413);
    const slot = slots.find(slot => !slot.active && (!slot.needsCleanup || cleanSlot(slot)));
    if (!slot) {
      response.setHeader("Retry-After", RETRY_AFTER_SECONDS);
      return respond(response, 503);
    }
    slot.active = true;
    const temporary = slot.path;
    const timeout = setTimeout(() => request.destroy(), UPLOAD_TIMEOUT_MS);
    try {
      const hash = createHash("sha256");
      let bytes = 0;
      {
        await using file = await open(temporary, "wx", 0o600);
        for await (const chunk of request.iterator({ destroyOnReturn: false })) {
          if (access.refusal(invitation, "pictures:upload", script)) throw new RequestError(403);
          const data = chunk as Buffer;
          if (bytes + data.length > PICTURE_BYTES) return respond(response, 413);
          hash.update(data);
          let offset = 0;
          while (offset < data.length) {
            const { bytesWritten } = await file.write(data, offset, data.length - offset, bytes + offset);
            if (!bytesWritten) throw new Error();
            offset += bytesWritten;
          }
          bytes += data.length;
        }
        if (!request.complete || response.destroyed) return;
        if (hash.digest("hex") !== sha) return respond(response, 422);
        await file.sync();
      }
      const data = await readFile(temporary);
      if (response.destroyed) return;
      if (data.length !== bytes || createHash("sha256").update(data).digest("hex") !== sha) {
        throw new Error("Staged picture failed verification.");
      }
      const mime = sniffImageMime(data);
      if (!mime || mime !== request.headers["content-type"] || !imageDims(data)) return respond(response, 415);
      if (access.refusal(invitation, "pictures:upload", script)) return respond(response, 403);
      const existing = find.get(script, sha);
      const over = existing && Number(existing.bytes) >= bytes ? null : overLimit(script, sha, bytes);
      if (over) return respond(response, 413, over === "in-use" ? PICTURES_IN_USE_FULL : undefined);
      const destination = join(pictures, sha);
      const alreadyReferenced = existing || referenced.get(sha);
      renameSync(temporary, destination);
      try {
        syncPicturesDirectory();
        if (existing?.bytes !== bytes || existing.mime !== mime) record.run(script, sha, bytes, mime);
      } catch (error) {
        if (!alreadyReferenced) rmSync(destination, { force: true });
        throw error;
      }
      respond(response, existing ? 204 : 201);
    } finally {
      clearTimeout(timeout);
      cleanSlot(slot);
      slot.active = false;
    }
  }

  async function verify(response: ServerResponse, script: string, sha: string, invitation: string) {
    const picture = find.get(script, sha);
    if (!picture) return respond(response, 404);
    if (transfers.size >= maxUploads) {
      response.setHeader("Retry-After", RETRY_AFTER_SECONDS);
      return respond(response, 503);
    }
    const length = Number(picture.bytes);
    if (!Number.isSafeInteger(length) || length <= 0 || length > PICTURE_BYTES) return respond(response, 409);
    const hash = createHash("sha256");
    let bytes = 0;
    try {
      // why: end is inclusive, so an appended byte also invalidates the stored picture.
      for await (const chunk of createReadStream(join(pictures, sha), { end: length })) {
        if (response.destroyed || closed) return;
        const data = chunk as Buffer;
        if (bytes === 0 && sniffImageMime(data) !== picture.mime) return respond(response, 409);
        hash.update(data);
        bytes += data.length;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return respond(response, 404);
      throw error;
    }
    if (access.refusal(invitation, "pictures:upload", script)) return respond(response, 403);
    if (bytes !== length || hash.digest("hex") !== sha) return respond(response, 409);
    // why: a repair can leave the right bytes visible after its directory sync failed.
    syncPicturesDirectory();
    response.setHeader("Access-Control-Expose-Headers", "X-Splitpage-Verified-Sha256");
    response.setHeader("X-Splitpage-Verified-Sha256", sha);
    response.setHeader("Content-Type", String(picture.mime));
    response.setHeader("Content-Length", length);
    respond(response, 200);
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<boolean> {
    const path = /^\/api\/scripts\/([^/?]+)\/pictures\/([^/?]+)$/.exec(request.url ?? "");
    if (!path) return false;
    const [, encodedScript = "", sha = ""] = path;
    response.setHeader("Cache-Control", "no-store");
    if (request.method === "PUT") response.setHeader("Connection", "close");
    if (!isSha256Hex(sha)) {
      respond(response, 400);
      return true;
    }
    const origin = request.headers.origin;
    response.setHeader("Vary", "Origin");
    if (origin && origins.has(origin)) response.setHeader("Access-Control-Allow-Origin", origin);
    if (request.method === "OPTIONS") {
      const method = request.headers["access-control-request-method"];
      if (origin && origins.has(origin) && (method === "GET" || method === "PUT" || method === "HEAD")) {
        response.setHeader("Access-Control-Allow-Methods", "GET, PUT, HEAD");
        response.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
        respond(response, 204);
      } else respond(response, 403);
      return true;
    }
    if (closed) {
      response.setHeader("Retry-After", RETRY_AFTER_SECONDS);
      respond(response, 503);
      return true;
    }
    if (origin !== undefined && !origins.has(origin)) {
      respond(response, 403);
      return true;
    }
    if (request.method !== "GET" && request.method !== "PUT" && request.method !== "HEAD") {
      response.setHeader("Allow", "GET, PUT, HEAD");
      respond(response, 405);
      return true;
    }
    const action = request.method === "GET" ? "pictures:read" : "pictures:upload";
    let script: string;
    let invitation: string;
    try {
      script = decodeURIComponent(encodedScript);
      invitation = access.authenticate(script, /^Bearer ([A-Za-z0-9_-]+)$/.exec(request.headers.authorization ?? "")?.[1] ?? "", true, action).id;
    } catch {
      respond(response, 403);
      return true;
    }
    try {
      if (request.method !== "GET") {
        const pending = request.method === "HEAD" ? verify(response, script, sha, invitation)
          : upload(request, response, script, sha, invitation);
        transfers.set(request, pending);
        try {
          await pending;
        } finally {
          transfers.delete(request);
        }
      } else {
        const picture = find.get(script, sha);
        if (!picture) respond(response, 404);
        else {
          response.setHeader("X-Content-Type-Options", "nosniff");
          response.setHeader("Content-Type", String(picture.mime));
          const length = Number(picture.bytes);
          response.setHeader("Content-Length", length);
          const unwatch = access.watchTransfer(invitation, "pictures:read", () => response.destroy());
          try {
            let sent = 0;
            await pipeline(createReadStream(join(pictures, sha)), async function* (source: AsyncIterable<Buffer>) {
              for await (const chunk of source) {
                if (access.refusal(invitation, "pictures:read", script)) throw new Error("Picture access removed.");
                yield chunk;
                sent += chunk.length;
                // why: after the last byte the client may reuse this keep-alive socket, so a revoke must not reset it
                if (sent >= length) unwatch();
              }
            }, response);
          } finally { unwatch(); }
        }
      }
    } catch (error) {
      if (!response.headersSent) respond(response, error instanceof RequestError ? error.status : 500);
      else response.destroy();
    }
    return true;
  }

  return {
    handle,
    inFlight() {
      let count = 0;
      for (const slot of slots) {
        if (slot.active || slot.needsCleanup) count += 1;
      }
      return count;
    },
    async close() {
      closed = true;
      for (const request of transfers.keys()) request.destroy();
      await Promise.allSettled(transfers.values());
    }
  };
}
