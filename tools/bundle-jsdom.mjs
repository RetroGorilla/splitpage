import { buildSync } from "esbuild";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { REPO } from "./source-scan.mjs";

const WORKER = "./xhr-sync-worker.js";
const WORKER_LOOKUP = `require.resolve("${WORKER}")`;

export function withWorkerPath(code, workerPath) {
  const parts = code.split(WORKER_LOOKUP);
  if (parts.length !== 2) throw new Error(`bundle-jsdom: expected ${WORKER_LOOKUP} once in jsdom, found it ${parts.length - 1} times; check how this jsdom version finds its worker`);
  return parts.join(JSON.stringify(workerPath));
}

export function buildJsdom(repo = REPO) {
  const require = createRequire(join(repo, "package.json"));
  const built = buildSync({
    absWorkingDir: repo,
    entryPoints: [require.resolve("jsdom")],
    outfile: "jsdom.cjs",
    bundle: true,
    write: false,
    metafile: true,
    platform: "node",
    format: "cjs",
    target: `node${process.versions.node}`,
    // why: Node's require applies "module-sync"; esbuild's default "module" would pick other files.
    conditions: ["module-sync"],
    external: [WORKER],
    keepNames: true,
    logLevel: "error"
  });
  return {
    code: withWorkerPath(built.outputFiles[0].text, require.resolve("jsdom/lib/jsdom/living/xhr/xhr-sync-worker.js")),
    inputs: Object.keys(built.metafile.inputs)
  };
}

export function bundleJsdom(repo = REPO) {
  const { code } = buildJsdom(repo);
  const { version } = JSON.parse(readFileSync(join(repo, "node_modules", "jsdom", "package.json"), "utf8"));
  const folder = join(repo, "node_modules", ".cache", "splitpage-tests");
  const file = join(folder, `jsdom-${version}-${createHash("sha256").update(code).digest("hex").slice(0, 16)}.cjs`);
  // why: the name comes from a fresh build, but a file left by an earlier run may be cut short or edited.
  if (existsSync(file) && readFileSync(file, "utf8") === code) return file;
  mkdirSync(folder, { recursive: true });
  const partial = `${file}.${process.pid}`;
  writeFileSync(partial, code);
  renameSync(partial, file);
  return file;
}

export function testLoaderArgs(repo = REPO) {
  const loader = new URL("./test-loader.mjs", import.meta.url);
  loader.searchParams.set("jsdom", pathToFileURL(bundleJsdom(repo)).href);
  return [`--import=${loader.href}`];
}
