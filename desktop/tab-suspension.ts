import type { WebContents } from "electron";

type SuspensionContents = Pick<WebContents, "debugger" | "isDestroyed" | "isDevToolsOpened">;

function createTabSuspension(delayMs: number) {
  const timers = new WeakMap<SuspensionContents, ReturnType<typeof setTimeout>>();
  const attached = new WeakSet<SuspensionContents>();
  const waking = new WeakMap<SuspensionContents, Promise<void>>();
  const blocked = new WeakSet<SuspensionContents>();

  function cancel(contents: SuspensionContents) {
    clearTimeout(timers.get(contents));
    timers.delete(contents);
  }

  function detach(contents: SuspensionContents) {
    attached.delete(contents);
    if (!contents.isDestroyed() && contents.debugger.isAttached()) contents.debugger.detach();
  }

  function wake(contents: SuspensionContents): Promise<void> | undefined {
    cancel(contents);
    const pending = waking.get(contents);
    if (pending) return pending;
    if (!attached.has(contents) || contents.isDestroyed()) return;
    if (!contents.debugger.isAttached()) {
      try { contents.debugger.attach(); }
      catch { return; }
    }
    const resumed = contents.debugger.sendCommand("Page.setWebLifecycleState", { state: "active" })
      .then(() => detach(contents))
      .catch(() => { blocked.add(contents); })
      .finally(() => waking.delete(contents));
    waking.set(contents, resumed);
    return resumed;
  }

  function exclude(contents: SuspensionContents) {
    blocked.add(contents);
    return wake(contents);
  }

  function idle(contents: SuspensionContents, eligible: () => boolean, accessible: () => Promise<boolean>) {
    if (delayMs <= 0 || timers.has(contents) || (attached.has(contents) && !waking.has(contents)) || blocked.has(contents)) return;
    const timer = setTimeout(async () => {
      const canFreeze = () => timers.get(contents) === timer && !blocked.has(contents) &&
        !contents.isDestroyed() && !contents.isDevToolsOpened() && !contents.debugger.isAttached() && eligible();
      const allowed = canFreeze() && await accessible().catch(() => false) && canFreeze();
      if (timers.get(contents) === timer) timers.delete(contents);
      if (!allowed) return;
      try { contents.debugger.attach(); }
      catch { return; }
      attached.add(contents);
      // why: retaining the page keeps the loaded copy available even if the backing file disappears
      void contents.debugger.sendCommand("Page.setWebLifecycleState", { state: "frozen" })
        .then(() => {
          if (!attached.has(contents) || waking.has(contents) || contents.isDestroyed()) return;
          return contents.debugger.sendCommand("HeapProfiler.collectGarbage");
        })
        .catch(() => { void exclude(contents); });
    }, delayMs);
    timers.set(contents, timer);
    timer.unref();
  }

  return { idle, wake, exclude, cancel };
}

export type { createTabSuspension };

module.exports = { createTabSuspension };
