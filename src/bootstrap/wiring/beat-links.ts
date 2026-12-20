import { desktopPort } from "../../adapters/desktop/desktop-port.ts";
import { mountBeatLinkTarget } from "../../features/collaboration/beat-link.ts";
import { cssAttr } from "../../features/common/dom.ts";
import { readSharedBeatTarget } from "../../../shared/shared-script.ts";
import { actions } from "./ports/actions.ts";
import { wireBeatLinks } from "./ports/beat-links.ts";
import { collaboration } from "./ports/collaboration.ts";
import { documentReader } from "./ports/document.ts";
import { notices } from "./ports/effects.ts";
import { rows } from "./ports/rows.ts";
import { onRetainedSharingChange, retainedSharingControls } from "./retained-shared-script.ts";
import { writerControls } from "./writer.ts";

function revealBeat(beat: string): void {
  requestAnimationFrame(() => {
    if (!documentReader.numbering().beats[beat]) return;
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

export function mountBeatLinks(): () => void {
  const target = mountBeatLinkTarget({
    collaboration,
    document: documentReader,
    current: () => retainedSharingControls()?.identity ?? null,
    onCurrentChange: onRetainedSharingChange,
    reveal: revealBeat,
    top: scriptTop,
    notices,
    later: (run, ms) => {
      const timer = setTimeout(run, ms);
      return () => { clearTimeout(timer); };
    }
  });
  wireBeatLinks(beat => retainedSharingControls()?.beatLink(beat) ?? null, target.open);
  const desktop = desktopPort();
  desktop?.onBeatHandoff?.((deployment, script, beat) => {
    const checked = readSharedBeatTarget({ deployment, script, beat });
    if (checked) target.open(checked);
  });
  return () => {
    desktop?.onBeatHandoff?.(null);
    wireBeatLinks(undefined, undefined);
    target.dispose();
  };
}
