import { createHash } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { promisify } from "node:util";
import { zstdCompress } from "node:zlib";
import type { historyStorage } from "./history-storage.ts";
import { BACKUP_LOCK_NAME } from "./storage.ts";
import type { versionStorage } from "./version-storage.ts";

export interface VersionFailureRecord {
  readonly at: string;
  readonly reason: "history-checkpoint-failed" | "history-reclaim-failed";
}

const compress = promisify(zstdCompress);
const PAUSE_MS = 250;
const SWEEP_MS = 60 * 60 * 1000;

export function historyMaintenance(
  history: Pick<ReturnType<typeof historyStorage>, "publishCheckpoint" | "reclaim">,
  versions: Pick<ReturnType<typeof versionStorage>, "reclaim">,
  directory: string
) {
  const backupLock = new DatabaseSync(join(directory, BACKUP_LOCK_NAME), { timeout: 0 });
  const checkpoints = new Map<string, { through: number; state: Uint8Array; compressed?: Buffer }>();
  let failure: VersionFailureRecord | null = null;
  let timer: NodeJS.Timeout | undefined;
  let scheduledAt = Infinity;
  let pausedUntil = 0;
  let reclaimAt = 0;
  let running = false;
  let stopped = false;

  function report(reason: VersionFailureRecord["reason"]): void {
    failure = { at: new Date().toISOString(), reason };
  }

  function withBackupIdle(run: () => void): boolean {
    if (stopped || pausedUntil > Date.now()) return false;
    try {
      backupLock.exec("BEGIN IMMEDIATE");
    } catch (error) {
      if ((error as { errcode?: number }).errcode !== 5) throw error;
      pausedUntil = Date.now() + PAUSE_MS;
      return false;
    }
    try {
      run();
      return true;
    } finally {
      backupLock.exec("ROLLBACK");
    }
  }

  function schedule(): void {
    if (stopped || running) return;
    const due = checkpoints.size > 0 ? 0 : reclaimAt;
    const at = Math.max(due, pausedUntil);
    if (at === scheduledAt) return;
    clearTimeout(timer);
    scheduledAt = at;
    timer = setTimeout(() => { void tick(); }, Math.max(0, Math.min(at - Date.now(), SWEEP_MS))).unref();
  }

  async function checkpoint(): Promise<void> {
    const next = checkpoints.entries().next();
    if (next.done) return;
    const [script, job] = next.value;
    try {
      const compressed = job.compressed ??= await compress(job.state);
      if (stopped) return;
      const hash = createHash("sha256").update(job.state).digest();
      if (withBackupIdle(() => history.publishCheckpoint(script, job.through, job.state.length, hash, compressed, Date.now()))) {
        checkpoints.delete(script);
      }
    } catch {
      if (!stopped) report("history-checkpoint-failed");
      if (checkpoints.get(script) === job) checkpoints.delete(script);
    }
  }

  async function tick(): Promise<void> {
    scheduledAt = Infinity;
    running = true;
    try {
      await checkpoint();
      if (!stopped && checkpoints.size === 0 && reclaimAt <= Date.now()) {
        for (;;) {
          let more = false;
          if (!withBackupIdle(() => { more = history.reclaim() || versions.reclaim(); })) break;
          if (!more) {
            reclaimAt = Date.now() + SWEEP_MS;
            break;
          }
          await yieldTurn();
          if (stopped || checkpoints.size > 0) break;
        }
      }
    } catch {
      if (!stopped) report("history-reclaim-failed");
      reclaimAt = Date.now() + SWEEP_MS;
    } finally {
      running = false;
      schedule();
    }
  }

  schedule();

  function stop(): void {
    stopped = true;
    clearTimeout(timer);
    checkpoints.clear();
  }

  return {
    checkpoint(script: string, through: number, state: Uint8Array): void {
      if (stopped || checkpoints.has(script)) return;
      checkpoints.set(script, { through, state });
      schedule();
    },
    reclaimSoon(): void {
      reclaimAt = 0;
      schedule();
    },
    lastFailure: () => failure,
    stop,
    close(): void {
      stop();
      backupLock.close();
    }
  };
}
