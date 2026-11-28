import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { zstdCompressSync } from "node:zlib";
import { BLOCK_FORMAT, encodePackets, packetGroups, packetRuns } from "./history-format.ts";
import type { HistoryPacketKind, ReceivedPacket } from "./history-format.ts";
import { HISTORY_CHUNK_BYTES, inTransaction } from "./storage.ts";

export type CheckpointPurpose = "origin" | "periodic" | "before-restore";

export interface VersionListEntry {
  readonly id: string;
  readonly createdAt: number;
  readonly bytes: number;
  readonly names: string[];
}

export interface ActivityEntry {
  readonly firstSeq: number;
  readonly lastSeq: number;
  readonly firstAt: number;
  readonly lastAt: number;
  readonly label: string;
  readonly kind: HistoryPacketKind;
}

export interface CutTarget {
  readonly seq: number;
  readonly checkpoint?: { readonly through: number; readonly purpose: CheckpointPurpose };
}

export type HistoryReadSource =
  | { readonly kind: "live" }
  | { readonly kind: "image"; readonly through: number; readonly purpose: CheckpointPurpose }
  | { readonly kind: "replay"; readonly through: number; readonly purpose: CheckpointPurpose; readonly seq: number }
  | { readonly kind: "legacy"; readonly version: string; readonly limit: number };

export interface HistoryReadPlan {
  readonly source: HistoryReadSource;
  readonly cost: number;
}

export const CHECKPOINT_FORMAT = 1;
export const HISTORY_BLOCK_BYTES = 8 * 1024 * 1024;
export const CHECKPOINT_SPAN_BYTES = 32 * 1024 * 1024;
export const READ_OVERHEAD_BYTES = 32 * 1024 * 1024;
export const REPLAY_WEIGHT = 6;
export const IMAGE_WEIGHT = 2;
export const LEGACY_WEIGHT = 3;
export const NO_CHECKPOINT_LIMIT = Number.MAX_SAFE_INTEGER;
const EMPTY_STATE = Uint8Array.of(0, 0);
const IDLE_GAP_MS = 5 * 60_000;
const OVERVIEW_BLOCKS = 4096;
const OVERVIEW_ENTRIES = 200;
const RECLAIM_ROWS = 32;
const RECLAIM_TABLES = [
  "history_activity", "history_block_chunks", "history_blocks", "history_markers", "history_checkpoint_chunks", "history_checkpoints"
] as const;

function sha256(bytes: Uint8Array): Buffer {
  return createHash("sha256").update(bytes).digest();
}

export function replayCost(rawBytes: number): number {
  return READ_OVERHEAD_BYTES + REPLAY_WEIGHT * rawBytes;
}

export function imageCost(rawBytes: number): number {
  return READ_OVERHEAD_BYTES + IMAGE_WEIGHT * rawBytes;
}

export function legacyCost(limit: number): number {
  return READ_OVERHEAD_BYTES + LEGACY_WEIGHT * limit;
}

function chunks(bytes: Uint8Array, write: (part: number, payload: Uint8Array) => void): void {
  for (let offset = 0; offset < bytes.length; offset += HISTORY_CHUNK_BYTES) {
    write(offset / HISTORY_CHUNK_BYTES, bytes.subarray(offset, offset + HISTORY_CHUNK_BYTES));
  }
}

export function historyStorage(db: DatabaseSync, { checkpointStores }: { checkpointStores: number }) {
  const head = db.prepare(`SELECT status, coalesce((SELECT max(last_seq) FROM history_blocks WHERE script = name), 0) AS history_seq
    FROM scripts WHERE name = ?`);
  const durableState = db.prepare("SELECT state FROM documents WHERE name = ?");
  const writeDocument = db.prepare(`INSERT INTO documents (name, state, version_generation, history_seq) VALUES (?, ?, 1, ?)
    ON CONFLICT(name) DO UPDATE SET state = excluded.state, version_generation = documents.version_generation + 1,
    history_seq = excluded.history_seq RETURNING version_generation`);
  const hasCheckpoint = db.prepare("SELECT 1 FROM history_checkpoints WHERE script = ? AND through_seq = ? AND purpose = ?");
  const addCheckpoint = db.prepare(`INSERT INTO history_checkpoints
    (script, through_seq, purpose, created_at, format, raw_bytes, compressed_bytes, sha256) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const addCheckpointChunk = db.prepare("INSERT INTO history_checkpoint_chunks (script, through_seq, purpose, part, payload) VALUES (?, ?, ?, ?, ?)");
  const originMarker = db.prepare("SELECT id, created_at, editors FROM history_markers WHERE script = ? AND kind = 'origin'");
  const addOrigin = db.prepare("INSERT INTO history_markers (script, id, kind, target_seq, created_at) VALUES (?, ?, 'origin', 0, ?)");
  const addBlock = db.prepare(`INSERT INTO history_blocks (script, first_seq, last_seq, generation, stored_at, first_at, last_at,
    compat_uuid, format, raw_bytes, compressed_bytes, sha256) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const addBlockChunk = db.prepare("INSERT INTO history_block_chunks (script, first_seq, part, payload) VALUES (?, ?, ?, ?)");
  const addActivity = db.prepare(`INSERT INTO history_activity (script, first_seq, last_seq, block_seq, first_at, last_at, actor_key, label, kind)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const sinceCheckpoint = db.prepare(`SELECT count(*) AS count, coalesce(sum(raw_bytes), 0) AS bytes FROM history_blocks
    WHERE script = ? AND first_seq > coalesce(
    (SELECT max(through_seq) FROM history_checkpoints WHERE script = ? AND purpose IN ('origin', 'periodic')), 0)`);
  const readHead = db.prepare(`SELECT length(d.state) AS bytes, coalesce((SELECT max(last_seq) FROM history_blocks WHERE script = s.name), 0)
    AS seq FROM scripts s JOIN documents d ON d.name = s.name WHERE s.name = ? AND s.status = 'active'`);
  const checkpointSize = db.prepare("SELECT raw_bytes FROM history_checkpoints WHERE script = ? AND through_seq = ? AND purpose = ?");
  const replayBase = db.prepare(`SELECT through_seq, purpose, raw_bytes FROM history_checkpoints WHERE script = ? AND through_seq <= ?
    AND through_seq < ? AND purpose IN ('origin', 'periodic') ORDER BY through_seq DESC LIMIT 1`);
  const replaySpan = db.prepare(`SELECT coalesce(sum(raw_bytes), 0) AS bytes FROM history_blocks
    WHERE script = ? AND first_seq > ? AND first_seq <= ?`);
  const recentBlocks = db.prepare(`SELECT first_seq, last_seq, stored_at, first_at, last_at, compat_uuid, compressed_bytes
    FROM history_blocks WHERE script = ? ORDER BY first_seq DESC LIMIT ?`);
  const labels = db.prepare("SELECT block_seq, label FROM history_activity WHERE script = ? AND block_seq >= ? AND label <> ''");
  const originBytes = db.prepare(`SELECT coalesce((SELECT compressed_bytes FROM history_checkpoints
    WHERE script = ?1 AND purpose = 'origin'), (SELECT length(state) FROM documents WHERE name = ?1), 0) AS bytes`);
  const blockCut = db.prepare("SELECT last_seq FROM history_blocks WHERE script = ? AND compat_uuid = ?");
  const markerCut = db.prepare(`SELECT target_seq, checkpoint_seq, checkpoint_purpose FROM history_markers
    WHERE script = ? AND id = ? AND target_seq IS NOT NULL`);
  const activityPage = db.prepare(`SELECT first_seq, last_seq, first_at, last_at, label, kind FROM history_activity
    WHERE script = ? AND first_seq < ? ORDER BY first_seq DESC LIMIT ?`);
  const deletedWithHistory = db.prepare(`SELECT name FROM scripts WHERE status = 'deleted' AND (
    EXISTS (SELECT 1 FROM history_blocks WHERE script = name) OR EXISTS (SELECT 1 FROM history_markers WHERE script = name) OR
    EXISTS (SELECT 1 FROM history_checkpoints WHERE script = name)) LIMIT 1`);
  const reclaimBatch = RECLAIM_TABLES.map(table =>
    db.prepare(`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE script = ? LIMIT ${RECLAIM_ROWS})`));

  function writeCheckpoint(script: string, through: number, purpose: CheckpointPurpose, createdAt: number,
    rawBytes: number, hash: Uint8Array, compressed: Uint8Array): void {
    addCheckpoint.run(script, through, purpose, createdAt, CHECKPOINT_FORMAT, rawBytes, compressed.length, hash);
    chunks(compressed, (part, payload) => addCheckpointChunk.run(script, through, purpose, part, payload));
  }

  return {
    append(script: string, state: Uint8Array, packets: readonly ReceivedPacket[], now: number): { seq: number; checkpoint: boolean } {
      let result = { seq: 0, checkpoint: false };
      inTransaction(db, () => {
        const row = head.get(script);
        const seq = Number(row?.history_seq ?? 0);
        const first = packets[0], last = packets.at(-1);
        const archive = first !== undefined && last !== undefined && row?.status === "active";
        if (archive && seq === 0 && !hasCheckpoint.get(script, 0, "origin")) {
          const state = durableState.get(script)?.state;
          const origin = state instanceof Uint8Array ? state : EMPTY_STATE;
          writeCheckpoint(script, 0, "origin", now, origin.length, sha256(origin), zstdCompressSync(origin));
        }
        if (archive && !originMarker.get(script)) addOrigin.run(script, randomUUID(), now);
        const next = archive ? seq + packets.length : seq;
        const generation = Number(writeDocument.get(script, state, next)?.version_generation);
        if (!archive) {
          result = { seq, checkpoint: false };
          return;
        }
        let start = seq + 1;
        for (const group of packetGroups(packets, HISTORY_BLOCK_BYTES)) {
          const end = start + group.length - 1;
          const raw = encodePackets(group);
          const compressed = zstdCompressSync(raw);
          addBlock.run(script, start, end, generation, now, group[0]?.at ?? first.at, group.at(-1)?.at ?? last.at, randomUUID(), BLOCK_FORMAT,
            raw.length, compressed.length, sha256(raw));
          chunks(compressed, (part, payload) => addBlockChunk.run(script, start, part, payload));
          for (const run of packetRuns(group, start)) {
            addActivity.run(script, run.firstSeq, run.lastSeq, start, run.firstAt, run.lastAt, run.actor, run.label, run.kind);
          }
          start = end + 1;
        }
        const since = sinceCheckpoint.get(script, script);
        result = { seq: next, checkpoint: Number(since?.count) >= checkpointStores || Number(since?.bytes) >= CHECKPOINT_SPAN_BYTES };
      });
      return result;
    },
    publishCheckpoint(script: string, through: number, rawBytes: number, hash: Uint8Array, compressed: Uint8Array, now: number): boolean {
      let published = false;
      inTransaction(db, () => {
        const row = head.get(script);
        if (row?.status !== "active" || Number(row.history_seq) < through || hasCheckpoint.get(script, through, "periodic")) return;
        writeCheckpoint(script, through, "periodic", now, rawBytes, hash, compressed);
        published = true;
      });
      return published;
    },
    overview(script: string): VersionListEntry[] {
      const blocks = recentBlocks.all(script, OVERVIEW_BLOCKS);
      const entries: VersionListEntry[] = [];
      const oldest = blocks.at(-1);
      const names = new Map<number, string[]>();
      if (oldest) {
        for (const row of labels.iterate(script, Number(oldest.first_seq))) {
          const seq = Number(row.block_seq);
          names.set(seq, [...names.get(seq) ?? [], String(row.label)]);
        }
      }
      let group: { id: string; createdAt: number; bytes: number; names: Set<string>; startAt: number } | undefined;
      const close = () => {
        if (group) entries.push({ id: group.id, createdAt: group.createdAt, bytes: group.bytes, names: [...group.names].sort() });
        group = undefined;
      };
      for (const block of blocks) {
        if (group && group.startAt - Number(block.last_at) > IDLE_GAP_MS) close();
        if (entries.length === OVERVIEW_ENTRIES) break;
        group ??= { id: String(block.compat_uuid), createdAt: Number(block.stored_at), bytes: 0, names: new Set(), startAt: 0 };
        group.startAt = Number(block.first_at);
        group.bytes += Number(block.compressed_bytes);
        for (const name of names.get(Number(block.first_seq)) ?? []) group.names.add(name);
      }
      if (entries.length < OVERVIEW_ENTRIES) close();
      const origin = originMarker.get(script);
      const complete = blocks.length < OVERVIEW_BLOCKS || Number(oldest?.first_seq) === 1;
      if (origin && complete && entries.length < OVERVIEW_ENTRIES) {
        entries.push({
          id: String(origin.id), createdAt: Number(origin.created_at), bytes: Number(originBytes.get(script)?.bytes ?? 0),
          names: (JSON.parse(String(origin.editors)) as string[]).sort()
        });
      }
      return entries;
    },
    findCut(script: string, id: string): CutTarget | undefined {
      const block = blockCut.get(script, id);
      if (block) return { seq: Number(block.last_seq) };
      const marker = markerCut.get(script, id);
      if (!marker) return undefined;
      const seq = Number(marker.target_seq);
      return marker.checkpoint_seq === null
        ? { seq }
        : { seq, checkpoint: { through: Number(marker.checkpoint_seq), purpose: marker.checkpoint_purpose as CheckpointPurpose } };
    },
    planRead(script: string, target: CutTarget, below = NO_CHECKPOINT_LIMIT): HistoryReadPlan | "missing" | "damaged" {
      const head = readHead.get(script);
      const { seq } = target;
      if (!head || !Number.isSafeInteger(seq) || seq < 0 || seq > Number(head.seq)) return "missing";
      if (target.checkpoint) {
        const { through, purpose } = target.checkpoint;
        const image = checkpointSize.get(script, through, purpose);
        return image ? { source: { kind: "image", through, purpose }, cost: imageCost(Number(image.raw_bytes)) } : "missing";
      }
      if (Number(head.seq) === 0) return { source: { kind: "live" }, cost: imageCost(Number(head.bytes)) };
      const base = replayBase.get(script, seq, below);
      if (!base) return "damaged";
      const through = Number(base.through_seq);
      const span = Number(replaySpan.get(script, through, seq)?.bytes);
      return {
        source: { kind: "replay", through, purpose: base.purpose as CheckpointPurpose, seq },
        cost: replayCost(Number(base.raw_bytes) + span)
      };
    },
    activity(script: string, before: number, limit: number): ActivityEntry[] {
      return activityPage.all(script, before, limit).map(row => ({
        firstSeq: Number(row.first_seq), lastSeq: Number(row.last_seq), firstAt: Number(row.first_at), lastAt: Number(row.last_at),
        label: String(row.label), kind: row.kind as HistoryPacketKind
      }));
    },
    reclaim(): boolean {
      const script = deletedWithHistory.get()?.name;
      if (typeof script !== "string") return false;
      inTransaction(db, () => {
        for (const statement of reclaimBatch) {
          if (statement.run(script).changes > 0) return;
        }
      });
      return true;
    }
  };
}
