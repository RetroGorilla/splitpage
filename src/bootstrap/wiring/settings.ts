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
import { capabilities } from "./ports/capabilities.ts";
import { accountDownloads } from "./ports/account-scripts.ts";
import { clipboard, notices as portNotices } from "./ports/effects.ts";
import { changes as portChanges } from "./ports/preferences.ts";
import { presence } from "./ports/desktop-presence.ts";
import { startSettings as mountSettings } from "../../features/settings/settings.ts";
import type { RelayAccountSettingsPort, SettingsMount, SettingsPorts } from "../../features/settings/ports.ts";
import { createBrowserRelayAccount } from "../../adapters/collab/native/browser-local-store.ts";
import { announceRelayAccountChange, noteRelayAccountChange, rememberAccountScope, rememberedAccountScope } from "./share-capability.ts";
import { owned } from "../../features/routing/owned.ts";
import { setHideShotBeats } from "./hide-shot.ts";
import { personSwatchesHtml } from "./title-chrome.ts";
import { getSavedAuthorName } from "../../application/comment-author.ts";
import { connectWriter } from "./writer.ts";
import { prompterControls } from "./prompter.ts";
import { notePreferenceChange, preferences } from "./preferences-owner.ts";
import { preferenceKey } from "../../application/preferences/preferences.ts";
import { autoSavePolicy, onSaveChange, savesStarted, setAutoSaveEnabled } from "./save-owners.ts";

declare const SPLITPAGE_COLLAB_UI: boolean | undefined;
declare let splitpageEnrolment: ReturnType<RelayAccountSettingsPort["takeInitialLink"]>;

let fromEnrolment = false;

export function arrivedByEnrolment(): boolean { return fromEnrolment; }

function accountControls(): RelayAccountSettingsPort | undefined {
  const bridge = desktopPort();
  const client = bridge ? bridge.relayAccount : createBrowserRelayAccount();
  if (!client) return;
  return {
    async invoke(address, deployment, operation) {
      try { return await client(address, deployment, operation); }
      finally {
        if (operation[0] === "enrol" || operation[0] === "sign-out") announceRelayAccountChange();
        else if (operation[0] === "status") noteRelayAccountChange();
      }
    },
    copy: clipboard.copyText,
    confirm: message => window.confirm(message),
    tell: (message, tone) => { portNotices.show(message, tone); },
    downloads: accountDownloads,
    deviceLabel: bridge ? "Desktop" : "Browser",
    takeInitialLink() {
      if (typeof splitpageEnrolment === "undefined") return null;
      const link = splitpageEnrolment;
      splitpageEnrolment = null;
      fromEnrolment ||= !!link;
      return link;
    },
    remembered: rememberedAccountScope,
    remember(scope) {
      rememberAccountScope(scope);
      announceRelayAccountChange();
    }
  };
}

function inactiveWriterSize(): void {}
function writerSizePreference(): number | null { return preferences().writerSize(); }

const prompterSwitches: SettingsPorts["prompter"] = {
  mirror: (value) => { prompterControls()?.setPrompterMirror(value); },
  flip: (value) => { prompterControls()?.setPrompterFlip(value); },
  underlines: (value) => { prompterControls()?.setPrompterUnderlines(value); },
  beatMode: (value) => { prompterControls()?.setPrompterBeatMode(value); }
};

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
      capability: capabilities,
      elsewhere: (listener) => {
        const onStorage = (event: StorageEvent): void => {
          if (event.key && event.key.indexOf("splitpage-") === 0) listener(preferences().nameOf(event.key));
        };
        window.addEventListener("storage", onStorage);
        // why: Settings can hear another tab before autosave does, and must show what autosave then does
        const stopSaves = onSaveChange((change) => { if (change === "enabled") listener("autosave"); });
        return () => { window.removeEventListener("storage", onStorage); stopSaves(); };
      },
      preferences: {
        announceTaggingHelp: () => preferences().announceTaggingHelp(),
        autosave: () => savesStarted() ? autoSavePolicy().enabled() : preferences().autosave(),
        clock: () => preferences().clock(),
        commentAuthor: () => preferences().commentAuthor(),
        compactBeats: () => preferences().compactBeats(),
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
        setCompactBeats: (value) => preferences().setCompactBeats(value),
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
      prompter: prompterSwitches,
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
      hideShot: setHideShotBeats,
      prompter: prompterSwitches,
      repaint: (name, value) => { notePreferenceChange({ key: preferenceKey(name), value }); },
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
