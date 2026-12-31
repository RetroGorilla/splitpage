import { createBrowserNativeLocalStore } from "../../../adapters/collab/native/browser-local-store.ts";
import { createDesktopNativeLocalStore } from "../../../adapters/collab/native/desktop-local-store.ts";
import { journalConfirmed } from "../../../adapters/collab/native/replica-journal.ts";
import { desktopPort } from "../../../adapters/desktop/desktop-port.ts";
import { createAccountScriptList } from "../../../application/collaboration/account-script-list.ts";
import type { AccountScriptListPorts, SavedAccountScripts } from "../../../application/collaboration/account-script-list.ts";
import type { AccountScriptCopy, AccountScriptsPort } from "../../../features/newtab/ports.ts";
import type { AccountDownloads } from "../../../features/settings/ports.ts";
import { readRelayAccountScripts } from "../../../../shared/relay-account.ts";
import type { RelayAccountReply } from "../../../../shared/relay-account-contract.d.ts";
import { readSharedScriptIdentity, sharedScriptKey } from "../../../../shared/shared-script.ts";
import type { SharedScriptIdentity } from "../../../../shared/shared-script.ts";
import { announceRelayAccountChange, onRelayAccountChange, rememberedAccountScope } from "../share-capability.ts";
import { relayAccountsPort } from "./relay-accounts.ts";
import { browserScriptsOnThisDevice, loadForScript } from "./shared-scripts.ts";

const SAVED_KEY = "splitpage-account-scripts";

let unstored: SavedAccountScripts | null = null;

function readSaved(): SavedAccountScripts | null {
  if (unstored) return unstored;
  try {
    const { address, deployment, accountId, scripts: raw } = JSON.parse(localStorage.getItem(SAVED_KEY) ?? "null") as Record<keyof SavedAccountScripts, unknown>;
    const scripts = readRelayAccountScripts(raw);
    return typeof address === "string" && typeof deployment === "string" && typeof accountId === "string" && scripts
      ? { address, deployment, accountId, scripts } : null;
  } catch { return null; }
}

const listPorts: AccountScriptListPorts = {
  relay: rememberedAccountScope,
  ask: async ({ address, deployment }, operation) =>
    await relayAccountsPort()?.(address, deployment, operation) ?? { kind: "signed-out" },
  onThisDevice: async () => await desktopPort()?.listSharedScripts?.() ?? browserScriptsOnThisDevice(),
  saved: {
    read: readSaved,
    write: scripts => {
      try { localStorage.setItem(SAVED_KEY, JSON.stringify(scripts)); unstored = null; } catch { unstored = scripts; }
    },
    clear: () => { unstored = null; try { localStorage.removeItem(SAVED_KEY); } catch { } }
  }
};

function localCopies() {
  const desktop = desktopPort();
  return desktop ? createDesktopNativeLocalStore(desktop.nativeReplica) : createBrowserNativeLocalStore();
}

async function askAbout(operation: "membership" | "leave", key: string): Promise<RelayAccountReply | null> {
  const [deployment, script] = key.split("/"), scope = rememberedAccountScope();
  return script && scope && scope.deployment === deployment ? listPorts.ask(scope, [operation, script]) : null;
}

export async function accountDownloads(scope: Parameters<AccountScriptListPorts["ask"]>[0]): Promise<AccountDownloads> {
  const [listed, device] = await Promise.all([listPorts.ask(scope, ["list-scripts"]), listPorts.onThisDevice()]);
  if (listed.kind === "signed-out" || (listed.kind === "failed" && listed.reason === "revoked")) return { kind: "signed-out" };
  if (listed.kind !== "scripts") return { kind: "unknown" };
  const here = new Set(device.map(sharedScriptKey));
  const copies: { title: string; copy: AccountScriptCopy }[] = [];
  for (const { scriptId, title } of listed.scripts) {
    const key = sharedScriptKey({ deployment: scope.deployment, script: scriptId });
    if (!here.has(key)) continue;
    const copy = await accountScripts.checkCopy(key);
    if (copy === "open") return { kind: "open", title };
    if (copy === "failed") return { kind: "unknown" };
    copies.push({ title, copy });
  }
  return {
    kind: "ready",
    unsent: copies.filter(({ copy }) => !copy.sent).map(({ title }) => title),
    async remove() {
      const kept: string[] = [];
      for (const { title, copy } of copies) if (!await copy.remove().catch(() => false)) kept.push(title);
      announceRelayAccountChange();
      return kept;
    }
  };
}

let join: ((ids: SharedScriptIdentity) => void) | undefined;

export function wireAccountScriptJoin(open: typeof join): void { join = open; }

export const accountScripts: AccountScriptsPort = {
  load: show => createAccountScriptList(listPorts)(listing => {
    show(listing && { offline: listing.offline, scripts: listing.scripts.map(({ here, ...script }) => ({
      ...script, openId: here ? (desktopPort() ? "shared:" : "") + script.key : null
    })) });
  }),
  join(key) {
    const [deployment, script] = key.split("/");
    const ids = readSharedScriptIdentity({ deployment, script });
    if (ids && !loadForScript(key)) join?.(ids);
  },
  async checkCopy(key) {
    const copies = localCopies(), checked = await copies.journal(key);
    if (checked.kind === "failed") return checked.reason === "locked" ? "open" : "failed";
    return { sent: journalConfirmed(checked.bytes), remove: async () => (await copies.delete(key, checked.bytes)).kind === "stored" };
  },
  async standing(key) {
    const reply = await askAbout("membership", key);
    return reply?.kind === "member" ? "listed" : reply?.kind === "not-member" ? "gone" : "unknown";
  },
  async leave(key) {
    const [deployment, script] = key.split("/"), reply = await askAbout("leave", key);
    if (reply?.kind !== "left") return reply?.kind === "failed" && reply.reason === "unreachable" ? "offline" : "failed";
    const saved = readSaved();
    if (saved && saved.deployment === deployment) {
      listPorts.saved.write({ ...saved, scripts: saved.scripts.filter(item => item.scriptId !== script) });
    }
    return "left";
  },
  onAccountChange: onRelayAccountChange
};
