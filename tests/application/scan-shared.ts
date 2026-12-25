import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const SOURCE = fileURLToPath(new URL("../../src/", import.meta.url));

export const SCAN_OPTIONS: ts.CompilerOptions = {
  allowJs: true, noEmit: true, strict: true, skipLibCheck: true, types: [], resolveJsonModule: true,
  target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext,
  allowImportingTsExtensions: true
};

export function sourceModules(path = ""): string[] {
  return readdirSync(join(SOURCE, path), { withFileTypes: true }).flatMap(entry => {
    const inner = path ? path + "/" + entry.name : entry.name;
    if (entry.isDirectory()) return inner === "test" ? [] : sourceModules(inner);
    return /\.(?:ts|js|mjs)$/.test(inner) && !/\.(?:test|d)\.(?:ts|js|mjs)$/.test(inner) ? [inner] : [];
  });
}

export function literalName(node: ts.Node): string | null {
  if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) return node.text;
  if (ts.isComputedPropertyName(node) && ts.isStringLiteralLike(node.expression)) return node.expression.text;
  return null;
}

export function finiteKeys(checker: ts.TypeChecker, type: ts.Type, seen = new Set<ts.Type>()): readonly string[] | null {
  if (type.isStringLiteral()) return [type.value];
  if (seen.has(type)) return null;
  seen.add(type);
  if (type.isUnion()) {
    const keys: string[] = [];
    for (const part of type.types) {
      const found = finiteKeys(checker, part, new Set(seen));
      if (found === null) return null;
      keys.push(...found);
    }
    return [...new Set(keys)];
  }
  const constraint = checker.getBaseConstraintOfType(type);
  return constraint && constraint !== type ? finiteKeys(checker, constraint, seen) : null;
}
