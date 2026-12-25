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
  return /\.[cm]?js$/.test(sf.fileName) && sf.text.includes("globalThis");
}

export function fileKeys(program, repo, salt) {
  const files = program.getSourceFiles();
  const own = new Map();
  const imports = new Map();
  const everywhere = [];
  for (const sf of files) {
    const path = relative(repo, sf.fileName).split("\\").join("/");
    const text = digest(path, String(sf.impliedNodeFormat ?? ""), sf.text);
    own.set(sf, text);
    if (isInstalled(sf) || reachesEveryFile(sf)) everywhere.push(text);
    const targets = new Set();
    for (const specifier of sf.imports ?? []) {
      const found = program.getResolvedModuleFromModuleSpecifier(specifier, sf)?.resolvedModule?.resolvedFileName;
      const target = found && program.getSourceFile(found);
      if (target) targets.add(target);
      else everywhere.push(digest(path, specifier.text, found ?? "unresolved"));
    }
    for (const reference of sf.referencedFiles) {
      const target = program.getSourceFile(resolve(dirname(sf.fileName), reference.fileName));
      if (target) targets.add(target);
    }
    imports.set(sf, targets);
  }
  const shared = digest(salt, ...everywhere.sort());
  const keys = new Map();
  for (const sf of files) {
    const reached = new Set([sf]);
    for (const next of reached) for (const target of imports.get(next)) reached.add(target);
    keys.set(sf, digest(shared, own.get(sf), ...[...reached].map((s) => own.get(s)).sort()));
  }
  return keys;
}

export function openCache({ repo, folder = cacheFolder(repo), repoFiles, now = Date.now() }) {
  if (!folder) return null;
  const rules = digest(ts.version, process.version, ...RULES.map((f) => textOr(join(HERE, f), "missing")));
  const installed = digest(...INSTALLED.map((f) => textOr(join(repo, f), "missing")));
  const names = digest(...repoFiles.filter((f) => existsSync(join(repo, f))));
  const today = Math.floor(now / DAY);

  return {
    config(name, options, rootNames) {
      const slug = name.replace(/[^\w.-]/g, "_");
      const cleanPath = join(folder, `clean-${slug}`);
      const wholePath = join(folder, `whole-${digest(resolve(repo))}-${slug}`);
      const salt = digest(rules, installed, name, JSON.stringify(options, (key, value) =>
        typeof value === "string" && isAbsolute(value) ? relative(repo, value).split("\\").join("/") : value));
      const roots = digest(names, ...rootNames.map((f) => relative(repo, f)));
      const wholeKey = (paths) => digest(salt, roots, ...paths.map((p) => digest(p, textOr(join(repo, p), "missing"))));
      let keys = null;
      return {
        unchanged() {
          const last = readJson(wholePath, {});
          return Array.isArray(last.paths) && last.key === wholeKey(last.paths);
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
          const paths = program.getSourceFiles().map((sf) => relative(repo, sf.fileName).split("\\").join("/"));
          writeJson(wholePath, { paths, key: wholeKey(paths) });
        }
      };
    }
  };
}
