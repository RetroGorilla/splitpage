import { isSha256Hex } from "../../../../shared/blob-policy.ts";
import { PICTURES_IN_USE_FULL } from "../../../../shared/collaboration-transfer.ts";
import { imageRecordOf } from "../../../core/document/media.ts";

const MAX_BYTES = 16 * 1024 * 1024;

async function readPicture(response: Response, progress?: () => void): Promise<Uint8Array | null> {
  if (Number(response.headers.get("content-length")) > MAX_BYTES || !response.body) {
    await response.body?.cancel();
    return null;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
      if (value.byteLength) progress?.();
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function refusal(status: number): "access" | "rejected" | "retry" {
  if (status === 401 || status === 403) return "access";
  if (status === 413 || status === 415 || status === 422) return "rejected";
  return "retry";
}

export function sharedPictureHttp(origin: string, script: string, token: string, request = fetch, inactivityMs = 30_000) {
  const base = new URL(origin);
  if (!["https:", "http:"].includes(base.protocol) || base.username || base.password) {
    throw new Error("Invalid picture service origin");
  }
  function picture(sha: string, signal: AbortSignal, operation: "GET" | "HEAD" | { bytes: Uint8Array; mime: string }) {
    if (!isSha256Hex(sha)) throw new Error("Invalid picture hash");
    const url = new URL("/api/scripts/" + encodeURIComponent(script) + "/pictures/" + sha, base.origin);
    const headers = new Headers({ Authorization: "Bearer " + token });
    const upload = typeof operation === "string" ? undefined : operation;
    if (upload) headers.set("Content-Type", upload.mime);
    return request(url, {
      method: typeof operation === "string" ? operation : "PUT",
      body: upload ? Uint8Array.from(upload.bytes) : null,
      headers,
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      signal: upload ? AbortSignal.any([signal, AbortSignal.timeout(65_000)]) : signal
    });
  }
  return {
    async verify(sha: string, signal: AbortSignal) {
      const response = await picture(sha, AbortSignal.any([signal, AbortSignal.timeout(inactivityMs)]), "HEAD");
      if (response.status === 401 || response.status === 403) return "access";
      // why: a proxy may answer HEAD from an ordinary GET without checking the stored bytes.
      return response.status === 200 && response.headers.get("X-Splitpage-Verified-Sha256") === sha;
    },
    async upload(sha: string, bytes: Uint8Array, mime: string, signal: AbortSignal) {
      if (bytes.byteLength > MAX_BYTES) return "too-large";
      const response = await picture(sha, signal, { bytes, mime });
      // why: the client has checked the size of one picture, so a 413 means the script's total is reached
      if (response.status === 413) return await response.text() === PICTURES_IN_USE_FULL ? "in-use-full" : "full";
      await response.body?.cancel();
      return response.status === 201 || response.status === 204 ? "stored" : refusal(response.status);
    },
    async download(sha: string, signal: AbortSignal, progress?: () => void) {
      signal.throwIfAborted();
      const stall = new AbortController();
      let timer = setTimeout(() => stall.abort(), inactivityMs);
      try {
        const response = await picture(sha, AbortSignal.any([signal, stall.signal]), "GET");
        if (response.status !== 200) {
          await response.body?.cancel();
          return refusal(response.status);
        }
        const bytes = await readPicture(response, () => {
          clearTimeout(timer);
          timer = setTimeout(() => stall.abort(), inactivityMs);
          progress?.();
        });
        return bytes && imageRecordOf(bytes)?.sha256 === sha ? bytes : "retry";
      } finally { clearTimeout(timer); }
    }
  };
}
