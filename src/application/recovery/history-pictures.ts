import type { HistoryOwnerPorts, HistoryImportResult, HistoryResolvedBackend, HistorySnapshotRead } from "./history-ports.ts";
import { sha256Bytes } from "../../core/document/ids.ts";
import { decodeImageDataUrl } from "../../core/document/media.ts";
import { normalizeDocId } from "../../../shared/doc-id-policy.ts";
import { HISTORY_OLDER_KEY, HISTORY_PER_DOC, historyUtf8Length } from "../../../shared/history-policy.ts";
import { imageDims, isSha256Hex, normalizeImageRef, refsIn, sniffImageMime } from "../../../shared/blob-policy.ts";

type HistoryPicturePorts = Pick<HistoryOwnerPorts, "pictures" | "inlinePictures" | "decodeBase64" | "logger" | "yield">;

const HISTORY_BLOB_HINT_RE = /imageRef|imageValue|data-blob/;
const HISTORY_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function hasInlineConflictPicture(comment: Record<string, unknown>) {
  if (comment.kind !== "conflict" || comment.field !== "visualImage" || typeof comment.body !== "string") return false;
  const ref = normalizeImageRef(comment.imageValue);
  if (!ref) return false;
  const url = /^<img src="([^"]+)" class="comment-img">$/.exec(comment.body)?.[1];
  if (!url?.startsWith("data:" + ref.mime + ";base64,")) return false;
  const decoded = decodeImageDataUrl(url)?.ref;
  return decoded?.sha256 === ref.sha256 && decoded.mime === ref.mime && decoded.width === ref.width && decoded.height === ref.height;
}

function historyRefsInJson(stateJson: unknown, scope: "all" | "external"): string[] {
  if (typeof stateJson !== "string" || !HISTORY_BLOB_HINT_RE.test(stateJson)) return [];
  let state;
  try { state = JSON.parse(stateJson) as { comments?: (Record<string, unknown> | null)[] } | null; } catch (e) { return []; }
  if (scope === "external" && Array.isArray(state?.comments)) {
    // why: another occurrence of the same hash may still need the store, so exclude only this use on the parsed copy
    for (const comment of state.comments) {
      if (comment && hasInlineConflictPicture(comment)) delete comment.imageValue;
    }
  }
  return refsIn(state);
}

export function historyExportRefs(stateJson: string | undefined, counted: Record<string, boolean>) {
  // why: a stored copy can repair an earlier import on another device, even when this version also has it inline
  const fresh = historyRefsInJson(stateJson, "all").filter(sha => !counted[sha]);
  const required = new Set(fresh.length && stateJson?.includes("imageValue") ? historyRefsInJson(stateJson, "external") : fresh);
  return { fresh, required };
}

export function historyImportKept(existing: readonly { atMs: number; id: string }[], fresh: readonly HistorySnapshotRead[]) {
  return existing.map(function (m): { atMs: number; id: string; entry: HistorySnapshotRead | null } {
    return { atMs: Number(m.atMs) || 0, id: String(m.id), entry: null };
  }).concat(fresh.map(function (e) {
    return { atMs: e.meta.atMs, id: e.meta.id, entry: e };
  })).sort(function (a, b) { return (b.atMs - a.atMs) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0); })
    .slice(0, HISTORY_PER_DOC).flatMap(function (p) { return p.entry ? [p.entry] : []; });
}

export function createHistoryPictures(ports: HistoryPicturePorts) {
  const { intern, persist } = ports.pictures;
  const HISTORY_IMPORT_BLOB_MAX_BYTES = 16 * 1024 * 1024;

  function keep(backend: HistoryResolvedBackend, entry: { stateJson: string; refs?: string[] }) {
    const refs = entry.refs || [];
    if (!refs.length) return Promise.resolve([] as string[]);
    return persist(refs).then(function (failed) {
      if (failed.length && backend.persistent) entry.stateJson = ports.inlinePictures(entry.stateJson, failed);
      return failed;
    });
  }

  function decodeBase64(b64: unknown) {
    if (typeof b64 !== "string" || !HISTORY_BASE64_RE.test(b64)) return null;
    let bin;
    try { bin = ports.decodeBase64(b64); } catch (e) { return null; }
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function namedBy(docs: unknown, older: unknown) {
    const refs: Record<string, boolean> = {};
    function scan(list: unknown) {
      (Array.isArray(list) ? list : []).forEach(function (s) {
        if (!s || typeof s !== "object") return;
        historyRefsInJson(s.stateJson, "all").forEach(function (sha) { refs[sha] = true; });
      });
    }
    (Array.isArray(docs) ? docs : []).forEach(function (d) {
      if (d && typeof d === "object") scan(d.snapshots);
    });
    scan(older);
    return refs;
  }

  function verifyBlob(sha: string, entry: unknown) {
    if (!isSha256Hex(sha)) return { reason: "not-a-sha" };
    if (!entry || typeof entry !== "object" || typeof (entry as { b64?: unknown }).b64 !== "string") return { reason: "malformed" };
    if ((entry as { b64: string }).b64.length > Math.ceil(HISTORY_IMPORT_BLOB_MAX_BYTES / 3) * 4) return { reason: "too-large" };
    const bytes = decodeBase64((entry as { b64: string }).b64);
    if (!bytes || !bytes.length) return { reason: "bad-base64" };
    if (bytes.length > HISTORY_IMPORT_BLOB_MAX_BYTES) return { reason: "too-large" };
    if (!sniffImageMime(bytes) || !imageDims(bytes)) return { reason: "not-an-image" };
    if (sha256Bytes(bytes) !== sha) return { reason: "hash-mismatch" };
    return { bytes: bytes };
  }

  async function bring(blobs: unknown, docs: unknown, older: unknown) {
    const out: HistoryImportResult["blobs"] = { stored: 0, refused: [], failed: [], ignored: 0 };
    if (!blobs || typeof blobs !== "object" || Array.isArray(blobs)) return out;
    const refs = namedBy(docs, older);
    const keys = Object.keys(blobs);
    const ready: string[] = [];
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i] as string;
      if (isSha256Hex(key) && !Object.prototype.hasOwnProperty.call(refs, key)) { out.ignored++; continue; }
      const v = verifyBlob(key, (blobs as Record<string, unknown>)[key]);
      if (!v.bytes) {
        out.refused.push(String(key).slice(0, 64));
        if (ports.logger) ports.logger.warn("Import app data: image " + String(key).slice(0, 64) + " refused (" + v.reason + ")");
        continue;
      }
      const rec = intern(v.bytes);
      if (!rec || rec.sha256 !== key) { out.refused.push(key); continue; }
      ready.push(key);
      await ports.yield();
    }
    if (ready.length) {
      out.failed = await persist(ready);
      out.stored = ready.length - out.failed.length;
      if (out.failed.length && ports.logger) ports.logger.warn("Import app data: the image store did not take", out.failed);
    }
    return out;
  }

  function bytes(text: unknown) { return typeof text === "string" ? historyUtf8Length(text) : 0; }

  function noSpace(code: unknown) { return code === "quota" || code === "enospc" || code === "too-large"; }

  // why: room is kept only for versions this import will still write, so it is counted against what history holds now
  async function toWrite(backend: HistoryResolvedBackend, docs: unknown, older: unknown, read: (list: unknown) => HistorySnapshotRead[]) {
    const sizes = new Map<string, number>();
    function add(bucket: string, versions: readonly HistorySnapshotRead[]) {
      versions.forEach(function (v) { sizes.set(bucket + "/" + v.meta.id, bytes(v.stateJson)); });
    }
    function fresh(list: unknown, held: readonly { id: string }[]) {
      const have = new Set(held.map(function (m) { return m.id; }));
      return read(list).filter(function (e) { return !have.has(e.meta.id); });
    }
    for (const doc of (Array.isArray(docs) ? docs : []) as ({ docId?: unknown; snapshots?: unknown } | null)[]) {
      const docId = normalizeDocId(doc?.docId);
      if (!docId) continue;
      const listed = await backend.list(docId).catch(function () { return null; });
      if (listed) add(docId, historyImportKept(listed.entries, fresh(doc?.snapshots, listed.entries)));
    }
    const listed = await backend.list(null).catch(function () { return null; });
    if (listed) add("_older", fresh(older, listed.older));
    return sizes;
  }

  function importing(docs: unknown, older: unknown, read: (list: unknown) => HistorySnapshotRead[]) {
    const onlyNamed = new Set<string>(), taken = new Set<string>(), prepared = new Set<string>();
    const toCheck: { bucket: string; version: HistorySnapshotRead }[] = [];
    let pending: Map<string, number> | null = null;
    let waiting = 0, accepted = 0;
    let full = false;

    async function fits(backend: HistoryResolvedBackend, size: number) {
      if (!pending) {
        pending = await toWrite(backend, docs, older, read);
        pending.forEach(function (bytesOfIt, key) { if (!prepared.has(key)) waiting += bytesOfIt; });
      }
      return backend.list(null).then(function (listed) {
        const usage = listed.usage as { totalBytes: number; capBytes: number } | null | undefined;
        return !full && !!usage && usage.totalBytes + size + waiting + accepted <= usage.capBytes;
      }, function () { return false; });
    }

    function prepare(backend: HistoryResolvedBackend, bucket: string, version: HistorySnapshotRead) {
      const key = bucket + "/" + version.meta.id;
      prepared.add(key);
      waiting -= pending?.get(key) || 0;
      const refs = historyRefsInJson(version.stateJson, "all");
      const held = { stateJson: version.stateJson, refs: refs };
      return keep(backend, held).then(function (failed) {
        refs.forEach(function (sha) { if (failed.indexOf(sha) === -1) taken.add(sha); });
        const plain = { stateJson: version.stateJson, inside: false, failed: failed };
        if (held.stateJson === version.stateJson) return plain;
        return fits(backend, bytes(held.stateJson)).then(function (room) {
          return room ? { stateJson: held.stateJson, inside: true, failed: failed } : plain;
        });
      });
    }

    function named(backend: HistoryResolvedBackend, written: { stateJson: string; failed: string[] }) {
      if (!backend.persistent || !written.failed.length) return;
      historyRefsInJson(written.stateJson, "external").forEach(function (sha) { if (written.failed.indexOf(sha) !== -1) onlyNamed.add(sha); });
    }

    function checkStored(bucket: string, version: HistorySnapshotRead) {
      toCheck.push({ bucket, version });
    }

    async function checkReferences(backend: HistoryResolvedBackend, failed: string[]) {
      if (!backend.persistent) return;
      const unresolved = new Set(failed.filter(sha => !taken.has(sha) && !onlyNamed.has(sha)));
      for (const { bucket, version } of toCheck) {
        if (!unresolved.size) break;
        // why: the same id may already hold an inline picture, even when the bundle still names it by reference
        const refs = await backend.get(bucket, version.meta.id).then(held => historyRefsInJson(held?.stateJson, "external"), error => {
          ports.logger.warn("Import app data: could not check a stored version", error);
          return historyRefsInJson(version.stateJson, "all");
        });
        for (const sha of refs) {
          if (unresolved.delete(sha)) onlyNamed.add(sha);
        }
      }
    }

    return {
      bring: function (blobs: unknown) { return bring(blobs, docs, older); },
      checkStored,
      put: function (backend: HistoryResolvedBackend, docId: string, version: HistorySnapshotRead) {
        return prepare(backend, docId, version).then(function (ready) {
          function write(stateJson: string, spare: boolean) {
            return backend.put(docId, version.meta, stateJson, spare ? { imported: true, spare: true } : { imported: true }).then(function (r) {
              if (r?.stored && r.duplicate) checkStored(docId, version);
              else if (r?.stored) named(backend, { stateJson: stateJson, failed: ready.failed });
              return r;
            });
          }
          if (!ready.inside) return write(version.stateJson, false);
          return write(ready.stateJson, true).then(function (r) {
            if (!r || r.stored || !noSpace(r.code)) return r;
            full = true;
            return write(version.stateJson, false);
          });
        });
      },
      importOlder: async function (backend: HistoryResolvedBackend, versions: HistorySnapshotRead[]) {
        const ready: Awaited<ReturnType<typeof prepare>>[] = [];
        const there = await backend.list(null).then(function (listed) { return new Set(listed.older.map(function (m) { return m.id; })); }, function () { return new Set<string>(); });
        for (const version of versions) {
          if (there.has(version.meta.id)) { ready.push({ stateJson: version.stateJson, inside: false, failed: [] }); continue; }
          const next = await prepare(backend, "_older", version);
          // why: Older goes in as one batch, so what it has accepted is not in the usage yet
          accepted += bytes(next.stateJson);
          ready.push(next);
        }
        let result = await backend.importOlder(versions.map(function (v, i) { return { meta: v.meta, stateJson: (ready[i] as typeof ready[number]).stateJson }; }));
        if (result.added === versions.length) {
          ready.forEach(w => named(backend, w));
        } else {
          if (!result.ok && noSpace(result.code) && ready.some(function (r) { return r.inside; })) {
            const before = result.added;
            result = await backend.importOlder(versions);
            result = { ...result, added: before + result.added };
          }
          // why: the batch counts cannot tell which ids were skipped or which bodies survived a retry
          versions.forEach(version => checkStored(HISTORY_OLDER_KEY, version));
        }
        return result;
      },
      // why: a picture the store did not take is lost only where a version that outlasts the page still just names it
      report: async function (blobs: HistoryImportResult["blobs"], resolve: () => Promise<HistoryResolvedBackend>) {
        if (blobs.failed.length && toCheck.length) await checkReferences(await resolve(), blobs.failed);
        const lost = blobs.failed.filter(function (sha) { return onlyNamed.has(sha) && !taken.has(sha); });
        blobs.stored += blobs.failed.length - lost.length;
        blobs.failed = lost;
      }
    };
  }

  return { keep: keep, importing: importing };
}
