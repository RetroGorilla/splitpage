import { updateControls } from "./update.ts";
import type { ActionDefinition } from "../../application/actions.ts";
import { appDataActions as appDataDefinitions, settingsActions as settingsDefinitions } from "../../features/settings/actions.ts";
import { mountAppData } from "../../features/settings/app-data.ts";
import type { AppDataMount, AppDataPorts } from "../../features/settings/ports.ts";
import { historyOwner } from "./history.ts";
import { desktopPort } from "../../adapters/desktop/desktop-port.ts";
import { setBackend as setBlobBackend } from "../../adapters/storage/02c-blobs.ts";
import { appDataPreferences, commentSorting } from "./ports/preferences.ts";
import { fileDelivery } from "./ports/files.ts";
import { launch, microphones } from "./ports/desktop.ts";
import { screen } from "./ports/screen.ts";
import { installSettingsControls, openSettings } from "../../application/settings-actions.ts";
import { actions as portActions } from "./ports/actions.ts";
import { notices as portNotices } from "./ports/effects.ts";
import { changes as portChanges } from "./ports/preferences.ts";
import { presence } from "./ports/desktop-presence.ts";
import { startSettings as mountSettings } from "../../features/settings/settings.ts";
import type { RelayAccountSettingsPort, SettingsMount, SettingsPorts } from "../../features/settings/ports.ts";
import { createBrowserRelayAccount } from "../../adapters/collab/native/browser-local-store.ts";
import { owned } from "../../features/routing/owned.ts";
import { setHideShotBeats } from "./hide-shot.ts";
import { personSwatchesHtml } from "./title-chrome.ts";
import { getSavedAuthorName } from "../../application/comment-author.ts";
import { connectWriter } from "./writer.ts";
import { prompterControls } from "./prompter.ts";
import { preferences } from "./preferences-owner.ts";
import { setAutoSaveEnabled } from "./save-owners.ts";

declare const SPLITPAGE_COLLAB_UI: boolean | undefined;
declare let splitpageEnrolment: ReturnType<RelayAccountSettingsPort["takeInitialLink"]>;

const ACCOUNT_SCOPE_KEY = "splitpage-relay-account-scope";
let fromEnrolment = false;

export function arrivedByEnrolment(): boolean { return fromEnrolment; }

function accountControls(): RelayAccountSettingsPort | undefined {
  const bridge = desktopPort();
  const invoke = bridge ? bridge.relayAccount : createBrowserRelayAccount();
  if (!invoke) return;
  return {
    invoke, deviceLabel: bridge ? "Desktop" : "Browser",
    takeInitialLink() {
      if (typeof splitpageEnrolment === "undefined") return null;
      const link = splitpageEnrolment;
      splitpageEnrolment = null;
      fromEnrolment ||= !!link;
      return link;
    },
    remembered() {
      try {
        const stored: unknown = JSON.parse(localStorage.getItem(ACCOUNT_SCOPE_KEY) ?? "null");
        if (stored && typeof stored === "object" && "address" in stored && typeof stored.address === "string" &&
            "deployment" in stored && typeof stored.deployment === "string") return { address: stored.address, deployment: stored.deployment };
      } catch { }
      return null;
    },
    remember(scope) {
      try { localStorage.setItem(ACCOUNT_SCOPE_KEY, JSON.stringify(scope)); } catch { }
    }
  };
}

function inactiveWriterSize(): void {}
function writerSizePreference(): number | null { return preferences().writerSize(); }

const settings = owned<SettingsMount>();

export function mountSettingsFeature(): SettingsMount {
  return settings.replace(() => {
    const editor: { -readonly [K in keyof SettingsPorts["editor"]]: SettingsPorts["editor"][K] } = {
      writerSize: writerSizePreference, setWriterSize: inactiveWriterSize, hideShot: setHideShotBeats, autoSave: setAutoSaveEnabled
    };
    const relayAccount = typeof SPLITPAGE_COLLAB_UI !== "undefined" && SPLITPAGE_COLLAB_UI ? accountControls() : undefined;
    const confirmEnrolment = typeof SPLITPAGE_COLLAB_UI !== "undefined" && SPLITPAGE_COLLAB_UI &&
      relayAccount && typeof splitpageEnrolment !== "undefined" && !!splitpageEnrolment;
    const ports: SettingsPorts = {
      ...(typeof SPLITPAGE_COLLAB_UI !== "undefined" && SPLITPAGE_COLLAB_UI ? { relayOwner: desktopPort()?.relayOwner ?? null } : {}),
      ...(relayAccount && { relayAccount }),
      actions: portActions,
      notices: portNotices,
      changes: portChanges,
      elsewhere: (listener) => {
        const onStorage = (event: StorageEvent): void => {
          if (event.key && event.key.indexOf("splitpage-") === 0) listener(preferences().nameOf(event.key));
        };
        window.addEventListener("storage", onStorage);
        return () => { window.removeEventListener("storage", onStorage); };
      },
      preferences: {
        announceTaggingHelp: () => preferences().announceTaggingHelp(),
        autosave: () => preferences().autosave(),
        clock: () => preferences().clock(),
        commentAuthor: () => preferences().commentAuthor(),
        defaultWpm: () => preferences().defaultWpm(),
        hideShot: () => preferences().hideShot(),
        microphone: () => preferences().microphone(),
        setMicrophone: (value) => preferences().setMicrophone(value),
        prompterFlag: (value) => preferences().prompterFlag(value),
        resetDesktopNotice: () => preferences().resetDesktopNotice(),
        resetTour: () => preferences().resetTour(),
        rundownMin: () => preferences().rundownMin(),
        scriptScale: () => preferences().scriptScale(),
        setClock: (value) => preferences().setClock(value),
        setCommentAuthor: (value) => preferences().setCommentAuthor(value),
        setDefaultWpm: (value) => preferences().setDefaultWpm(value),
        setMyColor: (value) => preferences().setMyColor(value),
        setRundownMin: (value) => preferences().setRundownMin(value),
        setScriptScale: (value) => preferences().setScriptScale(value),
        setTagIcons: (value) => preferences().setTagIcons(value),
        setTheme: (value) => preferences().setTheme(value),
        setVideoThumbs: (value) => preferences().setVideoThumbs(value),
        tagIcons: () => preferences().tagIcons(),
        theme: () => preferences().theme(),
        videoThumbs: () => preferences().videoThumbs(),
      },
      microphones,
      editor,
      identity: { name: () => getSavedAuthorName(preferences()), swatchesHtml: personSwatchesHtml },
      prompter: { mirror: (value) => { prompterControls()?.setPrompterMirror(value); }, flip: (value) => { prompterControls()?.setPrompterFlip(value); }, beatMode: (value) => { prompterControls()?.setPrompterBeatMode(value); } },
      desktop: { running: presence.running, renderNotice: () => { updateControls()?.renderDesktopAppNotice(); } }
    };
    const mounted: SettingsMount = mountSettings(ports);
    const disconnect = connectWriter((control) => {
      editor.writerSize = control?.readWriterSize ?? writerSizePreference;
      editor.setWriterSize = control?.applyWriterSize ?? inactiveWriterSize;
    });
    const uninstall = installSettingsControls(mounted);
    if (confirmEnrolment) mounted.openSettings({ focus: "settings-account-enrol" });
    return {
      openSettings: mounted.openSettings,
      dispose: () => {
        disconnect();
        uninstall();
        mounted.dispose();
      }
    };
  });
}

export const stopSettingsFeature = settings.stop;

export function settingsActions(): ActionDefinition[] {
  return settingsDefinitions(() => ({ openSettings }), { screen });
}


const appData = owned<AppDataMount>();

export function mountAppDataFeature(): AppDataMount {
  return appData.replace(() => {
    const writer: { -readonly [K in keyof AppDataPorts["writer"]]: AppDataPorts["writer"][K] } = { size: writerSizePreference, setSize: inactiveWriterSize };
    const ports: AppDataPorts = {
      notices: portNotices,
      fileDelivery,
      preferences: appDataPreferences,
      desktop: presence.running,
      launchFacts: launch,
      commentSorting: { choose: commentSorting.choose },
      history: { exportAll: (options) => historyOwner().exportHistoryAll(options), importBundle: (bundle) => historyOwner().importHistoryBundle(bundle), normalizeSnapshots: (raw) => historyOwner().normalizeLegacySnapshots(raw) },
      writer,
      embeddedVersion: () => updateControls()?.readEmbeddedVersion() ?? null,
      useBlobBackend: setBlobBackend
    };
    const mounted = mountAppData(ports);
    const disconnect = connectWriter((control) => {
      writer.size = control?.readWriterSize ?? writerSizePreference;
      writer.setSize = control?.applyWriterSize ?? inactiveWriterSize;
    });
    return { ...mounted, dispose: () => { disconnect(); mounted.dispose(); } };
  });
}

export const stopAppDataFeature = appData.stop;

export function appDataActions(): ActionDefinition[] {
  return appDataDefinitions(appData.owner, { screen, importShown: () => !!desktopPort() });
}
