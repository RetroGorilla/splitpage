import type { CommentSorting } from "../../application/comment-sort.ts";
import type { LaunchFacts } from "../../application/desktop-presence.ts";
import type { FileDelivery } from "../../application/files/file-delivery.ts";
import type { ActionRegistry } from "../../application/actions.ts";
import type { NoticePort } from "../../application/effects/ports.ts";
import type { MicrophoneDevices } from "../../application/microphones.ts";
import type { PreferenceChanges, PreferenceName, Preferences } from "../../application/preferences/preferences.ts";
import type { ScreenState } from "../../application/screen.ts";
import type { CapabilityPort } from "../../application/session/ports.ts";
import type { SettingsControls } from "../../application/settings-actions.ts";
import type { RelayOwnerControls } from "../../../shared/desktop-contract.d.ts";
import type { RelayAccountOperation, RelayAccountReply } from "../../../shared/relay-account-contract.d.ts";

export type AccountDownloads =
  | { readonly kind: "open"; readonly title: string }
  | { readonly kind: "unknown" | "signed-out" }
  | { readonly kind: "ready"; readonly unsent: readonly string[]; readonly remove: () => Promise<readonly string[]> };

export interface RelayAccountSettingsPort {
  readonly copy: (text: string) => Promise<boolean>;
  readonly confirm: (message: string) => boolean;
  readonly tell: (message: string, tone: "ok" | "warn") => void;
  readonly downloads: (scope: { readonly address: string; readonly deployment: string }) => Promise<AccountDownloads>;
  readonly takeInitialLink: () => { readonly address: string; readonly code: string } | null;
  readonly invoke: (address: string, deployment: string, operation: RelayAccountOperation) => Promise<RelayAccountReply>;
  readonly remembered: () => { readonly address: string; readonly deployment: string } | null;
  readonly remember: (scope: { readonly address: string; readonly deployment: string }) => void;
  readonly deviceLabel: string;
}

export interface SettingsMount extends SettingsControls {
  readonly dispose: () => void;
}

export interface SettingsActionPorts {
  readonly screen: () => ScreenState;
}

export interface SettingsPorts {
  readonly relayOwner?: RelayOwnerControls | null;
  readonly relayAccount?: RelayAccountSettingsPort;
  readonly actions: Pick<ActionRegistry, "invoke" | "view">;
  readonly notices: Pick<NoticePort, "show">;
  readonly changes: PreferenceChanges;
  readonly capability: Pick<CapabilityPort, "autosave">;
  readonly elsewhere: (listener: (name: PreferenceName | null) => void) => () => void;
  readonly preferences: Pick<Preferences,
    "theme" | "setTheme" | "clock" | "setClock" | "scriptScale" | "setScriptScale" |
    "rundownMin" | "setRundownMin" | "compactBeats" | "setCompactBeats" | "tagIcons" | "setTagIcons" | "hideShot" |
    "autosave" | "videoThumbs" | "setVideoThumbs" | "defaultWpm" | "setDefaultWpm" |
    "prompterFlag" | "setMyColor" | "commentAuthor" | "setCommentAuthor" |
    "announceTaggingHelp" | "resetTour" | "resetDesktopNotice" | "microphone" | "setMicrophone">;
  readonly microphones: MicrophoneDevices;
  readonly editor: {
    readonly writerSize: () => number | null;
    readonly setWriterSize: (size: number, persist: boolean) => void;
    readonly hideShot: (on: boolean) => void;
    readonly autoSave: (on: boolean) => void;
  };
  readonly identity: {
    readonly name: () => string;
    readonly swatchesHtml: (name: string, group: string, label: string) => string;
  };
  readonly prompter: {
    readonly mirror: (on: boolean) => void;
    readonly flip: (on: boolean) => void;
    readonly underlines: (on: boolean) => void;
    readonly beatMode: (on: boolean) => void;
  };
  readonly desktop: {
    readonly running: () => boolean;
    readonly renderNotice: () => void;
  };
}

export interface AppDataMount {
  readonly exportAppData: () => Promise<void> | undefined;
  readonly openImportAppData: () => void;
  readonly dispose: () => void;
}

interface AppDataHistoryExport {
  readonly omittedSnapshots?: number;
  readonly docs: readonly unknown[];
  readonly older: readonly unknown[];
  readonly blobs?: Record<string, unknown>;
  readonly missingBlobs?: readonly string[];
  readonly truncated?: boolean;
}

interface AppDataHistoryImport {
  readonly docs: number;
  readonly added: number;
  readonly older: number;
  readonly skipped: number;
  readonly failed: number;
  readonly code?: string;
  readonly evicted?: number;
  readonly blobs: {
    readonly stored: number;
    readonly refused: readonly unknown[];
    readonly failed: readonly unknown[];
  };
}

export interface AppDataPorts {
  readonly notices: Pick<NoticePort, "show" | "showAction">;
  readonly fileDelivery: FileDelivery;
  readonly preferences: Pick<Preferences, "appDataExport" | "appDataImport" | "commentsSort" | "theme" | "tagIcons" | "hideShot" | "prompterFlag">;
  readonly hideShot: (on: boolean) => void;
  readonly prompter: SettingsPorts["prompter"];
  readonly repaint: (name: PreferenceName, value: string | null) => void;
  readonly desktop: () => boolean;
  readonly launchFacts: Pick<LaunchFacts, "appVersion">;
  readonly commentSorting: Pick<CommentSorting, "choose">;
  readonly history: {
    readonly exportAll: (options?: { allowOmissions?: boolean }) => Promise<AppDataHistoryExport>;
    readonly importBundle: (bundle: { readonly docs: readonly unknown[]; readonly older: readonly unknown[]; readonly blobs: Record<string, unknown> | null }) => Promise<AppDataHistoryImport>;
    readonly normalizeSnapshots: (raw: string) => unknown[] | null;
  };
  readonly writer: {
    readonly size: () => number | null;
    readonly setSize: (size: number | null, persist: boolean) => void;
  };
  readonly embeddedVersion: () => string | null;
  readonly useBlobBackend: (backend: {
    readonly name?: string;
    readonly persistent?: boolean;
    readonly get: (sha: string) => Promise<{ bytes: Uint8Array; mime: string } | null>;
    readonly put: (sha: string, bytes: Uint8Array, mime: string) => Promise<unknown>;
    readonly missing: (shas: string[]) => Promise<string[]>;
  } | null) => void;
}

export interface AppDataActionPorts extends SettingsActionPorts {
  readonly importShown: () => boolean;
}
