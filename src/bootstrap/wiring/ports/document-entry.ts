import type { DocumentEntryAdmission } from "../../../application/transitions/ports.ts";
import { wordsLeftNotice } from "../../../application/editing/open-boxes.ts";
import { openBoxes } from "../save-owners.ts";
import { sharedSession } from "../session-owner.ts";
import { leaveRunningSharedSession, settleRunningSession } from "../shared-session.ts";
import { desktopPort } from "../../../adapters/desktop/desktop-port.ts";
import { notices } from "./effects.ts";
import { entryCapabilities } from "./capabilities.ts";
import { writeOpenBoxes } from "./open-boxes.ts";
import { sharedTextWriteError, showSharedRecovery } from "../collaboration-owner.ts";

declare const SPLITPAGE_COLLAB_UI: boolean | undefined;

type Refusal = ReturnType<DocumentEntryAdmission["before"]>;

const notOpened = (landing?: string) => landing ? landing + " was not opened. " : "";

function unavailable(reason: string, landing?: string): Refusal {
  notices.show(landing ? notOpened(landing) + "The shared script is still busy. Try again in a moment."
    : "This is not available in a shared session yet.", "warn");
  return { refused: reason };
}

function guarded(landing?: string): Refusal {
  const permission = entryCapabilities.documentEntry();
  if (!permission.allowed) return unavailable(permission.reason, landing);
  if (writeOpenBoxes() || !openBoxes.blocksEntry()) return null;
  notices.show(wordsLeftNotice(openBoxes.names()), "warn");
  return { refused: "open-box" };
}

function settled(landing?: string): Refusal {
  const reason = settleRunningSession();
  return reason ? unavailable(reason, landing) : null;
}

function left(landing?: string): Refusal {
  const result = leaveRunningSharedSession(false);
  if (result.ok) {
    if (typeof SPLITPAGE_COLLAB_UI !== "undefined" && SPLITPAGE_COLLAB_UI) {
      const warn = () => { notices.show("Could not clear the shared script from this tab.", "warn"); };
      void desktopPort()?.sharedReference?.([null]).then(cleared => { if (cleared !== true) warn(); }, warn);
    }
    if (result.recovered) {
      notices.show("The shared session stopped. Review your writing in the standalone copy before switching scripts.", "warn");
      return { refused: "shared-session-recovered" };
    }
    return null;
  }
  return result.reason === "shared-copy-unsaved" ? lastWordsUnsaved(landing) : unavailable(result.reason, landing);
}

function lastWordsUnsaved(landing?: string): Refusal {
  const failed = sharedTextWriteError();
  notices.show(notOpened(landing) + (failed ? "Your last words could not be saved on this device. " + failed.message
    : "Your last words are still being saved on this device. Try again in a moment."), "warn");
  if (failed) showSharedRecovery();
  return { refused: "shared-copy-unsaved" };
}

// why: asked as the browser would, so a reload that would stop at "Leave site?" is refused here with a reason
const reloadHeld = () => !window.dispatchEvent(new window.Event("beforeunload", { cancelable: true }));

export function beforeReload(): Refusal {
  return documentEntry.before() ?? (reloadHeld() ? lastWordsUnsaved() : null);
}

export const documentEntry: DocumentEntryAdmission = {
  before: landing => guarded(landing) ?? (sharedSession() ? settled(landing) : null),
  replacing: landing => guarded(landing) ?? (sharedSession() ? left(landing) : null)
};
