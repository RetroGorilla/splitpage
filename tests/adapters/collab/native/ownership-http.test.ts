import assert from "node:assert/strict";
import { test } from "node:test";
import { ownerOwnershipHttp } from "../../../../src/adapters/collab/native/ownership-http.ts";
import type { TransferOffer } from "../../../../shared/collaboration-ownership.ts";

const offer: TransferOffer = {
  id: "offer", scriptId: "script", from: { accountId: "from", displayName: "Sam" },
  to: { accountId: "to", displayName: "Sam" }, createdAt: 1, expiresAt: 2, status: "pending"
};

function requests(...responses: Response[]) {
  const calls: [string, string | undefined, unknown][] = [];
  const lifetime = new AbortController();
  const http = ownerOwnershipHttp("https://relay.example", "script", "owner-proof", lifetime.signal, async (input, init) => {
    assert.equal(new URL(String(input)).origin, "https://relay.example");
    assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer owner-proof");
    assert.equal(init?.redirect, "error");
    assert.equal(init?.credentials, "omit");
    calls.push([new URL(String(input)).pathname, init?.method, init?.body ? JSON.parse(String(init.body)) : null]);
    const response = responses.shift();
    assert.ok(response, "unexpected request");
    return response;
  });
  return { http, calls };
}

test("owner reads the restore switch and writes only its field, leaving naming untouched", async () => {
  const { http, calls } = requests(Response.json({ editorsCanName: true, editorsCanRestore: false }),
    new Response(null, { status: 204 }), Response.json({ editorsCanName: true }), new Response(null, { status: 409 }));
  assert.equal(await http.permissions(), false);
  await http.setRestorePermission(true);
  assert.equal(await http.permissions(), null);
  await assert.rejects(http.setRestorePermission(false));
  assert.deepEqual(calls, [
    ["/api/scripts/script/permissions", "GET", null], ["/api/scripts/script/permissions", "PUT", { editorsCanRestore: true }],
    ["/api/scripts/script/permissions", "GET", null], ["/api/scripts/script/permissions", "PUT", { editorsCanRestore: false }]
  ]);
});

test("owner reads and creates an offer, or gets no offer or an unsupported route", async () => {
  const { http, calls } = requests(Response.json({ offer: null }), Response.json({ offer }, { status: 201 }),
    Response.json({ offer: { ...offer, status: "expired" } }), new Response("Not found", { status: 404 }));
  assert.equal(await http.outgoing(), null);
  assert.deepEqual(await http.offer("to"), { offer });
  assert.deepEqual(await http.outgoing(), { ...offer, status: "expired" });
  assert.equal(await http.outgoing(), undefined);
  assert.deepEqual(calls.map(([, method, body]) => [method, body]), [["GET", null], ["PUT", { accountId: "to" }], ["GET", null], ["GET", null]]);
  assert.ok(calls.every(([path]) => path === "/api/scripts/script/transfer-offer"));
});

test("offer creation preserves refusal reasons and rejects a reply for a different script", async () => {
  const reasons = ["not-claimed", "self-transfer", "unknown-account"];
  const { http } = requests(...reasons.map(reason => Response.json({ reason }, { status: 409 })),
    new Response(null, { status: 409 }), new Response(null, { status: 403 }), Response.json({ offer: { ...offer, scriptId: "other" } }));
  for (const reason of reasons) assert.deepEqual(await http.offer("to"), { reason });
  assert.deepEqual(await http.offer("to"), { reason: "unavailable" });
  await assert.rejects(http.offer("to"));
  await assert.rejects(http.outgoing(), /Invalid ownership offer/);
});

test("cancel distinguishes success, an already closed offer and refusal", async () => {
  const { http, calls } = requests(...[204, 404, 403, 409].map(status => new Response(null, { status })));
  assert.equal(await http.cancel(), true);
  assert.equal(await http.cancel(), false);
  await assert.rejects(http.cancel());
  await assert.rejects(http.cancel());
  assert.ok(calls.every(([path, method, body]) => path === "/api/scripts/script/transfer-offer" && method === "DELETE" && body === null));
});
