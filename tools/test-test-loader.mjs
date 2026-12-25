import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { buildJsdom, bundleJsdom, testLoaderArgs, withWorkerPath } from "./bundle-jsdom.mjs";
import { REPO } from "./source-scan.mjs";
import { check, eq, finish, tempRepo } from "./checks.mjs";

const require = createRequire(import.meta.url);
const loader = testLoaderArgs();
mkdirSync(join(REPO, "node_modules", ".cache"), { recursive: true });
const work = mkdtempSync(join(REPO, "node_modules", ".cache", "splitpage-loader-"));

function run(name, source, args) {
  const file = join(work, name);
  writeFileSync(file, source);
  const result = spawnSync(process.execPath, [...args, file], { cwd: REPO, encoding: "utf8" });
  return { ok: result.status === 0, out: result.stdout, err: result.stderr };
}

function both(name, source) {
  const stock = run(name, source, []);
  const loaded = run(name, source, loader);
  check(`${name}: stock Node runs it`, stock.ok, stock.err);
  check(`${name}: the test loader runs it`, loaded.ok, loaded.err);
  const at = [...stock.out].findIndex((char, index) => char !== loaded.out[index]);
  check(`${name}: both print the same`, stock.out !== "" && loaded.out === stock.out, `at ${at}: stock ${stock.out.slice(Math.max(0, at - 80), at + 120)} | loader ${loaded.out.slice(Math.max(0, at - 80), at + 120)}`);
  return stock.out;
}

console.log("\nthe jsdom bundle:\n");

const { inputs } = buildJsdom();
const loadedBefore = new Set(Object.keys(require.cache));
const stockApi = require("jsdom");
const nodeLoads = Object.keys(require.cache).filter((file) => !loadedBefore.has(file));
const bundled = new Set(inputs);
const missing = nodeLoads.map((file) => relative(REPO, file).replaceAll("\\", "/")).filter((file) => !bundled.has(file));
check("Node's own require loads hundreds of files for jsdom", nodeLoads.length > 500, nodeLoads.length);
eq("and the bundle holds every one of them, the same file each", missing, []);
eq("the bundle exports what jsdom exports", Object.keys(require(bundleJsdom())), Object.keys(stockApi));
eq("building it again gives the same file", bundleJsdom(), bundleJsdom());
for (const [label, code] of [["no worker lookup", "x"], ["two worker lookups", 'require.resolve("./xhr-sync-worker.js");require.resolve("./xhr-sync-worker.js")']]) {
  let refused = null;
  try { withWorkerPath(code, "/w.js"); } catch (error) { refused = error.message; }
  check(`a jsdom with ${label} is refused`, !!refused?.includes("xhr-sync-worker"), refused);
}

console.log("\na stale or wrong bundle:\n");

try {
  const fake = tempRepo(work, {
    "package.json": "{}",
    "node_modules/jsdom/package.json": JSON.stringify({ name: "jsdom", version: "1.0.0", main: "lib/api.js" }),
    "node_modules/jsdom/lib/api.js": 'exports.made = "first"; exports.worker = require.resolve("./xhr-sync-worker.js");\n',
    "node_modules/jsdom/lib/jsdom/living/xhr/xhr-sync-worker.js": ""
  });
  const first = bundleJsdom(fake);
  eq("the bundle holds the installed code", require(first).made, "first");
  writeFileSync(first, 'exports.made = "tampered";\n');
  eq("a damaged bundle is written again under the same name", [bundleJsdom(fake) === first, readFileSync(first, "utf8").includes('"first"')], [true, true]);
  writeFileSync(join(fake, "node_modules/jsdom/lib/api.js"), 'exports.made = "second"; exports.worker = require.resolve("./xhr-sync-worker.js");\n');
  const second = bundleJsdom(fake);
  eq("changed jsdom code gives a new bundle even at the same version", [second !== first, require(second).made], [true, "second"]);
  writeFileSync(join(fake, "node_modules/jsdom/package.json"), JSON.stringify({ name: "jsdom", version: "2.0.0", main: "lib/api.js" }));
  check("a new jsdom version gives a bundle named after it", basename(bundleJsdom(fake)).startsWith("jsdom-2.0.0-"), bundleJsdom(fake));

  const loaderFile = new URL("./test-loader.mjs", import.meta.url).href;
  const gone = join(work, `jsdom-${require("jsdom/package.json").version}-gone.cjs`);
  for (const [label, url] of [["another version's bundle", pathToFileURL(second).href], ["a missing bundle", pathToFileURL(gone).href], ["no bundle", null]]) {
    const refused = run("refused.mjs", 'console.log("ran");\n', [`--import=${loaderFile}${url ? `?jsdom=${encodeURIComponent(url)}` : ""}`]);
    check(`${label} stops the test process before it runs anything`, !refused.ok && refused.out === "" && refused.err.includes("is not a bundle of the installed jsdom"), refused.out + refused.err);
  }

  console.log("\nthe same page under stock jsdom and the bundle:\n");

  const page = both("page.mjs", `
import { JSDOM, VirtualConsole } from "jsdom";
const seen = [];
const virtualConsole = new VirtualConsole();
virtualConsole.on("jsdomError", (error) => seen.push(error.type + ":" + error.message));
const dom = new JSDOM("<!doctype html><style>.a > b { color: red } .hide { display: none }</style><div class='a hide'><b id=x>One</b><b>Two</b></div><form><input name=q required></form><script>window.ran = 1; throw new Error('boom')</script>", { url: "https://splitpage.test/", runScripts: "dangerously", virtualConsole });
const { window } = dom;
const { document } = window;
const records = [];
new window.MutationObserver((list) => records.push(...list.map((r) => r.type + ":" + r.target.nodeName))).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
document.querySelector("#x").className = "k";
document.querySelector("#x").textContent = "Changed";
document.body.append(document.createElement("section"));
await Promise.resolve();
const names = Object.getOwnPropertyNames(window).sort();
const range = document.createRange();
range.selectNodeContents(document.querySelector(".a"));
let refused; try { document.querySelector("::bad("); } catch (error) { refused = error.name + ":" + error.message; }
console.log(JSON.stringify({ html: dom.serialize(), ran: window.ran, seen, records, names, text: range.toString(), refused, valid: document.querySelector("form").checkValidity(), color: window.getComputedStyle(document.querySelector("#x")).color, shown: window.getComputedStyle(document.querySelector(".a")).display, functions: names.map((name) => Object.getOwnPropertyDescriptor(window, name).value).filter((value) => typeof value === "function").map((value) => value.name + "/" + value.length), parsed: new window.DOMParser().parseFromString("<p>a", "text/html").body.innerHTML }));
`);
  check("the page did real work", page.includes("rgb(255, 0, 0)") && page.includes("boom") && page.includes("characterData") === false && page.includes("childList:B"), page.slice(-600));

  both("xhr.mjs", `
import { JSDOM } from "jsdom";
const { window } = new JSDOM("", { url: "https://splitpage.test/" });
const xhr = new window.XMLHttpRequest();
xhr.open("GET", "data:text/plain,hello", false);
xhr.send();
console.log(xhr.status, xhr.responseText);
`);

  console.log("\nresolving relative files:\n");

  writeFileSync(join(work, "leaf.mjs"), "export const url = import.meta.url; globalThis.count = (globalThis.count ?? 0) + 1;\n");
  both("resolve.mjs", `
import { url } from "./leaf.mjs";
const again = await import("./leaf.mjs");
const queried = await import("./leaf.mjs?copy=1.mjs");
const absolute = await import(url);
const failures = [];
for (const missing of ["./gone.mjs", "./gone.ts", "./leaf", "not-a-package"]) {
  try { await import(missing); failures.push(null); } catch (error) { failures.push(error.code + ":" + error.message); }
}
console.log(JSON.stringify({ url, same: again.url === url && absolute === again, queried: queried.url, count: globalThis.count, failures }));
`);

  const probe = join(REPO, ".test-loader-probe");
  check("the repository probe folder is free", !existsSync(probe));
  mkdirSync(probe);
  try {
    writeFileSync(join(probe, "leaf.ts"), "export const url: string = import.meta.url;\n");
    writeFileSync(join(probe, "leaf.mjs"), "export const url = import.meta.url;\n");
    writeFileSync(join(probe, "main.mjs"), `
const failures = [];
for (const name of ["./gone.mjs", "./gone.ts"]) {
  try { await import(name); } catch (error) { failures.push(error.code + ":" + error.message); }
}
console.log(JSON.stringify({ ts: (await import("./leaf.ts")).url, mjs: (await import("./leaf.mjs")).url, failures }));
`);
    both("repository.mjs", `await import(${JSON.stringify(pathToFileURL(join(probe, "main.mjs")).href)});`);
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

finish("test loader checks");
