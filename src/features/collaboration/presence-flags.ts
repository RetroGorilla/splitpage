import type { PresencePeer } from "../../application/collaboration/presence.ts";

export const FLAG_SHOWN_MS = 3000;

interface Flag {
  readonly place: string;
  woken: number;
  shown: boolean;
}

export interface CaretReading {
  readonly cell: string;
  readonly text: string;
  readonly keys: readonly string[];
  readonly head: number;
}

export function typedAtCaret(before: CaretReading, after: CaretReading, local: number | null): boolean {
  if (before.cell !== after.cell || before.text === after.text || local === after.head) return false;
  const kept = Math.min(before.head, after.head);
  for (let i = 0; i < kept; i++) if (before.keys[i] !== after.keys[i]) return false;
  const was = before.keys.length - before.head, tail = after.keys.length - after.head;
  for (let i = 1; i <= Math.min(was, tail); i++) if (before.keys.at(-i) !== after.keys.at(-i)) return false;
  return before.head === after.head ? tail < was : tail === was;
}

export function createPresenceFlags(changed: (clientId: number) => void) {
  const flags = new Map<number, Flag>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  function fade(): void {
    timer = undefined;
    const now = Date.now();
    let next = Infinity;
    for (const [id, flag] of flags) {
      if (!flag.shown) continue;
      const left = flag.woken + FLAG_SHOWN_MS - now;
      // why: a clock set back would otherwise keep a name up far longer than intended
      if (left > 0 && left <= FLAG_SHOWN_MS) { next = Math.min(next, left); continue; }
      flag.shown = false;
      changed(id);
    }
    if (next !== Infinity) timer = setTimeout(fade, next);
  }

  function show(id: number, flag: Flag): void {
    flag.woken = Date.now();
    // why: a peer sends several updates a second; one running timer re-reads the times instead of restarting
    timer ??= setTimeout(fade, FLAG_SHOWN_MS);
    if (flag.shown) return;
    flag.shown = true;
    changed(id);
  }

  return {
    moved(peers: readonly PresencePeer[]): void {
      const here = new Set<number>();
      for (const { clientId, view, beat, side, caret } of peers) {
        if (!caret) continue;
        here.add(clientId);
        const place = JSON.stringify([view, beat, side, caret]);
        if (flags.get(clientId)?.place === place) continue;
        const flag: Flag = { place, woken: 0, shown: flags.get(clientId)?.shown ?? false };
        flags.set(clientId, flag);
        show(clientId, flag);
      }
      for (const id of flags.keys()) if (!here.has(id)) flags.delete(id);
    },
    typed(id: number): void {
      const flag = flags.get(id);
      if (flag) show(id, flag);
    },
    shown: (id: number): boolean => flags.get(id)?.shown ?? false,
    clear(): void {
      clearTimeout(timer);
      timer = undefined;
      flags.clear();
    }
  };
}
