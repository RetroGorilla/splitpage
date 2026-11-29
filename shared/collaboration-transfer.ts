export const RELAY_MAX_PAYLOAD_BYTES = 32 * 1024 * 1024;
export const SLOWEST_LINK_BYTES_PER_SECOND = 500_000;
const TRANSFER_BASE_MS = 30_000;

export function transferWindowMs(bytes: number): number {
  return TRANSFER_BASE_MS + Math.ceil(Math.max(0, bytes) * 1000 / SLOWEST_LINK_BYTES_PER_SECOND);
}

export const RELAY_TRANSFER_WINDOW_MS = transferWindowMs(RELAY_MAX_PAYLOAD_BYTES);

// why: the stock relay socket layer drops a socket whose 30 s heartbeat ping waits behind a frame past the next sweep
export const RELAY_FRAME_WINDOW_MS = 60_000;
