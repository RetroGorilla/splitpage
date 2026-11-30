import assert from "node:assert/strict";
import { test } from "node:test";
import { readJoinDeployment } from "../../../../shared/join-http.ts";
import { createRelayAccountClient } from "../../../../shared/relay-account.ts";
import { requestJoinApproval } from "../../../../src/adapters/collab/native/join-approval.ts";
import { exchangeLinkPassword } from "../../../../src/adapters/collab/native/password-exchange.ts";

const origin = "https://relay.test";
const deployment = "deployment";
const token = "A".repeat(43);
const identity = () => new Response(null, { headers: { "Splitpage-Deployment": deployment } });
const result = (reason: string) => ({ kind: "failed", reason });
const failures = [0, 503, 404, 403];
const failure = (status: number) => {
  if (status === 0) throw new Error("transport failed");
  return new Response("unparseable", { status });
};

test("join deployment identity checks status before accepting the header", async () => {
  for (const status of failures) {
    const response = await readJoinDeployment(async () => failure(status));
    assert.equal(response.kind, status === 0 || status === 503 ? "temporary" : "refused");
  }
  assert.deepEqual(await readJoinDeployment(async () => identity()), { kind: "deployment", deployment });
  assert.deepEqual(await readJoinDeployment(async () => new Response(null, {
    headers: { "Splitpage-Deployment": "not/a/deployment" }
  })), { kind: "refused" });
});

test("account membership and both exchange forms classify transport, server and refusal outcomes", async () => {
  const account = { token: "ad_" + token, accountId: "account", deviceId: "device", displayName: "Reader" };
  const client = (status: number, check: "identity" | "operation", specific?: () => Response) => createRelayAccountClient({
    read: () => account, save() {}, erase() {}
  }, {
    parse: URL.parse, timeout: () => AbortSignal.timeout(5000),
    async request(url) {
      if (url.endsWith("/api/deployment")) return check === "identity" ? failure(status) : identity();
      return specific ? specific() : failure(status);
    }
  });
  for (const operation of [["membership", "script"], ["exchange", "script"], ["exchange", "script", token]] as const) {
    for (const status of failures) {
      const expected = status === 0 || status === 503 ? "unreachable" : "refused";
      assert.deepEqual(await client(status, "identity")(origin, deployment, operation), result(expected));
      const revoked = status === 403 && operation.length === 2;
      assert.deepEqual(await client(status, "operation")(origin, deployment, operation), result(revoked ? "revoked" : expected));
    }
  }
  assert.deepEqual(await client(0, "operation", () => Response.json({ level: "viewer" }))(origin, deployment, ["membership", "script"]),
    { kind: "member", level: "viewer" });
  assert.deepEqual(await client(0, "operation", () => Response.json({ reason: "not-member" }, { status: 403 }))(
    origin, deployment, ["membership", "script"]), { kind: "not-member" });
  assert.deepEqual(await client(0, "operation", () => Response.json({ id: "id", token, level: "viewer" }))(
    origin, deployment, ["exchange", "script", token]), { kind: "credential", id: "id", token, level: "viewer" });
});

test("password exchange keeps its specific outcomes and classifies generic failures", async t => {
  let respond: () => Response = () => identity();
  t.mock.method(globalThis, "fetch", async () => respond());
  const request = () => exchangeLinkPassword(origin, "script", token, "password", t.signal);
  for (const status of failures) {
    respond = () => failure(status);
    assert.deepEqual(await request(), result(status === 0 || status === 503 ? "relay-unreachable" : "access-removed"));
  }
  for (const [status, reason, body] of [
    [428, "password-required", {}], [401, "wrong-password", {}], [409, "password-changed", {}],
    [409, "awaiting-approval", { reason: "awaiting-approval" }], [429, "device-limit", { reason: "device-limit" }],
    [429, "password-rate-limited", {}]
  ] as const) {
    respond = () => Response.json(body, { status });
    assert.deepEqual(await request(), result(reason));
  }
  respond = () => Response.json({ token });
  assert.deepEqual(await request(), { kind: "credential", token });
});

test("approval submission and polling distinguish refusals and temporary errors", async t => {
  const schedule = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", (callback: () => void) => schedule(callback, 0));
  let submit: () => Response = () => identity();
  let poll: () => Response = () => identity();
  t.mock.method(globalThis, "fetch", async (url: URL) => url.pathname.endsWith("/join-status") ? poll() : submit());
  let waiting = 0;
  const request = () => requestJoinApproval(origin, "script", token, { token, displayName: "Reader", waiting() { waiting++; } },
    "password", t.signal);
  for (const status of failures) {
    submit = () => failure(status);
    const expected = result(status === 0 || status === 503 ? "relay-unreachable" : "access-removed");
    assert.deepEqual(await request(), expected);
    submit = () => Response.json({ status: "awaiting-approval" }, { status: 202 });
    poll = () => failure(status);
    assert.deepEqual(await request(), expected);
  }
  for (const [status, reason, body] of [
    [428, "password-required", {}], [401, "wrong-password", {}], [409, "password-changed", {}],
    [429, "request-limit", { reason: "request-limit" }], [429, "password-rate-limited", {}]
  ] as const) {
    submit = () => Response.json(body, { status });
    assert.deepEqual(await request(), result(reason));
  }
  submit = () => Response.json({ status: "awaiting-approval" }, { status: 202 });
  for (const status of ["declined", "expired", "approved"]) {
    poll = () => Response.json({ status });
    assert.deepEqual(await request(), status === "approved" ? { kind: "credential", token } : result(status));
  }
  assert.equal(waiting, 7);
});
