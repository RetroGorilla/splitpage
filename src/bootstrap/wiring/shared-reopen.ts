import { desktopPort } from "../../adapters/desktop/desktop-port.ts";
import { startupReady } from "../../application/startup-signal.ts";
import { readSharedBeatLink, sharedScriptKey } from "../../../shared/shared-script.ts";
import type { SharedBeatTarget, SharedScriptCatalogueEntry } from "../../../shared/shared-script.ts";
import { openSharedBeat } from "./ports/beat-links.ts";
import { openBeatLinkJoin } from "./collaboration-join.ts";
import { newTabControls } from "./newtab.ts";
import { notices } from "./ports/effects.ts";
import { sharedEntry } from "./shared-entry.ts";
import { captureDocumentOpeningLifetime } from "./transition-owners.ts";
import { draftResume } from "./recovery-owners.ts";
import { currentHome } from "./location-owner.ts";
import { browserScriptsOnThisDevice, wireBrowserSharedOpen } from "./ports/shared-scripts.ts";

async function reopenSharedScript(entry: SharedScriptCatalogueEntry, lifetime?: AbortSignal): Promise<void> {
  const result = await sharedEntry()?.enter(entry, lifetime);
  // why: committing a reopen replaces the document and aborts its captured opening signal
  if (result?.ok) newTabControls()?.closeNewTabPage();
  else if (!lifetime?.aborted && result?.reason !== "locked") {
    notices.show("Could not reopen this shared script. Check that its local copy is still on this device.", "warn");
  }
}

function takeBeatLink(): SharedBeatTarget | null {
  const target = readSharedBeatLink(location.search);
  if (target) {
    const url = new URL(location.href);
    url.search = "";
    history.replaceState(history.state, "", url.href);
  }
  return target;
}

async function openBeatLink(target: SharedBeatTarget, signal: AbortSignal): Promise<void> {
  const entry = (await browserScriptsOnThisDevice()).find(item => sharedScriptKey(item) === sharedScriptKey(target));
  if (signal.aborted) return;
  openSharedBeat(target);
  if (entry) await reopenSharedScript(entry, signal);
  else openBeatLinkJoin(target);
}

export function startSharedReopen(hasInvitation: boolean): () => void {
  if (desktopPort()) return () => {};
  const beatLink = hasInvitation ? null : takeBeatLink();
  const lifetime = new AbortController();
  wireBrowserSharedOpen(async entry => {
    const opening = captureDocumentOpeningLifetime();
    await opening.settled;
    const signal = AbortSignal.any([lifetime.signal, opening.signal]);
    if (!signal.aborted) await reopenSharedScript(entry, signal);
  });
  const opening = async () => {
    if (hasInvitation) return;
    await startupReady();
    if (lifetime.signal.aborted) return;
    const documentOpening = captureDocumentOpeningLifetime();
    const signal = AbortSignal.any([lifetime.signal, documentOpening.signal]);
    await documentOpening.settled;
    if (signal.aborted) return;
    if (beatLink) await openBeatLink(beatLink, signal);
    else if (!draftResume().restorePending() && currentHome().kind === "none") {
      const [last] = await browserScriptsOnThisDevice();
      if (last && !signal.aborted && currentHome().kind === "none") await reopenSharedScript(last, signal);
    }
  };
  void opening().catch(() => {});
  return () => { lifetime.abort(); wireBrowserSharedOpen(undefined); };
}
