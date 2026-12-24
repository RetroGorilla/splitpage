import { join } from "node:path";
import ts from "typescript";
import { REPO } from "./source-scan.mjs";

const key = (p) => p.split("\\").join("/").toLowerCase();
const parsedFiles = new Map();
let revision = 0;
let previous = null;

export function shareSourceFiles(host, options) {
  const scope = JSON.stringify(options);
  host.getSourceFile = (fileName, languageVersion) => {
    const text = host.readFile(fileName);
    if (text === undefined) return undefined;
    const id = scope + "\0" + fileName;
    let file = parsedFiles.get(id);
    // why: a parsed file is reused only for identical text, so a probe's overridden source is never hidden by a cached one
    if (file?.text !== text) {
      file = ts.createSourceFile(fileName, text, languageVersion, true);
      file.version = String(++revision);
      parsedFiles.set(id, file);
    }
    return file;
  };
  return host;
}

export function compileFixtures(files, { repo = REPO, config = "tsconfig.test.json", declarations = true } = {}) {
  const parsed = ts.getParsedCommandLineOfConfigFile(join(repo, config), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} });
  const virtual = new Map(Object.entries(files).map(([p, text]) => [key(join(repo, p)), text]));
  // why: a program that skips unchanged files creates types in another order, which would reorder unions in messages
  const options = { ...parsed.options, stableTypeOrdering: true };
  const host = ts.createCompilerHost(options);
  const fileExists = host.fileExists.bind(host), readFile = host.readFile.bind(host);
  host.fileExists = (f) => virtual.has(key(f)) || fileExists(f);
  host.readFile = (f) => (virtual.has(key(f)) ? virtual.get(key(f)) : readFile(f));
  shareSourceFiles(host, options);
  const ambient = declarations ? parsed.fileNames.filter((f) => f.endsWith(".d.ts")) : [];
  const rootNames = [...ambient, ...Object.keys(files).map((p) => join(repo, p))];
  // why: an earlier program keeps its module resolutions, which only hold while the same files exist
  const added = Object.keys(files).filter((p) => !fileExists(join(repo, p))).sort();
  const scope = JSON.stringify([repo, config, added]);
  const builder = ts.createSemanticDiagnosticsBuilderProgram(rootNames, options, host, previous?.scope === scope ? previous.builder : undefined);
  previous = { scope, builder };
  const program = builder.getProgram();
  const diagnostics = () => ts.getPreEmitDiagnostics(builder);
  const errorLines = (path) => {
    const sf = program.getSourceFiles().find((s) => key(s.fileName) === key(join(repo, path)));
    return program.getSemanticDiagnostics(sf).concat(program.getSyntacticDiagnostics(sf))
      .map((d) => sf.getLineAndCharacterOfPosition(d.start).line + 1);
  };
  return { program, diagnostics, errorLines };
}
