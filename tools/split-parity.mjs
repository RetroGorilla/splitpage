import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isMain } from "./main-module.mjs";
import { VARIANTS, beatId, commented, openLab, outDir } from "./split-lab.mjs";

const USAGE = "usage: node tools/split-parity.mjs <out-dir> [--size 300] [--variant contain] [--port 24200] [--against <index.html>]";
const digest = (data) => createHash("sha256").update(data).digest("hex").slice(0, 16);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

const PROBES = {
  async "comment marker numbers"(lab) {
    const marks = [];
    for (const id of [5, 15, 25, 95].map((n) => `b${n}`)) {
      await lab.call("async (id) => { window.__lab.row(id).scrollIntoView({ block: 'center', behavior: 'instant' }); await window.__lab.wait(300); }", id);
      const clip = await lab.call("(id) => { const r = window.__lab.row(id).querySelector('.cmt-anchor').getClientRects(), b = r[r.length - 1]; return { x: b.right - 22 + scrollX, y: b.top - 4 + scrollY, width: 24, height: b.height + 8, scale: 4 }; }", id);
      marks.push(digest((await lab.send("Page.captureScreenshot", { format: "png", clip })).data));
    }
    return { pictures: marks };
  },
  async "accessible text"(lab) {
    const { nodes } = await lab.send("Accessibility.getFullAXTree");
    const text = nodes.filter((n) => n.role?.value === "StaticText" && /^(Shot|Beat) \d+\./.test(n.name?.value ?? "")).map((n) => n.name.value);
    return { cells: text.length, digest: digest(text.join("\n")) };
  },
  async "screen at the top"(lab) {
    await lab.js("(document.activeElement.blur(), scrollTo({ top: 0, behavior: 'instant' }))");
    await pause(700);
    return digest((await lab.send("Page.captureScreenshot", { format: "png" })).data);
  },
  async "jump to unseen beats"(lab, beats) {
    await lab.js("scrollTo({ top: 600, behavior: 'instant' })");
    await pause(500);
    return lab.call(`async (ids) => { const out = []; for (const id of ids) {
      const row = window.__lab.row(id), middle = () => { const r = row.getBoundingClientRect(); return Math.round(r.top + r.height / 2 - innerHeight / 2); };
      row.scrollIntoView({ block: 'center', behavior: 'instant' }); await window.__lab.frame(); const first = middle(); await window.__lab.wait(300); out.push([first, middle()]); } return out; }`,
    [0.8, 0.3, 0.6, 0.95, 0.1].map((share) => beatId(Math.floor(beats * share))));
  },
  async "scroll up through unseen beats"(lab) {
    await lab.js("scrollTo({ top: document.scrollingElement.scrollHeight, behavior: 'instant' })");
    await pause(500);
    return lab.js(`(async () => { let moved = 0, worst = 0; for (let i = 0; i < 60; i++) {
      const rows = [...document.querySelectorAll('#rows > .row')], seen = rows.find((r) => r.getBoundingClientRect().top > 160), was = seen.getBoundingClientRect().top, from = scrollY;
      scrollBy({ top: -200, behavior: 'instant' }); await window.__lab.frame(); await new Promise(requestAnimationFrame); await window.__lab.frame();
      const off = Math.abs(seen.getBoundingClientRect().top - was - 200); if (from > 600 && off > 2) { moved++; worst = Math.max(worst, off); } } return { stepsThatJumped: moved, worstPx: Math.round(worst) }; })()`);
  },
  async "page height changes while scrolling"(lab) {
    return lab.js(`(async () => { const top = document.scrollingElement, first = top.scrollHeight; for (let y = 0; y < top.scrollHeight; y += 700) { scrollTo({ top: y, behavior: 'instant' }); await window.__lab.frame(); } return Math.abs(top.scrollHeight - first) > 2; })()`);
  },
  async "select and read text across beats"(lab, beats) {
    const read = await lab.call("async (from, to) => { const r = document.createRange(), s = getSelection(); document.activeElement.blur(); scrollTo({ top: 0, behavior: 'instant' }); await window.__lab.wait(300); r.setStartBefore(window.__lab.row(from)); r.setEndAfter(window.__lab.row(to)); s.removeAllRanges(); s.addRange(r); const now = s.toString(); await window.__lab.frame(); await window.__lab.frame(); const later = s.toString(); s.removeAllRanges(); await window.__lab.frame(); return { now, later, rows: document.querySelector('#rows').innerText }; }", beatId(2), beatId(beats - 2));
    return Object.fromEntries(Object.entries(read).map(([name, text]) => [name, { length: text.length, beats: new Set(text.match(/Beat \d+\./g)).size, digest: digest(text) }]));
  },
  async "copy every beat"(lab, beats) {
    const read = await lab.call("async (from, to) => { const T = window.__sceneSelectTest, data = new DataTransfer(); document.activeElement.blur(); T.select(from, to); await window.__lab.frame(); const selected = T.ids().length; document.body.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true })); T.clear(); await window.__lab.frame(); return { selected, text: data.getData('text/plain'), html: data.getData('text/html') }; }", beatId(0), beatId(beats - 1));
    return { selected: read.selected, beats: new Set(read.text.match(/Beat \d+\./g)).size, text: digest(read.text), html: digest(read.html) };
  },
  async "drag a selection across beats"(lab) {
    await lab.js("scrollTo({ top: 0, behavior: 'instant' })");
    await pause(500);
    const [a, b] = await lab.call("(ids) => ids.map((id) => { const r = window.__lab.cell(id).getBoundingClientRect(); return { x: r.left + 30, y: r.top + 12 }; })", [beatId(0), beatId(2)]);
    const mouse = (type, point, buttons) => lab.send("Input.dispatchMouseEvent", { type, x: Math.round(point.x), y: Math.round(point.y), button: "left", buttons, clickCount: 1 });
    await mouse("mousePressed", a, 1);
    for (let i = 1; i <= 8; i++) await mouse("mouseMoved", { x: a.x, y: a.y + (b.y - a.y) * i / 8 }, 1);
    await mouse("mouseReleased", b, 0);
    const picked = await lab.js("({ text: getSelection().toString().length, beats: window.__sceneSelectTest.ids().length })");
    await lab.key("Escape", { vk: 27 });
    await pause(300);
    return picked;
  },
  async "page text search"(lab, beats) {
    return lab.call("async (text) => { scrollTo({ top: 0, behavior: 'instant' }); getSelection().removeAllRanges(); await window.__lab.frame(); const found = window.find(text); await window.__lab.frame(); const r = getSelection().rangeCount ? getSelection().getRangeAt(0).getBoundingClientRect() : null; return { found, onScreen: !!r && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight }; }", `Beat ${beats - 20}.`);
  },
  async "caret geometry in an unseen beat"(lab, beats) {
    return lab.call("async (id) => { scrollTo({ top: 0, behavior: 'instant' }); await window.__lab.wait(400); const cell = window.__lab.cell(id), r = document.createRange(); r.setStart(cell.firstChild, 5); r.collapse(true); const c = r.getClientRects()[0], row = window.__lab.row(id).getBoundingClientRect(); return c ? [Math.round(c.left), Math.round(c.top - row.top), Math.round(c.height)] : null; }", beatId(Math.floor(beats * 0.7)));
  },
  async "compose while scrolled away"(lab, beats) {
    const id = beatId(Math.floor(beats * 0.55));
    await lab.call("(id) => window.__lab.caret(id)", id);
    await pause(300);
    await lab.send("Input.imeSetComposition", { text: "かな", selectionStart: 2, selectionEnd: 2 });
    await lab.js("scrollTo({ top: 0, behavior: 'instant' })");
    await pause(500);
    await lab.send("Input.imeSetComposition", { text: "かなで", selectionStart: 3, selectionEnd: 3 });
    await lab.send("Input.insertText", { text: "仮名" });
    await pause(700);
    const result = await lab.call("(id) => { const row = window.__splitpageFormats.state().rows.find((r) => r.id === id); return { kept: row.audioText.endsWith('仮名'), once: row.audioText.split('仮名').length === 2, focus: document.activeElement === window.__lab.cell(id) }; }", id);
    await lab.key("z", { code: "KeyZ", vk: 90, modifiers: 2 });
    await pause(500);
    return result;
  },
  async "Tab into unseen beats"(lab) {
    await lab.js("scrollTo({ top: 0, behavior: 'instant' })");
    await lab.call("(id) => window.__lab.caret(id)", beatId(4));
    const path = [];
    for (let i = 0; i < 80; i++) {
      await lab.key("Tab", { vk: 9 });
      path.push(await lab.js("(() => { const a = document.activeElement, r = a.getBoundingClientRect(); return [a.closest('[data-id]')?.dataset.id ?? a.id, r.height > 0 && r.bottom > 0 && r.top < innerHeight]; })()"));
    }
    return { path: digest(JSON.stringify(path.map((p) => p[0]))), last: path.at(-1)[0], offScreen: path.filter((p) => !p[1]).length };
  },
  async "beat menu is reachable"(lab) {
    return lab.call("async (id) => { document.activeElement.blur(); const row = window.__lab.row(id); row.scrollIntoView({ block: 'center', behavior: 'instant' }); await window.__lab.wait(300); row.querySelector('.row-more').click(); await window.__lab.wait(300); const items = [...row.querySelectorAll('.row-menu-item')].filter((e) => e.getBoundingClientRect().height > 0); const hit = items.filter((e) => { const r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); }).length; row.querySelector('.row-more').click(); await window.__lab.wait(300); return { items: items.length, hit }; }", beatId(24));
  },
  async "format bar is reachable"(lab) {
    return lab.call("async (id) => { window.__lab.caret(id); const sel = getSelection(); sel.selectAllChildren(window.__lab.cell(id)); await window.__lab.wait(400); const bar = window.__lab.cell(id).closest('.field-wrap').querySelector('.mini-toolbar'), all = [...bar.querySelectorAll('button')].filter((b) => b.getBoundingClientRect().height > 0 && b.checkVisibility({ visibilityProperty: true })); return { buttons: all.length, hit: all.filter((b) => { const r = b.getBoundingClientRect(); return b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); }).length }; }", beatId(30));
  },
  async "drag a beat"(lab, beats) {
    await lab.js("(document.activeElement.blur(), scrollTo({ top: 0, behavior: 'instant' }))");
    await pause(500);
    const before = await lab.js("JSON.stringify(window.__lab.ids())");
    const [from, to] = await lab.call("(a, b) => { const g = window.__lab.row(a).querySelector('.row-head').getBoundingClientRect(), r = window.__lab.row(b).getBoundingClientRect(); return [{ x: g.left + 8, y: g.top + 8 }, { x: r.left + 300, y: r.bottom - 12 }]; }", beatId(0), beatId(1));
    const mouse = (type, x, y, buttons) => lab.send("Input.dispatchMouseEvent", { type, x: Math.round(x), y: Math.round(y), button: "left", buttons, clickCount: 1 });
    await mouse("mousePressed", from.x, from.y, 1);
    await mouse("mouseMoved", from.x, from.y + 10, 1);
    const started = await lab.js("document.querySelectorAll('#rows .row.is-dragging').length");
    for (let i = 0; i < 2; i++) { await mouse("mouseMoved", to.x, to.y, 1); await pause(150); }
    await mouse("mouseReleased", to.x, to.y, 0);
    await pause(700);
    const order = await lab.js("window.__lab.ids().slice(0, 4)");
    if (await lab.js("JSON.stringify(window.__lab.ids())") !== before) { await lab.key("z", { code: "KeyZ", vk: 90, modifiers: 2 }); await pause(700); }
    return { started, order, undone: await lab.js("JSON.stringify(window.__lab.ids())") === before, beats };
  },
  async "timeline click to a far beat"(lab, beats) {
    const id = beatId(Math.floor(beats * 0.9));
    await lab.js("scrollTo({ top: 0, behavior: 'instant' })");
    await pause(400);
    return lab.call("async (id) => { document.querySelector('#rundown .rd-block[data-row=\"' + id + '\"]').click(); await window.__lab.wait(1200); const r = window.__lab.row(id).getBoundingClientRect(); return { fromMiddle: Math.round(r.top + r.height / 2 - innerHeight / 2), onScreen: r.bottom > 0 && r.top < innerHeight }; }", id);
  },
  async "print this page"(lab) {
    await lab.js("scrollTo({ top: 0, behavior: 'instant' })");
    await pause(300);
    const pdf = Buffer.from((await lab.send("Page.printToPDF", {})).data, "base64").toString("latin1");
    return { pages: (pdf.match(/\/Type \/Page\b/g) ?? []).length };
  },
  async "exports"(lab) {
    const texts = await lab.js("(() => { const F = window.__splitpageFormats, s = F.state(), clean = (t) => t.replaceAll(s.docId, 'doc').replace(/\\d{4}-\\d\\d-\\d\\dT[\\d:.]+Z/g, 'time'); return [F.buildSplitpage(s), F.buildMarkdown(s), F.buildStandaloneHtml()].map(clean); })()");
    return { kinds: texts.map((t) => digest(t)), everyBeat: texts.map((t) => t.includes("Beat 1.") && t.includes("marked words 295")) };
  }
};

async function probe(variant, beats, port, page) {
  const lab = await openLab({ port, variant, beats, page }), out = {};
  try {
    await lab.call("(doc) => window.__lab.open(doc)", lab.document);
    await pause(1500);
    for (const [name, run] of Object.entries(PROBES)) {
      try { out[name] = await run(lab, beats); } catch (error) { out[name] = { error: error.message.split("\n")[0] }; }
      console.error(`split-parity: ${variant}: ${name}${out[name]?.error ? `: ${out[name].error}` : ""}`);
      if (lab.gone()) throw new Error(`${variant}: ${lab.gone()} during "${name}"`);
    }
    out["page errors"] = lab.errors;
    return { out, browser: await lab.browser() };
  } finally { await lab.close(); }
}

export async function main(argv) {
  const args = { out: null, size: 300, variant: "contain", port: 24200, against: undefined };
  for (let i = 0; i < argv.length; i++) {
    const flag = { "--size": "size", "--variant": "variant", "--port": "port", "--against": "against" }[argv[i]];
    if (flag) args[flag] = flag === "variant" ? argv[++i] : flag === "against" ? resolve(argv[++i] ?? "") : Number(argv[++i]);
    else if (argv[i].startsWith("-") || args.out) { console.error(`split-parity: unknown argument ${argv[i]}\n${USAGE}`); return 2; }
    else args.out = argv[i];
  }
  if (!args.out || !Object.hasOwn(VARIANTS, args.variant) || !(args.size >= 300) || !(args.port >= 1024)) { console.error(`split-parity: ${USAGE}`); return 2; }
  const full = await probe("full", args.size, args.port), name = args.against ? "against" : args.variant, other = await probe(args.against ? "full" : args.variant, args.size, args.port + 10, args.against);
  const commentCount = Array.from({ length: args.size }, (_, i) => i).filter(commented).length;
  const rows = Object.keys(full.out).map((probed) => ({ name: probed, same: JSON.stringify(full.out[probed]) === JSON.stringify(other.out[probed]), full: full.out[probed], [name]: other.out[probed] }));
  writeFileSync(join(outDir(args.out), "parity.json"), JSON.stringify({ browser: full.browser, size: args.size, commentCount, rows }, null, 2));
  for (const row of rows) console.log(`${row.same ? "same" : "DIFF"}  ${row.name}\n        full ${JSON.stringify(row.full)}${row.same ? "" : `\n        ${name} ${JSON.stringify(row[name])}`}`);
  return rows.every((row) => row.same) ? 0 : 1;
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
