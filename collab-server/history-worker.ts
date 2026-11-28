import { createHash } from "node:crypto";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import type { SQLOutputValue } from "node:sqlite";
import { finished } from "node:stream/promises";
import { parentPort, workerData } from "node:worker_threads";
import { createZstdDecompress } from "node:zlib";
import type { ZstdDecompress } from "node:zlib";
import { applyUpdate, Doc, encodeStateAsUpdate } from "yjs";
import { decodePackets } from "./history-format.ts";
import { IMAGE_WEIGHT, LEGACY_WEIGHT, READ_OVERHEAD_BYTES, REPLAY_WEIGHT } from "./history-storage.ts";
import type { HistoryReadSource } from "./history-storage.ts";

export type HistoryReadResult =
  | { readonly kind: "bytes"; readonly bytes: Uint8Array }
  | { readonly kind: "missing" | "damaged" | "damaged-checkpoint" };

export interface HistoryReadRequest {
  readonly path: string;
  readonly script: string;
  readonly source: HistoryReadSource;
  readonly allowance: number;
}

type Rows = Iterable<Record<string, SQLOutputValue>>;

class DamagedHistory extends Error {}
class DamagedCheckpoint extends Error {}

async function decompress(parts: Rows, compressedBytes: number, take: (piece: Buffer, stream: ZstdDecompress) => void): Promise<void> {
  const stream = createZstdDecompress();
  let read = 0;
  stream.on("data", (piece: Buffer) => { take(piece, stream); });
  const done = finished(stream);
  try {
    for (const { payload } of parts) {
      if (!(payload instanceof Uint8Array)) throw new DamagedHistory();
      read += payload.length;
      if (read > compressedBytes) throw new DamagedHistory();
      if (!stream.write(payload)) await once(stream, "drain");
    }
    stream.end();
    await done;
  } catch {
    stream.destroy();
    await done.catch(() => undefined);
    throw new DamagedHistory();
  }
  if (read !== compressedBytes) throw new DamagedHistory();
}

async function inflate(parts: Rows, compressedBytes: number, rawBytes: number, hash: Uint8Array): Promise<Buffer> {
  const raw = Buffer.allocUnsafeSlow(rawBytes);
  const digest = createHash("sha256");
  let filled = 0;
  await decompress(parts, compressedBytes, (piece, stream) => {
    if (filled + piece.length > rawBytes) {
      stream.destroy(new DamagedHistory());
      return;
    }
    piece.copy(raw, filled);
    filled += piece.length;
    digest.update(piece);
  });
  if (filled !== rawBytes || !digest.digest().equals(hash)) throw new DamagedHistory();
  return raw;
}

export async function inflateLegacy(parts: Rows, compressedBytes: number, hash: Uint8Array, limit: number): Promise<Buffer> {
  const pieces: Buffer[] = [];
  const digest = createHash("sha256");
  let filled = 0;
  await decompress(parts, compressedBytes, (piece, stream) => {
    filled += piece.length;
    if (filled > limit) {
      stream.destroy(new DamagedHistory());
      return;
    }
    pieces.push(piece);
    digest.update(piece);
  });
  if (!digest.digest().equals(hash)) throw new DamagedHistory();
  return Buffer.concat(pieces, filled);
}

export async function readHistory(db: DatabaseSync, script: string, source: HistoryReadSource, allowance: number): Promise<HistoryReadResult> {
  let spent = READ_OVERHEAD_BYTES;
  const spend = (bytes: number) => {
    spent += bytes;
    if (!Number.isSafeInteger(bytes) || bytes < 0 || spent > allowance) throw new DamagedHistory();
  };
  const head = db.prepare(`SELECT coalesce((SELECT max(last_seq) FROM history_blocks WHERE script = s.name), 0) AS seq
    FROM scripts s JOIN documents d ON d.name = s.name WHERE s.name = ? AND s.status = 'active'`).get(script);
  if (!head) return { kind: "missing" };
  const checkpointRow = db.prepare(`SELECT raw_bytes, compressed_bytes, sha256 FROM history_checkpoints
    WHERE script = ? AND through_seq = ? AND purpose = ?`);
  const checkpointChunks = db.prepare("SELECT payload FROM history_checkpoint_chunks WHERE script = ? AND through_seq = ? AND purpose = ? ORDER BY part");
  const image = (through: number, purpose: string, weight: number) => {
    const row = checkpointRow.get(script, through, purpose);
    if (!row) return undefined;
    spend(weight * Number(row.raw_bytes));
    return inflate(checkpointChunks.iterate(script, through, purpose), Number(row.compressed_bytes), Number(row.raw_bytes),
      row.sha256 as Uint8Array);
  };
  const doc = new Doc();
  try {
    if (source.kind === "legacy") {
      const version = db.prepare("SELECT bytes, content_hash FROM versions WHERE script = ? AND id = ? AND status = 'published'")
        .get(script, source.version);
      if (!version) return { kind: "missing" };
      spend(LEGACY_WEIGHT * source.limit);
      const parts = db.prepare("SELECT payload FROM version_chunks WHERE version_id = ? ORDER BY part").iterate(source.version);
      return { kind: "bytes", bytes: await inflateLegacy(parts, Number(version.bytes), version.content_hash as Uint8Array, source.limit) };
    }
    if (source.kind === "image") {
      const bytes = await image(source.through, source.purpose, IMAGE_WEIGHT);
      return bytes ? { kind: "bytes", bytes } : { kind: "missing" };
    }
    if (source.kind === "live") {
      if (Number(head.seq) > 0) {
        const bytes = await image(0, "origin", IMAGE_WEIGHT);
        return bytes ? { kind: "bytes", bytes } : { kind: "damaged" };
      }
      const size = db.prepare("SELECT length(state) AS bytes FROM documents WHERE name = ?").get(script);
      spend(IMAGE_WEIGHT * Number(size?.bytes));
      const state = db.prepare("SELECT state FROM documents WHERE name = ?").get(script)?.state;
      return state instanceof Uint8Array ? { kind: "bytes", bytes: state } : { kind: "missing" };
    }
    const { through, seq } = source;
    if (seq > Number(head.seq)) return { kind: "missing" };
    let base: Buffer | undefined;
    try {
      base = await image(through, source.purpose, REPLAY_WEIGHT);
    } catch (error) {
      if (error instanceof DamagedHistory && spent <= allowance) throw new DamagedCheckpoint();
      throw error;
    }
    if (!base) return { kind: "damaged-checkpoint" };
    const blocks = db.prepare(`SELECT first_seq, last_seq, raw_bytes, compressed_bytes, sha256 FROM history_blocks
      WHERE script = ? AND first_seq > ? AND first_seq <= ? ORDER BY first_seq`).all(script, through, seq);
    applyUpdate(doc, base);
    base = undefined;
    const blockChunks = db.prepare("SELECT payload FROM history_block_chunks WHERE script = ? AND first_seq = ? ORDER BY part");
    let next = through + 1;
    for (const block of blocks) {
      const first = Number(block.first_seq), last = Number(block.last_seq);
      if (first !== next) return { kind: "damaged" };
      spend(REPLAY_WEIGHT * Number(block.raw_bytes));
      const raw = await inflate(blockChunks.iterate(script, first), Number(block.compressed_bytes), Number(block.raw_bytes),
        block.sha256 as Uint8Array);
      for (const [index, packet] of decodePackets(raw, last - first + 1).entries()) {
        if (first + index > seq) break;
        applyUpdate(doc, packet.update);
      }
      next = last + 1;
    }
    if (next <= seq) return { kind: "damaged" };
    return { kind: "bytes", bytes: encodeStateAsUpdate(doc) };
  } catch (error) {
    if (error instanceof DamagedCheckpoint) return { kind: "damaged-checkpoint" };
    if (error instanceof DamagedHistory || error instanceof RangeError) return { kind: "damaged" };
    throw error;
  } finally {
    doc.destroy();
  }
}

if (parentPort && workerData) {
  const { path, script, source, allowance } = workerData as HistoryReadRequest;
  const db = new DatabaseSync(path, { readOnly: true, timeout: 5000 });
  try {
    db.exec("BEGIN");
    const result = await readHistory(db, script, source, allowance);
    db.exec("COMMIT");
    if (result.kind === "bytes") {
      const owned = result.bytes.byteOffset === 0 && result.bytes.byteLength === result.bytes.buffer.byteLength;
      const bytes = owned ? result.bytes : new Uint8Array(result.bytes);
      parentPort.postMessage({ kind: "bytes", bytes }, [bytes.buffer as ArrayBuffer]);
    } else {
      parentPort.postMessage(result);
    }
  } finally {
    db.close();
  }
}
