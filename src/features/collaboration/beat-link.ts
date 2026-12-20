import type { SharedBeatTarget } from "../../../shared/shared-script.ts";
import type { BeatLinkCopyPorts, BeatLinkOpenPorts } from "./ports.ts";

const COPY_FAILED = "Could not copy the link.";
export const BEAT_LINK_GONE = "That beat isn’t in the script any more.";
export const BEAT_LINK_WAIT_MS = 10_000;

export function beatLinkCopier(ports: BeatLinkCopyPorts) {
  return {
    available: (beat: string): boolean => ports.link(beat) !== null,
    copy(beat: string): void {
      const link = ports.link(beat);
      const done = (ok: boolean) => { ports.notices.show(ok ? "Link copied." : COPY_FAILED, ok ? "ok" : "warn"); };
      if (!link) {
        done(false);
        return;
      }
      ports.clipboard.copyText(link).then(done, () => { done(false); });
    }
  };
}

export function mountBeatLinkTarget(ports: BeatLinkOpenPorts) {
  let pending: SharedBeatTarget | null = null;
  let waited = false;
  let stopWait: (() => void) | null = null;
  let stopWatching: (() => void) | null = null;

  function finish(): void {
    pending = null;
    waited = false;
    stopWait?.();
    stopWait = null;
    stopWatching?.();
    stopWatching = null;
  }

  function check(): void {
    const target = pending;
    const snapshot = ports.collaboration.snapshot();
    const here = target && snapshot.active ? ports.current() : null;
    if (!target || !here) return;
    if (here.deployment !== target.deployment || here.script !== target.script) {
      finish();
      return;
    }
    if (ports.document.numbering().beats[target.beat]) {
      finish();
      ports.reveal(target.beat);
      return;
    }
    if (!waited && !snapshot.relay.firstSyncDone) {
      stopWait ??= ports.later(() => {
        stopWait = null;
        waited = true;
        check();
      }, BEAT_LINK_WAIT_MS);
      return;
    }
    finish();
    ports.top();
    ports.notices.show(BEAT_LINK_GONE, "warn");
  }

  return {
    open(target: SharedBeatTarget): void {
      finish();
      pending = target;
      const stops = [ports.collaboration.onChange(check), ports.document.onChange(check), ports.onCurrentChange(check)];
      stopWatching = () => { for (const stop of stops) stop(); };
      check();
    },
    dispose: finish
  };
}
