import test from "node:test";
import assert from "node:assert/strict";
import { createAccountScriptList } from "../../../src/application/collaboration/account-script-list.ts";
import type { AccountScriptListing, SavedAccountScripts } from "../../../src/application/collaboration/account-script-list.ts";
import type { SharedScriptCatalogueEntry } from "../../../shared/shared-script.ts";
import type { RelayAccountOperation, RelayAccountReply, RelayAccountScript } from "../../../shared/relay-account-contract.d.ts";

const relay = { address: "https://relay.example", deployment: "home" };
const signedIn: RelayAccountReply = { kind: "signed-in", accountId: "me", displayName: "Me", deviceId: "laptop" };
const script = (scriptId: string, editedAt: number | null, level: RelayAccountScript["level"] = "owner", title = scriptId): RelayAccountScript =>
  ({ scriptId, title, level, editedAt });
const copy = (id: string, at: number, title = id + " copy") =>
  ({ deployment: "home", script: id, relayUrl: "wss://relay.example/", title, at });

function world(replies: Partial<Record<RelayAccountOperation[0], RelayAccountReply>>, options: {
  saved?: SavedAccountScripts; device?: SharedScriptCatalogueEntry[] | "unreadable"; signedOutOfRelay?: boolean;
} = {}) {
  let saved = options.saved ?? null;
  const asked: string[] = [], shown: (AccountScriptListing | null)[] = [];
  const load = createAccountScriptList({
    relay: () => options.signedOutOfRelay ? null : relay,
    ask: async (_relay, operation) => { asked.push(operation[0]); return replies[operation[0]] ?? { kind: "failed", reason: "invalid" }; },
    onThisDevice: async () => {
      if (options.device === "unreadable") throw new Error("storage");
      return options.device ?? [];
    },
    saved: { read: () => saved, write: next => { saved = next; }, clear: () => { saved = null; } }
  });
  return { load: () => load(listing => { shown.push(listing); }), asked, shown, saved: () => saved };
}

test("the account's scripts and this device's other shared scripts make one list, newest edit first", async () => {
  const w = world({ status: signedIn, "list-scripts": { kind: "scripts", accountId: "me",
    scripts: [script("old", 10), script("never", null, "viewer"), script("new", 30, "editor"), script("untitled", 5, "owner", "")] } },
  { device: [copy("new", 1), copy("guest", 20), copy("untitled", 2)] });
  await w.load();
  assert.deepEqual(w.shown, [null, { offline: false, scripts: [
    { key: "home/new", title: "new", level: "editor", at: 30, here: true },
    { key: "home/guest", title: "guest copy", level: null, at: 20, here: true },
    { key: "home/old", title: "old", level: "owner", at: 10, here: false },
    { key: "home/untitled", title: "untitled copy", level: "owner", at: 5, here: true },
    { key: "home/never", title: "never", level: "viewer", at: null, here: false }
  ] }]);
  assert.deepEqual(w.saved()?.scripts.map(entry => entry.scriptId), ["old", "never", "new", "untitled"]);
});

test("the last known list shows at once and stays, marked offline, when the relay cannot be reached", async () => {
  const w = world({ status: signedIn, "list-scripts": { kind: "failed", reason: "unreachable" } },
    { saved: { ...relay, accountId: "me", scripts: [script("one", 10)] } });
  await w.load();
  assert.deepEqual(w.shown.map(listing => [listing?.offline, listing?.scripts.map(entry => entry.key)]), [[false, ["home/one"]], [true, ["home/one"]]]);
  assert.ok(w.saved());
});

test("another account's or another relay's saved list never shows", async () => {
  for (const other of [{ accountId: "someone" }, { deployment: "away" }, { address: "https://other.example" }]) {
    const w = world({ status: signedIn, "list-scripts": { kind: "failed", reason: "unreachable" } },
      { saved: { ...relay, accountId: "me", scripts: [script("secret", 10)], ...other } });
    await w.load();
    assert.deepEqual(w.shown, [null, null], "rows already on screen go before the relay answers");
  }
});

test("signing out or losing the device's sign-in removes the saved list; an older relay only hides it", async () => {
  const saved = { ...relay, accountId: "me", scripts: [script("one", 10)] };
  const out = world({ status: { kind: "signed-out" } }, { saved });
  await out.load();
  assert.deepEqual([out.shown, out.asked, out.saved()], [[null], ["status"], null]);
  const revoked = world({ status: signedIn, "list-scripts": { kind: "failed", reason: "revoked" } }, { saved });
  await revoked.load();
  assert.deepEqual([revoked.shown.at(-1), revoked.saved()], [null, null]);
  const older = world({ status: signedIn, "list-scripts": { kind: "failed", reason: "refused" } }, { saved });
  await older.load();
  assert.deepEqual([older.shown.at(-1), older.saved()], [null, saved]);
});

test("when this device's scripts cannot be read, the section stays away so Recent keeps them", async () => {
  const w = world({ status: signedIn, "list-scripts": { kind: "scripts", accountId: "me", scripts: [] } }, { device: "unreadable" });
  await w.load();
  assert.deepEqual([w.shown, w.asked], [[null], ["status"]]);
});

test("without a relay account nothing is asked", async () => {
  const w = world({}, { signedOutOfRelay: true, device: [copy("guest", 1)] });
  await w.load();
  assert.deepEqual([w.shown, w.asked], [[null], []]);
});
