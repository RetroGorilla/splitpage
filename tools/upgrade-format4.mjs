import { statSync } from "node:fs";
import { upgradeRelayScript } from "../collab-server/format4.ts";
import { upgradeNativeToFormat4 } from "../src/adapters/collab/format4/convert.ts";

const [, , directory, script] = process.argv;
if (!directory || !script) throw new Error("Usage: node tools/upgrade-format4.mjs <relay-directory> <script>");
if (!statSync(directory, { throwIfNoEntry: false })?.isDirectory()) throw new Error("Relay directory does not exist: " + directory);
console.log(upgradeRelayScript(directory, script, upgradeNativeToFormat4));
