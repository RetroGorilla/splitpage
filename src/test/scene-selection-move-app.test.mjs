import { bootApp, closeApp } from "./_app-boot.mjs";
import { after } from "node:test";
import { appSceneSelectionMoveTests } from "./_scene-selection-move.mjs";

await bootApp();
after(closeApp);

await appSceneSelectionMoveTests("Format 4 solo", "scene-move-", ["r1", "r2", "r4", "r3"], true);
