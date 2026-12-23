import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { scrubInvitationFragment } from "../../../../build.mjs";
import { runOwnerCommand } from "../../../../collab-server/owner-command.ts";
import { isScriptToken } from "../../../../shared/link-password.ts";
import { createRelayAccountClient } from "../../../../shared/relay-account.ts";
import { createBrowserOwnerSharing } from "../../../../src/adapters/collab/native/browser-owner-sharing.ts";
import { createBrowserShares } from "../../../../src/adapters/collab/native/browser-share.ts";
import { readInviteLinkToken } from "../../../../src/adapters/collab/native/invite-link-http.ts";
import { exchangeLinkPassword } from "../../../../src/adapters/collab/native/password-exchange.ts";
import { NOT_SCRIPT_TOKENS, PRESENT_TOKEN, SCRIPT_TOKENS } from "./script-token-fixture.ts";

const ORIGIN = "https://relay.example";
const DEPLOYMENT = "dep";
const HOST = { origin: ORIGIN, deployment: DEPLOYMENT, accountId: "account", deviceId: "device" };
const ACCOUNT = { accountId: "account", deviceId: "device", displayName: "Riley", token: "ad_" + "d".repeat(43) };
const named = { "Splitpage-Deployment": DEPLOYMENT };

test("a script token is exactly 22 or 43 base64url characters", () => {
  assert.deepEqual(SCRIPT_TOKENS.map(token => token.length), [43, 22]);
  for (const token of SCRIPT_TOKENS) assert.equal(isScriptToken(token), true, token);
  for (const token of [...NOT_SCRIPT_TOKENS, null, undefined, 22, [PRESENT_TOKEN], {}]) {
    assert.equal(isScriptToken(token), false, JSON.stringify(token));
  }
});

test("a browser owner's reset takes a link token of either length and refuses any other", async () => {
  const membership = { role: "owner", token: PRESENT_TOKEN } as const;
  const reset = (token: string) =>
    createBrowserOwnerSharing(async () => Response.json({ token }))("reset", `${DEPLOYMENT}/script1`, ORIGIN, membership);
  for (const token of SCRIPT_TOKENS) assert.deepEqual(await reset(token), { ...membership, guestLinkToken: token });
  for (const token of NOT_SCRIPT_TOKENS) await assert.rejects(reset(token), /Invalid relay invitation/, JSON.stringify(token));
});

test("Copy link reads a link token of either length and refuses any other", async t => {
  const read = (token: string) => readInviteLinkToken(ORIGIN, "script1", PRESENT_TOKEN, t.signal, async () => Response.json({ token }));
  for (const token of SCRIPT_TOKENS) assert.equal(await read(token), token);
  for (const token of NOT_SCRIPT_TOKENS) await assert.rejects(read(token), /Invalid relay invitation/, JSON.stringify(token));
});

test("a password exchange sends and takes a token of either length and refuses any other answer", async t => {
  let answer = "";
  const sent: (string | null)[] = [];
  const respond: typeof fetch = async (_input, init) => {
    sent.push(new Headers(init?.headers).get("Authorization"));
    return Response.json({ token: answer });
  };
  t.mock.method(globalThis, "fetch", respond);
  for (const token of SCRIPT_TOKENS) {
    answer = token;
    assert.deepEqual(await exchangeLinkPassword(ORIGIN, "script1", token, null, t.signal), { kind: "credential", token });
  }
  assert.deepEqual(sent, SCRIPT_TOKENS.map(token => "Bearer " + token));
  for (const token of NOT_SCRIPT_TOKENS) {
    answer = token;
    assert.deepEqual(await exchangeLinkPassword(ORIGIN, "script1", PRESENT_TOKEN, null, t.signal),
      { kind: "failed", reason: "password-exchange-refused" }, JSON.stringify(token));
  }
});

test("an account sends a proof and takes a credential of either length and refuses any other", async () => {
  let answer = PRESENT_TOKEN;
  const proofs: unknown[] = [];
  const invoke = createRelayAccountClient({ read: () => ACCOUNT, save() {}, erase() {} }, {
    parse: URL.parse, timeout: () => AbortSignal.timeout(1000),
    async request(_url, init) {
      if (init.method === "HEAD") return new Response(null, { headers: named });
      proofs.push(JSON.parse(String(init.body)));
      return Response.json({ id: "invite", token: answer, level: "owner" });
    }
  });
  for (const operation of ["exchange", "claim"] as const) {
    for (const token of SCRIPT_TOKENS) {
      answer = token;
      proofs.length = 0;
      assert.deepEqual(await invoke(ORIGIN, DEPLOYMENT, [operation, "script1", token]),
        { kind: "credential", id: "invite", token, level: "owner" });
      assert.deepEqual(proofs, [{ proof: token }]);
    }
    proofs.length = 0;
    for (const proof of NOT_SCRIPT_TOKENS) {
      assert.deepEqual(await invoke(ORIGIN, DEPLOYMENT, [operation, "script1", proof]),
        { kind: "failed", reason: "invalid" }, JSON.stringify(proof));
    }
    assert.deepEqual(proofs, [], "a malformed proof is never sent");
    for (const token of NOT_SCRIPT_TOKENS) {
      answer = token;
      assert.deepEqual(await invoke(ORIGIN, DEPLOYMENT, [operation, "script1", PRESENT_TOKEN]),
        { kind: "failed", reason: "refused" }, JSON.stringify(token));
    }
  }
});

test("sharing from the browser takes tokens of either length and refuses any other", async () => {
  async function share(owner: string, guest: string) {
    const shares = createBrowserShares({
      account: async () => ACCOUNT, eraseReplica: async () => true,
      journal: { list: async () => [], put: async () => {}, delete: async () => {} },
      request: async () => Response.json({ scriptId: "script1", owner: { token: owner }, guest: { token: guest } }, { headers: named })
    });
    return await shares.relay(() => HOST).create("creation", "a".repeat(64), new Uint8Array([1]), ORIGIN);
  }
  for (const guest of SCRIPT_TOKENS) {
    assert.deepEqual(await share(PRESENT_TOKEN, guest),
      { kind: "created", address: ORIGIN, deployment: DEPLOYMENT, scriptId: "script1", owner: PRESENT_TOKEN, guest });
  }
  for (const token of NOT_SCRIPT_TOKENS) {
    assert.deepEqual(await share(PRESENT_TOKEN, token), { kind: "failed" }, JSON.stringify(token));
    assert.deepEqual(await share(token, PRESENT_TOKEN), { kind: "failed" }, JSON.stringify(token));
  }
});

test("the owner command prints a link for a token of either length and refuses any other", async () => {
  async function issue(token: string): Promise<string[]> {
    const lines: string[] = [];
    await runOwnerCommand([ORIGIN, "issue", "script1", "guest", "Editor"], { SPLITPAGE_MANAGEMENT_SECRET: "secret" }, {
      fetch: async () => Response.json({ id: "invite", role: "guest", token }), stdout: line => { lines.push(line); }
    });
    return lines;
  }
  for (const token of SCRIPT_TOKENS) assert.deepEqual(await issue(token), [`${ORIGIN}/?join=script1#${token}`]);
  for (const token of NOT_SCRIPT_TOKENS) {
    await assert.rejects(issue(token), /Relay did not return an invitation token/, JSON.stringify(token));
  }
});

test("opening a link in the browser takes a token of either length, refuses any other and clears it from the address", () => {
  function open(fragment: string): { invitation: unknown; address: string } {
    const href = `${ORIGIN}/?join=script1#${fragment}`;
    let address = href;
    const invitation: unknown = runInNewContext(scrubInvitationFragment + "\nJSON.stringify(splitpageInvitation);", {
      URL, location: { href, search: "?join=script1" },
      history: { state: null, replaceState(_state: unknown, _title: string, next: string) { address = next; } }
    });
    return { invitation: JSON.parse(String(invitation)), address };
  }
  const address = `${ORIGIN}/?join=script1`;
  for (const token of SCRIPT_TOKENS) assert.deepEqual(open(token), { invitation: { script: "script1", token }, address });
  // why: URL parsing drops line breaks, which would turn those cases into another token.
  for (const token of NOT_SCRIPT_TOKENS.filter(value => value && !value.includes("\n"))) {
    assert.deepEqual(open(token), { invitation: false, address }, JSON.stringify(token));
  }
});
