import assert from "node:assert/strict";
import { test } from "node:test";
import { readInviteLinkToken } from "../../../../src/adapters/collab/native/invite-link-http.ts";

const MEMBER = "a".repeat(43), LINK = "b".repeat(43);
const blocked = () => Promise.reject(new TypeError("Failed to fetch"));

function read(answer: (method: string) => Promise<Response>, signal = new AbortController().signal) {
  const requests: [string, string, string | null][] = [];
  const request: typeof fetch = (input, init) => {
    const method = init?.method ?? "GET";
    requests.push([method, String(input), new Headers(init?.headers).get("Authorization")]);
    return answer(method);
  };
  return { requests, result: readInviteLinkToken("https://relay.example", "script1", MEMBER, signal, request) };
}

test("the link read sends the member credential and returns the relay's current link token", async () => {
  const { requests, result } = read(async () => Response.json({ token: LINK }));
  assert.equal(await result, LINK);
  assert.deepEqual(requests, [["GET", "https://relay.example/api/scripts/script1/link", "Bearer " + MEMBER]]);
});

for (const [label, answer] of [
  ["a relay without a readable link", async () => new Response(null, { status: 404 })],
  ["an older relay", async () => new Response(null, { status: 401 })],
  ["a relay that answers with plain text", async () => new Response("Welcome to Hocuspocus!")],
  ["an older relay whose preflight the browser blocks",
    (method: string) => method === "HEAD" ? Promise.resolve(new Response(null, { status: 204 })) : blocked()]
] as const) {
  test("the link read reports no link for " + label, async () => {
    assert.equal(await read(answer).result, null);
  });
}

test("the link read fails for a refusal, a malformed token, an unreachable relay and a cancelled read", async () => {
  await assert.rejects(read(async () => Response.json(null, { status: 403 })).result, /refused/);
  for (const data of [null, {}, { token: "short" }, { token: LINK + "\n" }]) {
    await assert.rejects(read(async () => Response.json(data)).result, /Invalid relay invitation/);
  }
  const offline = read(blocked);
  await assert.rejects(offline.result, /Failed to fetch/);
  assert.deepEqual(offline.requests.map(([method]) => method), ["GET", "HEAD"]);
  const cancelled = read(blocked, AbortSignal.abort(new Error("left")));
  await assert.rejects(cancelled.result, /left/);
  assert.equal(cancelled.requests.length, 1);
});
