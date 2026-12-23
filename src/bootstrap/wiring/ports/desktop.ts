import type { PrompterDesktop, PrompterVoice } from "../../../application/prompter-services.ts";
import { notifyDesktopDocumentState, openPrompterInBrowser } from "../desktop-owners.ts";
import { createDesktopRecognition, desktopVoiceAvailable, desktopVoiceKnown, loadDesktopVoice } from "../../../adapters/desktop/desktop-voice.ts";
import { createRelayRecognition, hasVoiceRelay, setVoiceRelay } from "../../../adapters/desktop/voice-relay.ts";
import { SpeechRecognitionCtor } from "../../../adapters/page/speech-recognition.ts";
import { createMicrophoneDevices } from "../../../adapters/page/microphones.ts";
import type { MicrophoneDevices } from "../../../application/microphones.ts";
import { onDocumentReplaced, sharedSession } from "../session-owner.ts";
import { canOpenPrompterInBrowser, onDesktopChange, desktopPort } from "../../../adapters/desktop/desktop-port.ts";
import { presence } from "./desktop-presence.ts";
import type { ExternalLinks, LaunchFacts } from "../../../application/desktop-presence.ts";
import type { RecentFiles } from "../../../application/files/recent-files.ts";

export const externalLinks: ExternalLinks = {
  available: () => typeof desktopPort()?.openExternal === "function",
  open: (url) => { desktopPort()?.openExternal?.(url); }
};

export const recents: RecentFiles = {
  available: () => typeof desktopPort()?.listRecents === "function",
  canRemove: () => typeof desktopPort()?.removeRecent === "function",
  canClear: () => typeof desktopPort()?.clearRecents === "function",
  list: () => desktopPort()?.listRecents(),
  remove: (fileId) => desktopPort()?.removeRecent(fileId),
  clear: () => desktopPort()?.clearRecents(),
  read: (id) => desktopPort()?.readFile(id),
  routeOpen: (request) => desktopPort()?.routeOpen(request),
  openFailed: notifyDesktopDocumentState
};

export const launch: LaunchFacts = {
  firstTabOfLaunch: () => desktopPort()?.firstTabOfLaunch,
  hadPriorSession: () => desktopPort()?.hadPriorSession,
  launchIntent: () => desktopPort()?.launchIntent,
  hasDraftToRestore: () => desktopPort()?.hasDraftToRestore,
  appVersion: () => desktopPort()?.appVersion
};

export const importDesktop = {
  running: presence.running,
  openExternal: (url: string) => { const desktop = desktopPort(); if (desktop) return desktop.openExternal(url); }
};

export const prompterDesktop: PrompterDesktop = {
  running: presence.running,
  canOpen: () => canOpenPrompterInBrowser() && !sharedSession(),
  open: () => openPrompterInBrowser()
};

export function onPrompterOfferChange(listener: () => void): () => void {
  const stops = [onDesktopChange(listener), onDocumentReplaced(listener, "session")];
  return () => { for (const stop of stops) stop(); };
}

export const prompterVoice: PrompterVoice = {
  available: desktopVoiceAvailable,
  known: desktopVoiceKnown,
  load: loadDesktopVoice,
  createDesktop: createDesktopRecognition,
  createRelay: createRelayRecognition,
  hasRelay: hasVoiceRelay,
  setRelay: setVoiceRelay,
  browserRecognition: () => {
    const constructor: ReturnType<PrompterVoice["browserRecognition"]> = SpeechRecognitionCtor;
    return constructor;
  }
};

export const microphones: MicrophoneDevices = createMicrophoneDevices({ desktop: presence.running });

export const historyDesktop = { history: desktopPort, running: presence.running };
