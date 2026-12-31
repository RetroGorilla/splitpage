import "../../src/test/_dom.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { accountScripts, wireAccountScriptJoin } from "../../src/bootstrap/wiring/ports/account-scripts.ts";
import { announceRelayAccountChange, rememberAccountScope } from "../../src/bootstrap/wiring/share-capability.ts";
import { restoreDesktop, useDesktopForTest } from "../../src/adapters/desktop/desktop-port.ts";
import { encodeNativePendingEdits } from "../../src/adapters/collab/native/pending-edits.ts";
import type { NativeReplicaReply, NativeReplicaRequest } from "../../shared/native-replica.d.ts";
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

test("leaving asks the account's own relay, and the saved list forgets the script at once", async t => {
  t.after(() => { restoreDesktop(); localStorage.clear(); });
  rememberAccountScope({ address: "https://relay.example", deployment: "home" });
  const scripts = [{ scriptId: "one", title: "One", level: "editor" as const, editedAt: 9 }, { scriptId: "two", title: "Two", level: "owner" as const, editedAt: 5 }];
  const asked: unknown[] = [];
  let leaving: RelayAccountReply = { kind: "failed", reason: "unreachable" };
  useDesktopForTest({
    listSharedScripts: async () => [],
    relayAccount: async (_address: string, _deployment: string, operation: RelayAccountOperation): Promise<RelayAccountReply> => {
      if (operation[0] === "status") return { kind: "signed-in", accountId: "me", displayName: "Me", deviceId: "d" };
      if (operation[0] === "list-scripts") return { kind: "scripts", accountId: "me", scripts };
      asked.push(operation);
      return leaving;
    }
  });
  await accountScripts.load(() => {});
  assert.equal(await accountScripts.leave("elsewhere/one"), "failed");
  assert.deepEqual(asked, [], "another relay's script is never asked about here");
  assert.equal(await accountScripts.leave("home/one"), "offline");
  leaving = { kind: "failed", reason: "refused" };
  assert.equal(await accountScripts.leave("home/one"), "failed");
  leaving = { kind: "left" };
  assert.equal(await accountScripts.leave("home/one"), "left");
  assert.deepEqual(asked, Array(3).fill(["leave", "one"]));
  for (const [reply, standing] of [[{ kind: "member", level: "editor" }, "listed"], [{ kind: "not-member" }, "gone"],
    [{ kind: "failed", reason: "unreachable" }, "unknown"], [{ kind: "signed-out" }, "unknown"]] as const) {
    leaving = reply;
    assert.equal(await accountScripts.standing("home/one"), standing);
  }
  assert.equal(await accountScripts.standing("elsewhere/one"), "unknown");
  const shown: (string[] | undefined)[] = [];
  await accountScripts.load(view => { shown.push(view?.scripts.map(row => row.key)); });
  assert.deepEqual(shown[0], ["home/two"]);
});

test("a desktop copy says whether it is open, sent or unsent before it is deleted", async t => {
  t.after(() => { restoreDesktop(); });
  const requests: unknown[] = [];
  let reply: NativeReplicaReply = { kind: "failed", reason: "locked" };
  useDesktopForTest({ nativeReplica: async (request: NativeReplicaRequest) => { requests.push(request); return reply; } });
  assert.equal(await accountScripts.checkCopy("home/one"), "open");
  reply = { kind: "failed", reason: "io" };
  assert.equal(await accountScripts.checkCopy("home/one"), "failed");
  const journal = (unconfirmed?: boolean) => encodeNativePendingEdits({ through: 0, entries: [] }, 0, unconfirmed);
  for (const [bytes, sent] of [[journal(true), false], [journal(false), true], [journal(), false], [null, false], [new Uint8Array([1]), false]] as const) {
    reply = { kind: "journal", bytes };
    const copy = await accountScripts.checkCopy("home/one");
    assert.ok(typeof copy === "object");
    assert.equal(copy.sent, sent, "only a stored yes counts as sent");
    for (const [answer, removed] of [[{ kind: "failed", reason: "locked" }, false], [{ kind: "stored" }, true]] as const) {
      reply = answer;
      assert.equal(await copy.remove(), removed);
      assert.deepEqual(requests.at(-1), ["delete", "home/one", bytes]);
    }
  }
});

test("a list that cannot be stored still shows at once the next time, until the account signs out", async t => {
  t.after(() => { restoreDesktop(); localStorage.clear(); });
  rememberAccountScope({ address: "https://relay.example", deployment: "home" });
  let signedIn = true;
  useDesktopForTest({
    listSharedScripts: async () => [],
    relayAccount: async (_address: string, _deployment: string, operation: RelayAccountOperation): Promise<RelayAccountReply> =>
      !signedIn ? { kind: "signed-out" } : operation[0] === "status" ? { kind: "signed-in", accountId: "me", displayName: "Me", deviceId: "d" }
        : { kind: "scripts", accountId: "me", scripts: [{ scriptId: "one", title: "One", level: "owner", editedAt: 9 }] }
  });
  t.mock.method(Object.getPrototypeOf(localStorage) as Storage, "setItem", () => { throw new Error("full"); });
  const load = async () => {
    const shown: (number | undefined)[] = [];
    await accountScripts.load(view => { shown.push(view?.scripts.length); });
    return shown;
  };
  assert.deepEqual(await load(), [undefined, 1]);
  assert.deepEqual(await load(), [1, 1]);
  signedIn = false;
  assert.deepEqual(await load(), [undefined]);
  signedIn = true;
  assert.deepEqual(await load(), [undefined, 1]);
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
