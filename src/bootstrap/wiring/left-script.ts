import { recents } from "./ports/desktop.ts";
import { documentReader } from "./ports/document.ts";
import { notices } from "./ports/effects.ts";
import { flushDraftNow } from "./recovery-owners.ts";
import type { SharedSwitchOutcome } from "./shared-session.ts";

const LEAVE_WAIT_MS = 5000;

async function leftScriptKept(): Promise<boolean> {
  const docId = documentReader.current()?.docId;
  const kept = await flushDraftNow();
  // why: typing during the write leaves only the newest words out; the script that was left is in that draft
  return (kept.ok || kept.written === true) && documentReader.current()?.docId === docId;
}

async function tellCopyStayed(key: string | null, stopped: boolean): Promise<void> {
  const listed = await Promise.resolve(recents.list()).catch(() => undefined);
  const place = listed?.some(entry => entry.fileId === `shared:${key}`) ? "in Recent" : "on this device";
  notices.show(`${stopped ? "Sharing ended." : "You left the shared script."} Its shared copy could not be removed and is still ${place}.`, "warn", true);
}

export async function eraseOnceKept(erase: (mayStart: () => Promise<boolean>) => Promise<boolean> | undefined,
  key: string | null, stopped: boolean): Promise<SharedSwitchOutcome> {
  let started = false, expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<false>(resolve => {
    timer = setTimeout(() => { expired = true; if (!started) resolve(false); }, LEAVE_WAIT_MS);
  });
  const kept = Promise.race([leftScriptKept().catch(() => false), late]);
  try {
    // why: only the closing writer may erase the copy, before its lease is released, so the lease waits for the draft;
    // the limit decides only whether the erase may start, because one under way can still remove the copy
    const erased = erase(async () => {
      started = await kept && !expired;
      return started;
    });
    if (await Promise.race([erased, late])) return { ok: true };
    void tellCopyStayed(key, stopped);
    return { ok: false, reason: "shared-copy-erase-failed" };
  } finally { clearTimeout(timer); }
}
