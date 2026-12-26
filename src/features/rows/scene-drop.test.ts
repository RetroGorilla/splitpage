import "../../test/_dom.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { harness } from "../../../tests/application/session-fakes.ts";
import { sceneControlsPorts } from "../../../tests/features/rows/scene-ports.ts";
import { mountSceneControls } from "./scene-controls.ts";

test("reset clears leftover scene markers in both views even without a current drag", () => {
  document.body.innerHTML = '<div id="rows"></div><div id="writer"></div>';
  const controls = mountSceneControls(window, sceneControlsPorts(harness().session));
  try {
    document.body.innerHTML = '<div id="rows"><header class="section-header section-drop-before"></header>' +
      '<div class="row section-drop-after"></div></div>' +
      '<div id="writer" hidden><header class="section-header section-drop-before"></header></div>';
    controls.reset();
    assert.equal(document.querySelector(".section-drop-before, .section-drop-after"), null);
  } finally { controls.dispose(); }
});
