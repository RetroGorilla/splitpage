import type { HistoryOwnerPorts, HistoryImportResult, HistoryResolvedBackend, HistorySnapshotRead } from "./history-ports.ts";
import { sha256Bytes } from "../../core/document/ids.ts";
import { imageDims, isSha256Hex, refsIn, sniffImageMime } from "../../../shared/blob-policy.ts";

type HistoryPicturePorts = Pick<HistoryOwnerPorts, "pictures" | "inlinePictures" | "decodeBase64" | "logger" | "yield">;

const HISTORY_BLOB_HINT_RE = /imageRef|imageValue|data-blob/;
const HISTORY_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export function historyRefsInJson(stateJson: unknown): string[] {
  if (typeof stateJson !== "string" || !HISTORY_BLOB_HINT_RE.test(stateJson)) return [];
  try { return refsIn(JSON.parse(stateJson)) as string[]; } catch (e) { return []; }
}

export function createHistoryPictures(ports: HistoryPicturePorts) {
  const { intern, persist } = ports.pictures;
  const HISTORY_IMPORT_BLOB_MAX_BYTES = 16 * 1024 * 1024;

  function keep(backend: HistoryResolvedBackend, entry: { stateJson: string; refs?: string[] }) {
    const refs = entry.refs || [];
    if (!refs.length) return Promise.resolve();
    return persist(refs).then(function (failed) {
      if (failed.length && backend.persistent) entry.stateJson = ports.inlinePictures(entry.stateJson, failed);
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
        historyRefsInJson(s.stateJson).forEach(function (sha) { refs[sha] = true; });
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

  function importing() {
    const onlyNamed = new Set<string>();
    return {
      bring: bring,
      keep: function (backend: HistoryResolvedBackend, version: HistorySnapshotRead) {
        const held = { stateJson: version.stateJson, refs: historyRefsInJson(version.stateJson) };
        return keep(backend, held).then(function () {
          if (backend.persistent) historyRefsInJson(held.stateJson).forEach(function (sha) { onlyNamed.add(sha); });
          return held.stateJson;
        });
      },
      // why: a picture the store did not take is lost only where a version that outlasts the page still just names it
      report: function (blobs: HistoryImportResult["blobs"]) {
        const lost = blobs.failed.filter(function (sha) { return onlyNamed.has(sha); });
        blobs.stored += blobs.failed.length - lost.length;
        blobs.failed = lost;
      }
    };
  }

  return { keep: keep, importing: importing };
}
