const LOCK_WAIT_MS = 3000;

export type FileLocks = Pick<LockManager, "request">;
export type ReleaseFile = () => void;

// why: tabs cannot compare their file handles, so files that share a name take turns, whatever their folder;
// the case is dropped because Windows and macOS open one file under both spellings
export function fileLockName(fileName: string): string {
  return "splitpage-save:" + fileName.normalize("NFC").toLowerCase();
}

function browserLocks(): FileLocks | undefined {
  return (globalThis.navigator as Navigator | undefined)?.locks;
}

// why: the desktop's main process already keeps one file to one tab, and its handles say so with holdSave
export function lockFile(handle: { readonly name: string }, locks: FileLocks | undefined = browserLocks(), waitMs = LOCK_WAIT_MS,
  keepWaiting?: () => boolean): Promise<ReleaseFile | "busy" | null> {
  if (!locks || "holdSave" in handle) return Promise.resolve(null);
  return new Promise((resolve) => {
    const waiting = new AbortController();
    let answered = false;
    const answer = (release: ReleaseFile | "busy" | null): void => {
      if (answered) return;
      answered = true;
      clearTimeout(timer);
      resolve(release);
    };
    const waited = (): void => {
      // why: the request stays queued while the caller keeps waiting, so it does not lose its turn
      if (keepWaiting?.()) { timer = setTimeout(waited, waitMs); return; }
      answer("busy");
      waiting.abort();
    };
    let timer = setTimeout(waited, waitMs);
    const held = (): Promise<void> | undefined => answered ? undefined : new Promise<void>((release) => { answer(release); });
    try {
      locks.request(fileLockName(handle.name), { signal: waiting.signal }, held).catch(() => { answer(null); });
    } catch { answer(null); }
  });
}
