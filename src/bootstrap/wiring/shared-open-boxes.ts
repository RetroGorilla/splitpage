import { waitDuringLifetime } from "../startup/page-lifetime.ts";
import { collaborationSnapshot, onCollaborationChange } from "./collaboration-owner.ts";
import { writeOpenBoxes } from "./ports/open-boxes.ts";

const SEND_WAIT_MS = 10_000;

function waitsForRelay(): boolean {
  const { active, relay } = collaborationSnapshot();
  return active && relay.connected && relay.pendingChangeCount > 0;
}

export async function sendOpenBoxes(signal: AbortSignal): Promise<boolean> {
  if (!writeOpenBoxes()) return false;
  // why: a shared script shows its own writes a microtask later
  await Promise.resolve();
  if (!waitsForRelay()) return true;
  let stop = (): void => {};
  const sent = new Promise<void>(resolve => {
    stop = onCollaborationChange(() => { if (!waitsForRelay()) resolve(); });
  });
  try {
    await waitDuringLifetime(sent, AbortSignal.any([signal, AbortSignal.timeout(SEND_WAIT_MS)]));
    return true;
  } finally { stop(); }
}
