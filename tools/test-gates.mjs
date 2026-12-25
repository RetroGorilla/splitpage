import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { GATES, runGates } from "./gates.mjs";
import { REPO } from "./source-scan.mjs";

const GB = 1024 ** 3;
const gate = (name, memory) => ({ name, args: [`tools/${name}.mjs`], memory });

function harness(gates, { free = 64 * GB, codes = {}, output = {} } = {}) {
  const lines = [];
  const running = new Set();
  const seen = [];
  const most = { memory: 0, count: 0 };
  const run = async (g) => {
    running.add(g);
    seen.push(g.name);
    most.memory = Math.max(most.memory, [...running].reduce((sum, r) => sum + r.memory, 0));
    most.count = Math.max(most.count, running.size);
    await new Promise((resolve) => setTimeout(resolve, 5));
    running.delete(g);
    return { code: codes[g.name] ?? 0, output: output[g.name] ?? `${g.name} said this` };
  };
  return runGates({ gates, free, run, print: (line) => lines.push(line) }).then((code) => ({ code, said: lines.join("\n"), seen, most }));
}

test("with memory to spare every gate runs at once, and passing gates stay quiet", async () => {
  const { code, said, most } = await harness([gate("a", GB), gate("b", GB), gate("c", GB)]);
  assert.equal(code, 0);
  assert.equal(most.count, 3);
  assert.match(said, /gates: all 3 passed/);
  assert.doesNotMatch(said, /said this/);
});

test("gates that do not fit in free memory wait their turn", async () => {
  const { code, seen, most } = await harness([gate("a", 3 * GB), gate("b", 2 * GB), gate("c", GB)], { free: 6 * GB });
  assert.equal(code, 0);
  assert.deepEqual([...seen].sort(), ["a", "b", "c"]);
  assert.ok(most.memory <= 4 * GB, `held ${most.memory / GB} GB`);
});

test("with no memory free the gates still run, one at a time", async () => {
  const { code, seen, most } = await harness([gate("a", 3 * GB), gate("b", GB)], { free: 0 });
  assert.equal(code, 0);
  assert.equal(seen.length, 2);
  assert.equal(most.count, 1);
});

test("a failing gate fails the run, shows its whole output, and does not stop the others", async () => {
  const { code, said, seen } = await harness([gate("a", GB), gate("b", GB), gate("c", GB)], { free: 0, codes: { a: 1, c: 3 }, output: { a: "first\nsecond" } });
  assert.equal(code, 1);
  assert.equal(seen.length, 3);
  assert.match(said, /FAILED a [^\n]*\nfirst\nsecond/);
  assert.match(said, /gates: a, c FAILED, 1 passed/);
});

test("warnings of a passing gate are counted, not hidden", async () => {
  const { said } = await harness([gate("a", GB)], { output: { a: "  warning: one\n  warning: two\nOK" } });
  assert.match(said, /2 warnings; read them with node tools\/a\.mjs/);
});

test("a real child's exit code and both its streams are read", async () => {
  const lines = [];
  const script = 'console.log("to stdout"); console.error("to stderr"); process.exitCode = 4;';
  const code = await runGates({ gates: [{ name: "child", args: ["-e", script], memory: 0 }], print: (line) => lines.push(line) });
  assert.equal(code, 1);
  assert.match(lines.join("\n"), /to stdout/);
  assert.match(lines.join("\n"), /to stderr/);
});

test("a gate that is killed or cannot start counts as failed", async () => {
  const lines = [];
  const print = (line) => lines.push(line);
  const killed = { name: "killed", args: ["-e", "process.kill(process.pid, 'SIGKILL'); setInterval(() => {}, 1000);"], memory: 0 };
  assert.equal(await runGates({ gates: [killed], print }), 1);
  assert.match(lines.join("\n"), /FAILED killed \(exit code [1-9]/);
  assert.equal(await runGates({ repo: join(REPO, "no-such-folder"), gates: [{ name: "lost", args: ["-e", "0"], memory: 0 }], print }), 1);
  assert.match(lines.join("\n"), /FAILED lost/);
});

test("memory a finished gate held is free for the next ones", async () => {
  const { most } = await harness([gate("a", 4 * GB), gate("b", 2 * GB), gate("c", 2 * GB)], { free: 6 * GB });
  assert.equal(most.count, 2);
});

test("every gate names a tool that exists, and each npm check script is covered", () => {
  assert.deepEqual(GATES.map((g) => g.name).filter((name) => name === "lint:changed" || name === "code-map"), ["lint:changed", "code-map"]);
  for (const g of GATES) assert.ok(existsSync(join(REPO, g.args[0])), g.args[0]);
  const scripts = Object.entries(JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")).scripts);
  const tools = scripts.filter(([name]) => name.startsWith("check:") || name === "typecheck").map(([, command]) => command.replace(/^node /, ""));
  for (const tool of tools) assert.ok(GATES.some((g) => g.args.join(" ") === tool), tool);
});