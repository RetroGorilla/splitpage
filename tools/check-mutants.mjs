import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isMain } from "./main-module.mjs";
import { applyEdit, confinedPath, loadMutants } from "./mutants.mjs";
import { REPO } from "./source-scan.mjs";

const SINGLE_MANIFESTS = [
  "tools/paragraph-mutants.json",
  "tools/mutants-example.json",
  "tests/features/find/shared-refusal-mutants.json"
];
const MANIFEST_DIRS = [
  { dir: "tools/mutants", match: (name) => name.endsWith(".json") },
  { dir: "tests/collab", match: (name) => name.endsWith("-mutants.json") }
];

export function mutantManifestFiles(repo = REPO) {
  const files = SINGLE_MANIFESTS.filter((rel) => existsSync(join(repo, rel)));
  for (const { dir, match } of MANIFEST_DIRS) {
    const abs = join(repo, dir);
    if (!existsSync(abs)) continue;
    for (const name of readdirSync(abs).filter(match).sort()) {
      files.push(`${dir}/${name}`);
    }
  }
  return files;
}

export function checkMutantFiles(repo = REPO, manifests = mutantManifestFiles(repo)) {
  const sources = new Map();
  const issues = [];
  let checked = 0;

  for (const manifest of manifests) {
    let mutants;
    try {
      mutants = loadMutants(readFileSync(join(repo, manifest), "utf8"));
    } catch (error) {
      issues.push({ manifest, label: "", file: manifest, reason: error.message });
      continue;
    }
    for (const mutant of mutants) {
      checked++;
      const target = confinedPath(repo, mutant.file);
      if (!target) {
        issues.push({ manifest, label: mutant.label, file: mutant.file, reason: "path is outside the repository or under node_modules" });
        continue;
      }
      if (!existsSync(target)) {
        issues.push({ manifest, label: mutant.label, file: mutant.file, reason: "file not found" });
        continue;
      }
      let source = sources.get(target);
      if (source === undefined) {
        source = readFileSync(target, "utf8");
        sources.set(target, source);
      }
      const edit = applyEdit(source, mutant.find, mutant.replace);
      if (edit.error) {
        issues.push({ manifest, label: mutant.label, file: mutant.file, reason: edit.error });
      }
    }
  }

  return { checked, files: manifests.length, issues };
}

export function main({ repo = REPO, print = console.log, printError = console.error } = {}) {
  const result = checkMutantFiles(repo);
  if (result.issues.length) {
    for (const issue of result.issues) {
      const name = issue.label ? `${issue.manifest} (${issue.label})` : issue.manifest;
      printError(`${name}: ${issue.file}: ${issue.reason}`);
    }
    printError(`Found ${result.issues.length} invalid mutant entries across ${result.files} files`);
    return 1;
  }
  print(`Mutant entries checked: ${result.checked} across ${result.files} files`);
  return 0;
}

if (isMain(import.meta.url)) {
  process.exitCode = main();
}
