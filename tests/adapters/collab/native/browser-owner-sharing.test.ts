import assert from "node:assert/strict";
import { test } from "node:test";
import { createBrowserOwnerSharing } from "../../../../src/adapters/collab/native/browser-owner-sharing.ts";
import type { NativeMembershipRecord } from "../../../../shared/native-replica.d.ts";

const TOKEN = "a".repeat(43);
const GUEST = "b".repeat(43);
const ORIGIN = "https://relay.example";

function relay(guestStatus: number, passwordStatus: number): typeof fetch {
  return async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/link")) return new Response(null, { status: guestStatus, headers: { "Splitpage-Deployment": "dep" } });
    if (url.pathname.endsWith("/password")) {
      return passwordStatus === 200 ? Response.json({ required: true }) : new Response(null, { status: passwordStatus });
    }
    return new Response(null, { status: 404 });
  };
}

const cases: [string, NativeMembershipRecord, number, number, NativeMembershipRecord][] = [
  ["an owner without a guest link", { role: "owner", token: TOKEN, editorsCanName: true }, 200, 200,
    { role: "owner", token: TOKEN, editorsCanName: true, linkPasswordRequired: true }],
  ["an owner whose guest link was revoked", { role: "owner", token: TOKEN, guestLinkToken: GUEST, editorsCanName: false }, 403, 200,
    { role: "owner", token: TOKEN, editorsCanName: false, linkPasswordRequired: true }],
  ["an owner on a relay without link passwords",
    { role: "owner", token: TOKEN, guestLinkToken: GUEST, linkPasswordRequired: true, editorsCanName: true }, 403, 404,
    { role: "owner", token: TOKEN, editorsCanName: true }]
];

test("a link check still succeeds when the relay never stores, refuses or fails the link registration", async () => {
  const membership = { role: "owner", token: TOKEN, guestLinkToken: GUEST } as const;
  for (const answer of [() => new Promise<Response>(() => {}), () => Promise.reject(new TypeError("Failed to fetch")),
    () => Promise.resolve(new Response(null, { status: 401 }))]) {
    for (const [status, expected] of [[204, membership], [202, membership], [428, { ...membership, linkPasswordRequired: true }]] as const) {
      const puts: unknown[] = [];
      const manage = createBrowserOwnerSharing((input, init) => {
        if (init?.method !== "PUT") return relay(status, 200)(input, init);
        puts.push([new Headers(init.headers).get("Authorization"), init.body]);
        return answer();
      });
      assert.deepEqual(await manage("check-link", "dep/script1", ORIGIN, membership), expected);
      assert.deepEqual(puts, [["Bearer " + TOKEN, JSON.stringify({ token: GUEST })]]);
    }
  }
});

for (const [label, membership, guestStatus, passwordStatus, expected] of cases) {
  test("checking the link for " + label + " keeps who can name versions", async () => {
    const manage = createBrowserOwnerSharing(relay(guestStatus, passwordStatus));
    assert.deepEqual(await manage("check-link", "dep/script1", ORIGIN, membership), expected);
  });
}
