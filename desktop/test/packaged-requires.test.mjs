import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { desktopHandoffScheme } from "../../shared/shared-script.ts";

const desktop = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const builderConfig = fs.readFileSync(path.join(desktop, "electron-builder.yml"), "utf8");
const config = parse(builderConfig);
const { files } = config;

const releaseScheme = desktopHandoffScheme(true, config.productName);
const devScheme = desktopHandoffScheme(true, "Splitpage 4.1 Dev Build");
assert.equal(releaseScheme, "splitpage");
assert.equal(devScheme, "splitpage-dev");
assert.deepEqual(config.mac.protocols[0].schemes, [releaseScheme]);
assert.deepEqual(config.linux.protocols[0].schemes, [releaseScheme]);
assert.equal(config.protocols, undefined);
assert.equal(config.win.protocols, undefined);
assert.ok(config.linux.icon, "electron-builder.yml must name a Linux icon, or electron-builder picks build/icon.ico and refuses it");
const linuxIcon = fs.readFileSync(path.join(desktop, config.linux.icon));
assert.equal(linuxIcon.toString("latin1", 0, 8), "\x89PNG\r\n\x1a\n");
assert.ok(linuxIcon.readUInt32BE(16) >= 512 && linuxIcon.readUInt32BE(20) >= 512, "the Linux icon must be at least 512x512");
assert.equal(linuxIcon[25], 6, "the Linux icon must keep its transparent corners (RGBA)");
const installer = fs.readFileSync(path.join(desktop, config.nsis.include), "utf8").replaceAll("\r\n", "\n");
assert.ok(installer.includes([
  `!if "\${PRODUCT_NAME}" == "${config.productName}"`,
  `  !define SPLITPAGE_HANDOFF_SCHEME "${releaseScheme}"`,
  "!else",
  `  !define SPLITPAGE_HANDOFF_SCHEME "${devScheme}"`,
  "!endif"
].join("\n")));
const protocolRegistryKeys = [...installer.matchAll(/\b(?:WriteRegStr|ReadRegStr|DeleteRegKey)\b[^\n]*"(Software\\Classes\\[^"\n]+)"/g)].map((match) => match[1]);
assert.equal(protocolRegistryKeys.length, 5);
assert.ok(protocolRegistryKeys.every(key => key.startsWith("Software\\Classes\\${SPLITPAGE_HANDOFF_SCHEME}")));
assert.ok(Array.isArray(files), "electron-builder.yml must list its packaged files");
const packaged = new Set(files.filter(file => typeof file === "string"));
const optional = ["relay-owner.ts", "relay-setup-window.ts", "relay-account-store.ts"];
const collaborationStage = files.filter(file => typeof file === "object");
assert.deepEqual(collaborationStage, [{ from: ".stage/desktop-code", to: ".", filter: ["*.ts", "collaboration.json"] }]);
const stagedScript = fs.readFileSync(path.join(desktop, "stage.mjs"), "utf8");
let checked = 0;
let sharedChecked = 0;

for (const file of [...packaged, ...optional]) {
  assert.ok(fs.existsSync(path.join(desktop, file)), `electron-builder.yml lists ${file}, which does not exist`);
  if (!/\.(?:ts|js)$/.test(file)) continue;
  const source = fs.readFileSync(path.join(desktop, file), "utf8");
  for (const match of source.matchAll(/\brequire\(\s*["'`](\.[^"'`]+)["'`]\s*\)/g)) {
    checked++;
    assert.ok(
      packaged.has(path.posix.normalize(match[1])) || (file === "main.ts" && optional.includes(path.posix.normalize(match[1]))),
      `${file} requires ${match[1]}, which is not in app.asar. List it in electron-builder.yml, or load shared code through SHARED_ROOT in main.ts.`
    );
  }
  for (const match of source.matchAll(/\brequire\(\s*path\.(?:join|resolve)\([^)]*\)\s*\)/g)) {
    assert.ok(!match[0].includes(".."), `${file} builds a require path that leaves app.asar: ${match[0]}. Load shared code through SHARED_ROOT in main.ts.`);
  }
  for (const match of source.matchAll(/\brequire\(\s*path\.join\(\s*SHARED_ROOT,\s*["'`]([^"'`]+)["'`]\s*\)\s*\)/g)) {
    sharedChecked++;
    assert.ok(stagedScript.includes(`"${match[1]}"`), `${file} loads shared/${match[1]}, which desktop/stage.mjs does not stage for packaged builds.`);
  }
}

assert.ok(sharedChecked > 0, "no SHARED_ROOT requires found; the pattern in this test no longer matches the source");

assert.ok(checked > 0, "no relative requires found; the pattern in this test no longer matches the source");
console.log(`packaged-requires: ${checked} relative requires stay inside app.asar`);
