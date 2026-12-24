import { bootApp, closeApp } from "./_app-boot.mjs";
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { adoptReplacement, currentDocument, projectedSession } from "../bootstrap/wiring/session-owner.ts";
import { activeBackend } from "../bootstrap/wiring/shared-session.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc");

await bootApp();
after(closeApp);

const OPENS = 6;

function script(n) {
  return migrateRows({
    schema: 5, title: "Script " + n, docId: "d" + String(n).repeat(32),
    rows: [{ id: "r" + n, type: "beat", audioText: "Words of script " + n, visualText: "A picture" }]
  });
}

async function collect() {
  for (let round = 0; round < 5; round++) {
    await new Promise(resolve => setTimeout(resolve, 0));
    gc();
  }
}

function open(n) {
  adoptReplacement(script(n));
  assert.equal(projectedSession(), true, "script " + n + " opened on the Format 4 editor");
  assert.equal(currentDocument().title, "Script " + n);
  return new WeakRef(activeBackend());
}

test("opening one script after another leaves no earlier session held", async () => {
  const earlier = [];
  for (let n = 1; n <= OPENS; n++) earlier.push(open(n));
  await collect();
  const current = earlier.pop();
  assert.equal(current.deref(), activeBackend(), "the control: the session on screen is held");
  assert.equal(earlier.filter(ref => ref.deref() !== undefined).length, 0, "earlier sessions still held, of " + earlier.length);
});
