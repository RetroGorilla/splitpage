import { createBrowserNativeLocalStore, createBrowserShareJournal, readBrowserRelayAccount } from "../../adapters/collab/native/browser-local-store.ts";
import { createBrowserShares } from "../../adapters/collab/native/browser-share.ts";
import { desktopPort } from "../../adapters/desktop/desktop-port.ts";
import { createShareCapability } from "../../application/collaboration/share-host.ts";
import type { ShareHostScope } from "../../application/collaboration/share-host.ts";
import { addListener } from "../../application/listeners.ts";
import { refreshOpenFileMenu } from "./file-menu-controls.ts";
import { relayOriginAllowed } from "./relay-address.ts";

const ACCOUNT_SCOPE_KEY = "splitpage-relay-account-scope";
const ACCOUNT_CHANGED_KEY = "splitpage-relay-account-changed";

export function rememberedAccountScope(): ShareHostScope | null {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(ACCOUNT_SCOPE_KEY) ?? "null");
    if (stored && typeof stored === "object" && "address" in stored && typeof stored.address === "string" &&
        "deployment" in stored && typeof stored.deployment === "string") return { address: stored.address, deployment: stored.deployment };
  } catch { }
  return null;
}

export function rememberAccountScope(scope: ShareHostScope): void {
  try { localStorage.setItem(ACCOUNT_SCOPE_KEY, JSON.stringify(scope)); } catch { }
}

let shares: ReturnType<typeof createBrowserShares> | undefined;

export function browserShares() {
  return shares ??= createBrowserShares({
    account: key => readBrowserRelayAccount(key),
    journal: createBrowserShareJournal(),
    eraseReplica: async name => (await createBrowserNativeLocalStore().delete(name)).kind === "stored",
    ...(globalThis.navigator?.locks && { locks: globalThis.navigator.locks })
  });
}

let capability: ReturnType<typeof createShareCapability> | undefined;

export function allowedAccountScope() {
  const scope = rememberedAccountScope();
  const origin = scope && URL.parse(scope.address)?.origin;
  return scope && origin && relayOriginAllowed(origin) ? { origin, deployment: scope.deployment } : null;
}

export function shareCapability() {
  return capability ??= createShareCapability({
    desktop: () => !!desktopPort()?.shareScript,
    scope() {
      const allowed = desktopPort() ? null : allowedAccountScope();
      return allowed && { address: allowed.origin, deployment: allowed.deployment };
    },
    check: scope => browserShares().check(scope),
    changed: refreshOpenFileMenu
  });
}

const accountListeners: (() => void)[] = [];

export function onRelayAccountChange(listener: () => void): () => void {
  const elsewhere = (event: StorageEvent) => { if (event.key === ACCOUNT_CHANGED_KEY) listener(); };
  window.addEventListener("storage", elsewhere);
  const stop = addListener(accountListeners, listener);
  return () => { stop(); window.removeEventListener("storage", elsewhere); };
}

export function announceRelayAccountChange(): void {
  try { localStorage.setItem(ACCOUNT_CHANGED_KEY, crypto.randomUUID()); } catch { }
  noteRelayAccountChange();
}

export function noteRelayAccountChange(): void {
  for (const listener of [...accountListeners]) listener();
  if (desktopPort()) return;
  void shareCapability().refresh();
  void browserShares().recover();
}

export function watchShareCapability(target: Window): () => void {
  if (desktopPort()) return () => {};
  const onStorage = (event: StorageEvent) => { if (event.key === ACCOUNT_SCOPE_KEY) noteRelayAccountChange(); };
  const onVisible = () => { if (target.document.visibilityState === "visible") void shareCapability().refresh(); };
  target.addEventListener("storage", onStorage);
  target.document.addEventListener("visibilitychange", onVisible);
  noteRelayAccountChange();
  return () => {
    target.removeEventListener("storage", onStorage);
    target.document.removeEventListener("visibilitychange", onVisible);
  };
}
