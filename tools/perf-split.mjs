import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { cpus, freemem, release, totalmem } from "node:os";
import { join, resolve } from "node:path";
import { isMain } from "./main-module.mjs";
import { median } from "./perf-stats.mjs";
import { REPO } from "./source-scan.mjs";
import { SCENE_BEATS, VARIANTS, beatId, busyPercent, openLab, outDir } from "./split-lab.mjs";

const USAGE = "usage: node tools/perf-split.mjs <out-dir> [--sizes 300,1000] [--variants full,contain,no-timeline,contain-no-timeline,folded] [--rounds 5] [--port 24100] [--page <index.html>] [--no-trace]";
const CATEGORIES = ["devtools.timeline", "blink.user_timing", "toplevel", "v8"];
const EDIT_TRIALS = 3;
const TYPED = "a take by the window at dusk";
const SETTLE_MS = 450;
export const PARTS = Object.freeze(["script", "style", "layout", "paint", "gc", "other"]);
const PART_OF = new Map([
  ...["EventDispatch", "FunctionCall", "RunMicrotasks", "EvaluateScript", "TimerFire", "FireAnimationFrame", "FireIdleCallback", "ParseHTML", "v8.callFunction", "V8.HandleInterrupts"].map((name) => [name, "script"]),
  ...["UpdateLayoutTree", "RecalculateStyles"].map((name) => [name, "style"]),
  ["Layout", "layout"],
  ...["PrePaint", "Paint", "Layerize", "UpdateLayer", "UpdateLayerTree", "Commit", "CompositeLayers"].map((name) => [name, "paint"]),
  ...["MinorGC", "MajorGC", "V8.GCScavenger", "V8.GCFinalizeMC", "V8.GCIncrementalMarking"].map((name) => [name, "gc"])
]);

export function attribute(events) {
  const marks = events.filter((e) => e.name?.startsWith("lab:")).sort((a, b) => a.ts - b.ts);
  if (!marks.length) throw new Error("the trace holds no lab mark");
  const { pid, tid } = marks[0];
  const spans = events.filter((e) => e.ph === "X" && e.pid === pid && e.tid === tid && e.dur > 0 && PART_OF.has(e.name))
    .map((e) => ({ part: PART_OF.get(e.name), from: e.ts, to: e.ts + e.dur })).sort((a, b) => a.from - b.from || b.to - a.to);
  const slices = [], stack = [];
  let at = 0;
  const advance = (to) => {
    const top = stack.at(-1);
    if (top && to > at) slices.push({ part: top.part, forced: (top.part === "style" || top.part === "layout") && stack.some((s) => s.part === "script"), from: at, to });
    at = Math.max(at, to);
  };
  for (const span of spans) {
    while (stack.length && stack.at(-1).to <= span.from) { advance(stack.at(-1).to); stack.pop(); }
    advance(span.from);
    stack.push(span);
  }
  while (stack.length) { advance(stack.at(-1).to); stack.pop(); }
  const windows = [];
  marks.forEach((mark, index) => {
    const start = /^lab:start:(.*)$/.exec(mark.name);
    if (!start) return;
    const end = marks.slice(index + 1).find((m) => m.name === `lab:end:${start[1]}`);
    if (!end) throw new Error(`no end mark for ${start[1]}`);
    windows.push({ label: start[1], from: mark.ts, to: end.ts });
  });
  const total = (from, to) => {
    const sum = { script: 0, style: 0, layout: 0, paint: 0, gc: 0, forced: 0 };
    for (const slice of slices) {
      const us = Math.min(to, slice.to) - Math.max(from, slice.from);
      if (us <= 0) continue;
      sum[slice.part] += us / 1000;
      if (slice.forced) sum.forced += us / 1000;
    }
    return sum;
  };
  return windows.map((w, index) => {
    const frame = total(w.from, w.to), wall = (w.to - w.from) / 1000;
    const settleEnd = Math.min(windows[index + 1]?.from ?? Infinity, w.to + SETTLE_MS * 1000);
    const after = total(w.to, settleEnd);
    return { label: w.label, wall, ...frame, other: Math.max(0, wall - frame.script - frame.style - frame.layout - frame.paint - frame.gc), settle: after.script + after.style + after.layout + after.paint + after.gc };
  });
}

async function run({ port, variant, beats, trace, page }) {
  const lab = await openLab({ port, variant, beats, page });
  const latencies = [], note = (label, ms) => latencies.push({ label, ms });
  const pause = (ms = SETTLE_MS) => new Promise((r) => setTimeout(r, ms));
  const need = (ok, what) => { if (!ok) throw new Error(`${variant} ${beats}: ${what}`); };
  const events = [];
  const pressed = async (label, press) => {
    await lab.call("(label) => window.__lab.arm(label)", label);
    await press();
    await lab.until("window.__lab.last !== null", label);
    note(label, await lab.js("window.__lab.last"));
  };
  try {
    if (trace) {
      lab.on("Tracing.dataCollected", ({ value }) => { for (const event of value) events.push(event); });
      await lab.send("Tracing.start", { transferMode: "ReportEvents", traceConfig: { recordMode: "recordAsMuchAsPossible", includedCategories: CATEGORIES } });
    }
    note("open", await lab.call("(doc) => window.__lab.open(doc)", lab.document));
    await pause(1500);
    const middle = Math.floor(beats / 2 / SCENE_BEATS) * SCENE_BEATS + 12;
    if (variant === "folded") {
      const keep = `s${Math.floor(middle / SCENE_BEATS) + 1}`;
      await lab.call(`async (keep) => { for (const s of window.__splitpageFormats.state().sections) if (s.id !== keep) { document.querySelector('#rows > .section-header[data-section-id="' + s.id + '"] .section-fold').click(); await window.__lab.frame(); } }`, keep);
      await pause(1000);
      need(await lab.js("document.querySelectorAll('#rows > .row').length") === SCENE_BEATS, "the scenes did not fold");
    }
    const baseline = await lab.js("window.__lab.signature()");
    const facts = await lab.js("({ rows: document.querySelectorAll('#rows > .row').length, elements: document.querySelectorAll('#rows *').length, height: document.scrollingElement.scrollHeight })");
    const anchors = variant === "folded" ? { middle } : { start: 1, middle, end: beats - 3 };
    for (const [place, index] of Object.entries(anchors)) {
      for (let i = 0; i < EDIT_TRIALS; i++) {
        need(await lab.call("(id) => window.__lab.caret(id)", beatId(index)), "the caret was not placed");
        await pause(300);
        await pressed(`insert ${place}`, () => lab.key("Enter", { vk: 13, modifiers: 2 }));
        await pause();
        need(await lab.call("(id) => { const ids = window.__lab.ids(), at = ids.indexOf(id) + 1; return document.activeElement === window.__lab.cell(ids[at]) && ids.length; }", beatId(index)) === beats + 1, "the insert is wrong");
        await pressed(`undo ${place}`, () => lab.key("z", { code: "KeyZ", vk: 90, modifiers: 2 }));
        await pause();
        need(await lab.js("window.__lab.signature()") === baseline, "undo did not restore the script");
      }
    }
    for (let i = 0; i < 6; i++) {
      note("status", await lab.call(`async (id) => (await window.__lab.timed('status', () => window.__lab.row(id).querySelector('[data-action="cycle-status"]').click())).ms`, beatId(middle)));
      await pause();
    }
    need(await lab.call("(id) => window.__lab.caret(id)", beatId(middle)), "the typing caret was not placed");
    await pause(300);
    const before = await lab.call("(id) => window.__lab.cell(id).textContent", beatId(middle));
    for (const char of TYPED) { await pressed("typing", () => lab.key(char, { text: char, vk: char.toUpperCase().charCodeAt(0) })); await pause(30); }
    await pause();
    need((await lab.call("(id) => window.__lab.cell(id).textContent", beatId(middle))).replace(/\u00a0/g, " ") === before.replace(/\u00a0/g, " ") + TYPED, "the typed text is wrong");
    if (variant !== "folded") {
      await lab.js("(document.activeElement.blur(), scrollTo({ top: 400, behavior: 'instant' }))");
      await pause();
      for (const ms of await lab.js(`(async () => { const out = []; for (let i = 1; i <= 20; i++) { out.push((await window.__lab.timed('scroll jump', () => { const top = document.scrollingElement; scrollTo({ top: 400 + (top.scrollHeight - innerHeight - 400) * i / 20, behavior: 'instant' }); })).ms); await window.__lab.wait(40); } return out; })()`)) note("scroll jump", ms);
      await lab.js("scrollTo({ top: 400, behavior: 'instant' })");
      await pause();
      for (const ms of await lab.js(`(async () => { const out = []; for (let i = 0; i < 60; i++) { out.push((await window.__lab.timed('scroll glide', () => scrollBy({ top: 120, behavior: 'instant' }))).ms); await new Promise(requestAnimationFrame); } return out; })()`)) note("scroll glide", ms);
    }
    for (let i = 0; i < 4; i++) {
      await lab.js("window.__lab.resized = new Promise((done) => addEventListener('resize', () => { const t = performance.now(); performance.mark('lab:start:resize'); window.__lab.frame().then(() => { performance.mark('lab:end:resize'); done(performance.now() - t); }); }, { capture: true, once: true })); 1");
      await lab.send("Emulation.setDeviceMetricsOverride", { width: i % 2 ? 1400 : 1180, height: 900, deviceScaleFactor: 1, mobile: false });
      note("resize", await lab.js("window.__lab.resized"));
      await pause();
    }
    for (let i = 0; i < 3; i++) {
      await lab.js("document.querySelector('#btn-write').click()");
      await lab.until("window.__writerFlowTest.on()", "Writer");
      await pause(800);
      note("return to Split", await lab.js("(async () => (await window.__lab.timed('return to Split', async () => { document.querySelector('#btn-split').click(); while (window.__writerFlowTest.on()) await window.__lab.frame(); })).ms)()"));
      await pause(800);
    }
    if (trace) {
      const complete = new Promise((done) => lab.on("Tracing.tracingComplete", done));
      await lab.send("Tracing.end");
      await complete;
    }
    need(lab.errors.length === 0, `the page threw ${lab.errors[0]}`);
    const parts = trace ? attribute(events) : [];
    for (const label of trace ? new Set(latencies.map((l) => l.label)) : []) {
      const seen = median(latencies.filter((l) => l.label === label).map((l) => l.ms)), traced = median(parts.filter((p) => p.label === label).map((p) => p.wall));
      need(Math.abs(seen - traced) < Math.max(3, seen * 0.1), `${label} took ${seen} ms but its trace window is ${traced} ms`);
    }
    return { variant, beats, facts, browser: await lab.browser(), latencies, parts };
  } finally { await lab.close(); }
}

export function summarise(runs) {
  const rows = [];
  for (const beats of [...new Set(runs.map((r) => r.beats))]) {
    for (const label of [...new Set(runs.flatMap((r) => r.latencies.map((l) => l.label)))]) {
      for (const variant of [...new Set(runs.map((r) => r.variant))]) {
        const mine = runs.filter((r) => r.beats === beats && r.variant === variant);
        const perRun = mine.map((r) => r.latencies.filter((l) => l.label === label).map((l) => l.ms)).filter((list) => list.length).map(median);
        if (!perRun.length) continue;
        const parts = mine.flatMap((r) => r.parts.filter((p) => p.label === label));
        rows.push({ beats, label, variant, runs: perRun, latency: median(perRun), ...Object.fromEntries([...PARTS, "forced", "settle"].map((part) => [part, parts.length ? median(parts.map((p) => p[part])) : null])) });
      }
    }
  }
  return rows;
}

const fixed = (value) => value === null || value === undefined ? "" : value.toFixed(1);

export function table(rows) {
  return ["| Beats | Operation | Variant | Latency | Per-run medians | Script | Style | Layout | Paint | GC | Other | Forced | After frame |", `|${" --- |".repeat(13)}`,
    ...rows.map((r) => `| ${r.beats} | ${r.label} | ${r.variant} | ${fixed(r.latency)} | ${r.runs.map(fixed).join(", ")} | ${[...PARTS, "forced", "settle"].map((part) => fixed(r[part])).join(" | ")} |`)].join("\n");
}

export function parseArgs(argv) {
  const args = { out: null, sizes: [300, 1000], variants: Object.keys(VARIANTS), rounds: 5, port: 24100, page: undefined, trace: true, error: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--sizes") args.sizes = (argv[++i] ?? "").split(",").map(Number);
    else if (argv[i] === "--variants") args.variants = (argv[++i] ?? "").split(",");
    else if (argv[i] === "--rounds") args.rounds = Number(argv[++i]);
    else if (argv[i] === "--port") args.port = Number(argv[++i]);
    else if (argv[i] === "--page") args.page = resolve(argv[++i] ?? "");
    else if (argv[i] === "--no-trace") args.trace = false;
    else if (argv[i].startsWith("-") || args.out) args.error = `unknown argument ${argv[i]}`;
    else args.out = argv[i];
  }
  const whole = (n, low, high) => Number.isInteger(n) && n >= low && n <= high;
  if (!args.error && !args.out) args.error = "an output folder is required";
  if (!args.error && !args.sizes.every((n) => whole(n, 100, 5000))) args.error = "--sizes takes whole numbers from 100 to 5000";
  if (!args.error && !args.variants.every((name) => Object.hasOwn(VARIANTS, name))) args.error = `--variants takes ${Object.keys(VARIANTS).join(", ")}`;
  if (!args.error && !whole(args.rounds, 1, 25)) args.error = "--rounds takes 1 to 25";
  if (!args.error && !whole(args.port, 1024, 65534)) args.error = "--port takes 1024 to 65534";
  return args;
}

export async function main(argv) {
  const args = parseArgs(argv);
  if (args.error) { console.error(`perf-split: ${args.error}\n${USAGE}`); return 2; }
  const out = outDir(args.out), runs = [];
  const git = (...rest) => spawnSync("git", rest, { cwd: REPO, encoding: "utf8" }).stdout.trim();
  const machine = { when: new Date().toISOString(), commit: git("rev-parse", "HEAD"), dirty: git("status", "--porcelain") !== "", cpu: `${cpus()[0]?.model.trim()} x${cpus().length}`, os: release(), memoryGb: Math.round(totalmem() / 2 ** 30), node: process.version, trace: args.trace, page: args.page };
  for (let round = 0; round < args.rounds; round++) {
    const turn = round % args.variants.length;
    const order = [...args.variants.slice(turn), ...args.variants.slice(0, turn)];
    for (const beats of args.sizes) for (const variant of order) {
      const busy = await busyPercent(), freeGb = +(freemem() / 2 ** 30).toFixed(1);
      const result = await run({ port: args.port, variant, beats, trace: args.trace, page: args.page });
      runs.push({ round: round + 1, busy, freeGb, ...result });
      console.error(`perf-split: round ${round + 1} ${beats} ${variant} done, machine ${busy}% busy before it`);
      writeFileSync(join(out, "runs.json"), JSON.stringify({ machine, runs }));
    }
  }
  const text = table(summarise(runs));
  writeFileSync(join(out, "summary.md"), `${JSON.stringify(machine)}\n\nBusy before each run: ${runs.map((r) => r.busy).join(", ")}%\n\n${text}\n`);
  console.log(text);
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
