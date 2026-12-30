import type * as Electron from "electron";
import type { DesktopSharedScriptReference, DesktopWireLaunch } from "../shared/desktop-contract.d.ts";
import type { SharedScriptIdentity } from "../shared/shared-script.ts";

export interface DesktopLookupMap<K, V> extends Map<K, V> {
  get: (key: unknown) => V | undefined;
  has: (key: unknown) => boolean;
  delete: (key: unknown) => boolean;
}

export interface DesktopMainTab {
  id: string;
  windowId: string;
  title: string;
  dirty: boolean;
  pristine: boolean;
  docId: string | null;
  fileId: string | null | undefined;
  shared?: DesktopSharedScriptReference;
  source: { kind: "file"; absPath: unknown } | { kind: "blank" } | ({ kind: "shared" } & SharedScriptIdentity);
  sharedAttached?: boolean;
  unstoredDeparture?: string;
  ready: boolean;
  webContentsId: number | null;
  reloadTimes: number[];
  keepDraftOnClose?: boolean;
  keepHolders?: Set<object>;
  crashedNotReloaded?: boolean;
  closeKeepingDraft?: boolean;
  pendingPayload: { kind: "open-file"; absPath: unknown } | null;
  openRequestId?: number;
  openedLocalFile?: boolean;
  launchIntent: DesktopWireLaunch;
  firstTabOfLaunch?: boolean;
  view: Electron.WebContentsView | null;
}

export interface DesktopMainWindow {
  id: string;
  win: Electron.BrowserWindow;
  activeTabId: string | null;
  tabIds: string[];
  boundsSaveTimer: ReturnType<typeof setTimeout> | null;
  bounds: Electron.Rectangle | null;
  seenBounds: Electron.Rectangle;
  maximized: boolean;
  closeKeepingDrafts?: boolean;
  behind?: boolean;
}
