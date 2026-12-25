import "./_legacy-solo.mjs";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { after } from "node:test";
import { appSceneSelectionMoveTests } from "./_scene-selection-move.mjs";

window.Element.prototype.scrollBy = function () {};
window.Element.prototype.scrollIntoView = function () {};
await bootApp();
after(closeApp);

await appSceneSelectionMoveTests("Legacy solo", "scene-move-legacy-");
