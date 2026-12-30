import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ORIGIN, serverHarness } from "./server-harness.ts";

test("every relay address that takes JSON refuses a body it cannot use, and one that is too long", async t => {
  const kit = serverHarness(t);
  const run = kit.launch();
  const { scriptId, owner, guest } = await run.createScriptWithCredentials(randomUUID(), kit.seed());
  assert.ok(owner && guest);
  const script = `scripts/${scriptId}`;
  const browser = { headers: { Origin: ORIGIN } };
  const addresses: [path: string, method: string, token?: string | null, options?: { headers: Record<string, string> }][] = [
    ["purge", "POST"],
    [`${script}/invitations`, "POST"],
    [`${script}/password`, "PUT", owner.token],
    [`${script}/password-exchange`, "POST", guest.token, browser],
    [`${script}/sharing-people`, "PATCH", owner.token, browser],
    [`${script}/link`, "PUT", owner.token],
    [`${script}/permissions`, "PUT", owner.token],
    [`${script}/transfer-offer`, "PUT", owner.token],
    [`${script}/history/v1/1/name`, "PUT", owner.token],
    ["accounts", "POST"],
    ["accounts/enrol", "POST", null, browser]
  ];
  const bodies: [body: string, status: number][] = [
    ["", 400], ["{", 400], ["5", 400], ["[]", 400], ["{}", 400], [`"${"x".repeat(2046)}"`, 400], [`"${"x".repeat(2047)}"`, 413]
  ];
  for (const [path, method, token, options] of addresses) {
    const answers = [];
    for (const [body] of bodies) answers.push((await run.owner(path, { ...options, method, body }, token)).status);
    assert.deepEqual(answers, bodies.map(([, status]) => status), `${method} ${path}`);
  }
});
