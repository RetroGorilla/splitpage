import "./_legacy-solo.mjs";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { after } from "node:test";
import { appSceneSelectionMoveTests } from "./_scene-selection-move.mjs";

await bootApp();
after(closeApp);

await appSceneSelectionMoveTests("Legacy solo", "scene-move-legacy-", ["r1", "r2", "r3", "r4"], false);
