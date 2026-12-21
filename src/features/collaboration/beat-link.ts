import { readSharedBeatTarget, sharedScriptKey } from "../../../shared/shared-script.ts";
import type { SharedBeatTarget } from "../../../shared/shared-script.ts";
import type { SessionChange } from "../../application/session/change-set.ts";
import type { BeatLinkCopyPorts, BeatLinkOpenPorts, BeatLinkRelayPorts } from "./ports.ts";

const COPY_FAILED = "Could not copy the link.";
export const BEAT_LINK_GONE = "That beat isn’t in the script any more.";
export const BEAT_LINK_NOT_YET = "Could not find that beat yet. It may still be loading.";
export const BEAT_LINK_ELSEWHERE = "Switch to that tab to see the beat.";
export const BEAT_LINK_WAIT_MS = 10_000;
export const BEAT_LINK_ANSWER_MS = 1_000;
const ASK = "splitpage-beat-link";
const SHOWN = "splitpage-beat-link-shown";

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
    if (!snapshot.relay.firstSyncDone) {
      if (!waited) stopWait ??= ports.later(() => {
        stopWait = null;
        waited = true;
        ports.notices.show(BEAT_LINK_NOT_YET, "warn");
      }, BEAT_LINK_WAIT_MS);
      return;
    }
    const late = waited;
    finish();
    if (!late) ports.top();
    ports.notices.show(BEAT_LINK_GONE, "warn");
  }

  function documentChanged(change: SessionChange): void {
    if (waited && change.kind === "edit") finish();
    else check();
  }

  return {
    open(target: SharedBeatTarget): void {
      finish();
      pending = target;
      const stops = [ports.collaboration.onChange(check), ports.document.onChange(documentChanged), ports.onCurrentChange(check)];
      stopWatching = () => { for (const stop of stops) stop(); };
      check();
    },
    dispose: finish
  };
}

export function mountBeatLinkRelay(ports: BeatLinkRelayPorts) {
  const channel = ports.channel;
  const waiting = new Map<string, (shown: boolean) => void>();

  if (channel) channel.onmessage = event => {
    const message = event.data as { readonly type?: unknown; readonly id?: unknown } | null;
    if (!message || typeof message !== "object" || typeof message.id !== "string") return;
    if (message.type === SHOWN) {
      waiting.get(message.id)?.(true);
      return;
    }
    const target = message.type === ASK ? readSharedBeatTarget(message) : null;
    const here = ports.current();
    if (!target || !here || sharedScriptKey(here) !== sharedScriptKey(target)) return;
    ports.open(target);
    channel.postMessage({ type: SHOWN, id: message.id });
  };

  return {
    forward(target: SharedBeatTarget): Promise<boolean> {
      if (!channel) return Promise.resolve(false);
      const id = ports.id();
      return new Promise(resolve => {
        let stop = () => {};
        const settle = (shown: boolean) => {
          waiting.delete(id);
          stop();
          resolve(shown);
        };
        waiting.set(id, settle);
        stop = ports.later(() => { settle(false); }, BEAT_LINK_ANSWER_MS);
        try { channel.postMessage({ type: ASK, id, deployment: target.deployment, script: target.script, beat: target.beat }); }
        catch { settle(false); }
      });
    },
    dispose(): void {
      for (const settle of [...waiting.values()]) settle(false);
      if (!channel) return;
      channel.onmessage = null;
      channel.close?.();
    }
  };
}
