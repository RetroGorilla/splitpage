import "../../src/test/_dom.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { accountScripts, wireAccountScriptJoin } from "../../src/bootstrap/wiring/ports/account-scripts.ts";
import { announceRelayAccountChange, rememberAccountScope } from "../../src/bootstrap/wiring/share-capability.ts";
import { restoreDesktop, useDesktopForTest } from "../../src/adapters/desktop/desktop-port.ts";
import type { AccountScriptsView } from "../../src/features/newtab/ports.ts";
import type { RelayAccountOperation, RelayAccountReply } from "../../shared/relay-account-contract.d.ts";

test("on desktop, the scripts kept on this computer open through Recent's own ids and the rest through the account", async t => {
  t.after(() => { restoreDesktop(); localStorage.clear(); wireAccountScriptJoin(undefined); });
  rememberAccountScope({ address: "https://relay.example", deployment: "home" });
  const asked: unknown[] = [];
  useDesktopForTest({
    listSharedScripts: async () => [{ deployment: "home", script: "kept", relayUrl: "wss://relay.example/", title: "Kept", at: 1 }],
    relayAccount: async (address: string, deployment: string, operation: RelayAccountOperation): Promise<RelayAccountReply> => {
      asked.push([address, deployment, ...operation]);
      return operation[0] === "status" ? { kind: "signed-in", accountId: "me", displayName: "Me", deviceId: "d" } : { kind: "scripts", accountId: "me", scripts: [
        { scriptId: "kept", title: "Kept", level: "owner", editedAt: 9 }, { scriptId: "away", title: "Away", level: "editor", editedAt: 5 }] };
    }
  });
  const shown: (AccountScriptsView | null)[] = [];
  await accountScripts.load(view => { shown.push(view); });
  const expected = [["home/kept", "shared:home/kept"], ["home/away", null]];
  assert.deepEqual(shown.map(view => view?.scripts.map(row => [row.key, row.openId])), [undefined, expected]);
  assert.deepEqual(asked, [["https://relay.example", "home", "status"], ["https://relay.example", "home", "list-scripts"]]);
  await accountScripts.load(view => { shown.push(view); });
  assert.deepEqual(shown[2]?.scripts.map(row => [row.key, row.openId]), expected, "the saved list shows first the next time");

  const joined: unknown[] = [];
  wireAccountScriptJoin(ids => { joined.push(ids); });
  accountScripts.join("home/away");
  accountScripts.join("not a script");
  assert.deepEqual(joined, [{ deployment: "home", script: "away" }]);
});

test("a sign-in or sign-out reaches this window and the others", t => {
  t.after(() => { localStorage.clear(); restoreDesktop(); });
  useDesktopForTest({});
  let heard = 0;
  const stop = accountScripts.onAccountChange(() => { heard++; });
  announceRelayAccountChange();
  assert.equal(heard, 1);
  const key = Object.keys(localStorage).find(name => name.endsWith("account-changed"));
  assert.ok(key);
  window.dispatchEvent(Object.assign(new window.Event("storage"), { key }));
  window.dispatchEvent(Object.assign(new window.Event("storage"), { key: "splitpage-theme" }));
  assert.equal(heard, 2);
  stop();
  announceRelayAccountChange();
  window.dispatchEvent(Object.assign(new window.Event("storage"), { key }));
  assert.equal(heard, 2);
});
