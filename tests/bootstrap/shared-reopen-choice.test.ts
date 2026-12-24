import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseScriptToReopen } from "../../src/bootstrap/wiring/ports/shared-scripts.ts";

const entry = (script: string, at: number) =>
  ({ deployment: "relay", script, title: script, at, relayUrl: "wss://relay.example/" });
const newer = entry("newer", 2);
const older = entry("older", 1);

for (const [name, remembered, held, expected] of [
  ["a tab reopens its own script, not the latest one", "relay/older", ["relay/newer"], older],
  ["a duplicated tab asks for the same script, so it is told it is already open", "relay/older", ["relay/older"], older],
  ["a new tab takes the latest script", null, [], newer],
  ["a new tab passes over a script another tab holds", null, ["relay/newer"], older],
  ["a new tab opens nothing when every script is held", null, ["relay/newer", "relay/older"], undefined],
  ["a tab whose script has left this device takes a free one", "relay/gone", ["relay/newer"], older]
] as const) {
  test(name, () => {
    assert.equal(chooseScriptToReopen([newer, older], remembered, new Set<string>(held)), expected);
  });
}
