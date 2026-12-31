import type { RelayAccountOperation, RelayAccountReply, RelayAccountScript } from "../../../shared/relay-account-contract.d.ts";
import { isSharedScriptId, sharedScriptKey } from "../../../shared/shared-script.ts";
import type { SharedScriptCatalogueEntry } from "../../../shared/shared-script.ts";

export interface SavedAccountScripts {
  readonly address: string;
  readonly deployment: string;
  readonly accountId: string;
  readonly scripts: readonly RelayAccountScript[];
}

type AccountRelay = Pick<SavedAccountScripts, "address" | "deployment">;

export interface ListedAccountScript {
  readonly key: string;
  readonly title: string;
  readonly level: RelayAccountScript["level"] | null;
  readonly at: number | null;
  readonly here: boolean;
}

export interface AccountScriptListPorts {
  readonly relay: () => AccountRelay | null;
  readonly ask: (relay: AccountRelay, operation: RelayAccountOperation) => Promise<RelayAccountReply>;
  readonly onThisDevice: () => Promise<readonly SharedScriptCatalogueEntry[]>;
  readonly saved: {
    readonly read: () => SavedAccountScripts | null;
    readonly write: (scripts: SavedAccountScripts) => void;
    readonly clear: () => void;
  };
}

export type AccountScriptListing = { readonly scripts: readonly ListedAccountScript[]; readonly offline: boolean };

function listed(deployment: string, scripts: readonly RelayAccountScript[], device: readonly SharedScriptCatalogueEntry[]): ListedAccountScript[] {
  const local = new Map(device.map(entry => [sharedScriptKey(entry), entry]));
  const rows: ListedAccountScript[] = scripts.filter(script => isSharedScriptId(script.scriptId)).map(({ scriptId, title, level, editedAt }) => {
    const key = sharedScriptKey({ deployment, script: scriptId });
    const copy = local.get(key);
    local.delete(key);
    return { key, title: title || copy?.title || "", level, at: editedAt, here: !!copy };
  });
  for (const [key, entry] of local) rows.push({ key, title: entry.title, level: null, at: entry.at, here: true });
  return rows.sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
}

export function createAccountScriptList({ relay, ask, onThisDevice, saved }: AccountScriptListPorts) {
  return async (show: (listing: AccountScriptListing | null) => void): Promise<void> => {
    const at = relay();
    if (!at) { show(null); return; }
    const status = await ask(at, ["status"]);
    if (status.kind !== "signed-in") {
      if (status.kind === "signed-out") saved.clear();
      show(null);
      return;
    }
    const device = await onThisDevice().catch(() => null);
    if (!device) { show(null); return; }
    const kept = saved.read();
    const last = kept && kept.address === at.address && kept.deployment === at.deployment && kept.accountId === status.accountId
      ? kept.scripts : null;
    show(last && { scripts: listed(at.deployment, last, device), offline: false });
    const reply = await ask(at, ["list-scripts"]);
    if (reply.kind === "scripts") {
      saved.write({ address: at.address, deployment: at.deployment, accountId: reply.accountId, scripts: reply.scripts });
      show({ scripts: listed(at.deployment, reply.scripts, device), offline: false });
    } else if (last && reply.kind === "failed" && reply.reason === "unreachable") {
      show({ scripts: listed(at.deployment, last, device), offline: true });
    } else {
      if (reply.kind === "signed-out" || (reply.kind === "failed" && reply.reason === "revoked")) saved.clear();
      show(null);
    }
  };
}
