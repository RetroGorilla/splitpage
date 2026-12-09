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

for (const [label, membership, guestStatus, passwordStatus, expected] of cases) {
  test("checking the link for " + label + " keeps who can name versions", async () => {
    const manage = createBrowserOwnerSharing(relay(guestStatus, passwordStatus));
    assert.deepEqual(await manage("check-link", "dep/script1", ORIGIN, membership), expected);
  });
}
