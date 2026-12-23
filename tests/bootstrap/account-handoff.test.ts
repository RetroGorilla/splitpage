import "../../src/test/_dom.mjs";
import "../../src/test/_location-started.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { accountPreview, checkAccountHandoff, openDesktopJoin, startInvitationEntry } from "../../src/bootstrap/wiring/collaboration-join.ts";
import type { RetainedSharedScript } from "../../src/bootstrap/wiring/retained-shared-script.ts";
import { rememberAccountScope } from "../../src/bootstrap/wiring/share-capability.ts";
import { liveDocumentPort } from "../../src/bootstrap/wiring/session-owner.ts";
import { startTransitions } from "../../src/bootstrap/wiring/transition-owners.ts";
import { connectStartup } from "../../src/application/startup-signal.ts";
import { useDesktopForTest } from "../../src/adapters/desktop/desktop-port.ts";
import type { DesktopTestPort } from "../../src/adapters/desktop/desktop-port.ts";
import { createRelayAccountClient } from "../../shared/relay-account.ts";
import type { RelayAccountOperation, RelayAccountReply } from "../../shared/relay-account-contract.d.ts";
import { startTestSession, unwiredSessionDeps } from "../../src/test/_session.mjs";
import { chromePreferences } from "../../src/bootstrap/wiring/ports/preferences.ts";
import { startPreferences } from "../../src/bootstrap/wiring/preferences-owner.ts";
import { NOT_SCRIPT_TOKENS, SCRIPT_TOKENS } from "../adapters/collab/native/script-token-fixture.ts";

startTestSession(unwiredSessionDeps().deps);

const RELAY = "https://relay.example";
const ids = { deployment: "deployment-1", script: "script-1" };
type Call = [string, string, RelayAccountOperation];

async function until(done: () => boolean) {
  for (let i = 0; i < 200 && !done(); i++) await new Promise(resolve => setTimeout(resolve, 0));
  assert.ok(done(), "condition never became true");
}

function countFetches(t: test.TestContext) {
  const original = globalThis.fetch;
  let count = 0;
  globalThis.fetch = (() => { count++; return Promise.reject(new Error("no network in this test")); }) as typeof fetch;
  t.after(() => { globalThis.fetch = original; });
  return () => count;
}

function handoffWorld(t: test.TestContext, replies: Partial<Record<RelayAccountOperation[0], RelayAccountReply>>,
  rejects?: RelayAccountOperation[0]) {
  const calls: Call[] = [];
  let deliver: ((deployment: string, script: string) => void) | null = null;
  const port: DesktopTestPort = {
    onJoinHandoff(cb) { deliver = cb; },
    relayAccount: async (address, deployment, operation) => {
      calls.push([address, deployment, operation]);
      if (operation[0] === rejects) throw new Error("The account channel closed.");
      const reply: RelayAccountReply = replies[operation[0]] ?? { kind: "failed", reason: "refused" };
      return reply;
    },
    nativeReplica: async () => ({ kind: "failed", reason: "closed" })
  };
  useDesktopForTest(port);
  const stopPreferences = startPreferences();
  const stopStartup = connectStartup({ ready: async () => {} });
  const stopTransitions = startTransitions({ live: liveDocumentPort,
    destination: { set: () => {}, confirm: () => {} },
    identity: { mint: () => "d" + "9".repeat(32), writtenOut: () => false, markWrittenOut: () => {} }, history: { keep: () => null } });
  const entry = startInvitationEntry();
  t.after(() => {
    entry.dispose();
    stopTransitions();
    stopStartup();
    stopPreferences();
    useDesktopForTest(null);
    localStorage.clear();
    document.body.innerHTML = "";
  });
  return {
    calls,
    handoff(deployment = ids.deployment, script = ids.script) {
      assert.ok(deliver, "the Join wiring listens for desktop handoffs");
      deliver(deployment, script);
    }
  };
}

const linkField = () => document.querySelector<HTMLElement>("#join-script-link-label");
const status = () => document.querySelector("#join-script-status")?.textContent ?? "";
const submit = () => document.querySelector<HTMLButtonElement>("#join-script-modal [type=submit]");

test("checking an account handoff makes no request when no account is set up for the link's deployment", async t => {
  const fetches = countFetches(t);
  const calls: Call[] = [];
  const invoke = async (...call: Call): Promise<RelayAccountReply> => { calls.push(call); return { kind: "member", level: "editor" }; };
  for (const scope of [null, { address: RELAY, deployment: "deployment-2" }, { address: "http://relay.example", deployment: ids.deployment },
    { address: "not an address", deployment: ids.deployment }]) {
    assert.deepEqual(await checkAccountHandoff(ids, scope, invoke), { kind: "failed", reason: "no-account" });
  }
  assert.deepEqual(await checkAccountHandoff(ids, { address: RELAY, deployment: ids.deployment }, undefined), { kind: "failed", reason: "no-account" });
  assert.deepEqual(calls, []);
  assert.equal(fetches(), 0);
});

test("a signed-out account store answers an account handoff without a network request", async () => {
  const requests: string[] = [];
  const invoke = createRelayAccountClient({ read: () => null, save: () => {}, erase: () => {} }, {
    request: async address => { requests.push(address); return new Response(null, { status: 500 }); },
    parse: URL.parse, timeout: () => AbortSignal.timeout(1_000)
  });
  assert.deepEqual(await checkAccountHandoff(ids, { address: RELAY, deployment: ids.deployment }, invoke), { kind: "failed", reason: "no-account" });
  assert.deepEqual(requests, []);
});

test("an account handoff asks only the relay address stored with the account", async () => {
  const calls: Call[] = [];
  const replies: RelayAccountReply[] = [
    { kind: "member", level: "owner" }, { kind: "not-member" }, { kind: "signed-out" },
    { kind: "failed", reason: "unreachable" }, { kind: "failed", reason: "revoked" }, { kind: "failed", reason: "refused" }
  ];
  const invoke = async (...call: Call): Promise<RelayAccountReply> => { calls.push(call); return replies[calls.length - 1] ?? { kind: "failed", reason: "refused" }; };
  const scope = { address: RELAY + "/", deployment: ids.deployment };
  const results = [];
  for (let i = 0; i < replies.length; i++) results.push(await checkAccountHandoff(ids, scope, invoke));
  assert.deepEqual(results, [
    { kind: "member", origin: RELAY, level: "owner" },
    { kind: "failed", reason: "not-member" },
    { kind: "failed", reason: "no-account" },
    { kind: "failed", reason: "relay-unreachable" },
    { kind: "failed", reason: "account-refused" },
    { kind: "failed", reason: "account-refused" }
  ]);
  assert.ok(calls.every(call => JSON.stringify(call) === JSON.stringify([RELAY, ids.deployment, ["membership", ids.script]])));
});

for (const [label, scope] of [
  ["no account", null],
  ["an account on another deployment", { address: RELAY, deployment: "deployment-2" }]
] as const) {
  test(`a handoff with ${label} opens the empty Join screen without contacting a relay`, async t => {
    const fetches = countFetches(t);
    if (scope) rememberAccountScope(scope);
    const world = handoffWorld(t, { membership: { kind: "member", level: "editor" } });
    world.handoff();
    await until(() => linkField()?.hidden === false);
    assert.equal(status(), "");
    assert.equal(submit()?.textContent, "Check link");
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.deepEqual(world.calls, []);
    assert.equal(fetches(), 0);
  });
}

test("a handoff with ids that fail validation opens the empty Join screen", async t => {
  rememberAccountScope({ address: RELAY, deployment: ids.deployment });
  const world = handoffWorld(t, { membership: { kind: "member", level: "editor" } });
  world.handoff(ids.deployment, "not a script id");
  await until(() => linkField()?.hidden === false);
  assert.deepEqual(world.calls, []);
});

test("a handoff joins through the account exchange at the stored address when the account has access", async t => {
  const fetches = countFetches(t);
  rememberAccountScope({ address: RELAY, deployment: ids.deployment });
  const world = handoffWorld(t, {
    membership: { kind: "member", level: "editor" },
    exchange: { kind: "credential", id: "member-1", token: "t".repeat(43), level: "editor" }
  });
  world.handoff();
  await until(() => document.querySelector("#join-script-summary p")?.textContent === "Editor");
  assert.equal(linkField()?.hidden, true);
  const name = document.querySelector<HTMLInputElement>("#join-script-name");
  assert.ok(name);
  name.value = "Writer";
  submit()?.click();
  await until(() => world.calls.length === 2);
  assert.deepEqual(world.calls, [
    [RELAY, ids.deployment, ["membership", ids.script]],
    [RELAY, ids.deployment, ["exchange", ids.script]]
  ]);
  assert.equal(fetches(), 0);
});

test("a handoff joins without a click when the writer already has a name", async t => {
  rememberAccountScope({ address: RELAY, deployment: ids.deployment });
  const world = handoffWorld(t, {
    membership: { kind: "member", level: "viewer" },
    exchange: { kind: "failed", reason: "refused" }
  });
  chromePreferences.setCommentAuthor("Writer");
  world.handoff();
  await until(() => world.calls.length === 2);
  assert.deepEqual(world.calls[1], [RELAY, ids.deployment, ["exchange", ids.script]]);
  await until(() => linkField()?.hidden === false);
  assert.equal(status(), "Could not verify your relay account. Paste an invitation link to join.");
});

test("a pasted link with a token of either length is checked with its relay, and any other link is refused before a request", async t => {
  const fetches = countFetches(t);
  handoffWorld(t, {});
  const paste = async (token: string) => {
    openDesktopJoin();
    const field = document.querySelector<HTMLInputElement>("#join-script-link");
    assert.ok(field);
    field.value = `${RELAY}/?join=${ids.script}#${token}`;
    submit()?.click();
    await until(() => submit()?.disabled === false);
  };
  // why: pasting trims the link and URL parsing drops line breaks, which would turn those cases into another token.
  for (const token of NOT_SCRIPT_TOKENS.filter(value => !value.includes("\n"))) {
    await paste(token);
    assert.equal(status(), "This invitation link is invalid. Check the whole link or ask for a new one.", JSON.stringify(token));
  }
  assert.equal(fetches(), 0);
  for (const token of SCRIPT_TOKENS) {
    const before = fetches();
    await paste(token);
    assert.equal(status(), "Could not reach the relay. Check your connection and try again.");
    assert.ok(fetches() > before);
    document.querySelector<HTMLButtonElement>("#join-script-modal [data-dialog-cancel]")?.click();
  }
});

test("the exchanged credential and access level reach the shared entry, without the account token", async t => {
  handoffWorld(t, {});
  const calls: Call[] = [];
  const token = "t".repeat(43);
  const invoke = async (...call: Call): Promise<RelayAccountReply> => {
    calls.push(call);
    return { kind: "credential", id: "member-1", token, level: "owner" };
  };
  const entered: { entry: RetainedSharedScript; signal: AbortSignal }[] = [];
  const target = { deployment: ids.deployment, script: ids.script, relayUrl: "wss://relay.example/" };
  const preview = accountPreview(invoke, RELAY, target, "owner", () => {}, async (entry, signal) => {
    entered.push({ entry, signal });
    return { ok: true };
  });
  assert.equal(await preview.join(new AbortController().signal, () => {}), null);
  assert.deepEqual(calls, [[RELAY, ids.deployment, ["exchange", ids.script]]]);
  assert.equal(entered.length, 1);
  const entry = entered[0]?.entry;
  assert.ok(entry);
  assert.deepEqual({ deployment: entry.deployment, script: entry.script, relayUrl: entry.relayUrl }, target);
  assert.deepEqual(entry.invitation, { token, accountLevel: "owner" });
});

test("an exchange that rejects ends in the empty Join screen with a notice", async t => {
  rememberAccountScope({ address: RELAY, deployment: ids.deployment });
  const world = handoffWorld(t, { membership: { kind: "member", level: "editor" } }, "exchange");
  chromePreferences.setCommentAuthor("Writer");
  world.handoff();
  await until(() => linkField()?.hidden === false);
  assert.equal(status(), "Could not verify your relay account. Paste an invitation link to join.");
  assert.equal(submit()?.disabled, false);
  assert.equal(submit()?.textContent, "Check link");
});

for (const [reply, notice] of [
  [{ kind: "not-member" }, "Your relay account has no access to this script. Paste an invitation link to join."],
  [{ kind: "failed", reason: "unreachable" }, "Could not reach the relay to check your account. Paste an invitation link to join."],
  [{ kind: "failed", reason: "refused" }, "Could not verify your relay account. Paste an invitation link to join."],
  [{ kind: "signed-out" }, ""]
] as const) {
  test(`a handoff whose account check answers ${reply.kind}${"reason" in reply ? " " + reply.reason : ""} falls back to the Join screen`, async t => {
    rememberAccountScope({ address: RELAY, deployment: ids.deployment });
    const world = handoffWorld(t, { membership: reply });
    world.handoff();
    await until(() => linkField()?.hidden === false);
    assert.equal(status(), notice);
    assert.equal(submit()?.textContent, "Check link");
    assert.deepEqual(world.calls, [[RELAY, ids.deployment, ["membership", ids.script]]]);
  });
}
