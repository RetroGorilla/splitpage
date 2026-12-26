import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const HERE = dirname(fileURLToPath(import.meta.url));
const RULES = ["typecheck.mjs", "typecheck-cache.mjs", "brand-casts.mjs"];
const INSTALLED = ["node_modules/.package-lock.json", "desktop/node_modules/.package-lock.json", "collab-server/node_modules/.package-lock.json"];
const MAX_KEYS = 60000;
const DAY = 24 * 60 * 60 * 1000;
const MAX_AGE_DAYS = 14;

export const digest = (...parts) => {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(String(part.length)).update(":").update(part);
  return hash.digest("hex").slice(0, 32);
};

const textOr = (path, missing) => {
  try { return readFileSync(path, "utf8"); } catch { return missing; }
};

export function cacheFolder(repo) {
  try {
    const common = execFileSync("git", ["rev-parse", "--git-common-dir"], { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return join(resolve(repo, common), "splitpage-typecheck");
  } catch { return null; }
}

function readJson(path, empty) {
  try {
    const value = JSON.parse(readFileSync(path, "utf8"));
    return value && typeof value === "object" ? value : empty;
  } catch { return empty; }
}

function writeJson(path, value) {
  const partial = `${path}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(partial, JSON.stringify(value));
    renameSync(partial, path);
  } catch {
    rmSync(partial, { force: true });
  }
}

const isJson = (sf) => sf.fileName.endsWith(".json");
const isInstalled = (sf) => /[\\/]node_modules[\\/]/.test(sf.fileName);

export function reachesEveryFile(sf) {
  if (isJson(sf)) return false;
  if (!sf.externalModuleIndicator && !sf.commonJsModuleIndicator) return true;
  if (sf.moduleAugmentations?.length) return true;
  return Boolean(sf.jsGlobalAugmentations?.size);
}

function symbolsIn(table) {
  return [...(table?.values() ?? [])].flatMap((symbol) => [symbol, ...symbolsIn(symbol.exports)]);
}

function setsGlobalsFromImports(sf) {
  const nodes = new Set(symbolsIn(sf.jsGlobalAugmentations).flatMap((symbol) => symbol.declarations ?? [])
    .map((node) => ts.findAncestor(node, ts.isStatement) ?? sf));
  let found = false;
  const visit = (node) => {
    if (node.kind === ts.SyntaxKind.ImportKeyword || ts.isImportTypeNode(node)) found = true;
    if (ts.isIdentifier(node)) {
      const symbol = sf.locals?.get(node.escapedText);
      if (symbol && symbol.flags & ts.SymbolFlags.Alias) found = true;
      for (const declaration of symbol?.declarations ?? []) nodes.add(ts.findAncestor(declaration, ts.isStatement) ?? declaration);
    }
    if (!found) ts.forEachChild(node, visit);
  };
  for (const node of nodes) { if (found) break; visit(node); }
  return found;
}

function givesItsImportsToEveryFile(sf) {
  if (!reachesEveryFile(sf)) return false;
  // why: a script's globals take their types from its imports only when an assigned value leads back to one
  return sf.jsGlobalAugmentations?.size ? setsGlobalsFromImports(sf) : true;
}

function closure(start, imports) {
  const reached = new Set(start);
  for (const next of reached) for (const target of imports.get(next)) reached.add(target);
  return reached;
}

export function fileKeys(program, repo, salt) {
  // why: TypeScript records the globals a script sets only once a checker exists
  program.getTypeChecker();
  const files = program.getSourceFiles();
  const paths = new Map(files.map((sf) => [sf, relative(repo, sf.fileName).split("\\").join("/")]));
  const own = new Map();
  const imports = new Map();
  const everywhere = [];
  for (const sf of files) {
    const path = paths.get(sf);
    const bindings = [];
    const targets = new Set();
    for (const specifier of [...(sf.imports ?? []), ...(sf.moduleAugmentations ?? []).filter(ts.isStringLiteral)]) {
      const found = program.getResolvedModuleFromModuleSpecifier(specifier, sf)?.resolvedModule?.resolvedFileName;
      const target = found && program.getSourceFile(found);
      if (target) {
        targets.add(target);
        bindings.push(specifier.text, paths.get(target));
      } else everywhere.push(digest(path, specifier.text, found ?? "unresolved"));
    }
    const key = digest(path, String(sf.impliedNodeFormat ?? ""), sf.text, ...bindings);
    own.set(sf, key);
    if (isInstalled(sf) || reachesEveryFile(sf)) everywhere.push(key);
    for (const reference of sf.referencedFiles) {
      const target = program.getSourceFile(resolve(dirname(sf.fileName), reference.fileName));
      if (target) targets.add(target);
    }
    imports.set(sf, targets);
  }
  for (const sf of closure(files.filter(givesItsImportsToEveryFile), imports)) everywhere.push(own.get(sf));
  const shared = digest(salt, ...everywhere.sort());
  const keys = new Map();
  for (const sf of files) {
    keys.set(sf, digest(shared, own.get(sf), ...[...closure([sf], imports)].map((s) => own.get(s)).sort()));
  }
  return keys;
}

export function openCache({ repo, folder = cacheFolder(repo), repoFiles, now = Date.now() }) {
  if (!folder) return null;
  const rules = digest(ts.version, process.version, ...RULES.map((f) => textOr(join(HERE, f), "missing")));
  const installed = digest(...INSTALLED.map((f) => textOr(join(repo, f), "missing")));
  const names = digest(...repoFiles.filter((f) => existsSync(join(repo, f))));
  const packages = digest(...repoFiles.filter((f) => /(^|\/)package\.json$/.test(f)).map((f) => digest(f, textOr(join(repo, f), "missing"))));
  const today = Math.floor(now / DAY);

  return {
    config(name, options, rootNames) {
      const slug = name.replace(/[^\w.-]/g, "_");
      const cleanPath = join(folder, `clean-${slug}`);
      const wholePath = join(folder, `whole-${digest(resolve(repo))}-${slug}`);
      const salt = digest(rules, installed, name, JSON.stringify(options, (key, value) =>
        typeof value === "string" && isAbsolute(value) ? relative(repo, value).split("\\").join("/") : value));
      const roots = digest(names, packages, ...rootNames.map((f) => relative(repo, f)));
      const wholeKey = (sources) => digest(salt, roots, ...sources.map(([path, text]) => digest(path, text ?? "missing")));
      let keys = null;
      return {
        unchanged() {
          const last = readJson(wholePath, {});
          return Array.isArray(last.paths) && last.key === wholeKey(last.paths.map((p) => [p, ts.sys.readFile(resolve(repo, p))]));
        },
        stale(program) {
          keys = fileKeys(program, repo, salt);
          const clean = readJson(cleanPath, {});
          return program.getSourceFiles().filter((sf) => !Object.hasOwn(clean, keys.get(sf)));
        },
        remember(program, failed) {
          const clean = readJson(cleanPath, {});
          for (const [sf, key] of keys) if (!failed.has(sf)) clean[key] = today;
          const kept = Object.entries(clean).filter(([, day]) => today - day <= MAX_AGE_DAYS).sort((a, b) => b[1] - a[1]).slice(0, MAX_KEYS);
          writeJson(cleanPath, Object.fromEntries(kept));
          if (failed.size) return;
          // why: a file saved during the check was not checked, so record the text the program read, not the disk
          const sources = program.getSourceFiles().map((sf) => [relative(repo, sf.fileName).split("\\").join("/"), sf.text]);
          writeJson(wholePath, { paths: sources.map(([path]) => path), key: wholeKey(sources) });
        }
      };
    }
  };
}
