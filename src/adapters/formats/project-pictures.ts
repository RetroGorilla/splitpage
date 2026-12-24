import { sha256Bytes } from "../../core/document/ids.ts";
import { createImageIngestion, forgivingBase64Decode, imageDataUrlBytes, imageMetadataOf } from "../../core/document/media.ts";
import type { DecodedImage, PreparedImageLookup } from "../../core/document/media.ts";
import { blobStore } from "../storage/02c-blobs.ts";

type NativeBase64 = Uint8ArrayConstructor & { fromBase64?: (text: string) => Uint8Array };

function decodeBase64(text: string): Uint8Array | null {
  const bytes = Uint8Array as NativeBase64;
  if (typeof bytes.fromBase64 !== "function") return forgivingBase64Decode(text);
  try { return bytes.fromBase64(text); } catch { return null; }
}

function* pictureUrls(raw: unknown): Generator<string> {
  const stack: unknown[] = [raw];
  while (stack.length) {
    const value = stack.pop();
    if (typeof value === "string") {
      if (value.startsWith("data:image/")) yield value;
      else if (value.includes("data:image/")) {
        const images = /<img\b[^>]*?\ssrc\s*=\s*(?:"(data:image\/[^"]*)"|'(data:image\/[^']*)'|(data:image\/[^\s>]+))/gi;
        for (const image of value.matchAll(images)) {
          const url = image[1] ?? image[2] ?? image[3];
          if (url) yield url;
        }
      }
    } else if (value && typeof value === "object") {
      for (const child of Object.values(value as Record<string, unknown>)) stack.push(child);
    }
  }
}

async function browserSha256(subtle: SubtleCrypto, bytes: Uint8Array): Promise<string | null> {
  try {
    const digest = new Uint8Array(await subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));
    return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
  } catch {
    return null;
  }
}

export async function prepareProjectPictures(raw: unknown, tablePictures: readonly string[],
  reading: () => boolean): Promise<Map<string, DecodedImage>> {
  const prepared = new Map<string, DecodedImage>();
  const subtle = globalThis.crypto?.subtle;
  let started = performance.now();
  for (const group of [pictureUrls(raw), tablePictures]) {
    for (const url of group) {
      if (performance.now() - started >= 24) {
        await new Promise(resolve => setTimeout(resolve, 0));
        started = performance.now();
      }
      if (!reading()) { prepared.clear(); return prepared; }
      if (prepared.has(url)) continue;
      const bytes = imageDataUrlBytes(url, decodeBase64);
      const metadata = bytes && imageMetadataOf(bytes);
      if (!bytes || !metadata) continue;
      const nativeHash = subtle ? await browserSha256(subtle, bytes) : null;
      if (!reading()) { prepared.clear(); return prepared; }
      if (nativeHash !== null) started = performance.now();
      const sha256 = nativeHash ?? sha256Bytes(bytes);
      prepared.set(url, { ref: { sha256, ...metadata }, bytes });
    }
  }
  return prepared;
}

export function internProjectPicture(url: string, prepared?: PreparedImageLookup) {
  const picture = prepared?.(url);
  if (!picture) return blobStore.internDataUrl(url);
  const existing = blobStore.recordFor(picture.ref.sha256);
  if (existing) return existing;
  const images = createImageIngestion(blobStore.recordFor, prepared);
  const ref = images.fromDataUrl(url);
  blobStore.adopt(images.take());
  return ref;
}
