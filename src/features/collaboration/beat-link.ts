import { readSharedBeatTarget, sharedScriptKey } from "../../../shared/shared-script.ts";
import type { SharedBeatTarget } from "../../../shared/shared-script.ts";
import type { SessionChange } from "../../application/session/change-set.ts";
import type { BeatLinkCopyPorts, BeatLinkOpenPorts, BeatLinkRelayPorts, BeatLinkSession } from "./ports.ts";

const COPY_FAILED = "Could not copy the link.";
export const BEAT_LINK_GONE = "That beat isn’t in the script any more.";
export const BEAT_LINK_NOT_YET = "Could not find that beat yet. It may still be loading.";
export const BEAT_LINK_ELSEWHERE = "Switch to that tab to see the beat.";
export const BEAT_LINK_WAIT_MS = 10_000;
export const BEAT_LINK_ASK_MS = 500;
export const BEAT_LINK_ASKS = 4;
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

interface PendingBeatLink {
  readonly target: SharedBeatTarget;
  session: BeatLinkSession | null;
  synced: boolean;
  stopWait: (() => void) | null;
  stopOpening: (() => void) | null;
  readonly stop: () => void;
}

export function mountBeatLinkTarget(ports: BeatLinkOpenPorts) {
  let pending: PendingBeatLink | null = null;

  function drop(link: PendingBeatLink | null = pending): void {
    if (!link || pending !== link) return;
    pending = null;
    link.stopWait?.();
    link.stopOpening?.();
    link.stop();
  }

  function check(): void {
    const link = pending;
    if (!link) return;
    const here = ports.current();
    if (!link.session) {
      if (!here) return;
      if (sharedScriptKey(here) !== sharedScriptKey(link.target)) {
        drop(link);
        return;
      }
      link.session = here;
    } else if (here !== link.session) {
      drop(link);
      return;
    }
    const session = link.session;
    const snapshot = ports.collaboration.snapshot();
    if (!snapshot.active) return;
    if (ports.document.numbering().beats[link.target.beat]) {
      drop(link);
      ports.reveal(link.target.beat, () => ports.current() === session);
      return;
    }
    if (snapshot.relay.firstSyncDone) link.synced = true;
    if (link.synced && session.paintIsCurrent()) {
      drop(link);
      ports.top();
      ports.notices.show(BEAT_LINK_GONE, "warn");
      return;
    }
    link.stopWait ??= ports.later(() => {
      if (pending !== link) return;
      drop(link);
      ports.notices.show(BEAT_LINK_NOT_YET, "warn");
    }, BEAT_LINK_WAIT_MS);
  }

  function documentChanged(change: SessionChange): void {
    const link = pending;
    if (link && !link.session && change.kind === "adopt") {
      link.stopOpening ??= ports.later(() => {
        if (pending !== link) return;
        link.stopOpening = null;
        check();
        if (pending === link && !link.session) drop(link);
      }, 0);
      return;
    }
    check();
  }

  return {
    open(target: SharedBeatTarget): () => void {
      drop();
      const stops = [ports.collaboration.onChange(check), ports.document.onChange(documentChanged), ports.onCurrentChange(check)];
      const link: PendingBeatLink = { target, session: null, synced: false, stopWait: null, stopOpening: null,
        stop: () => { for (const stop of stops) stop(); } };
      pending = link;
      check();
      return () => {
        if (pending !== link || link.session) return;
        ports.later(() => {
          if (pending !== link) return;
          check();
          if (pending === link && !link.session) drop(link);
        }, 0);
      };
    },
    dispose: () => { drop(); }
  };
}

export function mountBeatLinkRelay(ports: BeatLinkRelayPorts) {
  const channel = ports.channel;
  const waiting = new Map<string, (shown: boolean) => void>();
  const handled = new Set<string>();

  if (channel) channel.onmessage = event => {
    const message = event.data as { readonly type?: unknown; readonly id?: unknown } | null;
    if (!message || typeof message !== "object" || typeof message.id !== "string") return;
    if (message.type === SHOWN) {
      waiting.get(message.id)?.(true);
      return;
    }
    const target = message.type === ASK ? readSharedBeatTarget(message) : null;
    const here = ports.current();
    if (!target || !here || handled.has(message.id) || sharedScriptKey(here) !== sharedScriptKey(target)) return;
    handled.add(message.id);
    ports.open(target);
    channel.postMessage({ type: SHOWN, id: message.id });
  };

  return {
    forward(target: SharedBeatTarget): Promise<boolean> {
      if (!channel) return Promise.resolve(false);
      const id = ports.id();
      return new Promise(resolve => {
        let stop = () => {};
        let asked = 0;
        const settle = (shown: boolean) => {
          if (!waiting.delete(id)) return;
          stop();
          resolve(shown);
        };
        const ask = () => {
          asked++;
          stop = ports.later(asked < BEAT_LINK_ASKS ? ask : () => { settle(false); }, BEAT_LINK_ASK_MS);
          try { channel.postMessage({ type: ASK, id, deployment: target.deployment, script: target.script, beat: target.beat }); }
          catch { settle(false); }
        };
        waiting.set(id, settle);
        ask();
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
