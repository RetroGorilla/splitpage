import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative } from "node:path";
import ts from "typescript";
import { builderOperationCoverage, flowOperationCoverage } from "./coverage-fixture.ts";
import { beatPos, caretAt, selectionToOwnBeat } from "../../../src/core/flow/flow.ts";
import type { FlowPorts } from "../../../src/core/flow/flow.ts";

test("exported command builders and the bulk-row writer cannot escape the classified operation decision table", () => {
  const directory = new URL("../../../src/application/commands/", import.meta.url);
  const files = readdirSync(directory).filter(file => file.endsWith(".ts")).map(file => fileURLToPath(new URL(file, directory)));
  const program = ts.createProgram(files, { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.NodeNext, allowJs: true, types: [] });
  const checker = program.getTypeChecker();
  const builders: string[] = [];
  for (const file of files) {
    const source = program.getSourceFile(file);
    assert.ok(source);
    const module = checker.getSymbolAtLocation(source);
    assert.ok(module);
    for (const exported of checker.getExportsOfModule(module)) {
      const type = checker.getTypeOfSymbolAtLocation(exported, source);
      const builds = type.getCallSignatures().some(signature => {
        const result = checker.getNonNullableType(checker.getReturnTypeOfSignature(signature));
        const wrapped = result.getProperty("command");
        return result.getProperty("plan") || wrapped && checker.getTypeOfSymbolAtLocation(wrapped, source).getProperty("plan");
      });
      if (builds || exported.name === "createBulkTagRows") builders.push(exported.name);
    }
  }
  assert.equal(builders.length, 67);
  assert.deepEqual(builders.sort(), builderOperationCoverage.map(row => row[0]).sort());
  for (const row of builderOperationCoverage) assert.ok(["serve", "serve pending composition", "refuse", "could not classify"].includes(row.shared), row[0]);
  assert.deepEqual(["field-record", "text-mark", "structure"].map(group => builderOperationCoverage.filter(row => row[1] === group).length), [40, 12, 15]);
});

test("the new core modules define only types and functions when loaded", () => {
  const directory = new URL("../../../src/core/collab/", import.meta.url);
  for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = relative(fileURLToPath(directory), join(entry.parentPath, entry.name)).replaceAll("\\", "/");
    const source = ts.createSourceFile(file, readFileSync(new URL(file, directory), "utf8"), ts.ScriptTarget.Latest, true);
    for (const statement of source.statements) assert.ok(ts.isImportDeclaration(statement) || ts.isInterfaceDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) || ts.isFunctionDeclaration(statement), `${file}: module-load work`);
  }
});

function branchPorts(): FlowPorts {
  let made = 0;
  return { cells: html => html ? [{ text: html, marks: {} }] : [], newId: () => `new${++made}`, hasVisual: row => !!row.visualText };
}

test("prefix isolation keeps the original identity and visual on the suffix", () => {
  const doc = { rows: [{ id: "R1", audioText: "abcd", visualText: "v" }], comments: [] };
  const range = { anchor: beatPos("R1", 0), head: beatPos("R1", 2) };
  const result = selectionToOwnBeat(doc, range, branchPorts());
  assert.ok(result && "rows" in result);
  assert.deepEqual(result.rows.map(row => [row.id, row.audioText, row.visualText]), [["new1", "ab", ""], ["R1", "cd", "v"]]);
  const coverage = flowOperationCoverage.find(row => row[0] === "selectionToOwnBeat");
  assert.ok(coverage?.[2].split(",").includes("split-before"));
  assert.deepEqual(selectionToOwnBeat(doc, caretAt(beatPos("R1", 0)), branchPorts()), null);
});
