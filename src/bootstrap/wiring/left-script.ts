import { documentReader } from "./ports/document.ts";
import { flushDraftNow } from "./recovery-owners.ts";
import type { SharedSwitchOutcome } from "./shared-session.ts";

const LEAVE_WAIT_MS = 5000;

async function leftScriptKept(): Promise<boolean> {
  const docId = documentReader.current()?.docId;
  const kept = await flushDraftNow();
  // why: typing during the write leaves only the newest words out; the script that was left is in that draft
  return (kept.ok || kept.written === true) && documentReader.current()?.docId === docId;
}

export async function eraseOnceKept(erase: (kept: Promise<boolean>) => Promise<boolean> | undefined): Promise<SharedSwitchOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<false>(resolve => { timer = setTimeout(() => { resolve(false); }, LEAVE_WAIT_MS); });
  try {
    // why: only the closing writer may erase the copy, before its lease is released, so the lease waits for the draft
    const erased = erase(Promise.race([leftScriptKept().catch(() => false), late]));
    return await Promise.race([erased, late]) ? { ok: true } : { ok: false, reason: "shared-copy-erase-failed" };
  } finally { clearTimeout(timer); }
}
