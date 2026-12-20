import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { convertJoinHead, returningJoinCopy } from "../src/adapters/collab/native/convert-joins.ts";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { device: { type: "string" }, history: { type: "string", multiple: true } }
});
const [mode, source, destination] = positionals;
if (positionals.length !== 3 || !source || !destination ||
    !(mode === "upgrade" || (mode === "recover" && values.device && !values.history))) {
  throw new Error("Expected upgrade <source.yjs> <new-directory> [--history <snapshot>] [--device <old.yjs>] or recover <upgraded.yjs> <new-directory> --device <old.yjs>");
}

const read = path => Uint8Array.from(readFileSync(path));
const input = read(source), history = (values.history ?? []).map(read);
const device = values.device === undefined ? null : read(values.device);
const result = mode === "upgrade" ? convertJoinHead(input, history) : null;
const returning = device && returningJoinCopy(result?.state ?? input, device);

mkdirSync(destination, { mode: 0o700 });
function save(name, data) {
  const file = join(destination, name);
  writeFileSync(file, data, { flag: "wx", mode: 0o600, flush: true });
  if (!readFileSync(file).equals(Buffer.from(data))) throw new Error("Could not verify " + name);
}
if (result) {
  save("original.yjs", result.original);
  history.forEach((snapshot, index) => save("history-" + index + ".snapshot", snapshot));
}
if (device) save("device.yjs", device);
if (returning?.kind === "recover") save("recovery.splitpage", returning.file);
if (result) save("upgraded.yjs", result.state);
console.log(JSON.stringify({ upgraded: !!result, history: history.length, device: returning?.kind ?? "absent" }));
