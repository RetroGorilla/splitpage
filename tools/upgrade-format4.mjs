import { upgradeRelayScript } from "../collab-server/format4.ts";
import { upgradeNativeToFormat4 } from "../src/adapters/collab/format4/convert.ts";

const [, , directory, script] = process.argv;
if (!directory || !script) throw new Error("Usage: node tools/upgrade-format4.mjs <relay-directory> <script>");
console.log(upgradeRelayScript(directory, script, upgradeNativeToFormat4));
