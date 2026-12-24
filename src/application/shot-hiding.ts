import type { ViewFlags } from "./preferences/view-flags.ts";
import type { TimerPort } from "./session/ports.ts";

export const SHOT_HIDE_GRACE_MS = 1400;

export interface ShotRow {
  readonly id: string;
  readonly status?: unknown;
}

export interface ShotStrip {
  readonly strip: readonly string[];
}

export interface ShotRowEntry<R extends ShotRow> {
  readonly row: R;
  readonly index: number;
}

export type ShotGroup<R extends ShotRow> = ShotStrip | ShotRowEntry<R>;

export interface ShotHidingPorts {
  readonly flags: Pick<ViewFlags, "hideShot" | "setHideShot">;
  readonly remember: (on: boolean) => void;
  readonly rows: () => readonly ShotRow[] | null;
  readonly timers: Pick<TimerPort, "start" | "stop">;
}

export interface ShotHiding {
  readonly on: () => boolean;
  readonly set: (on: boolean) => boolean;
  readonly applyPreference: (on: boolean, elsewhere: boolean) => void;
  readonly hidden: (row: ShotRow) => boolean;
  readonly groups: <R extends ShotRow>(rows: readonly R[]) => ShotGroup<R>[];
  readonly inUse: () => string | null;
  readonly use: (rowId: string | null) => void;
  readonly useAfterRemoval: (next: () => string | null) => void;
  readonly openForCaret: (rowId: string) => void;
  readonly armGrace: (rowId: string) => void;
  readonly clearGrace: (rowId: string) => void;
  readonly reveal: (rowId: string) => void;
  readonly expand: (ids: readonly string[]) => void;
  readonly onHiding: (listener: (elsewhere: boolean) => void) => () => void;
  readonly dispose: () => void;
}

export function createShotHiding(ports: ShotHidingPorts): ShotHiding {
  let expanded = new Set<string>();
  let used: string | null = null;
  const kept = new Set<string>();
  const timers = new Map<string, unknown>();
  const listeners: ((elsewhere: boolean) => void)[] = [];

  function on(): boolean {
    return ports.flags.hideShot();
  }

  function announce(elsewhere = false): void {
    listeners.slice().forEach(function (listener) { listener(elsewhere); });
  }

  function apply(on: boolean): void {
    ports.flags.setHideShot(on);
    if (on) expanded = new Set<string>();
    kept.clear();
  }

  function hidden(row: ShotRow): boolean {
    return on() && row.status === "shot" && !expanded.has(row.id);
  }

  function stopTimer(rowId: string): void {
    if (!timers.has(rowId)) return;
    ports.timers.stop(timers.get(rowId));
    timers.delete(rowId);
  }

  function armGrace(rowId: string): void {
    expanded.add(rowId);
    kept.delete(rowId);
    stopTimer(rowId);
    timers.set(rowId, ports.timers.start(function () {
      timers.delete(rowId);
      if (rowId === used) { kept.add(rowId); return; }
      expanded.delete(rowId);
      announce();
    }, SHOT_HIDE_GRACE_MS));
  }

  function use(rowId: string | null): void {
    const left = used;
    if (rowId === left) return;
    used = rowId;
    if (left === null || !on()) return;
    const row = ports.rows()?.find(function (held) { return held.id === left; });
    if (row && (kept.has(left) || hidden(row))) armGrace(left);
    else if (!row && kept.delete(left)) expanded.delete(left);
  }

  return Object.freeze({
    on: on,
    set: function (next: boolean): boolean {
      const want = !!next;
      if (want === on()) return false;
      apply(want);
      ports.remember(want);
      announce();
      return true;
    },
    applyPreference: function (value: boolean, elsewhere: boolean): void {
      if (value === on()) return;
      apply(value);
      announce(elsewhere);
    },
    hidden: hidden,
    groups: function <R extends ShotRow>(rows: readonly R[]): ShotGroup<R>[] {
      const items: ShotGroup<R>[] = [];
      const open = rows.find(function (row) { return row.id === used; });
      if (open && hidden(open)) {
        expanded.add(open.id);
        kept.add(open.id);
      }
      let i = 0;
      while (i < rows.length) {
        const row = rows[i] as R;
        if (hidden(row)) {
          const ids: string[] = [];
          let j = i;
          for (let next = rows[j]; next !== undefined && hidden(next); next = rows[++j]) ids.push(next.id);
          items.push({ strip: ids });
          i = j;
        } else {
          items.push({ row: row, index: i });
          i++;
        }
      }
      return items;
    },
    inUse: function () { return used; },
    use: use,
    useAfterRemoval: function (next: () => string | null): void {
      const rows = ports.rows();
      if (used === null || !on() || !rows || rows.some(function (row) { return row.id === used; })) return;
      use(next());
    },
    openForCaret: function (rowId: string): void {
      const row = ports.rows()?.find(function (held) { return held.id === rowId; });
      if (!row || !hidden(row)) return;
      use(rowId);
      announce();
    },
    armGrace: armGrace,
    clearGrace: stopTimer,
    reveal: function (rowId: string): void {
      const rows = ports.rows();
      if (!on() || !rows) return;
      const idx = rows.findIndex(function (row) { return row.id === rowId; });
      const target = rows[idx];
      if (target === undefined || !hidden(target)) return;
      let start = idx, end = idx;
      while (start > 0 && rows[start - 1]?.status === "shot") start--;
      while (end < rows.length - 1 && rows[end + 1]?.status === "shot") end++;
      for (let i = start; i <= end; i++) expanded.add((rows[i] as ShotRow).id);
      announce();
    },
    expand: function (ids: readonly string[]): void {
      ids.forEach(function (id) { if (id) expanded.add(id); });
      announce();
    },
    onHiding: function (listener: (elsewhere: boolean) => void): () => void {
      listeners.push(listener);
      return function () {
        const at = listeners.indexOf(listener);
        if (at !== -1) listeners.splice(at, 1);
      };
    },
    dispose: function (): void {
      Array.from(timers.keys()).forEach(stopTimer);
      expanded = new Set<string>();
      kept.clear();
      used = null;
      listeners.length = 0;
    }
  });
}
