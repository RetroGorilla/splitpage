import { desktopPort } from "../../adapters/desktop/desktop-port.ts";
import { mountBeatLinkRelay, mountBeatLinkTarget } from "../../features/collaboration/beat-link.ts";
import { cssAttr } from "../../features/common/dom.ts";
import { randomHexBytes } from "../../adapters/identity/ids.ts";
import { startupReady } from "../../application/startup-signal.ts";
import { readSharedBeatTarget } from "../../../shared/shared-script.ts";
import type { IdentityChannel } from "../../application/identity/ports.ts";
import { actions } from "./ports/actions.ts";
import { openSharedBeat, wireBeatLinks } from "./ports/beat-links.ts";
import { collaboration } from "./ports/collaboration.ts";
import { documentReader } from "./ports/document.ts";
import { notices } from "./ports/effects.ts";
import { rows } from "./ports/rows.ts";
import { onRetainedSharingChange, retainedSharingControls } from "./retained-shared-script.ts";
import { writerControls } from "./writer.ts";

function revealBeat(beat: string, stillCurrent: () => boolean): void {
  requestAnimationFrame(() => {
    if (!stillCurrent() || !documentReader.numbering().beats[beat]) return;
    actions.invoke("reveal-row", "button", beat);
    const writer = writerControls()?.writerFlowControl();
    if (writer) writer.caret(beat, 0);
    else rows.focusField(beat, "audioText", 0);
    const selector = '[data-id="' + cssAttr(beat) + '"]';
    document.querySelector(writer ? "#writer-doc .wr-beat" + selector : "#rows .row" + selector)
      ?.scrollIntoView({ block: "center", behavior: "instant" });
  });
}

function scriptTop(): void {
  const writer = document.getElementById("writer-scroll");
  if (writer) writer.scrollTop = 0;
  document.scrollingElement?.scrollTo(0, 0);
}

const BEAT_LINK_CHANNEL = "splitpage-beat-links";

function later(run: () => void, ms: number): () => void {
  const timer = setTimeout(run, ms);
  return () => { clearTimeout(timer); };
}

export function mountBeatLinks(): () => void {
  const current = () => retainedSharingControls()?.beatSession ?? null;
  let stopped = false;
  const target = mountBeatLinkTarget({
    collaboration,
    document: documentReader,
    current,
    onCurrentChange: onRetainedSharingChange,
    reveal: revealBeat,
    top: scriptTop,
    notices,
    later
  });
  const desktop = desktopPort();
  const relay = mountBeatLinkRelay({
    channel: !desktop && typeof BroadcastChannel === "function" ? new BroadcastChannel(BEAT_LINK_CHANNEL) as unknown as IdentityChannel : null,
    current,
    open: target.open,
    id: () => randomHexBytes(16),
    later
  });
  wireBeatLinks(beat => retainedSharingControls()?.beatLink(beat) ?? null, target.open, relay.forward);
  desktop?.onBeatHandoff?.((deployment, script, beat) => {
    const checked = readSharedBeatTarget({ deployment, script, beat });
    if (!checked) return;
    const open = () => { if (!stopped) openSharedBeat(checked); };
    const ready = startupReady();
    if (ready) void ready.then(open, () => {});
    else open();
  });
  return () => {
    stopped = true;
    desktop?.onBeatHandoff?.(null);
    wireBeatLinks(undefined, undefined, undefined);
    relay.dispose();
    target.dispose();
  };
}
