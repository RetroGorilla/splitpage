"use strict";


import type { DesktopMainTab, DesktopMainWindow, DesktopLookupMap } from "./main-types.d.ts";
import type { DesktopFileService, FileKeys } from "./file-service.ts";
import type { sharedScriptKey as SharedScriptKey } from "../shared/shared-script.ts";
import type { TAB_OR_WINDOW_ID_RE as DesktopStateIdPattern, mintTabOrWindowId as MintDesktopStateId } from "./desktop-state.ts";

const { TAB_OR_WINDOW_ID_RE, mintTabOrWindowId }: {
  TAB_OR_WINDOW_ID_RE: typeof DesktopStateIdPattern;
  mintTabOrWindowId: typeof MintDesktopStateId;
} = require("./desktop-state.ts");

type SharedTab = Pick<DesktopMainTab, "id" | "source" | "sharedAttached" | "unstoredDeparture">;

function createTabRegistry({ pathKey, fileKeys, sharedScriptKey, sourceChanged }: Pick<DesktopFileService, "pathKey"> & {
  fileKeys: Pick<FileKeys, "known">;
  sharedScriptKey: typeof SharedScriptKey;
  sourceChanged?: (tab: Pick<DesktopMainTab, "id" | "source">) => void;
}) {
  const tabs: DesktopLookupMap<string, DesktopMainTab> = new Map();
  const windowsById: DesktopLookupMap<string, DesktopMainWindow> = new Map();
  const webContentsIdToTabId = new Map<number, string>();
  const pathToTabId = new Map<string, string>();
  const sharedToTabId = new Map<string, string>();

  function sharedTab(key: string) {
    return tabs.get(sharedToTabId.get(key));
  }

  function mintUniqueTabId(preferred?: unknown) {
    if (typeof preferred === "string" && TAB_OR_WINDOW_ID_RE.test(preferred) && !tabs.has(preferred)) return preferred;
    let id = mintTabOrWindowId();
    while (tabs.has(id)) id = mintTabOrWindowId();
    return id;
  }

  function mintUniqueWindowId(preferred?: unknown) {
    if (typeof preferred === "string" && TAB_OR_WINDOW_ID_RE.test(preferred) && !windowsById.has(preferred)) return preferred;
    let id = mintTabOrWindowId();
    while (windowsById.has(id)) id = mintTabOrWindowId();
    return id;
  }

  function firstWindowRecord() {
    const it = windowsById.values().next();
    return it.done ? null : it.value;
  }

  function claimRoutingKey<K>(map: Map<K, string>, key: K, tabId: string) {
    const owner = map.get(key);
    if (owner && owner !== tabId && tabs.has(owner)) return false;
    map.set(key, tabId);
    return true;
  }

  function tabOnFile(absPath: unknown, exceptTabId?: string) {
    const other = (tabId: string | undefined) => {
      const tab = tabs.get(tabId);
      return tab && tab.id !== exceptTabId ? tab : undefined;
    };
    const asWritten = other(pathToTabId.get(pathKey(absPath)));
    if (asWritten) return asWritten;
    const keys = fileKeys.known(absPath);
    for (const [key, tabId] of pathToTabId) {
      const tab = other(tabId);
      if (tab && fileKeys.known(key).some((k) => keys.includes(k))) return tab;
    }
    return undefined;
  }

  function indexTabSource(tab: Pick<DesktopMainTab, "id" | "source">) {
    if (tab.source.kind === "file") claimRoutingKey(pathToTabId, pathKey(tab.source.absPath), tab.id);
    if (tab.source.kind === "shared") claimRoutingKey(sharedToTabId, sharedScriptKey(tab.source), tab.id);
    if (sourceChanged) sourceChanged(tab);
  }

  function unindexTabSource(tab: Pick<DesktopMainTab, "id">) {
    for (const [key, id] of pathToTabId) if (id === tab.id) pathToTabId.delete(key);
    for (const [key, id] of sharedToTabId) if (id === tab.id) sharedToTabId.delete(key);
  }

  async function storeDeparture(tab: SharedTab, persist: () => Promise<boolean>) {
    const left = tab.unstoredDeparture;
    const stored = await persist();
    if (stored && tab.unstoredDeparture === left) delete tab.unstoredDeparture;
    return stored;
  }

  function leaveShared(tab: SharedTab, source: DesktopMainTab["source"], persist: () => Promise<boolean>) {
    if (tab.sharedAttached && tab.source.kind === "shared") tab.unstoredDeparture = sharedScriptKey(tab.source);
    unindexTabSource(tab);
    tab.source = source;
    tab.sharedAttached = false;
    indexTabSource(tab);
    return storeDeparture(tab, persist);
  }

  function departureStored(tab: SharedTab, key: string, leave: () => Promise<boolean>, persist: () => Promise<boolean>) {
    if (tab.sharedAttached && tab.source.kind === "shared" && sharedScriptKey(tab.source) === key) return leave();
    // why: a tab that never held this script has no departure to store, and its failed join must still clean up
    return tab.unstoredDeparture === key ? storeDeparture(tab, persist) : Promise.resolve(true);
  }

  return {
    leaveShared,
    departureStored,
    tabs,
    windowsById,
    webContentsIdToTabId,
    pathToTabId,
    sharedTab,
    mintUniqueTabId,
    mintUniqueWindowId,
    firstWindowRecord,
    claimRoutingKey,
    tabOnFile,
    indexTabSource,
    unindexTabSource
  };
}

export type { createTabRegistry };

module.exports = { createTabRegistry };
