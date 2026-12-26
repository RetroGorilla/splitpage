import "../../test/_dom.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { launcherShown } from "./overlays.ts";

test("the launcher follows the current backdrop through closing and remounting", () => {
  document.body.innerHTML = '<div id="cmdk" class="cmdk-backdrop" hidden></div>';
  const launcher = document.getElementById("cmdk");
  assert.ok(launcher);
  assert.equal(launcherShown(), false);
  launcher.hidden = false;
  assert.equal(launcherShown(), true);
  launcher.hidden = true;
  assert.equal(launcherShown(), false);
  launcher.replaceWith(launcher.cloneNode());
  document.getElementById("cmdk")?.removeAttribute("hidden");
  assert.equal(launcherShown(), true);
});
