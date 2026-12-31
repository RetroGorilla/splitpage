import { createBrowserSharedCatalogue, heldBrowserReplicas } from "../../../adapters/collab/native/browser-local-store.ts";
import { desktopPort } from "../../../adapters/desktop/desktop-port.ts";
import { createSharedScriptCatalogue } from "../../../application/collaboration/shared-script-catalogue.ts";
import { sharedScriptKey } from "../../../../shared/shared-script.ts";
import type { SharedScriptCatalogueEntry } from "../../../../shared/shared-script.ts";
import { sharedSession } from "../session-owner.ts";
import { documentEntry } from "./document-entry.ts";

declare const SPLITPAGE_TEST_HOOKS: boolean | undefined;

export function browserSharedCatalogue() {
  return createSharedScriptCatalogue(createBrowserSharedCatalogue(), Date.now);
}

export async function browserScriptsOnThisDevice(): Promise<SharedScriptCatalogueEntry[]> {
  if (desktopPort()) return [];
  const relay = new URL(location.origin);
  const testRelay = typeof SPLITPAGE_TEST_HOOKS !== "undefined" && SPLITPAGE_TEST_HOOKS
    && relay.protocol === "http:" && relay.hostname === "127.0.0.1";
  if (relay.protocol !== "https:" && !testRelay) return [];
  relay.protocol = relay.protocol === "https:" ? "wss:" : "ws:";
  return (await browserSharedCatalogue().list()).filter(entry => entry.relayUrl === relay.href);
}

const TAB_SCRIPT = "splitpage-tab-shared-script";

export function tabScript(): string | null {
  try { return sessionStorage.getItem(TAB_SCRIPT); } catch { return null; }
}

export function keepTabSharedScript(key: string): void {
  try { sessionStorage.setItem(TAB_SCRIPT, key); } catch { return; }
}

export function forgetTabSharedScript(): void {
  try { sessionStorage.removeItem(TAB_SCRIPT); } catch { return; }
}

const TAB_JOIN = "splitpage-tab-account-join";

// why: a tab holds one shared session and lets go of it by unloading, so another script opens on a fresh page
export function loadForScript(wanted: { readonly reopen: string } | { readonly join: string }): boolean {
  if (desktopPort() || !sharedSession()) return false;
  if (documentEntry.before()) return true;
  try {
    if ("join" in wanted) sessionStorage.setItem(TAB_JOIN, wanted.join);
    else sessionStorage.setItem(TAB_SCRIPT, wanted.reopen);
  } catch { return false; }
  location.reload();
  return true;
}

export function takeTabJoin(): string | null {
  try {
    const key = sessionStorage.getItem(TAB_JOIN);
    sessionStorage.removeItem(TAB_JOIN);
    return key;
  } catch { return null; }
}

export function chooseScriptToReopen(entries: readonly SharedScriptCatalogueEntry[], remembered: string | null,
  taken: ReadonlySet<string>): SharedScriptCatalogueEntry | undefined {
  return entries.find(item => sharedScriptKey(item) === remembered)
    ?? entries.find(item => !taken.has(sharedScriptKey(item)));
}

export async function browserScriptToReopen(): Promise<SharedScriptCatalogueEntry | undefined> {
  const entries = await browserScriptsOnThisDevice();
  const remembered = tabScript();
  const known = entries.some(item => sharedScriptKey(item) === remembered);
  return chooseScriptToReopen(entries, remembered, known ? new Set<string>() : await heldBrowserReplicas());
}

let open: ((entry: SharedScriptCatalogueEntry) => Promise<void>) | undefined;

export function wireBrowserSharedOpen(reopen: typeof open): void { open = reopen; }

export async function openBrowserSharedScript(id: string): Promise<void> {
  const entries = await browserScriptsOnThisDevice().catch(() => []);
  const entry = entries.find(item => sharedScriptKey(item) === id);
  if (entry) await open?.(entry);
}
