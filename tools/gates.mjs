import { spawn } from "node:child_process";
import { freemem } from "node:os";
import { REPO } from "./source-scan.mjs";
import { isMain } from "./main-module.mjs";

const GB = 1024 ** 3;
const RESERVED_MEMORY = 2 * GB;

export const GATES = [
  { name: "typecheck", args: ["tools/typecheck.mjs"], memory: 3 * GB },
  { name: "lint:changed", args: ["tools/lint-changed.mjs"], memory: 4 * GB },
  { name: "check:deps", args: ["tools/dep-report.mjs"], memory: GB },
  { name: "check:comments", args: ["tools/comment-gate.mjs"], memory: GB },
  { name: "check:size", args: ["tools/size-gate.mjs"], memory: GB / 2 },
  { name: "check:mutants", args: ["tools/check-mutants.mjs"], memory: GB / 4 },
  { name: "code-map", args: ["tools/code-map.mjs"], memory: GB / 4 }
];

function start(gate, repo) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, gate.args, { cwd: repo, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const said = [];
    child.stdout.on("data", (chunk) => said.push(chunk));
    child.stderr.on("data", (chunk) => said.push(chunk));
    child.on("error", (error) => resolve({ code: 1, output: error.message }));
    child.on("close", (code, signal) => resolve({ code: code ?? 1, output: Buffer.concat(said).toString("utf8") + (signal ? `\nended by ${signal}` : "") }));
  });
}

export async function runGates({ repo = REPO, gates = GATES, free = freemem(), run = start, print = console.log, now = Date.now } = {}) {
  const budget = Math.max(0, free - RESERVED_MEMORY);
  const waiting = [...gates];
  const running = new Map();
  const failed = [];
  let used = 0;
  const began = now();
  while (waiting.length || running.size) {
    for (const gate of [...waiting]) {
      if (running.size && used + gate.memory > budget) continue;
      waiting.splice(waiting.indexOf(gate), 1);
      used += gate.memory;
      const at = now();
      running.set(gate, run(gate, repo).then((result) => ({ gate, ...result, seconds: (now() - at) / 1000 })));
    }
    const { gate, code, output, seconds } = await Promise.race(running.values());
    running.delete(gate);
    used -= gate.memory;
    print(`${code === 0 ? "ok    " : "FAILED"} ${gate.name} (${code === 0 ? "" : `exit code ${code}, `}${seconds.toFixed(1)} s)`);
    if (code !== 0) { failed.push(gate.name); print(output.trimEnd()); }
    else {
      const warnings = output.split(/\r?\n/).filter((line) => /^\s*warning:/i.test(line)).length;
      if (warnings) print(`       ${warnings} warnings; read them with node ${gate.args.join(" ")}`);
    }
  }
  print(failed.length
    ? `gates: ${failed.join(", ")} FAILED, ${gates.length - failed.length} passed`
    : `gates: all ${gates.length} passed in ${((now() - began) / 1000).toFixed(1)} s`);
  return failed.length ? 1 : 0;
}

if (isMain(import.meta.url)) {
  process.exitCode = await runGates();
}
