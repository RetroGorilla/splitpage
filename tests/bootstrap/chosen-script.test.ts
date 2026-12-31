import "../../src/test/_dom.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { chooseForReload, chosenScript } from "../../src/bootstrap/wiring/ports/chosen-script.ts";

test("a script chosen before a reload is there for the whole of that load and gone from the next", () => {
  assert.equal(chooseForReload("relay/two"), true);
  assert.equal(sessionStorage.length, 1);
  assert.equal(chosenScript(), "relay/two");
  assert.equal(sessionStorage.length, 0);
  assert.equal(chosenScript(), "relay/two");
});
