import { onRefresh, onSessionChange } from "./session-owner.ts";
import { onCollaborationChange } from "./collaboration-owner.ts";
import { sharedSaveStatus } from "../../application/save/status.ts";
import { documentLocation } from "./location-owner.ts";
import { onPreferenceChange, viewFlags } from "./preferences-owner.ts";
import { onSaveChange, openBoxes } from "./save-owners.ts";
import { currentPlainTags } from "./plain-tags.ts";
import { identityChipListeners } from "./title-chrome.ts";
import { saveStatusListeners } from "./save-status.ts";
import { localFileMenuControls } from "./local-files.ts";
import { refreshOpenFileMenu } from "./file-menu-controls.ts";
import { showStoredAgain, startTyping } from "../../features/common/open-boxes.ts";
import { desktopDocumentListeners } from "./desktop-owners.ts";
import { mountSharedBannersFeature, refreshWriterChrome, stopViewFeature, syncSharedBanners } from "./views.ts";

let stopChrome: (() => void) | null = null;

const BOX_EVENTS = Object.freeze(["focusout", "keydown", "click", "submit"]);

function watchOpenBoxes(): () => void {
  const typed = (event: Event): void => {
    const box = event.target;
    const field = box instanceof HTMLInputElement || box instanceof HTMLTextAreaElement;
    if (!field && !(box instanceof HTMLElement && currentPlainTags()?.draftingOccurrence(box))) return;
    if (!(event as InputEvent).isComposing) openBoxes.typed();
  };
  const takenBack = (event: Event): void => {
    const box = event.target;
    if (!(box instanceof HTMLInputElement || box instanceof HTMLTextAreaElement)) return;
    if (!(event as InputEvent).isComposing) showStoredAgain(box);
  };
  const starting = ({ target }: Event): void => {
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) startTyping(target);
  };
  const composing = (): void => { openBoxes.rest(); };
  const settled = (): void => { if (openBoxes.shown()) setTimeout(openBoxes.check, 0); };
  // why: a click, Enter or a shortcut can bring back a box with words in it; a plain letter must not cost a check
  const acted = (event: Event): void => {
    const { type, key, ctrlKey, metaKey, altKey } = event as KeyboardEvent;
    if (type === "click" || type === "keydown" && (key === "Enter" || ctrlKey || metaKey || altKey)) setTimeout(openBoxes.check, 0);
    else settled();
  };
  window.addEventListener("beforeinput", starting, true);
  window.addEventListener("input", takenBack, true);
  window.addEventListener("input", typed);
  window.addEventListener("compositionstart", composing);
  window.addEventListener("compositionend", typed);
  for (const name of BOX_EVENTS) window.addEventListener(name, acted, true);
  window.addEventListener("pagehide", openBoxes.commit, true);
  const stops = [onSessionChange(settled), onRefresh(settled)];
  return () => {
    for (const stop of stops) stop();
    window.removeEventListener("pagehide", openBoxes.commit, true);
    window.removeEventListener("beforeinput", starting, true);
    window.removeEventListener("input", takenBack, true);
    window.removeEventListener("input", typed);
    window.removeEventListener("compositionstart", composing);
    window.removeEventListener("compositionend", typed);
    for (const name of BOX_EVENTS) window.removeEventListener(name, acted, true);
  };
}

export function mountDocumentChromeFeature(): void {
  stopDocumentChromeFeature();
  const stops: (() => void)[] = [];
  mountSharedBannersFeature();
  stops.push(() => { stopViewFeature("mountSharedBanners"); });
  for (const refresh of [(...args: Parameters<ReturnType<typeof localFileMenuControls>["updateFileChip"]>) => localFileMenuControls().updateFileChip(...args), refreshOpenFileMenu]) {
    const chip = localFileMenuControls().fileChipListeners(refresh);
    stops.push(
      onSessionChange(chip.session),
      documentLocation().onChange(chip.location),
      onSaveChange(chip.save)
    );
  }
  const status = saveStatusListeners();
  let lastCollabChromeKey = "";
  stops.push(
    onSaveChange(status.save),
    documentLocation().onChange(status.location),
    onPreferenceChange(status.preference),
    onCollaborationChange((snapshot) => {
      const view = snapshot.active ? sharedSaveStatus(snapshot) : null;
      const dirty = snapshot.localPending || snapshot.localWriteError !== null;
      const nextKey = snapshot.active
        ? `1\0${view?.label}\0${view?.title}\0${view?.state}\0${view?.actionable}\0${view?.banner}\0${snapshot.localWriteError?.message ?? ""}\0${snapshot.localWriteError?.code ?? ""}\0${snapshot.refusal ?? ""}\0${snapshot.mergeTooLarge ?? ""}\0${dirty}`
        : "0";
      if (nextKey === lastCollabChromeKey) return;
      lastCollabChromeKey = nextKey;
      status.collaboration();
      refreshOpenFileMenu();
      syncSharedBanners();
    })
  );
  stops.push(watchOpenBoxes());
  status.paint();
  syncSharedBanners();
  const identity = identityChipListeners();
  const desktop = desktopDocumentListeners();
  stops.push(
    onSessionChange(identity.session),
    onPreferenceChange(identity.preference),
    onSessionChange(desktop.session),
    documentLocation().onChange(desktop.location),
    onSaveChange(desktop.save),
    viewFlags().onChange((change) => {
      if (change.flag === "writerOpen") {
        refreshWriterChrome();
        syncSharedBanners();
      }
    })
  );
  stopChrome = () => {
    while (stops.length) stops.pop()?.();
  };
}

export function stopDocumentChromeFeature(): void {
  const stop = stopChrome;
  stopChrome = null;
  stop?.();
}
