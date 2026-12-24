export interface PresenceLocation {
  readonly view: "split" | "writer" | "present";
  readonly beat: string | null;
  readonly side: "audioText" | "visualText" | null;
}

export interface PresencePointId {
  readonly client: number;
  readonly clock: number;
}

export interface PresencePoint {
  readonly type: PresencePointId;
  readonly item: PresencePointId | null;
  readonly assoc: 0 | -1;
}

export interface PresenceCaret {
  readonly anchor: PresencePoint;
  readonly head: PresencePoint;
}

export interface PresenceProfile extends PresenceLocation {
  readonly name: string;
  readonly color: string;
  readonly caret: PresenceCaret | null;
}

export interface PresencePeer extends PresenceProfile {
  readonly clientId: number;
  readonly away?: true;
}

export interface PresenceReads {
  readonly peers: () => readonly PresencePeer[];
  readonly onChange: (listener: () => void) => () => void;
}

export interface PresenceClock {
  readonly now: () => number;
  readonly later: (run: () => void, ms: number) => () => void;
}

interface HeldPlace {
  readonly peer: PresencePeer;
  readonly left: number | null;
  readonly away: boolean;
}

export const PRESENCE_AWAY_MS = 3000;
export const PRESENCE_HOLD_MS = 30000;

function createPresenceHold(clock: PresenceClock, changed: () => void) {
  const places = new Map<number, HeldPlace>();
  let live: readonly PresencePeer[] = [];
  let pending: { readonly due: number; readonly cancel: () => void } | undefined;

  function arm(): void {
    let due = Infinity;
    for (const { left, away } of places.values()) {
      if (left !== null) due = Math.min(due, left + (away ? PRESENCE_HOLD_MS : PRESENCE_AWAY_MS));
    }
    if (pending && pending.due <= due && due !== Infinity) return;
    pending?.cancel();
    pending = due === Infinity ? undefined : { due, cancel: clock.later(age, Math.max(0, due - clock.now())) };
  }

  function age(): void {
    pending = undefined;
    const now = clock.now();
    let aged = false;
    for (const [id, place] of places) {
      if (place.left === null) continue;
      const waited = now - place.left;
      // why: a clock set back would otherwise hold a place far longer than intended
      if (waited >= PRESENCE_HOLD_MS || waited < 0) places.delete(id);
      else if (waited >= PRESENCE_AWAY_MS && !place.away) places.set(id, { ...place, away: true });
      else continue;
      aged = true;
    }
    arm();
    if (aged) changed();
  }

  return {
    receive(next: readonly PresencePeer[]): void {
      live = next;
      const here = new Set(next.map(peer => peer.clientId));
      for (const id of places.keys()) if (!here.has(id)) places.delete(id);
      for (const peer of next) {
        const place = places.get(peer.clientId);
        if (peer.beat) places.set(peer.clientId, { peer, left: null, away: false });
        else if (peer.view === "present") places.delete(peer.clientId);
        else if (place?.left === null) places.set(peer.clientId, { ...place, left: clock.now() });
      }
      arm();
    },
    peers(): readonly PresencePeer[] {
      return live.map(peer => {
        const place = places.get(peer.clientId);
        if (!place || place.left === null) return peer;
        const { view, beat, side, caret } = place.peer;
        return { ...peer, view, beat, side, caret, ...place.away && { away: true as const } };
      });
    }
  };
}

export function createPresenceState(clock: PresenceClock) {
  let peers: readonly PresencePeer[] = [];
  let profile: PresenceProfile | undefined;
  let binding: { send: (profile: PresenceProfile) => void } | undefined;
  const listeners = new Set<() => void>();
  const hold = createPresenceHold(clock, publish);

  function receive(next: readonly PresencePeer[]): void {
    if (!next.length && !peers.length) return;
    hold.receive(next);
    publish();
  }

  function publish(): void {
    peers = hold.peers();
    for (const listener of listeners) {
      try { listener(); } catch { continue; }
    }
  }

  return {
    peers: () => peers,
    onChange(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setLocal(next: PresenceProfile) {
      profile = next;
      binding?.send(next);
    },
    bind(send: (profile: PresenceProfile) => void) {
      const current = { send };
      binding = current;
      receive([]);
      if (binding === current && profile) send(profile);
      return {
        receive(next: readonly PresencePeer[]) {
          if (binding === current) receive(next);
        },
        dispose() {
          if (binding !== current) return;
          profile = undefined;
          binding = undefined;
          receive([]);
        }
      };
    }
  };
}
