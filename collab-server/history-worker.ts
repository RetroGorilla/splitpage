import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
import { zstdDecompressSync } from "node:zlib";
import { applyUpdate, Doc, encodeStateAsUpdate } from "yjs";
import { decodePackets } from "./history-format.ts";

export type CutReadResult = { readonly kind: "cut"; readonly bytes: Uint8Array } | { readonly kind: "missing" | "damaged" };
export interface CutReadRequest {
  readonly path: string;
  readonly script: string;
  readonly seq: number;
}

class DamagedHistory extends Error {}

function stored(parts: readonly Uint8Array[], compressedBytes: number, rawBytes: number, hash: Uint8Array): Buffer {
  const compressed = Buffer.concat(parts);
  if (compressed.length !== compressedBytes) throw new DamagedHistory();
  let raw: Buffer;
  try {
    raw = zstdDecompressSync(compressed, { maxOutputLength: rawBytes });
  } catch {
    throw new DamagedHistory();
  }
  if (raw.length !== rawBytes || !createHash("sha256").update(raw).digest().equals(hash)) throw new DamagedHistory();
  return raw;
}

export function readCut(db: DatabaseSync, script: string, seq: number): CutReadResult {
  const document = db.prepare("SELECT d.state, d.history_seq FROM documents d JOIN scripts s ON s.name = d.name WHERE d.name = ? AND s.status = 'active'")
    .get(script);
  const latest = Number(document?.history_seq ?? -1);
  if (!document || !Number.isSafeInteger(seq) || seq < 0 || seq > latest) return { kind: "missing" };
  if (latest === 0 && document.state instanceof Uint8Array) return { kind: "cut", bytes: document.state };
  const checkpointChunks = db.prepare("SELECT payload FROM history_checkpoint_chunks WHERE script = ? AND through_seq = ? AND purpose = ? ORDER BY part");
  const checkpoints = db.prepare(`SELECT through_seq, purpose, raw_bytes, compressed_bytes, sha256 FROM history_checkpoints
    WHERE script = ? AND through_seq <= ? AND purpose IN ('origin', 'periodic') ORDER BY through_seq DESC`).all(script, seq);
  const doc = new Doc();
  try {
    let through = -1;
    for (const checkpoint of checkpoints) {
      const parts = checkpointChunks.all(script, Number(checkpoint.through_seq), String(checkpoint.purpose)).map(row => row.payload as Uint8Array);
      try {
        const bytes = stored(parts, Number(checkpoint.compressed_bytes), Number(checkpoint.raw_bytes), checkpoint.sha256 as Uint8Array);
        applyUpdate(doc, bytes);
      } catch (error) {
        if (error instanceof DamagedHistory) continue;
        throw error;
      }
      through = Number(checkpoint.through_seq);
      break;
    }
    if (through < 0) return { kind: "damaged" };
    const blockChunks = db.prepare("SELECT payload FROM history_block_chunks WHERE script = ? AND first_seq = ? ORDER BY part");
    const blocks = db.prepare(`SELECT first_seq, last_seq, raw_bytes, compressed_bytes, sha256 FROM history_blocks
      WHERE script = ? AND first_seq > ? AND first_seq <= ? ORDER BY first_seq`);
    let next = through + 1;
    for (const block of blocks.iterate(script, through, seq)) {
      const first = Number(block.first_seq), last = Number(block.last_seq);
      if (first !== next) return { kind: "damaged" };
      const parts = blockChunks.all(script, first).map(row => row.payload as Uint8Array);
      const packets = decodePackets(stored(parts, Number(block.compressed_bytes), Number(block.raw_bytes), block.sha256 as Uint8Array),
        last - first + 1);
      for (const [index, packet] of packets.entries()) {
        if (first + index > seq) break;
        applyUpdate(doc, packet.update);
      }
      next = last + 1;
    }
    if (next <= seq) return { kind: "damaged" };
    return { kind: "cut", bytes: encodeStateAsUpdate(doc) };
  } catch (error) {
    if (error instanceof DamagedHistory || error instanceof RangeError) return { kind: "damaged" };
    throw error;
  } finally {
    doc.destroy();
  }
}

if (parentPort && workerData) {
  const { path, script, seq } = workerData as CutReadRequest;
  const db = new DatabaseSync(path, { readOnly: true, timeout: 5000 });
  try {
    db.exec("BEGIN");
    const result = readCut(db, script, seq);
    db.exec("COMMIT");
    if (result.kind === "cut") {
      const bytes = new Uint8Array(result.bytes);
      parentPort.postMessage({ kind: "cut", bytes }, [bytes.buffer]);
    } else {
      parentPort.postMessage(result);
    }
  } finally {
    db.close();
  }
}
