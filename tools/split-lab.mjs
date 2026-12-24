import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { REPO } from "./source-scan.mjs";

export const VIEWPORT = Object.freeze({ width: 1400, height: 900 });
export const SCENE_BEATS = 25;
const CONTAIN = "#rows > .row { content-visibility: auto; contain-intrinsic-block-size: auto 150px; } " +
  "#rows > .row:is(:focus-within, .has-menu-open, :has(.is-tagging)) { content-visibility: visible; }";
const NO_TIMELINE = "#rundown { display: none !important; }";
export const VARIANTS = Object.freeze({ full: "", contain: CONTAIN, "no-timeline": NO_TIMELINE, "contain-no-timeline": CONTAIN + " " + NO_TIMELINE, folded: "" });

const SENTENCES = [
  "Hold on the workbench until the hands come in.",
  "This is the part that takes the longest, so go slowly and check each step before moving on.",
  "It works.",
  "The old seals lift out in strips, and the channel underneath should be bare metal from one end to the other."
];
const SHAPES = [[320, 180], [180, 320], [400, 120], [240, 240]];
const STATUSES = ["todo", "ready", "shot"];
const STAMP = "2026-01-01T00:00:00.000Z";
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json" };

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const length = Buffer.alloc(4), check = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  check.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, check]);
}

function picture(seed) {
  const [width, height] = SHAPES[seed % SHAPES.length];
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const stride = 1 + width * 3, pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) pixels.set([1, (seed * 7) & 255, (y + seed * 13) & 255, seed >> 8], y * stride);
  return "data:image/png;base64," + Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header), chunk("IDAT", deflateSync(pixels)), chunk("IEND", Buffer.alloc(0))
  ]).toString("base64");
}

const prose = (from, count) => Array.from({ length: count }, (_, n) => SENTENCES[(from + n) % SENTENCES.length]).join(" ");

export const beatId = (index) => `b${index + 1}`;
export const commented = (index) => index % 10 === 4;

export function splitDocument(beats) {
  let pictures = 0;
  const comments = [];
  const rows = Array.from({ length: beats }, (_, i) => {
    const row = { id: beatId(i), status: STATUSES[i % 3], visualText: `Shot ${i + 1}. ${prose(i, i % 4)}`, audioText: `Beat ${i + 1}. ${prose(i + 1, 1 + (i * 7) % 9)}` };
    if (commented(i)) {
      const id = `note${i + 1}`;
      row.audioText += ` <span class="cmt-anchor" data-cmt="${id}">marked words ${i + 1}</span> and on.`;
      comments.push({ id, rowId: row.id, field: "audioText", anchorId: id, quotedText: `marked words ${i + 1}`, author: "Lab", body: `Note ${i + 1}`, resolved: false, resolvedBy: null, resolvedAt: null, assignee: "", createdAt: STAMP, updatedAt: STAMP, replies: [] });
    }
    if (i % 5 === 0) row.lengthSeconds = 3 + i % 4 * 9;
    if (i % 5 === 1) row.visualImage = picture(++pictures);
    if (i % 10 === 3) row.imageLinks = [{ href: `https://example.com/reference-${i + 1}.mp4` }];
    if (i % 25 === 6) row.moreImages = Array.from({ length: 3 }, () => ({ visualImage: picture(++pictures) }));
    return row;
  });
  const sections = Array.from({ length: Math.ceil(beats / SCENE_BEATS) }, (_, i) => ({ id: `s${i + 1}`, name: `Scene ${i + 1}`, firstSceneId: beatId(i * SCENE_BEATS) }));
  return { schema: 2, title: "Split rendering fixture", wordsPerMinute: 150, rows, sections, comments, people: [], productionTags: [] };
}

export const PAGE = `(() => {
  if (window.__lab) return;
  const F = window.__splitpageFormats;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const frame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  const lab = window.__lab = {
    wait, frame, last: null,
    style(css) { const s = document.createElement('style'); s.textContent = css; document.head.append(s); },
    ids: () => F.state().rows.map((r) => r.id),
    row: (id) => document.querySelector('#rows > .row[data-id="' + id + '"]'),
    cell: (id, side = 'audioText') => document.querySelector('#rows .cell-editable[data-field="' + side + '"][data-id="' + id + '"]'),
    signature: () => JSON.stringify([F.state().rows.map((r) => [r.id, r.status, r.visualText, r.audioText, r.lengthSeconds, r.imageRef, r.imageLinks, r.moreImages]), F.state().sections, F.state().comments]),
    async timed(label, act) {
      performance.mark('lab:start:' + label);
      const t = performance.now();
      const result = await act();
      await frame();
      const ms = performance.now() - t;
      performance.mark('lab:end:' + label);
      return { ms, result };
    },
    arm(label) {
      lab.last = null;
      addEventListener('keydown', (e) => {
        performance.mark('lab:start:' + label, { startTime: e.timeStamp });
        requestAnimationFrame(() => setTimeout(() => { performance.mark('lab:end:' + label); lab.last = performance.now() - e.timeStamp; }, 0));
      }, { capture: true, once: true });
    },
    async open(doc) {
      const file = new File([JSON.stringify(doc)], 'split-lab.splitpage', { type: 'application/json' });
      const { ms, result } = await lab.timed('open', () => F.openFile(file));
      if (result !== true || F.state().rows.length !== doc.rows.length) throw new Error('the fixture did not open');
      return ms;
    },
    caret(id, side) {
      const cell = lab.cell(id, side), range = document.createRange(), sel = getSelection();
      cell.scrollIntoView({ block: 'center', behavior: 'instant' });
      cell.focus();
      range.selectNodeContents(cell); range.collapse(false);
      sel.removeAllRanges(); sel.addRange(range);
      return document.activeElement === cell;
    }
  };
})()`;

export function findBrowser() {
  const found = [process.env.SPLITPAGE_CHROME, ...[process.env["ProgramFiles(x86)"], process.env.ProgramFiles].map((base) => base && join(base, "Microsoft", "Edge", "Application", "msedge.exe")),
    "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find((path) => path && existsSync(path));
  if (!found) throw new Error("no Chromium or Edge found; set SPLITPAGE_CHROME");
  return found;
}

function serve(port, page) {
  const server = http.createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    const asked = resolve(REPO, "." + (path === "/" ? "/index.html" : path)), file = asked === join(REPO, "index.html") ? page : asked;
    if (!asked.startsWith(REPO + sep) || !existsSync(file) || !statSync(file).isFile()) { response.statusCode = 404; response.end(); return; }
    response.setHeader("Content-Type", MIME[extname(file).toLowerCase()] ?? "application/octet-stream");
    response.end(readFileSync(file));
  });
  return new Promise((done, fail) => { server.once("error", fail); server.listen(port, "127.0.0.1", () => done(server)); });
}

async function connect(port) {
  for (let i = 0; i < 100; i++) {
    const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json(), () => []);
    const page = list.find((target) => target.type === "page");
    if (page) {
      const socket = new WebSocket(page.webSocketDebuggerUrl);
      await new Promise((done, fail) => { socket.addEventListener("open", done, { once: true }); socket.addEventListener("error", () => fail(new Error("CDP did not connect")), { once: true }); });
      return socket;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`no page target on port ${port}`);
}

function stopTree(child) {
  if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  else child.kill("SIGKILL");
}

export async function openLab({ port, variant = "full", beats, page = join(REPO, "index.html"), windowed = false }) {
  if (!existsSync(page)) throw new Error(`${page} is not built; run \`node build.mjs --test\` first`);
  const profile = mkdtempSync(join(tmpdir(), "splitpage-split-lab-"));
  const server = await serve(port, page);
  const browser = spawn(findBrowser(), [...(windowed ? ["--window-position=-2600,100", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding"] : ["--headless=new", "--disable-gpu"]), `--remote-debugging-port=${port + 1}`, `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check",
    `--disable-features=Translate,msEdgeSplitScreen,msImplicitSignin${windowed ? ",CalculateNativeWinOcclusion" : ""}`, `--window-size=${VIEWPORT.width},${VIEWPORT.height}`, "about:blank"], { stdio: "ignore" });
  let socket = null, next = 0;
  const pending = new Map(), errors = [], listeners = new Map();
  const close = async () => {
    socket?.close();
    stopTree(browser);
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    for (let i = 0; i < 20; i++) {
      try { rmSync(profile, { recursive: true, force: true }); return; } catch { await new Promise((r) => setTimeout(r, 200)); }
    }
  };
  let gone = null;
  const lost = (reason) => {
    gone ??= reason;
    for (const waiting of pending.values()) { clearTimeout(waiting.timer); waiting.fail(new Error(`${waiting.method}: ${gone}`)); }
    pending.clear();
  };
  browser.once("exit", (code, signal) => lost(`the browser exited (${code ?? signal})`));
  const send = (method, params = {}, timeout = 60000) => new Promise((done, fail) => {
    if (gone) { fail(new Error(`${method}: ${gone}`)); return; }
    const id = ++next;
    const timer = setTimeout(() => { pending.delete(id); fail(new Error(`${method} timed out`)); }, timeout);
    pending.set(id, { done, fail, timer, method });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const js = async (expression) => {
    const reply = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true });
    if (reply.exceptionDetails) throw new Error(`page: ${reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text}`);
    return reply.result.value;
  };
  const until = async (expression, what) => {
    const end = Date.now() + 30000;
    while (Date.now() < end) {
      if (await js(`!!(${expression})`).catch(() => false)) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`timed out waiting for ${what}`);
  };
  const call = (fn, ...args) => js(`(${fn})(${args.map((a) => JSON.stringify(a)).join(",")})`);
  const key = async (name, { code = name, vk, modifiers = 0, text } = {}) => {
    const base = { key: name, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers };
    await send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...base, ...(text ? { text } : {}) });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
  };
  try {
    socket = await connect(port + 1);
    socket.addEventListener("close", () => lost("the page connection closed"));
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data), waiting = pending.get(message.id);
      if (message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
      if (message.method) for (const listener of listeners.get(message.method) ?? []) listener(message.params);
      if (!waiting) return;
      pending.delete(message.id);
      clearTimeout(waiting.timer);
      if (message.error) waiting.fail(new Error(`${waiting.method}: ${message.error.message}`));
      else waiting.done(message.result);
    });
    await send("Page.enable");
    await send("Runtime.enable");
    await send("Emulation.setFocusEmulationEnabled", { enabled: true });
    if (!windowed) await send("Emulation.setDeviceMetricsOverride", { ...VIEWPORT, deviceScaleFactor: 1, mobile: false });
    await send("Page.addScriptToEvaluateOnNewDocument", { source: "try { localStorage.setItem('splitpage-onboarding', JSON.stringify({ v: 1, done: true, skipped: true, at: 'harness' })); localStorage.setItem('splitpage-rundown-min', '0'); } catch {} window.__splitpageNoNewTab = true; window.__splitpageNoRemote = true;" });
    await send("Page.navigate", { url: `http://localhost:${port}/index.html` });
    await until("document.readyState === 'complete' && window.__splitpageFormats && document.querySelector('#rows > .row')", "the app");
    await js(PAGE);
    await call("(css) => window.__lab.style(css)", VARIANTS[variant]);
  } catch (error) { await close(); throw error; }
  const on = (method, listener) => { listeners.set(method, [...listeners.get(method) ?? [], listener]); };
  return { send, js, call, until, key, on, errors, close, gone: () => gone, document: splitDocument(beats), browser: async () => (await send("Browser.getVersion")).product };
}

function cpuTimes() {
  return cpus().reduce((sum, cpu) => ({ idle: sum.idle + cpu.times.idle, total: sum.total + Object.values(cpu.times).reduce((a, b) => a + b, 0) }), { idle: 0, total: 0 });
}

export async function busyPercent(ms = 1000) {
  const from = cpuTimes();
  await new Promise((r) => setTimeout(r, ms));
  const to = cpuTimes();
  return Math.round(100 * (1 - (to.idle - from.idle) / (to.total - from.total)));
}

export function outDir(path) {
  const out = resolve(path);
  mkdirSync(out, { recursive: true });
  return out;
}
