import { desktopPort } from "../../../adapters/desktop/desktop-port.ts";
import { createAccountScriptList } from "../../../application/collaboration/account-script-list.ts";
import type { AccountScriptListPorts, SavedAccountScripts } from "../../../application/collaboration/account-script-list.ts";
import type { AccountScriptsPort } from "../../../features/newtab/ports.ts";
import { readRelayAccountScripts } from "../../../../shared/relay-account.ts";
import { readSharedScriptIdentity } from "../../../../shared/shared-script.ts";
import type { SharedScriptIdentity } from "../../../../shared/shared-script.ts";
import { onRelayAccountChange, rememberedAccountScope } from "../share-capability.ts";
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
    if (ids && !loadForScript({ join: key })) join?.(ids);
  },
  onAccountChange: onRelayAccountChange
};
