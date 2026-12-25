import { join, relative } from "node:path";
import { existsSync } from "node:fs";
import ts from "typescript";
import { BRAND_PRODUCER, brandForgeries } from "./brand-casts.mjs";
import { REPO, listRepoFiles } from "./source-scan.mjs";
import { isMain } from "./main-module.mjs";
import { openCache } from "./typecheck-cache.mjs";

export const CONFIGS = ["tsconfig.core.json", "tsconfig.web.json", "tsconfig.test.json", "tsconfig.desktop.json", "collab-server/tsconfig.json"];

const NO_INPUTS = 18003;
const TS_FILE = /\.(?:ts|mts|cts)$/;

const host = {
  getCanonicalFileName: (f) => f,
  getCurrentDirectory: () => REPO,
  getNewLine: () => "\n"
};

const format = (diagnostics) => (process.stderr.isTTY ? ts.formatDiagnosticsWithColorAndContext : ts.formatDiagnostics)(diagnostics, host);

function parseConfig(path) {
  const diagnostics = [];
  const parsed = ts.getParsedCommandLineOfConfigFile(path, {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (d) => diagnostics.push(d)
  });
  if (parsed) diagnostics.push(...parsed.errors.filter((d) => d.code !== NO_INPUTS));
  return { parsed, diagnostics };
}

function staleErrors(program, stale) {
  const found = [];
  const broken = new Set();
  for (const sf of stale) {
    const errors = ts.getPreEmitDiagnostics(program, sf);
    if (errors.length) broken.add(sf);
    for (const error of errors) if (error.file) broken.add(error.file);
    found.push(...errors);
  }
  if (stale.length === 0) found.push(...program.getOptionsDiagnostics(), ...program.getGlobalDiagnostics());
  return { errors: ts.sortAndDeduplicateDiagnostics(found), broken };
}

export function typecheck({ repo = REPO, configs = CONFIGS, files = listRepoFiles(repo), cache = null, print = console.log, printError = console.error } = {}) {
  let failed = false;
  const covered = new Map();
  const forgeries = new Set();
  for (const name of configs) {
    const path = join(repo, name);
    if (!existsSync(path)) { failed = true; printError(`typecheck: ${name} is missing`); continue; }
    const { parsed, diagnostics } = parseConfig(path);
    if (diagnostics.length || !parsed) {
      failed = true;
      printError(format(diagnostics));
      continue;
    }
    const own = parsed.fileNames.filter((f) => TS_FILE.test(f)).map((f) => relative(repo, f).split("\\").join("/"));
    for (const f of own) covered.set(f, [...(covered.get(f) ?? []), name]);
    if (own.length === 0) { print(`typecheck: ${name}: no files yet`); continue; }
    const known = cache?.config(name, parsed.options, parsed.fileNames);
    if (known?.unchanged()) { print(`typecheck: ${name}: ${own.length} files, no errors (nothing changed since the last check)`); continue; }
    const program = ts.createProgram({ rootNames: parsed.fileNames, options: parsed.options, projectReferences: parsed.projectReferences });
    const stale = known ? known.stale(program) : null;
    const { errors, broken } = stale ? staleErrors(program, stale) : { errors: ts.getPreEmitDiagnostics(program), broken: new Set() };
    if (errors.length) {
      failed = true;
      printError(format(errors));
      printError(`typecheck: ${name}: ${errors.length} errors in ${own.length} files`);
    } else {
      print(`typecheck: ${name}: ${own.length} files, no errors${stale ? ` (${stale.length} of ${program.getSourceFiles().length} sources checked, the rest unchanged)` : ""}`);
    }
    const checked = stale && new Set(stale.map((sf) => relative(repo, sf.fileName).split("\\").join("/")));
    for (const f of brandForgeries(program, repo, new Set(checked ? own.filter((path) => checked.has(path)) : own))) {
      const line = `typecheck: ${f.path}:${f.line}: ${f.what}; only ${BRAND_PRODUCER} produces a validated document`;
      failed = true;
      broken.add(program.getSourceFile(join(repo, f.path)));
      if (!forgeries.has(line)) { forgeries.add(line); printError(line); }
    }
    if (known && errors.every((d) => d.file)) known.remember(program, broken);
  }
  for (const f of files.filter((p) => TS_FILE.test(p) && !/(^|\/)node_modules\//.test(p) && !p.endsWith(".d.ts"))) {
    const owners = covered.get(f) ?? [];
    if (owners.length === 0) { failed = true; printError(`typecheck: ${f} is not in any of ${configs.join(", ")}`); }
    if (owners.length > 1) { failed = true; printError(`typecheck: ${f} is in more than one config (${owners.join(", ")})`); }
  }
  return failed ? 1 : 0;
}

if (isMain(import.meta.url)) {
  const fresh = process.env.CI || process.argv.includes("--fresh");
  const files = listRepoFiles(REPO);
  process.exitCode = typecheck({ files, cache: fresh ? null : openCache({ repo: REPO, repoFiles: files }) });
}
