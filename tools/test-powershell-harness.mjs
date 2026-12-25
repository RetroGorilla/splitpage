import { spawn, spawnSync } from "node:child_process";
import { createServer, connect } from "node:net";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, copyFileSync, rmSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const SKILL = process.env.PS_HARNESS_SKILL_DIR ?? join(REPO, ".claude", "skills", "run-splitpage-app");
const WINDOWS = process.platform === "win32";
const DRIVER = join(SKILL, "driver.mjs");

let passed = 0;
let skipped = 0;
const failures = [];

function check(name, ok, detail) {
  if (ok) { passed++; console.log("  ok   " + name); return; }
  failures.push(name + (detail ? " — " + detail : ""));
  console.log("  FAIL " + name + (detail ? " — " + detail : ""));
}

function eq(name, actual, expected) {
  check(name, JSON.stringify(actual) === JSON.stringify(expected), `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

if (!WINDOWS) {
  skipped++;
  console.log("  SKIP the Windows runner and driver checks — they need Windows PowerShell 5.1, http.sys and Edge");
  console.log(`\n${passed} passed, ${failures.length} failed, ${skipped} skipped on ${process.platform}\n`);
  process.exit(0);
}

const work = mkdtempSync(join(tmpdir(), "splitpage-ps-harness-"));
const children = [];

function powershell(file, args = [], timeout = 150000) {
  const r = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", file, ...args], { encoding: "utf8", timeout, windowsHide: true });
  const records = (r.stdout ?? "").split(/\r?\n/).filter((l) => l.startsWith("JSON ")).map((l) => JSON.parse(l.slice(5)));
  return { status: r.status, records, out: r.stdout ?? "", err: r.stderr ?? "" };
}

function importParts(scriptPath, functions, assignments) {
  const names = functions.map((n) => `'${n}'`).join(",");
  const vars = assignments.map((n) => `'${n}'`).join(",");
  return String.raw`
$ErrorActionPreference = 'Stop'
$ast = [System.Management.Automation.Language.Parser]::ParseFile('${scriptPath.replace(/'/g, "''")}', [ref]$null, [ref]$null)
$parts = @()
$parts += $ast.FindAll({ param($x) $x -is [System.Management.Automation.Language.AssignmentStatementAst] -and $x.Parent -is [System.Management.Automation.Language.NamedBlockAst] -and $null -eq $x.Parent.Parent.Parent -and @(${vars}) -contains $x.Left.Extent.Text }, $true) | ForEach-Object { $_.Extent.Text }
$parts += $ast.FindAll({ param($x) $x -is [System.Management.Automation.Language.FunctionDefinitionAst] -and @(${names}) -contains $x.Name }, $true) | ForEach-Object { $_.Extent.Text }
. ([scriptblock]::Create($parts -join "` + "`n" + String.raw`"))
function Emit($o) { [Console]::Out.WriteLine('JSON ' + ($o | ConvertTo-Json -Compress -Depth 6)) }
`;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

function answers(port) {
  return new Promise((resolve) => {
    const s = connect(port, "127.0.0.1");
    s.setTimeout(500, () => { s.destroy(); resolve(false); });
    s.once("connect", () => { s.destroy(); resolve(true); });
    s.once("error", () => resolve(false));
  });
}

async function foreignListener(port) {
  const file = join(work, `foreign-${port}.ps1`);
  writeFileSync(file, `$l = New-Object System.Net.HttpListener
$l.Prefixes.Add("http://localhost:${port}/")
$l.Start()
while ($true) { $c = $l.GetContext(); $b = [Text.Encoding]::UTF8.GetBytes("foreign"); $c.Response.OutputStream.Write($b, 0, $b.Length); $c.Response.Close() }
`);
  const child = spawn("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", file], { stdio: "ignore", windowsHide: true });
  children.push(child);
  const deadline = Date.now() + 30000;
  while (!(await answers(port))) {
    if (Date.now() > deadline) throw new Error(`the foreign listener on ${port} never came up`);
    await new Promise((r) => setTimeout(r, 200));
  }
  return child;
}

function stop(child) {
  if (child.pid) spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
}

function siteRoot(withIndex, page = "<!doctype html><meta charset=\"utf-8\"><body>ours</body>") {
  const root = mkdtempSync(join(work, "root-"));
  if (withIndex) writeFileSync(join(root, "index.html"), page);
  return root;
}

function driverEnv() {
  const temp = join(work, "driver-temp");
  const playwright = join(work, "playwright");
  mkdirSync(temp, { recursive: true });
  mkdirSync(join(playwright, "chromium-1", "chrome-win"), { recursive: true });
  writeFileSync(join(playwright, "chromium-1", "chrome-win", "chrome.exe"), "");
  const env = { ...process.env, TEMP: temp, TMP: temp, PLAYWRIGHT_BROWSERS_PATH: playwright };
  for (const name of ["SPLITPAGE_CHROME", "SPLITPAGE_CHROME_ARGS", "SPLITPAGE_FREEZE_CACHES", "SPLITPAGE_DOCUMENT_GUARD"]) delete env[name];
  return env;
}

function scriptFile(lines) {
  const file = join(work, `script-${Math.random().toString(16).slice(2, 10)}.txt`);
  writeFileSync(file, lines.join("\n"), "utf8");
  return file;
}

async function drive(lines, { root = siteRoot(true), port, args = [] } = {}) {
  const r = spawnSync(process.execPath, [
    DRIVER, "--script", scriptFile(lines), "--root", root,
    "--port", String(port ?? await freePort()), "--cdp-port", String(await freePort()), ...args
  ], { encoding: "utf8", timeout: 150000, windowsHide: true, env: driverEnv() });
  const out = (r.stdout ?? "").split(/\r?\n/).filter((l) => l !== "");
  const err = (r.stderr ?? "").split(/\r?\n/).filter((l) => l !== "");
  return { status: r.status, out, err, result: out.filter((l) => l.startsWith("RESULT:")).at(-1), failedStarts: err.filter((l) => l.includes("static server attempt")) };
}

async function serverChecks() {
  console.log("\ndriver.mjs's static server start:\n");

  const free = await freePort();
  const head = "(async () => { const r = await fetch('PATH', { method: 'HEAD' }); return [r.status, r.headers.get('content-length'), r.headers.get('splitpage-deployment')].join('|'); })()";
  const alone = await drive([
    "open",
    "eval location.port + ' ' + document.body.textContent",
    `goto http://127.0.0.1:${free}/index.html`,
    "eval document.body.textContent",
    "eval " + head.replace("PATH", "/index.html"),
    "eval " + head.replace("PATH", "/api/deployment")
  ], { port: free });
  const size = String(readFileSync(join(siteRoot(true), "index.html")).length);
  eq("a free port comes up on that port on the first attempt", [alone.out[1], alone.failedStarts.length], [`${free} ours`, 0]);
  check("it logs the server being up", alone.err.some((l) => l.includes(`server up on http://localhost:${free}/`)), alone.err.join(" / "));
  eq("the same server answers on the numeric loopback address", alone.out[3], "ours");
  eq("HEAD /index.html returns 200 with Content-Length and no deployment header", alone.out[4], `200|${size}|`);
  eq("HEAD /api/deployment returns 404", alone.out[5]?.split("|")[0], "404");

  const held = await freePort();
  const foreign = await foreignListener(held);
  try {
    const r = await drive(["open", "eval document.body.textContent", "eval location.port"], { port: held });
    check("a port held by a foreign listener is retried on a different port", /^\d+$/.test(r.out[2] ?? "") && r.out[2] !== String(held), r.out.join(" / ") + r.err.join(" / "));
    eq("the server that comes up is ours, not the foreign one", r.out[1], "ours");
    check("the first attempt's failure names the conflict", /attempt 1 of 3 failed: port \d+: (EACCES|EADDRINUSE)/.test(r.failedStarts[0] ?? ""), r.failedStarts[0]);
    eq("one failed attempt, then the server up", [r.failedStarts.length, r.err.filter((l) => l.includes("server up on")).length], [1, 1]);
  } finally {
    stop(foreign);
  }

  const dead = await drive(["open", "bogus"], { args: ["--bind", "192.0.2.1"] });
  eq("three failed attempts count one failed check, print NOT STARTED and stop the script",
    [dead.out.filter((l) => l.startsWith("NOT STARTED:")).length, dead.out.filter((l) => l.startsWith("ERROR:")).length, dead.failedStarts.length, dead.result],
    [1, 0, 3, "RESULT: 0/1 checks passed - 1 FAILED"]);
  check("the message says three attempts and carries every reason", /did not come up after 3 attempts \(port \d+: \w+; a fresh port: \w+; a fresh port: \w+\)/.test(dead.out[0] ?? ""), dead.out[0]);

  const missing = await drive(["open", "bogus"], { root: siteRoot(false) });
  eq("a root with no index.html never starts, and is not retried", [missing.out[0]?.startsWith("NOT STARTED:"), missing.failedStarts.length, missing.result], [true, 0, "RESULT: 0/1 checks passed - 1 FAILED"]);
  check("the reason points at index.html", /index\.html/.test(missing.out[0] ?? ""), missing.out[0]);
  check("it does not claim three attempts", !/after 3 attempts/.test(missing.out[0] ?? ""), missing.out[0]);
}

async function resultChecks() {
  console.log("\ndriver.mjs's error report and result line:\n");
  const pass = "expect true", fail = "expect false";
  eq("all passing is n/n", (await drive(["open", pass, pass, pass, pass])).result, "RESULT: 4/4 checks passed");
  eq("one failure in three is 2/3 with the failed count", (await drive(["open", pass, fail, pass])).result, "RESULT: 2/3 checks passed - 1 FAILED");
  eq("more failures than checks never goes negative", (await drive(["open", fail, fail, "bogus", "bogus", "bogus"])).result, "RESULT: 0/5 checks passed - 5 FAILED");
  eq("nothing ran is 0/0", (await drive(["sleep 1"])).result, "RESULT: 0/0 checks passed");
  const error = await drive(["open", pass, "bogus", pass]);
  eq("an ordinary error counts a failure, prints ERROR and does not stop the script",
    [error.out.filter((l) => l.startsWith("ERROR:")), error.result], [["ERROR: unknown command: bogus"], "RESULT: 1/2 checks passed - 1 FAILED"]);
  const token = ["--result-token", "abc123"];
  eq("with a run token the result line ends with it",
    [(await drive(["open", pass], { args: token })).result, (await drive(["open", pass, fail], { args: token })).result],
    ["RESULT: 1/1 checks passed [run abc123]", "RESULT: 1/2 checks passed - 1 FAILED [run abc123]"]);
}

async function imeChecks() {
  console.log("\ndriver.mjs's ime verb:\n");
  const root = siteRoot(true, "<!doctype html><meta charset=\"utf-8\"><textarea id=\"t\"></textarea><script>window.seen=[];for(const k of ['compositionupdate','compositionend'])document.getElementById('t').addEventListener(k,e=>seen.push(k))</script>");
  const state = "eval JSON.stringify([t.value, t.selectionStart, t.selectionEnd, seen.splice(0)])";
  const reset = "eval (t.value = '', seen.length = 0, true)";
  const r = await drive([
    "open", "focus #t",
    "ime set か", state,
    "ime set かな", state,
    "ime commit かな", state,
    reset, "ime set ab", "ime cancel", "eval JSON.stringify(t.value)",
    reset, "ime set  two words ", "eval JSON.stringify(t.value)",
    "ime commit", "eval JSON.stringify(t.value)",
    reset, "ime nonsense", "ime", state
  ], { root });
  const values = r.out.filter((l) => l.startsWith("[") && !l.startsWith("[run") || l.startsWith("\""));
  eq("ime set marks the text with the caret at its end", values[0], JSON.stringify(["か", 1, 1, ["compositionupdate"]]));
  eq("a longer composition replaces the marked text, it is not inserted", values[1], JSON.stringify(["かな", 2, 2, ["compositionupdate"]]));
  eq("ime commit sends the text through and ends the composition", values[2], JSON.stringify(["かな", 2, 2, ["compositionupdate", "compositionend"]]));
  eq("ime cancel sets an empty composition", values[3], "\"\"");
  eq("the text after `set ` keeps its leading space; the script line's trailing space is trimmed", values[4], "\" two words\"");
  eq("ime commit with no text commits an empty string", values[5], "\"\"");
  eq("each call says what it sent", r.out.filter((l) => /^ime (set 1|commit 2|cancel 0) chars$/.test(l)), ["ime set 1 chars", "ime commit 2 chars", "ime cancel 0 chars"]);
  eq("an unknown ime form throws and sends nothing", [r.out.filter((l) => l.startsWith("ERROR:")), values[6]],
    [["ERROR: ime needs: set <text> | commit <text> | cancel", "ERROR: ime needs: set <text> | commit <text> | cancel"], JSON.stringify(["", 0, 0, []])]);
}

function driverArgsHarness(flag) {
  const file = join(work, `args-${flag}.ps1`);
  writeFileSync(file, [
    importParts(join(SKILL, "run-tests.ps1"), ["Get-DriverArgs"], []),
    "$here = 'C:\\skill'; $Port = 100; $CdpPort = 200; $Headed = $false",
    "$lane = [pscustomobject]@{ Index = 3; Tag = 'abc'; Token = 'tok'; File = [pscustomobject]@{ FullName = 'C:\\s\\x.txt' } }",
    `$${flag} = $false; Emit @{ args = @(Get-DriverArgs $lane) }`,
    `$${flag} = $true; Emit @{ args = @(Get-DriverArgs $lane) }`,
    "[Environment]::Exit(0)"
  ].join("\n"));
  return file;
}

function driverArgs(flag) {
  return powershell(driverArgsHarness(flag)).records.map((x) => (x.args ?? []).flat());
}

async function switchChecks({ name, script, flag, run, lines, passLine, failLine, quoted }) {
  console.log(`\n${name} in driver.mjs and run-tests.ps1:\n`);
  const clean = await drive(["open", "expect true"], { args: [flag] });
  eq("the driver adds one passing check when the page refused no write", [clean.out.includes(passLine), clean.result], [true, "RESULT: 2/2 checks passed"]);
  const refused = await drive(["open", ...lines, "sleep 300", "expect true"], { args: [flag] });
  eq("and fails it, quoting each such line and no other, when one did",
    [refused.out.includes(failLine), refused.out.filter((l) => /^ {5}(exception|error|log): /.test(l)), refused.result],
    [true, quoted, "RESULT: 1/2 checks passed - 1 FAILED"]);
  const [off, on] = driverArgs(script);
  eq(`with ${name} off, run-tests.ps1 starts driver.mjs without the switch`, [off[0], off.includes(flag), off.slice(-2)], ["\"C:\\skill\\driver.mjs\"", false, ["--run-id", "abc"]]);
  eq(`with it on, it adds ${run} once`, [on.filter((a) => a === flag).length, on.slice(0, -1)], [1, off]);
  eq("run-tests.ps1 hands the lane's token to driver.mjs", off.slice(off.indexOf("--result-token"), off.indexOf("--result-token") + 2), ["--result-token", "tok"]);
}

async function freezeChecks() {
  await switchChecks({
    name: "cache freezing", script: "FreezeCaches", flag: "--freeze-caches", run: "--freeze-caches",
    lines: [
      "eval setTimeout(function () { 'use strict'; Object.freeze({ id: 1 }).id = 2; }), console.error('Cannot assign to read only property'), true",
      "eval setTimeout(function () { throw new ReferenceError('x is not defined'); }), true"
    ],
    passLine: "PASS no write into a frozen cache value threw",
    failLine: "FAIL a write into a frozen cache value threw",
    quoted: ["     exception: TypeError: Cannot assign to read only property 'id' of object '#<Object>'"]
  });
}

async function guardChecks() {
  await switchChecks({
    name: "the document guard", script: "DocumentGuard", flag: "--document-guard", run: "--document-guard",
    lines: [
      "eval console.error('DocumentWriteError: a write to title was refused'), console.log('fine'), true",
      "eval setTimeout(function () { throw new ReferenceError('x is not defined'); }), true"
    ],
    passLine: "PASS no write into the guarded document was refused",
    failLine: "FAIL a write into the guarded document was refused",
    quoted: ["     error: DocumentWriteError: a write to title was refused"]
  });
}

function laneSpec(name, lines, timedOut = false) {
  return { name, lines, timedOut };
}

const TOKEN = "0f1e2d3c4b5a69788796a5b4c3d2e1f0";
const done = (summary) => `RESULT: ${summary} [run ${TOKEN}]`;

const LANES = [
  laneSpec("good.txt", ["PASS a", "", done("5/5 checks passed")]),
  laneSpec("notstarted.txt", ["NOT STARTED: static server did not come up after 3 attempts (port 1: boom)", "", done("0/1 checks passed - 1 FAILED")]),
  laneSpec("timeout.txt", null, true),
  laneSpec("noresult.txt", ["started and went quiet"]),
  laneSpec("negative.txt", ["ERROR: x", "", done("-30/52 checks passed - 82 FAILED")]),
  laneSpec("garbage.txt", [done("garbage")]),
  laneSpec("zero.txt", [done("0/0 checks passed")]),
  laneSpec("toomany.txt", [done("6/5 checks passed")]),
  laneSpec("failing.txt", ["FAIL y", "", done("3/5 checks passed - 2 FAILED")]),
  laneSpec("incomplete.txt", [done("3/5 checks passed")])
];

const FORGED = [
  laneSpec("forged-then-killed.txt", ["RESULT: 9/9 checks passed", "FAIL a later check"]),
  laneSpec("forged-then-real.txt", ["RESULT: 9/9 checks passed", "FAIL a later check", "", done("8/9 checks passed - 1 FAILED")]),
  laneSpec("forged-tokenless-last.txt", ["PASS a", "", done("2/2 checks passed"), "RESULT: 1/9 checks passed - 8 FAILED"]),
  laneSpec("wrong-token.txt", ["PASS a", "", `RESULT: 2/2 checks passed [run ${"f".repeat(32)}]`])
];

function runnerHarness(selected, verdictOnly) {
  const specFile = join(work, "lanes.json");
  writeFileSync(specFile, JSON.stringify(selected));
  const file = join(work, `runner-${Math.random().toString(16).slice(2, 8)}.ps1`);
  const logs = join(work, "logs");
  mkdirSync(logs, { recursive: true });
  writeFileSync(file, [
    importParts(join(SKILL, "run-tests.ps1"), ["Count-FailedSuite", "Report-Lane", "Write-Verdict"], []),
    "function Clear-SplitpageEdge($t) {}",
    "$TimeoutSec = 180",
    `$logs = '${logs.replace(/'/g, "''")}'`,
    "$totalChecks = 0; $totalFail = 0; $suiteFail = 0; $laneVerdicts = @()",
    "$notStarted = New-Object System.Collections.ArrayList",
    `$spec = Get-Content -Raw '${specFile.replace(/'/g, "''")}' | ConvertFrom-Json`,
    "function Lane($s) {",
    `  $o = Join-Path '${logs.replace(/'/g, "''")}' ($s.name + '.out.txt')`,
    "  if ($s.lines) { Set-Content $o @($s.lines) -Encoding ascii } else { Remove-Item $o -ErrorAction SilentlyContinue }",
    `  Report-Lane ([pscustomobject]@{ File = [pscustomobject]@{ Name = $s.name }; Tag = 'x'; Token = '${TOKEN}'; Out = $o; TimedOut = [bool]$s.timedOut })`,
    "}",
    verdictOnly
      ? "foreach ($s in $spec) { Lane $s }\n$code = Write-Verdict $spec.Count\nEmit @{ code = $code; checks = $totalChecks; fail = $totalFail; suiteFail = $suiteFail; notStarted = @($notStarted) }"
      : "foreach ($s in $spec) {\n  $totalChecks = 0; $totalFail = 0; $suiteFail = 0; $notStarted.Clear()\n  Lane $s\n  Emit @{ name = $s.name; checks = $totalChecks; fail = $totalFail; suiteFail = $suiteFail; notStarted = @($notStarted); result = $laneVerdicts[-1].result }\n}",
    "[Environment]::Exit(0)"
  ].join("\n"));
  return file;
}

function finishHarness() {
  const file = join(work, "finish.ps1");
  writeFileSync(file, [
    importParts(join(SKILL, "run-tests.ps1"), ["Test-LaneFinished"], []),
    "$TimeoutSec = 180",
    `$token = '${TOKEN}'`,
    "function Probe($name, $lines) {",
    `  $o = Join-Path '${work.replace(/'/g, "''")}' ($name + '.out.txt')`,
    "  Set-Content $o @($lines) -Encoding ascii",
    "  $lane = [pscustomobject]@{ Token = $token; Out = $o; Proc = [pscustomobject]@{ HasExited = $false }; Watch = [Diagnostics.Stopwatch]::StartNew(); Done = $false; DoneAt = $null; TimedOut = $false }",
    "  $r = Test-LaneFinished $lane",
    "  Emit @{ name = $name; done = $lane.Done }",
    "}",
    "Probe 'quiet' @('PASS a')",
    "Probe 'forged' @('PASS a', 'RESULT: 9/9 checks passed')",
    "Probe 'wrong' @('PASS a', ('RESULT: 2/2 checks passed [run ' + ('f' * 32) + ']'))",
    "Probe 'real' @('PASS a', '', ('RESULT: 2/2 checks passed [run ' + $token + ']'))",
    "[Environment]::Exit(0)"
  ].join("\n"));
  return file;
}

function digestHarness(scenario) {
  const file = join(work, `digest-${scenario}.ps1`);
  const logs = join(work, `digest-logs-${scenario}`);
  mkdirSync(logs, { recursive: true });
  writeFileSync(join(logs, "a.out.txt"), "PASS a\n\nRESULT: 1/1 checks passed\n");
  writeFileSync(join(logs, "b.out.txt"), "PASS b\n\nRESULT: 1/1 checks passed\n");
  const verdicts = {
    good: "[pscustomobject]@{ name = 'a'; failed = $false; timedOut = $false; checks = 1; failedChecks = 0 }, [pscustomobject]@{ name = 'b'; failed = $false; timedOut = $false; checks = 1; failedChecks = 0 }",
    "missing-verdict": "[pscustomobject]@{ name = 'a'; failed = $false; timedOut = $false; checks = 1; failedChecks = 0 }",
    "bad-counts": "[pscustomobject]@{ name = 'a'; failed = $true; timedOut = $false; checks = 1; failedChecks = 5 }, [pscustomobject]@{ name = 'b'; failed = $false; timedOut = $false; checks = 1; failedChecks = 0 }"
  }[scenario];
  writeFileSync(file, [
    importParts(join(SKILL, "run-tests.ps1"), ["Write-Digest"], []),
    "$TimeoutSec = 180",
    `$here = '${SKILL.replace(/'/g, "''")}'`,
    `$logs = '${logs.replace(/'/g, "''")}'`,
    "$files = @([pscustomobject]@{ BaseName = 'a' }, [pscustomobject]@{ BaseName = 'b' })",
    `$laneVerdicts = @(${verdicts})`,
    "Write-Digest",
    "[Environment]::Exit(0)"
  ].join("\n"));
  return { file, logs };
}

function digestChecks() {
  console.log("\nrun-tests.ps1's Write-Digest:\n");
  const lastLine = (out) => out.split(/\r?\n/).filter((l) => l.trim() !== "").pop();

  const good = digestHarness("good");
  const ok = powershell(good.file);
  eq("a digest that is written ends the output with its path", lastLine(ok.out), join(good.logs, "digest.txt"));
  check("and says nothing about a refusal", !/digest not written/.test(ok.out), ok.out);

  for (const scenario of ["missing-verdict", "bad-counts"]) {
    const bad = digestHarness(scenario);
    const r = powershell(bad.file);
    check(`a verdicts file the digest tool refuses (${scenario}) is said on stdout with the exit code`, /digest not written: failure-digest\.mjs exited with code 1 \(see stderr\)/.test(r.out), r.out);
    check(`${scenario}: the refusal reason is on stderr`, /failure-digest: invalid verdicts/.test(r.err), r.err);
    eq(`${scenario}: no digest.txt is written and no path is printed`, [existsSync(join(bad.logs, "digest.txt")), /digest\.txt/.test(r.out)], [false, false]);
  }
}

function digestFlowHarness() {
  const file = join(work, "digest-flow.ps1");
  const logs = join(work, "digest-flow-logs");
  mkdirSync(logs, { recursive: true });
  writeFileSync(join(logs, "failing.out.txt"), `PASS a\nFAIL b\n\n${done("3/5 checks passed - 2 FAILED")}\n`);
  writeFileSync(join(logs, "failing.err.txt"), "");
  writeFileSync(join(logs, "forged-dead.out.txt"), "PASS a\nRESULT: 9/9 checks passed\nFAIL a later check\n");
  writeFileSync(join(logs, "forged-dead.err.txt"), "[driver] CDP socket closed\n[driver] fatal: edge crashed\n");
  writeFileSync(file, [
    importParts(join(SKILL, "run-tests.ps1"), ["Count-FailedSuite", "Report-Lane", "Write-Digest"], []),
    "function Clear-SplitpageEdge($t) {}",
    "$TimeoutSec = 180",
    `$here = '${SKILL.replace(/'/g, "''")}'`,
    `$logs = '${logs.replace(/'/g, "''")}'`,
    "$totalChecks = 0; $totalFail = 0; $suiteFail = 0; $laneVerdicts = @()",
    "$notStarted = New-Object System.Collections.ArrayList",
    "$files = @([pscustomobject]@{ BaseName = 'failing' }, [pscustomobject]@{ BaseName = 'forged-dead' })",
    "foreach ($f in $files) {",
    `  Report-Lane ([pscustomobject]@{ File = [pscustomobject]@{ Name = $f.BaseName + '.txt' }; Tag = 'x'; Token = '${TOKEN}'; Out = (Join-Path $logs ($f.BaseName + '.out.txt')); TimedOut = $false })`,
    "}",
    "Write-Digest",
    "[Environment]::Exit(0)"
  ].join("\n"));
  return { file, logs };
}

function laneHarness() {
  const file = join(work, "lanes-new.ps1");
  writeFileSync(file, [
    importParts(join(SKILL, "run-tests.ps1"), ["New-Lane"], []),
    "$RunId = 'abcd1234'",
    "$logs = 'C:\\logs'",
    "$i = 0",
    "foreach ($n in 1..6) { $i++; $l = New-Lane ([pscustomobject]@{ BaseName = \"s$n\"; Name = \"s$n.txt\" }) $i; Emit @{ index = $l.Index; tag = $l.Tag; token = $l.Token; out = $l.Out } }",
    "[Environment]::Exit(0)"
  ].join("\n"));
  return file;
}

function digestFlowChecks() {
  console.log("\nthe digest that run-tests.ps1 writes from its own verdicts:\n");
  const flow = digestFlowHarness();
  const r = powershell(flow.file);
  const digestPath = join(flow.logs, "digest.txt");
  const digest = existsSync(digestPath) ? readFileSync(digestPath, "utf8") : "";
  const headlines = digest.split(/\r?\n/).filter((l) => l.startsWith("== suite"));
  eq("a failing suite's digest headline has no run token", headlines[0], "== suite failing: RESULT: 3/5 checks passed - 2 FAILED");
  check("the token is nowhere in the digest", digest !== "" && !digest.includes(TOKEN) && !digest.includes("[run "), digest + r.out + r.err);
  check("a driver that died after a RESULT line the page printed has no forged headline", headlines[1] !== undefined && !headlines[1].includes("9/9"), headlines[1]);
  check("and the digest shows its stderr tail with the crash reason", digest.includes("  e [driver] fatal: edge crashed"), digest);

  const lanes = powershell(laneHarness()).records;
  check("every lane gets a 32-hex token", lanes.length === 6 && lanes.every((l) => /^[0-9a-f]{32}$/.test(l.token ?? "")), JSON.stringify(lanes.map((l) => l.token)));
  eq("and no two lanes share a token", new Set(lanes.map((l) => l.token)).size, lanes.length);
  eq("a lane's tag carries the run id and its number, and its log sits in the log directory", [lanes[2]?.tag, lanes[2]?.out], ["abcd1234s03", "C:\\logs\\s3.out.txt"]);
}

function runnerChecks() {
  console.log("\nrun-tests.ps1's Report-Lane and verdict:\n");

  const forgedRuns = Object.fromEntries(powershell(runnerHarness(FORGED, false)).records.map((r) => [r.name, r]));
  const forgedWant = {
    "forged-then-killed.txt": [1, 1, 1],
    "forged-then-real.txt": [9, 1, 1],
    "forged-tokenless-last.txt": [2, 0, 0],
    "wrong-token.txt": [1, 1, 1]
  };
  const forgedWhy = {
    "forged-then-killed.txt": "a RESULT line the page printed is not the driver's verdict, so a driver that never reported fails",
    "forged-then-real.txt": "the driver's own line wins over an earlier RESULT line the page printed",
    "forged-tokenless-last.txt": "a RESULT line without the run's token is ignored even when it is last",
    "wrong-token.txt": "a RESULT line carrying another run's token is not this run's verdict"
  };
  for (const [name, want] of Object.entries(forgedWant)) {
    const r = forgedRuns[name];
    eq(`${name}: ${forgedWhy[name]} ([checks, failed checks, failed suites] ${JSON.stringify(want)})`, [r?.checks, r?.fail, r?.suiteFail], want);
  }

  eq("each verdict carries the driver's own result line without the token, and null when the driver left none",
    Object.fromEntries(Object.keys(forgedWant).map((n) => [n, forgedRuns[n] && "result" in forgedRuns[n] ? forgedRuns[n].result : "(missing)"])), {
      "forged-then-killed.txt": null,
      "forged-then-real.txt": "RESULT: 8/9 checks passed - 1 FAILED",
      "forged-tokenless-last.txt": "RESULT: 2/2 checks passed",
      "wrong-token.txt": null
    });

  const finished = Object.fromEntries(powershell(finishHarness()).records.map((r) => [r.name, r.done]));
  eq("a lane is finished when the driver's tokened RESULT line appears, and not for a forged, another run's or no RESULT line", [finished.quiet, finished.forged, finished.wrong, finished.real], [false, false, false, true]);

  const each = Object.fromEntries(powershell(runnerHarness(LANES, false)).records.map((r) => [r.name, r]));
  const expected = {
    "good.txt": [5, 0, 0],
    "notstarted.txt": [1, 1, 1],
    "timeout.txt": [1, 1, 1],
    "noresult.txt": [1, 1, 1],
    "negative.txt": [1, 1, 1],
    "garbage.txt": [1, 1, 1],
    "zero.txt": [1, 1, 1],
    "toomany.txt": [1, 1, 1],
    "failing.txt": [5, 2, 1],
    "incomplete.txt": [5, 2, 1]
  };
  for (const [name, want] of Object.entries(expected)) {
    const r = each[name];
    eq(`${name}: checks, failed checks and failed suites are ${JSON.stringify(want)}`, [r?.checks, r?.fail, r?.suiteFail], want);
  }
  eq("only the NOT STARTED suite is listed as never started", Object.entries(each).filter(([, r]) => r.notStarted?.length).map(([n]) => n), ["notstarted.txt"]);

  const mixed = powershell(runnerHarness(LANES, true));
  const m = mixed.records[0];
  eq("a mixed run adds every suite to the totals", [m?.checks, m?.fail, m?.suiteFail], [5 + 1 + 1 + 1 + 1 + 1 + 1 + 1 + 5 + 5, 0 + 1 + 1 + 1 + 1 + 1 + 1 + 1 + 2 + 2, 9]);
  eq("it exits 1", m?.code, 1);
  check("its last lines say FAILED, the failed-suite count and the unstarted suite", /FAILED - 11\/22 checks passed across 10 suite\(s\), 9 suite\(s\) failed/.test(mixed.out) && /1 suite\(s\) never started and count as failed: notstarted\.txt/.test(mixed.out), mixed.out.slice(-600));

  const clean = powershell(runnerHarness([LANES[0], laneSpec("also.txt", [done("2/2 checks passed")])], true));
  eq("a run where every suite passes exits 0", clean.records[0]?.code, 0);
  check("and says ALL PASS with the totals", /ALL PASS - 7\/7 checks across 2 suite\(s\)/.test(clean.out), clean.out.slice(-300));
  check("and shows each suite's result line without the token", /RESULT: 2\/2 checks passed\s*$/m.test(clean.out) && !clean.out.includes("[run"), clean.out.slice(-300));

  const zero = powershell(runnerHarness([LANES[0], LANES[6]], true));
  eq("a suite that ran no checks fails the run", zero.records[0]?.code, 1);

  const staleTemp = join(work, "stale-temp");
  const staleLogs = join(staleTemp, "splitpage-testlogs");
  mkdirSync(staleLogs, { recursive: true });
  writeFileSync(join(staleLogs, "digest.txt"), "ALL PASS - 9/9 checks across 1 suite(s)\n");
  writeFileSync(join(staleLogs, "verdicts.json"), "{}");
  const aborted = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(SKILL, "run-tests.ps1"), "-Only", "zzz"], {
    encoding: "utf8", timeout: 60000, windowsHide: true, env: { ...process.env, TEMP: staleTemp, TMP: staleTemp }
  });
  eq("a run that aborts before any suite exits 1", aborted.status, 1);
  eq("and leaves no digest.txt or verdicts.json from an earlier run", [existsSync(join(staleLogs, "digest.txt")), existsSync(join(staleLogs, "verdicts.json"))], [false, false]);
  check("and prints no digest path", !/digest\.txt/.test(aborted.stdout ?? ""), aborted.stdout);
}

const ATOMS = String.raw`
Add-Type -Namespace T -Name Atom -MemberDefinition @'
[DllImport("kernel32.dll", CharSet=CharSet.Unicode)] public static extern ushort GlobalAddAtomW(string name);
[DllImport("kernel32.dll", CharSet=CharSet.Unicode)] public static extern ushort GlobalFindAtomW(string name);
'@
function Has($leaf) { [bool][T.Atom]::GlobalFindAtomW((Get-EdgeProfileName $leaf)) }
function Add($leaf) { [bool][T.Atom]::GlobalAddAtomW((Get-EdgeProfileName $leaf)) }
`;

function atomScript(name, lines) {
  const file = join(work, `atoms-${name}.ps1`);
  writeFileSync(file, [
    importParts(join(SKILL, "run-tests.ps1"), ["Clear-SplitpageEdge", "Remove-RunProfiles"], []),
    `. '${join(SKILL, "edge-names.ps1").replace(/'/g, "''")}'`,
    ATOMS,
    ...lines,
    "[Environment]::Exit(0)"
  ].join("\n"));
  return powershell(file);
}

const profileOf = (lines) => /profile=(splitpage-edge-\S+)/.exec(lines.join("\n"))?.[1];
const newTag = () => Math.random().toString(16).slice(2, 10).padEnd(8, "0");

async function killedDriver(tag) {
  const log = [];
  const child = spawn(process.execPath, [
    DRIVER, "--script", scriptFile(["open", "sleep 120000"]), "--root", siteRoot(true),
    "--port", String(await freePort()), "--cdp-port", String(await freePort()), "--run-id", tag
  ], { windowsHide: true, env: driverEnv(), stdio: ["ignore", "pipe", "pipe"] });
  children.push(child);
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { log.push(String(d)); });
  const deadline = Date.now() + 60000;
  while (!out.includes("at http")) {
    if (Date.now() > deadline) throw new Error(`the driver never opened its page: ${log.join("")}`);
    await new Promise((r) => setTimeout(r, 200));
  }
  const exited = new Promise((r) => child.once("exit", r));
  child.kill();
  await exited;
  return log.join("").split(/\r?\n/).filter((l) => l !== "");
}

async function edgeNameChecks() {
  console.log("\nthe names test browsers leave in Windows' atom table:\n");
  const names = atomScript("names", [
    "foreach ($leaf in @('splitpage-edge-a1b2c3d4s07-11223344', 'splitpage-edge-zz-55667788', 'splitpage-edge-q-0a1b')) { Emit @{ name = (Get-EdgeProfileName $leaf) } }"
  ]).records;
  eq("a profile folder gives the name Edge registers for it", names.map((x) => x.name), [
    "MSEdge.splitpageedgea111223344.Default",
    "MSEdge.splitpageedgezz55667788.Default",
    "MSEdge.splitpageedgeq0a1b.Default"
  ]);

  const tag = newTag() + "s01";
  const ran = await drive(["open"], { args: ["--run-id", tag] });
  const browser = ran.err.find((l) => l.includes("browser pid=")) ?? "";
  const own = profileOf(ran.err) ?? "";
  check("on Windows the driver starts Edge, headless, even with a Playwright Chromium present", /exe=.*\\msedge\.exe cdp=\d+ headless=true /.test(browser), browser);
  check("and logs its profile folder, the run id and 8 hex digits", new RegExp(`^splitpage-edge-${tag}-[0-9a-f]{8}$`).test(own), own);
  const after = atomScript("own", [`Emit @{ has = (Has '${own}') }`]).records[0];
  eq("a driver that ends removes its profile's name and folder", [after?.has, existsSync(join(work, "driver-temp", own))], [false, false]);

  // why: Windows refuses a few percent of names outright, so a refused one is swapped for another
  const logFile = join(work, "lane.err.txt");
  writeFileSync(logFile, ran.err.join("\n"), "ascii");
  const run = atomScript("lane", [
    "function Get-CimInstance {}",
    `$tag = '${tag}'; $own = '${own}'; $log = '${logFile.replace(/'/g, "''")}'`,
    "do { $other = 'splitpage-edge-' + $tag.Replace('s01', 's02') + '-' + [guid]::NewGuid().ToString('N').Substring(0, 8) } until (Add $other)",
    "$registered = Add $own",
    "$null = Add $own",
    "Add-Content $log ('[driver] edge profile=' + $other) -Encoding ascii",
    "Clear-SplitpageEdge $tag $log",
    "Emit @{ registered = $registered; own = (Has $own); other = (Has $other) }",
    "Remove-EdgeProfileName $other",
    "Emit @{ other = (Has $other) }"
  ]);
  const r = run.records;
  check("a lane's clean-up removes the name of the browser its driver logged, however often it was registered, and no other",
    r[0]?.own === false && r[0]?.other === true, JSON.stringify(r) + run.out + run.err);
  eq("a name is removed by its profile folder", r[1]?.other, false);

  const killedRun = newTag();
  const killedTag = killedRun + "s03";
  const killedLog = await killedDriver(killedTag);
  const killedFile = join(work, "killed.err.txt");
  writeFileSync(killedFile, killedLog.join("\n"), "ascii");
  const leaf = profileOf(killedLog) ?? "";
  const swept = atomScript("killed", [
    `$env:TEMP = '${join(work, "driver-temp").replace(/'/g, "''")}'; $leaf = '${leaf}'; $null = Add $leaf`,
    "$folder = Join-Path $env:TEMP $leaf",
    `$other = Join-Path $env:TEMP 'splitpage-edge-${newTag()}s01-0000ffff'; $null = New-Item -ItemType Directory -Force $other`,
    "Emit @{ folder = (Test-Path $folder) }",
    `Clear-SplitpageEdge '${killedTag}' '${killedFile.replace(/'/g, "''")}'`,
    "$deadline = (Get-Date).AddSeconds(60)",
    `do { $left = @(Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -like "*splitpage-edge-${killedTag}-*" }); if ($left) { Start-Sleep -Seconds 1 } } while ($left -and (Get-Date) -lt $deadline)`,
    `Remove-RunProfiles '${killedRun}'`,
    "Emit @{ browsers = $left.Count; has = (Has $leaf); folder = (Test-Path $folder); other = (Test-Path $other) }"
  ]);
  const [before, cleared] = swept.records;
  eq("after a driver is killed, the runner's clean-up leaves neither its browser, its profile's name nor its folder",
    [leaf !== "", before?.folder, cleared?.browsers, cleared?.has, cleared?.folder], [true, true, 0, false, false]);
  eq("and it leaves another run's profile folder alone", cleared?.other, true);
}

function sweepTagChecks() {
  console.log("\nwhich browsers run-tests.ps1's clean-up takes:\n");
  const file = join(work, "sweep-tags.ps1");
  writeFileSync(file, [
    importParts(join(SKILL, "run-tests.ps1"), ["Clear-SplitpageEdge"], []),
    "$leaves = @{ 1 = 'aaaa1111s10'; 2 = 'aaaa1111s100'; 3 = 'aaaa1111s109'; 4 = 'bbbb2222s10' }",
    "function Get-CimInstance { foreach ($k in 1..4) { [pscustomobject]@{ ProcessId = $k; CommandLine = ('msedge.exe --user-' + 'data-dir=C:\\t\\splitpage-edge-' + $leaves[$k] + '-0000ffff') } } }",
    "function Stop-Process { param($Id, [switch]$Force, $ErrorAction) $script:stopped += $Id }",
    "function Wait-Process { param($Id, $Timeout, $ErrorAction) }",
    "foreach ($tag in 'aaaa1111s10', 'aaaa1111') { $script:stopped = @(); Clear-SplitpageEdge $tag; Emit @{ stopped = @($script:stopped) } }",
    "[Environment]::Exit(0)"
  ].join("\n"));
  const run = powershell(file);
  eq("suite 10's clean-up leaves suites 100 to 109 alone", run.records[0]?.stopped, [1]);
  eq("the run's last clean-up takes every suite of its own run and none of another's", run.records[1]?.stopped, [1, 2, 3]);
}

function skillCopy(folder, suites) {
  mkdirSync(join(folder, "tests"), { recursive: true });
  for (const name of readdirSync(SKILL).filter((f) => /\.(ps1|mjs)$/.test(f))) copyFileSync(join(SKILL, name), join(folder, name));
  for (const name of suites) writeFileSync(join(folder, "tests", name), "sleep 120000\n");
}

const pickedBases = (run) => /auto-picked port bases: Port=(\d+) CdpPort=(\d+)/.exec(run.out);

function startRunner(folder, name, args = []) {
  const child = spawn("powershell", [
    "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(folder, "run-tests.ps1"), "-Parallel", "1", "-LogDir", join(work, `twin-logs-${name}`), ...args
  ], { windowsHide: true, env: driverEnv(), stdio: ["ignore", "pipe", "pipe"] });
  children.push(child);
  const run = { child, out: "", status: null };
  child.stdout.on("data", (d) => { run.out += d; });
  child.stderr.on("data", (d) => { run.out += d; });
  child.on("exit", (code) => { run.status = code; });
  return run;
}

async function until(done, what, limit = 60000) {
  const deadline = Date.now() + limit;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

async function twinRunChecks() {
  console.log("\ntwo run-tests.ps1 runs from one folder:\n");
  const folder = join(siteRoot(true), ".claude", "skills", "run-splitpage-app");
  skillCopy(folder, ["wait.txt"]);
  const runs = [startRunner(folder, "a")];
  try {
    await until(() => pickedBases(runs[0]), "the first run's ports");
    runs.push(startRunner(folder, "b"));
    await until(() => pickedBases(runs[1]), "the second run's ports");
    const [, port, cdp] = pickedBases(runs[0]);
    const [, otherPort, otherCdp] = pickedBases(runs[1]);
    check("a second run takes other ports while the first has bound none of its own", port !== otherPort && cdp !== otherCdp, `${port}/${cdp} and ${otherPort}/${otherCdp}`);
    runs.push(startRunner(folder, "c", ["-Port", port, "-CdpPort", cdp, "-TimeoutSec", "5"]));
    await until(() => runs[2].status !== null, "the run given the first run's ports");
    eq("a run given another run's ports refuses and starts nothing",
      [runs[2].status, /nothing was started/.test(runs[2].out), runs[2].out.includes("(started)")], [1, true, false]);
  } finally {
    for (const run of runs) stop(run.child);
  }
}

async function closeRangeChecks() {
  console.log("\nrun-tests.ps1 in a folder whose two port ranges start close together:\n");
  const search = join(work, "close-ranges.ps1");
  writeFileSync(search, [
    importParts(join(SKILL, "run-tests.ps1"), ["Get-StableSeed"], []),
    `$stem = '${join(work, "close-").replace(/'/g, "''")}'`,
    "foreach ($n in 1..200000) {",
    "  $folder = $stem + $n + '\\.claude\\skills\\run-splitpage-app'",
    "  $seed = Get-StableSeed $folder",
    "  if ([int]($seed % 100) -eq 99 -and [int](($seed / 100) % 100) -eq 1) { Emit @{ folder = $folder }; break }",
    "}",
    "[Environment]::Exit(0)"
  ].join("\n"));
  const folder = powershell(search).records[0]?.folder;
  skillCopy(folder, Array.from({ length: 201 }, (_, i) => `${String(i + 1).padStart(3, "0")}.txt`));
  const run = startRunner(folder, "close");
  try {
    await until(() => pickedBases(run) || run.status !== null, "ports for 201 suites", 180000);
    const [, port, cdp] = (pickedBases(run) ?? []).map(Number);
    check("ranges that start 200 apart are moved further apart than 201 suites", port >= 29900 && cdp - port >= 201, run.out);
  } finally {
    stop(run.child);
  }
}

function leftoverFolderChecks() {
  console.log("\nrun-tests.ps1's profile folders that stay:\n");
  const temp = mkdtempSync(join(work, "held-temp-"));
  const file = join(work, "held-folder.ps1");
  writeFileSync(file, [
    importParts(join(SKILL, "run-tests.ps1"), ["Remove-RunProfiles"], []),
    `$env:TEMP = '${temp.replace(/'/g, "''")}'`,
    "$folder = Join-Path $env:TEMP 'splitpage-edge-cccc3333s01-0000ffff'",
    "$null = New-Item -ItemType Directory -Force $folder",
    "$held = [IO.File]::Open((Join-Path $folder 'lock'), 'Create', 'ReadWrite', 'None')",
    "Remove-RunProfiles 'cccc3333' 2",
    "Emit @{ kept = (Test-Path $folder) }",
    "$held.Dispose()",
    "Remove-RunProfiles 'cccc3333' 2",
    "Emit @{ kept = (Test-Path $folder) }",
    "[Environment]::Exit(0)"
  ].join("\n"));
  const run = powershell(file);
  const [first, second] = run.out.split(/^JSON .*$/m);
  eq("a held folder is waited for, then deleted once it is free", run.records.map((r) => r.kept), [true, false]);
  check("a folder that stays is named", /not deleted after 2s: .*splitpage-edge-cccc3333s01-0000ffff/.test(first ?? ""), run.out + run.err);
  check("and nothing is said once it is deleted", second !== undefined && !/splitpage-edge/.test(second), second);
}

function defaultLaneChecks() {
  console.log("\nrun-tests.ps1's default lane count:\n");
  const file = join(work, "default-lanes.ps1");
  writeFileSync(file, [
    importParts(join(SKILL, "run-tests.ps1"), ["Get-DefaultLanes"], []),
    "function Lanes($processors, $others, $gb) { Get-DefaultLanes $processors $others $(if ($null -ne $gb) { [long]($gb * 1GB) }) }",
    "Emit @{ lanes = @((Lanes 32 0 64), (Lanes 8 0 64), (Lanes 32 0 $null), (Lanes 8 0 $null)) }",
    "Emit @{ lanes = @((Lanes 32 0 13), (Lanes 32 0 12), (Lanes 32 0 8), (Lanes 32 0 5.9)) }",
    "Emit @{ lanes = @((Lanes 32 0 4.4), (Lanes 32 0 2), (Lanes 32 0 0), (Lanes 1 0 64), (Lanes 32 40 64)) }",
    "Emit @{ lanes = @((Lanes 32 1 64), (Lanes 32 2 64), (Lanes 32 1 $null), (Lanes 32 1 8), (Lanes 32 1 6)) }",
    "[Environment]::Exit(0)"
  ].join("\n"));
  const run = powershell(file);
  const r = run.records.map((x) => x.lanes);
  check("the lane count was worked out for every case", r.length === 4, run.out + run.err);
  eq("with plenty of memory, or none readable, the processor count alone decides", r[0], [18, 4, 18, 4]);
  eq("little free memory gives fewer lanes", r[1], [18, 16, 8, 3]);
  eq("there is always at least one lane", r[2], [1, 1, 1, 1, 1]);
  eq("other runs still divide the count, and memory can lower it further", r[3], [9, 6, 9, 8, 4]);
}

try {
  defaultLaneChecks();
  sweepTagChecks();
  leftoverFolderChecks();
  await twinRunChecks();
  await closeRangeChecks();
  await edgeNameChecks();
  await serverChecks();
  await resultChecks();
  await imeChecks();
  await freezeChecks();
  await guardChecks();
  runnerChecks();
  digestChecks();
  digestFlowChecks();
} catch (e) {
  check("the checks ran to the end", false, e instanceof Error ? e.stack : String(e));
} finally {
  for (const c of children) stop(c);
  rmSync(work, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failures.length} failed, ${skipped} skipped on ${process.platform}\n`);
if (failures.length) {
  for (const f of failures) console.log("  " + f);
  process.exit(1);
}
