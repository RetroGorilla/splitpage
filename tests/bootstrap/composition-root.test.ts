import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { analyzeScript, resolveSpecifier } from "../../tools/dep-report.mjs";
import { REPO, isScript, listRepoFiles } from "../../tools/source-scan.mjs";
import { COMPOSITION_ROOT } from "./load-manifests.ts";

const OUTSIDE_BOOTSTRAP = ["../adapters/storage/02d-gallery.ts"];

const MOUNT_ORDER = [
  "mountScreenStateOwner", "mountPageEntry", "mountBeatStatusFeature", "mountHideShotFeature", "mountDocumentIdentityOwner", "mountBlobStore", "startGalleryStore",
  "mountSessionMergeOwner", "mountHistoryOwner", "mountScriptPlaceFeature", "mountRowsRenderFeature", "mountDraftEditFeature",
  "mountGalleryOverlayFeature", "mountRundownFeature", "mountCopyPasteFeature", "mountReadTimeFeature", "mountScriptZoomFeature",
  "mountTargetFeature", "mountGalleryVideoFeature", "mountGalleryFeature", "mountVideoFilesFeature", "mountBeatsFeature",
  "mountBeatMediaFeature", "mountProductionTagsFeature", "mountPlainTagsFeature", "mountWhoListFeature", "mountTagPanelsFeature", "mountBrollFeature",
  "mountBrollPanelStateFeature", "mountPackagingFeature", "mountWorkspaceFeature", "mountFindFeature", "mountCommentsLogicFeature", "mountSidekickFeature", "mountImportDialogFeature", "mountSaveStatusFeature",
  "mountFileSavingFeature", "mountLocalFilesFeature", "mountMergeReviewFeature", "mountFileMenuDropdownFeature",
  "mountFileMenuExportFeature", "mountCommandMenuFeature", "mountWriterRuntimeFeature", "mountPrompterRuntimeFeature",
  "mountUpdateFeature", "mountOnboardingFeature", "mountHelpFeature", "mountProjectFiles", "mountDesktopFeature", "mountDraftsFeature",
  "mountAppDataFeature", "mountNewTabFeature", "mountSettingsFeature", "startAppWhenReady"
];

interface Import {
  readonly spec: string;
}

function importsOf(path: string): readonly Import[] {
  const analysis = analyzeScript(path, readFileSync(join(REPO, path), "utf8")) as { imports: readonly Import[] };
  return analysis.imports;
}

function mountCalls(text: string): string[] {
  const body = text.slice(text.indexOf("\nif (wiring) {"));
  return [...body.matchAll(/^ {2}(?:(?:var|const) \w+ = )?(\w+)\(/gm)].map((m) => m[1] ?? "");
}

test("src/js is gone, so no legacy initializer or numbered module can come back", () => {
  const files = listRepoFiles(REPO) as readonly string[];
  assert.deepEqual(files.filter((f) => f.startsWith("src/js/")), []);
});

test("the build bundles the composition root in both variants", () => {
  const build = readFileSync(join(REPO, "build.mjs"), "utf8");
  assert.match(build, /entryPoints: \[join\(ROOT, "src", "bootstrap", "main\.ts"\)\]/);
});

test("Split key and Undo wiring changes require classification against native input", () => {
  const editor = readFileSync(join(REPO, "src/bootstrap/wiring/editor.ts"), "utf8");
  const source = ts.createSourceFile("editor.ts", editor, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const keys = new Set<string>(), references: [string, string][] = [];
  function scope(node: ts.Node) {
    for (let at: ts.Node | undefined = node; at; at = at.parent) {
      if (ts.isFunctionDeclaration(at)) return at.name?.text ?? "anonymous";
    }
    return "module";
  }
  function visit(node: ts.Node) {
    const owner = scope(node);
    if ((owner === "onRootKeydown" || owner === "mountRowsEditingFeature") && ts.isBinaryExpression(node)
      && ts.isPropertyAccessExpression(node.left) && node.left.name.text === "key" && ts.isStringLiteral(node.right)) {
      keys.add(node.right.text);
    }
    if (ts.isIdentifier(node) && node.text === "undoOwner"
      && !(ts.isImportSpecifier(node.parent) && !node.parent.propertyName)) {
      const parent = node.parent;
      const use = ts.isCallExpression(parent) && parent.expression === node ? "call"
        : ts.isVariableDeclaration(parent) && parent.name === node ? "binding" : "reference";
      references.push([owner, use]);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.deepEqual([...keys].sort(), ["ArrowDown", "ArrowUp", "Enter", "Escape", "Tab"]);
  assert.deepEqual([...editor.matchAll(/undoOwner\(\)\.(\w+)\(/g)].map(match => match[1]),
    ["flush", "last", "redo", "undo", "last", "settleAfterApply", "compositionMark", "dropEmptySince", "last", "last", "last", "last"]);
  assert.deepEqual(references, [
    ["mountCellEditingFeature", "call"], ["mountCellEditingFeature", "call"],
    ["module", "call"], ["module", "call"], ["module", "call"], ["afterUndoApplied", "call"],
    ["mountCompositionFeature", "call"], ["mountCompositionFeature", "call"],
    ["insertIntoScriptCellNow", "call"], ["insertIntoScriptCellNow", "call"], ["insertIntoScriptCellNow", "call"],
    ["announceAttached", "call"], ["announceAttached", "binding"], ["announceAttached", "reference"], ["announceAttached", "reference"],
    ["onRootKeydown", "binding"], ["onRootKeydown", "reference"], ["onRootKeydown", "reference"]
  ]);
});

test("outside src/bootstrap the composition root imports only its frozen set, which may only shrink", () => {
  const specs = importsOf(COMPOSITION_ROOT).map((i) => i.spec);
  assert.ok(specs.length > 0, "the composition root's imports were read");
  assert.equal(new Set(specs).size, specs.length, "each module is imported once");
  const added = specs.filter((s) => !(s.startsWith("./") || OUTSIDE_BOOTSTRAP.includes(s)));
  assert.deepEqual(added, []);
});

test("the composition root mounts the owners and features in the pinned order", () => {
  assert.deepEqual(mountCalls(readFileSync(join(REPO, COMPOSITION_ROOT), "utf8")), MOUNT_ORDER);
});

test("the mount-order reader lists each call in the started block in order", () => {
  const text = "x();\nif (wiring) {\n  b();\n  var s = a();\n  c(wiring.d);\n}\n";
  assert.deepEqual(mountCalls(text), ["b", "a", "c"]);
});

test("no production module imports the composition root", () => {
  const files = listRepoFiles(REPO) as readonly string[];
  const fileSet = new Set(files);
  const production = files.filter((f) => isScript(f) && f.startsWith("src/") && !f.startsWith("src/test/"));
  assert.ok(production.includes("src/bootstrap/wiring.ts"), "the scan covers the wiring step");
  const offenders: string[] = [];
  for (const path of production) {
    for (const i of importsOf(path)) {
      const resolved = resolveSpecifier(path, i.spec, fileSet) as { kind: string; target: string };
      if (resolved.kind === "file" && resolved.target === COMPOSITION_ROOT) offenders.push(path + " imports " + i.spec);
    }
  }
  assert.deepEqual(offenders, []);
});

test("the resolver used by the scan does find an import of the composition root", () => {
  const fileSet = new Set([COMPOSITION_ROOT, "src/features/probe/view.ts"]);
  assert.deepEqual(resolveSpecifier("src/features/probe/view.ts", "../../bootstrap/main.ts", fileSet), { kind: "file", target: COMPOSITION_ROOT });
});
