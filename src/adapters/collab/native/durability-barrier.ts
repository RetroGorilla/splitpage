const RETRY_DELAY_MS = 100;
const SPACING_MS = 200;

export function createDurabilityBarrier(ports: {
  readonly ready: () => boolean;
  readonly unconfirmed: () => boolean;
  readonly send: () => number;
}) {
  let firstId: number | undefined;
  let lastId = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let spacing: ReturnType<typeof setTimeout> | undefined;
  let held: { readonly again: boolean } | undefined;

  function request(again = false): void {
    if (!ports.ready() || !ports.unconfirmed() || (!again && firstId !== undefined)) return;
    // why: the relay counts messages, so a held key must not add one barrier to every update it sends
    if (spacing !== undefined) {
      held = { again: again || held?.again === true };
      return;
    }
    spacing = setTimeout(() => {
      spacing = undefined;
      const next = held;
      held = undefined;
      if (next) request(next.again);
    }, SPACING_MS);
    lastId = ports.send();
    // why: IDs are contiguous within a generation, so overlapping retries need no per-request storage.
    firstId ??= lastId;
  }

  function clear(): void {
    clearTimeout(retryTimer);
    retryTimer = undefined;
    firstId = undefined;
  }

  return Object.freeze({
    request: () => request(),
    clear,
    reset(): void {
      clear();
      clearTimeout(spacing);
      spacing = undefined;
      held = undefined;
    },
    retryAfterPeerSync(): void {
      if (firstId === undefined || retryTimer !== undefined || !ports.ready()) return;
      // why: peer frames can resolve missing predecessors or arrive while the original receipt is still in flight.
      retryTimer = setTimeout(() => {
        retryTimer = undefined;
        request(true);
      }, RETRY_DELAY_MS);
    },
    pending: () => firstId !== undefined,
    covers: (id: number) => firstId !== undefined && id >= firstId && id <= lastId
  });
}
