import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { cpus, freemem, release, totalmem } from "node:os";
import { join, resolve } from "node:path";
import { isMain } from "./main-module.mjs";
import { attribute } from "./perf-split.mjs";
import { median } from "./perf-stats.mjs";
import { REPO } from "./source-scan.mjs";
import { VARIANTS, beatId, busyPercent, openLab, outDir } from "./split-lab.mjs";

const USAGE = "usage: node tools/perf-resize.mjs <out-dir> [--builds base=<index.html>,head=<index.html>] [--sizes 300,1000] [--variants full,no-timeline] [--rounds 5] [--port 24300] [--trace] [--windowed]";
const CATEGORIES = ["devtools.timeline", "blink.user_timing", "toplevel", "v8"];
const WIDE = 1400, NARROW = 1180, HEIGHT = 900, STEP = 8, DRAG_MS = 2400;
export const FRAME_MS = 1000 / 60;

export const PAGE = `(() => {
  const lab = window.__lab;
  const box = (el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map((v) => Math.round(v * 100) / 100); };
  lab.resize = {
    arm(label) {
      const asked = performance.now();
      lab.resized = new Promise((done) => addEventListener('resize', () => {
        const t = performance.now();
        performance.mark('lab:start:' + label);
        lab.frame().then(() => { performance.mark('lab:end:' + label); done([performance.now() - t, performance.now() - asked]); });
      }, { capture: true, once: true }));
    },
    record() {
      const run = { frames: [], resizes: [], on: true };
      const size = () => { run.resizes.push([performance.now(), innerWidth]); };
      const tick = (now) => { run.frames.push(now); if (run.on) requestAnimationFrame(tick); };
      addEventListener('resize', size, { capture: true });
      requestAnimationFrame(tick);
      run.stop = () => { run.on = false; removeEventListener('resize', size, { capture: true }); };
      lab.drag = run;
    },
    async settle() {
      const run = lab.drag, shape = () => [innerWidth, document.scrollingElement.scrollHeight, window.__rundownTest.x(1e9)].join();
      const block = document.querySelector('#rundown .rd-block:last-child');
      let last = '', place = '', changed = performance.now(), exact = changed, same = 0;
      while (same < 30) {
        await lab.frame();
        const now = shape(), put = block.style.left;
        same++;
        if (now !== last) { last = now; same = 0; changed = performance.now(); }
        if (put !== place) { place = put; same = 0; exact = performance.now(); }
      }
      run.stop();
      const [at, width] = run.resizes.at(-1);
      return { frames: run.frames, resizes: run.resizes, final: changed - at, exact: exact - at, width };
    },
    geometry() {
      const all = (selector) => Array.from(document.querySelectorAll(selector), (el) => [el.dataset.row ?? el.dataset.id ?? el.textContent, getComputedStyle(el).display, ...box(el)]);
      return {
        width: innerWidth,
        blocks: all('#rundown .rd-block'),
        parts: Array.from(document.querySelectorAll('#rundown .rd-block > *, #rundown .rd-in > *'), (el) => [el.className.baseVal ?? el.className, getComputedStyle(el).display, getComputedStyle(el).opacity, ...box(el)]),
        strip: all('#rundown .rd-tick, #rundown .rd-label, #rundown .rd-section, #rundown .rundown-playhead, #rundown .rd-length'),
        rows: all('#rows > *'),
        chrome: all('.topbar, .topbar-row, .topbar-row *, .col-head')
      };
    }
  };
})()`;

export function dragWidth(ms) {
  const turn = DRAG_MS / 2, at = Math.min(ms, DRAG_MS) % DRAG_MS;
  const share = ms >= DRAG_MS ? 0 : at <= turn ? at / turn : 2 - at / turn;
  return Math.round(WIDE - (WIDE - NARROW) * share);
}

const quantile = (values, q) => { const sorted = [...values].sort((a, b) => a - b); return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * q) - 1)]; };

export function dragStats({ frames, resizes, final, exact }) {
  const from = resizes[0][0], to = resizes.at(-1)[0];
  const during = frames.filter((t) => t >= from - FRAME_MS && t <= to + FRAME_MS * 2);
  const gaps = during.slice(1).map((t, i) => t - during[i]);
  const missed = gaps.reduce((sum, gap) => sum + Math.max(0, Math.round(gap / FRAME_MS) - 1), 0);
  const rest = Math.max(0, ...frames.slice(1).map((t, i) => t > to + FRAME_MS * 2 ? t - frames[i] : 0));
  return { interval: median(gaps), p95: quantile(gaps, 0.95), worst: Math.max(...gaps), dropped: 100 * missed / (gaps.length + missed), sizes: resizes.length, final, exact, rest };
}

async function run({ port, variant, beats, trace, page, windowed }) {
  const lab = await openLab({ port, variant, beats, page, windowed });
  const samples = [], events = [], note = (label, value) => samples.push({ label, value });
  const settled = async () => {
    for (let last = "", i = 0; i < 30; i++) {
      await pause(300);
      const shape = await lab.js("window.__lab.resize.geometry()"), text = JSON.stringify(shape);
      if (text === last) return shape;
      last = text;
    }
    throw new Error(`${variant} ${beats}: the page never came to rest`);
  };
  const pause = (ms = 450) => new Promise((r) => setTimeout(r, ms));
  const need = (ok, what) => { if (!ok) throw new Error(`${variant} ${beats}: ${what}`); };
  let windowId = null, frame = 0;
  const size = (width) => windowed ? lab.send("Browser.setWindowBounds", { windowId, bounds: { width: width + frame, height: HEIGHT } })
    : lab.send("Emulation.setDeviceMetricsOverride", { width, height: HEIGHT, deviceScaleFactor: 1, mobile: false });
  const step = async (label, width) => {
    await lab.call("(label) => window.__lab.resize.arm(label)", label);
    await size(width);
    const [ms, whole] = await lab.js("window.__lab.resized");
    note(label, ms);
    note(`${label} from request`, whole);
  };
  const drag = async (label) => {
    await lab.js("window.__lab.resize.record()");
    const began = performance.now();
    let sent = WIDE;
    for (let at = 0; at < DRAG_MS || sent !== WIDE;) {
      const width = dragWidth(at);
      if (width !== sent) { await size(width); sent = width; }
      const spent = performance.now() - began;
      await pause(Math.max(1, (Math.floor(spent / FRAME_MS) + 1) * FRAME_MS - spent));
      at = performance.now() - began;
    }
    const seen = await lab.js("window.__lab.resize.settle()");
    need(seen.width === WIDE, `the drag ended at ${seen.width}`);
    for (const [name, value] of Object.entries(dragStats(seen))) note(`${label} ${name}`, value);
  };
  try {
    await lab.js(PAGE);
    if (windowed) {
      windowId = (await lab.send("Browser.getWindowForTarget")).windowId;
      await lab.send("Browser.setWindowBounds", { windowId, bounds: { width: WIDE, height: HEIGHT } });
      await pause(800);
      frame = WIDE - await lab.js("innerWidth");
      await size(WIDE);
    }
    await lab.call("(doc) => window.__lab.open(doc)", lab.document);
    await pause(1500);
    await lab.js("scrollTo({ top: 400, behavior: 'instant' })");
    await pause(800);
    if (trace) {
      lab.on("Tracing.dataCollected", ({ value }) => { for (const event of value) events.push(event); });
      await lab.send("Tracing.start", { transferMode: "ReportEvents", traceConfig: { recordMode: "recordAsMuchAsPossible", includedCategories: CATEGORIES } });
    }
    for (let i = 0; i < 12; i++) { await step("jump", i % 2 ? WIDE : NARROW); await pause(); }
    for (let i = 1; i <= 24; i++) { await step("step", WIDE - STEP * (i <= 12 ? i : 24 - i)); await pause(60); }
    for (let i = 0; i < 3; i++) { await pause(); await drag("drag"); }
    if (trace) {
      const complete = new Promise((done) => lab.on("Tracing.tracingComplete", done));
      await lab.send("Tracing.end");
      await complete;
    }
    const shapes = [];
    if (variant === "full") {
      for (const width of [WIDE, 1299, NARROW, 1000, 760, 640, WIDE]) {
        await size(width);
        await pause();
        shapes.push(await settled());
      }
      need(JSON.stringify(shapes[0]) === JSON.stringify(shapes.at(-1)), "the page did not return to its first shape");
    }
    await lab.call("(id) => window.__lab.caret(id)", beatId(Math.floor(beats / 2)));
    await pause(800);
    const held = "(() => { const s = getSelection(); return [document.activeElement.dataset.id, document.activeElement.dataset.field, s.anchorOffset, s.isCollapsed, s.anchorNode?.nodeName].join(); })()";
    const before = await lab.js(held);
    await drag("focused drag");
    need(await lab.js(held) === before, "the drag moved the caret");
    need(lab.errors.length === 0, `the page threw ${lab.errors[0]}`);
    return { variant, beats, browser: await lab.browser(), samples, shapes, parts: trace ? attribute(events) : [], events: trace ? events : null };
  } finally { await lab.close(); }
}

export function summarise(runs) {
  const rows = [], series = (run) => `${run.build} ${run.variant}`;
  for (const beats of [...new Set(runs.map((r) => r.beats))]) for (const label of [...new Set(runs.flatMap((r) => r.samples.map((s) => s.label)))]) for (const name of [...new Set(runs.map(series))]) {
    const mine = runs.filter((r) => r.beats === beats && series(r) === name);
    const perRun = mine.map((r) => r.samples.filter((s) => s.label === label).map((s) => s.value)).filter((list) => list.length);
    if (!perRun.length) continue;
    const parts = mine.flatMap((r) => r.parts.filter((p) => p.label === label));
    rows.push({ beats, label, name, value: median(perRun.map(median)), p95: median(perRun.map((list) => quantile(list, 0.95))), runs: perRun.map(median),
      ...Object.fromEntries(["script", "style", "layout", "paint", "gc", "other"].map((part) => [part, parts.length ? median(parts.map((p) => p[part])) : null])) });
  }
  return rows;
}

const fixed = (value) => value === null ? "" : value.toFixed(1);

export function table(rows) {
  return ["| Beats | Measure | Build and variant | Median | p95 | Per-run medians | Script | Style | Layout | Paint | GC | Other |", `|${" --- |".repeat(12)}`,
    ...rows.map((r) => `| ${r.beats} | ${r.label} | ${r.name} | ${fixed(r.value)} | ${fixed(r.p95)} | ${r.runs.map(fixed).join(", ")} | ${["script", "style", "layout", "paint", "gc", "other"].map((part) => fixed(r[part])).join(" | ")} |`)].join("\n");
}

export function parseArgs(argv) {
  const args = { out: null, builds: [["head", join(REPO, "index.html")]], sizes: [300, 1000], variants: ["full"], rounds: 5, port: 24300, trace: false, windowed: false, error: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--sizes") args.sizes = (argv[++i] ?? "").split(",").map(Number);
    else if (argv[i] === "--builds") args.builds = (argv[++i] ?? "").split(",").map((pair) => { const at = pair.indexOf("="); return [pair.slice(0, Math.max(0, at)), resolve(pair.slice(at + 1))]; });
    else if (argv[i] === "--variants") args.variants = (argv[++i] ?? "").split(",");
    else if (argv[i] === "--rounds") args.rounds = Number(argv[++i]);
    else if (argv[i] === "--port") args.port = Number(argv[++i]);
    else if (argv[i] === "--trace") args.trace = true;
    else if (argv[i] === "--windowed") args.windowed = true;
    else if (argv[i].startsWith("-") || args.out) args.error = `unknown argument ${argv[i]}`;
    else args.out = argv[i];
  }
  const whole = (n, low, high) => Number.isInteger(n) && n >= low && n <= high;
  if (!args.error && !args.out) args.error = "an output folder is required";
  if (!args.error && !args.builds.every(([name]) => name)) args.error = "--builds takes name=path pairs";
  if (!args.error && !args.sizes.every((n) => whole(n, 100, 5000))) args.error = "--sizes takes whole numbers from 100 to 5000";
  if (!args.error && !args.variants.every((name) => Object.hasOwn(VARIANTS, name) && name !== "folded")) args.error = "--variants takes full, contain, no-timeline, contain-no-timeline";
  if (!args.error && !whole(args.rounds, 1, 25)) args.error = "--rounds takes 1 to 25";
  if (!args.error && !whole(args.port, 1024, 65534)) args.error = "--port takes 1024 to 65534";
  return args;
}

export async function main(argv) {
  const args = parseArgs(argv);
  if (args.error) { console.error(`perf-resize: ${args.error}\n${USAGE}`); return 2; }
  const out = outDir(args.out), runs = [], shapes = new Map();
  const digest = (text) => createHash("sha256").update(text).digest("hex").slice(0, 16);
  const machine = { when: new Date().toISOString(), builds: Object.fromEntries(args.builds.map(([name, page]) => [name, digest(readFileSync(page))])), cpu: `${cpus()[0]?.model.trim()} x${cpus().length}`, os: release(), memoryGb: Math.round(totalmem() / 2 ** 30), node: process.version, trace: args.trace, windowed: args.windowed };
  const cases = args.builds.flatMap(([build, page]) => args.variants.map((variant) => ({ build, page, variant })));
  let same = true;
  for (let round = 0; round < args.rounds; round++) {
    const turn = round % cases.length, order = [...cases.slice(turn), ...cases.slice(0, turn)];
    for (const beats of args.sizes) for (const { build, page, variant } of order) {
      const busy = await busyPercent(), freeGb = +(freemem() / 2 ** 30).toFixed(1);
      const { events, shapes: seen, ...result } = await run({ port: args.port, variant, beats, trace: args.trace, page, windowed: args.windowed });
      if (events) writeFileSync(join(out, `trace-${build}-${variant}-${beats}-${round + 1}.json`), JSON.stringify(events));
      for (const shape of seen) for (const [part, value] of Object.entries(shape)) {
        const key = `${beats} ${shape.width} ${part}`, text = JSON.stringify(value), first = shapes.get(key);
        if (!first) shapes.set(key, { build, text });
        else if (first.text !== text) {
          same = false;
          console.error(`perf-resize: ${build} and ${first.build} differ at ${key}`);
          writeFileSync(join(out, `differs-${key.replace(/ /g, "-")}.json`), JSON.stringify({ [first.build]: JSON.parse(first.text), [`${build} `]: value }));
        }
      }
      runs.push({ round: round + 1, build, busy, freeGb, ...result });
      console.error(`perf-resize: round ${round + 1} ${beats} ${build} ${variant} done, machine ${busy}% busy before it`);
      writeFileSync(join(out, "runs.json"), JSON.stringify({ machine, runs }));
    }
  }
  const text = table(summarise(runs));
  writeFileSync(join(out, "summary.md"), `${JSON.stringify(machine)}\n\nBusy before each run: ${runs.map((r) => r.busy).join(", ")}%\n\nSettled geometry at seven widths: ${same ? "the same in every run" : "DIFFERS"}\n\n${text}\n`);
  console.log(text);
  console.log(same ? "settled geometry matches" : "SETTLED GEOMETRY DIFFERS");
  return same ? 0 : 1;
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
