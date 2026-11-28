import { createHash } from "node:crypto";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import type { SQLOutputValue } from "node:sqlite";
import { finished } from "node:stream/promises";
import { parentPort, workerData } from "node:worker_threads";
import { createZstdDecompress } from "node:zlib";
import { applyUpdate, Doc, encodeStateAsUpdate } from "yjs";
import { decodePackets } from "./history-format.ts";
import type { CutTarget } from "./history-storage.ts";

export type CutReadResult = { readonly kind: "cut"; readonly bytes: Uint8Array } | { readonly kind: "missing" | "damaged" | "too-large" };
export interface CutReadRequest {
  readonly path: string;
  readonly script: string;
  readonly target: CutTarget;
  readonly payloadLimit?: number;
}

export const CUT_PAYLOAD_BYTES = 32 * 1024 * 1024;

class DamagedHistory extends Error {}
class OverBudget extends Error {}

async function inflate(parts: Iterable<Record<string, SQLOutputValue>>, compressedBytes: number, rawBytes: number,
  hash: Uint8Array, limit: number): Promise<Buffer> {
  if (compressedBytes > limit || rawBytes > limit) throw new OverBudget();
  const raw = Buffer.allocUnsafeSlow(rawBytes);
  const digest = createHash("sha256");
  const stream = createZstdDecompress();
  let filled = 0, read = 0;
  stream.on("data", (piece: Buffer) => {
    if (filled + piece.length > rawBytes) {
      stream.destroy(new DamagedHistory());
      return;
    }
    piece.copy(raw, filled);
    filled += piece.length;
    digest.update(piece);
  });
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
  if (read !== compressedBytes || filled !== rawBytes || !digest.digest().equals(hash)) throw new DamagedHistory();
  return raw;
}

export async function readCut(db: DatabaseSync, script: string, target: CutTarget, payloadLimit = CUT_PAYLOAD_BYTES): Promise<CutReadResult> {
  const document = db.prepare(`SELECT d.history_seq, length(d.state) AS bytes FROM documents d JOIN scripts s ON s.name = d.name
    WHERE d.name = ? AND s.status = 'active'`).get(script);
  const latest = Number(document?.history_seq ?? -1);
  const { seq } = target;
  if (!document || !Number.isSafeInteger(seq) || seq < 0 || seq > latest) return { kind: "missing" };
  const checkpointRow = db.prepare(`SELECT through_seq, purpose, raw_bytes, compressed_bytes, sha256 FROM history_checkpoints
    WHERE script = ? AND through_seq = ? AND purpose = ?`);
  const checkpointChunks = db.prepare("SELECT payload FROM history_checkpoint_chunks WHERE script = ? AND through_seq = ? AND purpose = ? ORDER BY part");
  const image = (row: Record<string, SQLOutputValue>) => inflate(
    checkpointChunks.iterate(script, Number(row.through_seq), String(row.purpose)),
    Number(row.compressed_bytes), Number(row.raw_bytes), row.sha256 as Uint8Array, payloadLimit);
  const doc = new Doc();
  try {
    if (target.checkpoint) {
      const row = checkpointRow.get(script, target.checkpoint.through, target.checkpoint.purpose);
      return row ? { kind: "cut", bytes: await image(row) } : { kind: "missing" };
    }
    if (latest === 0) {
      if (Number(document.bytes) > payloadLimit) return { kind: "too-large" };
      const state = db.prepare("SELECT state FROM documents WHERE name = ?").get(script)?.state;
      return state instanceof Uint8Array ? { kind: "cut", bytes: state } : { kind: "missing" };
    }
    const checkpoints = db.prepare(`SELECT through_seq, purpose, raw_bytes, compressed_bytes, sha256 FROM history_checkpoints
      WHERE script = ? AND through_seq <= ? AND purpose IN ('origin', 'periodic') ORDER BY through_seq DESC`).all(script, seq);
    let through = -1;
    for (const checkpoint of checkpoints) {
      try {
        applyUpdate(doc, await image(checkpoint));
      } catch (error) {
        if (error instanceof DamagedHistory) continue;
        throw error;
      }
      through = Number(checkpoint.through_seq);
      break;
    }
    if (through < 0) return { kind: "damaged" };
    const largest = db.prepare(`SELECT coalesce(max(raw_bytes), 0) AS raw, coalesce(max(compressed_bytes), 0) AS packed FROM history_blocks
      WHERE script = ? AND first_seq > ? AND first_seq <= ?`).get(script, through, seq);
    if (Math.max(Number(largest?.raw), Number(largest?.packed)) > payloadLimit) return { kind: "too-large" };
    const blockChunks = db.prepare("SELECT payload FROM history_block_chunks WHERE script = ? AND first_seq = ? ORDER BY part");
    const blocks = db.prepare(`SELECT first_seq, last_seq, raw_bytes, compressed_bytes, sha256 FROM history_blocks
      WHERE script = ? AND first_seq > ? AND first_seq <= ? ORDER BY first_seq`).all(script, through, seq);
    let next = through + 1;
    for (const block of blocks) {
      const first = Number(block.first_seq), last = Number(block.last_seq);
      if (first !== next) return { kind: "damaged" };
      const raw = await inflate(blockChunks.iterate(script, first), Number(block.compressed_bytes), Number(block.raw_bytes),
        block.sha256 as Uint8Array, payloadLimit);
      for (const [index, packet] of decodePackets(raw, last - first + 1).entries()) {
        if (first + index > seq) break;
        applyUpdate(doc, packet.update);
      }
      next = last + 1;
    }
    if (next <= seq) return { kind: "damaged" };
    return { kind: "cut", bytes: encodeStateAsUpdate(doc) };
  } catch (error) {
    if (error instanceof OverBudget) return { kind: "too-large" };
    if (error instanceof DamagedHistory || error instanceof RangeError) return { kind: "damaged" };
    throw error;
  } finally {
    doc.destroy();
  }
}

if (parentPort && workerData) {
  const { path, script, target, payloadLimit } = workerData as CutReadRequest;
  const db = new DatabaseSync(path, { readOnly: true, timeout: 5000 });
  try {
    db.exec("BEGIN");
    const result = await readCut(db, script, target, payloadLimit);
    db.exec("COMMIT");
    if (result.kind === "cut") {
      const owned = result.bytes.byteOffset === 0 && result.bytes.byteLength === result.bytes.buffer.byteLength;
      const bytes = owned ? result.bytes : new Uint8Array(result.bytes);
      parentPort.postMessage({ kind: "cut", bytes }, [bytes.buffer as ArrayBuffer]);
    } else {
      parentPort.postMessage(result);
    }
  } finally {
    db.close();
  }
}
