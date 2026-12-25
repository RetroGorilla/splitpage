import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { cpus, freemem, totalmem, platform, release, arch, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { REPO } from "./source-scan.mjs";
import { isMain } from "./main-module.mjs";
import { MIXED_FIXTURE, MIXED_MEASUREMENTS, mixedConditions, mixedSuite, workReport } from "./perf-mixed.mjs";
import { EARLIER_RECORDS, PERCENTILE_RULE, latencyFigures, median } from "./perf-stats.mjs";

const DRIVER = join(REPO, ".claude", "skills", "run-splitpage-app", "driver.mjs");
export const TYPED = "The quick brown fox films a take by the window at dusk.";
export const KEY_GAP_MS = 60;
const SPLITS = 5;
const EXPORT_RUNS = 5;
const PICTURES = 10;
const PICTURE_BYTES = 1024 * 1024;
const IMAGE_TRIALS = 3;
const FIXTURES = ["short", "long", "images"];
const OPT_IN_FIXTURES = ["footprint", "footprint-long", "large", "mixed"];
const LOAD_RUNS = 5;
const OPEN_RUNS = 3;
const LARGE_COPIES = 10;
const MEMORY_FLAGS = "--enable-precise-memory-info --js-flags=--expose-gc";
const EXPECTED_PERF = { short: 10, long: 13, images: 1, footprint: 13, "footprint-long": 8, large: 12, mixed: MIXED_MEASUREMENTS };
const SETTLE_MS = 500;
const STAMP_ROWS = [3, 4, 5, 6, 7, 8];
const STAMP_PASSES = 2;
const HIDE_TOGGLES = 8;
const PREFERENCE_CHANGES = 8;
const MERGE_WAIT_MS = 25000;
const DEFAULT_PORT_BASE = 18990;
const CDP_PORT_OFFSET = 1000;

export function parsePortBase(raw) {
  if (raw === undefined || raw === "") return { base: DEFAULT_PORT_BASE, error: null };
  const base = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!(base >= 1024 && base + CDP_PORT_OFFSET <= 65535)) {
    return { base: DEFAULT_PORT_BASE, error: `PERF_PORT_BASE must be a whole number from 1024 to ${65535 - CDP_PORT_OFFSET}, got "${raw}"` };
  }
  return { base, error: null };
}

export const PROBE = `(function () {
  if (window.__perf) return 'ready';
  var perf = { lat: [], long: [], rects: 0 };
  var rangeRects = Range.prototype.getClientRects;
  Range.prototype.getClientRects = function () { perf.rects++; return rangeRects.call(this); };
  perf.reset = function () { perf.lat = []; perf.long = []; perf.rects = 0; return true; };
  perf.take = function (label) {
    var lat = perf.lat.slice().sort(function (a, b) { return a - b; });
    var out = { label: label, latencies: lat,
      longTasks: perf.long.length, longTaskMs: +perf.long.reduce(function (a, b) { return a + b; }, 0).toFixed(1), rangeRects: perf.rects };
    perf.reset();
    return 'PERF ' + JSON.stringify(out);
  };
  addEventListener('keydown', function (e) {
    var t0 = e.timeStamp;
    requestAnimationFrame(function () { setTimeout(function () { perf.lat.push(performance.now() - t0); }, 0); });
  }, true);
  try { new PerformanceObserver(function (list) { list.getEntries().forEach(function (en) { perf.long.push(en.duration); }); }).observe({ type: 'longtask' }); } catch (e) {}
  window.__perf = perf;
  return 'ready';
})()`;

const ENVIRONMENT = `(function () {
  var cell = document.querySelector('#rows .cell-editable');
  var family = cell ? getComputedStyle(cell).fontFamily : '';
  var first = family.split(',')[0].trim().replace(/^["']|["']$/g, '');
  var ctx = document.createElement('canvas').getContext('2d');
  var width = function (font) { ctx.font = font; return ctx.measureText('The quick brown fox 0123456789').width; };
  var rendered = first ? ['monospace', 'serif'].some(function (f) { return width('16px "' + first + '", ' + f) !== width('16px ' + f); }) : false;
  return 'PERF ' + JSON.stringify({ label: 'environment', userAgent: navigator.userAgent, viewport: innerWidth + 'x' + innerHeight,
    devicePixelRatio: devicePixelRatio, cellFont: family, firstFont: first, firstFontRendered: rendered,
    scenes: document.querySelectorAll('#rows .row').length });
})()`;

// why: builds before #1338 have only the File menu item, so the hide run uses the header switch only when it exists
export const BEATS = `(function () {
  if (window.__perfScene) return 'ready';
  var perf = window.__perf, F = window.__splitpageFormats;
  var wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  var need = function (ok, what) { if (!ok) throw new Error('perf scenes: ' + what); };
  var measure = async function (selector) {
    var el = document.querySelector(selector);
    need(el, 'no element for ' + selector);
    var t0 = performance.now();
    el.click();
    await new Promise(function (r) { requestAnimationFrame(function () { setTimeout(function () { perf.lat.push(performance.now() - t0); r(); }, 0); }); });
    await wait(${SETTLE_MS});
  };
  var strips = function () { return document.querySelectorAll('#rows .hidden-shot-strip').length; };
  window.__perfScene = {
    stamp: async function () {
      var rows = ${JSON.stringify(STAMP_ROWS)};
      var next = { todo: 'ready', ready: 'shot', shot: 'todo' };
      var find = function (id) { return F.state().rows.filter(function (r) { return r.id === id; })[0]; };
      perf.reset();
      for (var pass = 0; pass < ${STAMP_PASSES}; pass++) {
        for (var i = 0; i < rows.length; i++) {
          var selector = '#rows .row:nth-of-type(' + rows[i] + ') [data-action="cycle-status"]';
          var button = document.querySelector(selector);
          need(button, 'no element for ' + selector);
          var id = button.getAttribute('data-id');
          var before = find(id);
          need(before, 'no scene ' + id);
          before = { status: before.status, updatedAt: before.updatedAt };
          await measure(selector);
          var after = find(id);
          need(after && after.status === next[before.status] && after.updatedAt !== before.updatedAt, 'scene ' + id + ' was not stamped');
        }
      }
      return perf.take('long stamp a scene');
    },
    hide: async function () {
      perf.reset();
      need(strips() === 0, 'shot scenes were already hidden');
      for (var i = 0; i < ${HIDE_TOGGLES}; i++) {
        await measure(document.querySelector('#hide-shot-toggle') ? '#hide-shot-toggle' : '#file-menu [data-file-action="toggle-hide-shot"]');
        need((strips() > 0) === (i % 2 === 0), 'toggle ' + i + ' left ' + strips() + ' strips');
      }
      return perf.take('long hide shot scenes');
    },
    preference: async function () {
      perf.reset();
      for (var i = 0; i < ${PREFERENCE_CHANGES}; i++) {
        var value = i % 2 === 0 ? '24' : '12';
        await measure('#settings-modal input[name="settings-clock"][value="' + value + '"]');
        need(localStorage.getItem('splitpage-clock') === value, 'the clock did not change to ' + value);
      }
      return perf.take('long display preference');
    }
  };
  return 'ready';
})()`;

const EXPORTS = `(function () {
  var F = window.__splitpageFormats;
  var s = F.state();
  var time = function (fn) {
    var runs = [];
    for (var i = 0; i < ${EXPORT_RUNS}; i++) { var t = performance.now(); fn(); runs.push(performance.now() - t); }
    runs.sort(function (a, b) { return a - b; });
    return +runs[Math.floor(runs.length / 2)].toFixed(1);
  };
  return 'PERF ' + JSON.stringify({ label: 'export', splitpage: time(function () { F.buildSplitpage(s); }),
    markdown: time(function () { F.buildMarkdown(s); }), standaloneHtml: time(function () { F.buildStandaloneHtml(); }) });
})()`;

export const loadProbe = (label) => `(async function () {
  var wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  var nav = performance.getEntriesByType('navigation')[0];
  var paint = performance.getEntriesByType('paint').filter(function (e) { return e.name === 'first-contentful-paint'; })[0];
  var largest = 0;
  try { new PerformanceObserver(function (l) { var e = l.getEntries(); largest = e[e.length - 1].startTime; }).observe({ type: 'largest-contentful-paint', buffered: true }); } catch (e) {}
  await wait(100);
  if (typeof gc === 'function') { gc(); await wait(200); gc(); }
  var m = performance.memory, r1 = function (x) { return +x.toFixed(1); };
  return 'PERF ' + JSON.stringify({ label: '${label}', kind: 'load', domInteractive: r1(nav.domInteractive), domContentLoaded: r1(nav.domContentLoadedEventEnd),
    loadEnd: r1(nav.loadEventEnd), firstPaint: paint ? r1(paint.startTime) : null, largestPaint: r1(largest),
    editable: document.querySelector('#rows .cell-editable') !== null, heapMb: m ? +(m.usedJSHeapSize / 1048576).toFixed(2) : null, collected: typeof gc === 'function' });
})()`;

export const MEMORY = `(function () {
  if (window.__perfMem) return 'ready';
  window.__perfMem = { take: async function (label) {
    var wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
    if (typeof gc === 'function') { gc(); await wait(200); gc(); }
    var m = performance.memory;
    return 'PERF ' + JSON.stringify({ label: label, kind: 'heap', heapMb: m ? +(m.usedJSHeapSize / 1048576).toFixed(2) : null, collected: typeof gc === 'function' });
  } };
  return 'ready';
})()`;

export const SCALE = `(function () {
  if (window.__perfScale) return 'ready';
  var F = window.__splitpageFormats;
  var frame = function () { return new Promise(function (r) { requestAnimationFrame(function () { setTimeout(r, 0); }); }); };
  var bytes = function (t) { return new Blob([t]).size; };
  var plain = function (html) { var d = document.createElement('div'); d.innerHTML = html; return d.textContent.length; };
  var fileOf = function (s) { return new File([F.buildSplitpage(s)], 'perf-scale.splitpage', { type: 'application/json' }); };
  var big = null;
  var grow = function (base, copies) {
    var s = F.clone(base), rows = [], comments = [], shots = [];
    for (var k = 0; k < copies; k++) {
      var sfx = k ? '-' + k : '';
      var retag = function (t) { return typeof t === 'string' ? t.replace(/(data-cmt|data-broll-id)="([^"]*)"/g, function (m, a, id) { return a + '="' + id + sfx + '"'; }) : t; };
      base.rows.forEach(function (r) { var c = F.clone(r); c.id = r.id + sfx; ['visualText', 'audioText'].forEach(function (f) { c[f] = retag(c[f]); }); rows.push(c); });
      base.comments.forEach(function (x) { var c = F.clone(x); c.id = x.id + sfx; c.rowId = x.rowId + sfx; if (c.anchorId) c.anchorId = x.anchorId + sfx; comments.push(c); });
      (base.brollShots || []).forEach(function (x) { var c = F.clone(x); c.id = x.id + sfx; shots.push(c); });
    }
    s.rows = rows; s.comments = comments; s.brollShots = shots;
    return s;
  };
  window.__perfScale = {
    facts: function (label) {
      var s = F.state(), html = 0, text = 0;
      s.rows.forEach(function (r) { var t = (r.visualText || '') + (r.audioText || ''); html += t.length; text += plain(r.visualText || '') + plain(r.audioText || ''); });
      var heads = (s.sections || []).length;
      return 'PERF ' + JSON.stringify({ label: label, kind: 'footprint', beats: s.rows.length, sceneHeaders: heads, comments: s.comments.length, people: s.people.length,
        tags: s.productionTags.length, htmlChars: html, textChars: text, splitpageBytes: bytes(F.buildSplitpage(s)), markdownBytes: bytes(F.buildMarkdown(s)), stateJsonBytes: bytes(JSON.stringify(s)) });
    },
    open: async function (label, copies) {
      if (copies && !big) big = grow(F.state(), copies);
      var s = copies ? big : F.state();
      var file = fileOf(s);
      await frame();
      var t = performance.now();
      var ok = await F.openFile(file);
      await frame();
      var ms = performance.now() - t;
      return 'PERF ' + JSON.stringify({ label: label, kind: 'open', ms: +ms.toFixed(1), opened: ok === true, beats: document.querySelectorAll('#rows .row').length });
    }
  };
  return 'ready';
})()`;

export const IMAGES = `(function () {
  if (window.__perfImg) return 'ready';
  var F = window.__splitpageFormats, B = window.__blobsTest;
  var SIZE = ${PICTURE_BYTES}, COUNT = ${PICTURES};
  var table = [];
  for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1); table.push(c >>> 0); }
  var crc = function (b, from, to) { var c = 0xffffffff; for (var i = from; i < to; i++) c = table[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  var put32 = function (b, at, v) { b[at] = (v >>> 24) & 255; b[at + 1] = (v >>> 16) & 255; b[at + 2] = (v >>> 8) & 255; b[at + 3] = v & 255; };
  var chunk = function (b, at, type, length, fill) {
    put32(b, at, length);
    for (var i = 0; i < 4; i++) b[at + 4 + i] = type.charCodeAt(i);
    fill(at + 8);
    put32(b, at + 8 + length, crc(b, at + 4, at + 8 + length));
    return at + 12 + length;
  };
  var picture = function (seed) {
    var b = new Uint8Array(SIZE), pad = SIZE - 84, px = [0, seed & 255, (seed >>> 8) & 255, (seed >>> 16) & 255];
    b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    var at = chunk(b, 8, 'IHDR', 13, function (d) { put32(b, d, 1); put32(b, d + 4, 1); b.set([8, 2, 0, 0, 0], d + 8); });
    at = chunk(b, at, 'prVt', pad, function (d) {
      var x = seed || 1;
      for (var i = 0; i < pad; i += 4) { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; x >>>= 0; put32(b, d + i, x); }
    });
    at = chunk(b, at, 'IDAT', 15, function (d) {
      var a = 1, s = 0;
      px.forEach(function (v) { a = (a + v) % 65521; s = (s + a) % 65521; });
      b.set([0x78, 0x01, 0x01, 0x04, 0x00, 0xfb, 0xff], d);
      b.set(px, d + 7);
      put32(b, d + 11, ((s << 16) | a) >>> 0);
    });
    chunk(b, at, 'IEND', 0, function () {});
    return b;
  };
  var b64 = function (b) {
    var out = [];
    for (var i = 0; i < b.length; i += 24576) out.push(btoa(String.fromCharCode.apply(null, b.subarray(i, i + 24576))));
    return out.join('');
  };
  var next = 1, made = [];
  var urls = function () {
    var out = [];
    made = [];
    for (var i = 0; i < COUNT; i++) {
      made.push(picture(Math.imul(next++, 0x9e3779b1) >>> 0));
      out.push('data:image/png;base64,' + b64(made[i]));
    }
    return out;
  };
  var knownIn = async function (list) {
    var known = 0;
    for (var i = 0; i < list.length; i++) {
      var digest = new Uint8Array(await crypto.subtle.digest('SHA-256', list[i]));
      if (B.has(Array.prototype.map.call(digest, function (x) { return ('0' + x.toString(16)).slice(-2); }).join(''))) known++;
    }
    return known;
  };
  var seed = F.clone(F.state());
  var rowId = seed.rows[0].id;
  var comments = function (tag, list) {
    return list.map(function (url, i) {
      return { id: 'c-perf-' + tag + '-' + i, rowId: rowId, field: 'audioText', anchorId: null, quotedText: '', author: 'Perf',
        body: 'Reference frame ' + (i + 1) + '<br><img src="' + url + '">', resolved: false, resolvedBy: null, resolvedAt: null,
        assignee: '', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', kind: 'anchor', replies: [] };
    });
  };
  var withComments = function (list) { var s = F.clone(seed); s.comments = s.comments.concat(list); return s; };
  var fileOf = function (s) { return new File([JSON.stringify(s)], 'perf-images.splitpage', { type: 'application/json' }); };
  var wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  var frame = function () { return new Promise(function (r) { requestAnimationFrame(function () { setTimeout(r, 0); }); }); };
  var shasOf = function (s) {
    var seen = {};
    (JSON.stringify(s.comments).match(/[0-9a-f]{64}/g) || []).forEach(function (x) { seen[x] = true; });
    return Object.keys(seen);
  };
  var durable = async function (shas) {
    var until = performance.now() + 20000;
    while (!shas.every(function (sha) { return B.isDurableSync(sha); })) {
      if (performance.now() > until) return false;
      await wait(50);
    }
    return true;
  };
  var trial = function (o) { return 'TRIAL ' + JSON.stringify(o); };
  var api = {
    open: async function () {
      var file = fileOf(withComments(comments('o' + next, urls())));
      var known = await knownIn(made);
      await frame();
      var t = performance.now();
      var ok = await F.openFile(file);
      await frame();
      var ms = performance.now() - t;
      var st = F.state(), shas = shasOf(st);
      var sets = JSON.parse(sessionStorage.getItem('perfShas') || '[]');
      sets.push(shas);
      sessionStorage.setItem('perfShas', JSON.stringify(sets));
      return trial({ label: 'images open', ms: +ms.toFixed(1), known: known, opened: ok === true, comments: st.comments.length - seed.comments.length, pictures: shas.length,
        held: shas.filter(function (sha) { return B.has(sha); }).length, durable: await durable(shas),
        inline: JSON.stringify(st.comments).indexOf('data:image') !== -1 });
    },
    load: async function (index) {
      var shas = JSON.parse(sessionStorage.getItem('perfShas'))[index];
      await B.backendInfo();
      var before = shas.filter(function (sha) { return B.has(sha); }).length;
      var t = performance.now();
      var missing = await B.ensureBytes(shas);
      var ms = performance.now() - t;
      return trial({ label: 'images load from IndexedDB', ms: +ms.toFixed(1), pictures: shas.length, before: before, missing: missing.length,
        held: shas.filter(function (sha) { return B.has(sha); }).length });
    },
    merge: async function () {
      var disk = fileOf(seed), modified = Date.now() - 100000;
      var handle = { name: disk.name, createWritable: async function () { throw new Error('The merge fixture must not write'); }, getFile: async function () {
        return new File([disk], disk.name, { type: disk.type, lastModified: modified });
      } };
      await F.openFile(await handle.getFile(), handle);
      var st = F.state();
      F.migrate(withComments(comments('m' + next, urls()))).comments.forEach(function (c) { if (c.id.indexOf('c-perf-') === 0) st.comments.push(c); });
      var theirs = withComments(comments('t' + next, urls()));
      var known = await knownIn(made);
      var wanted = st.comments.length + COUNT;
      var shas = shasOf(st);
      disk = fileOf(theirs);
      modified += 200000;
      var settled = await durable(shas);
      await frame();
      var t = performance.now();
      var saving = F.save();
      var merge = document.getElementById('file-conflict-merge');
      while ((document.getElementById('file-conflict-modal').hidden || merge.hidden) && performance.now() - t < ${MERGE_WAIT_MS}) await wait(0);
      if (document.getElementById('file-conflict-modal').hidden || merge.hidden) throw new Error('The file merge was not offered');
      merge.click();
      var review = document.getElementById('merge-review-modal');
      if (review.hidden) throw new Error('The file merge review did not open');
      document.getElementById('merge-review-confirm').click();
      while (F.state().comments.length < wanted && performance.now() - t < ${MERGE_WAIT_MS}) await wait(0);
      await saving;
      await frame();
      var ms = performance.now() - t;
      var after = F.state(), merged = shasOf(after);
      return trial({ label: 'images merge', ms: +ms.toFixed(1), known: known, done: after.comments.length >= wanted, comments: after.comments.length - seed.comments.length, pictures: merged.length,
        held: merged.filter(function (sha) { return B.has(sha); }).length, durable: settled,
        inline: JSON.stringify(after.comments).indexOf('data:image') !== -1 });
    },
    pictures: urls,
    quiet: function () { if (F.autosave.enabled()) F.autosave.toggle(); return 'autosave ' + F.autosave.enabled(); }
  };
  window.__perfImg = api;
  return 'ready';
})()`;

const oneLine = (code) => code.replace(/\n\s*/g, " ");

function typing(fixture, name = "typing") {
  const lines = ["eval window.__perf.reset()", "caret #rows .row:nth-of-type(2) .audio-cell .cell-editable", "key end"];
  for (const token of TYPED.match(/ ?[^ ]/g)) lines.push(`press ${token}`, `sleep ${KEY_GAP_MS}`);
  lines.push("sleep 1200", `eval window.__perf.take('${fixture} ${name}')`);
  return lines;
}

function openTagTyping(fixture, writer) {
  const surface = writer ? "writer" : "split";
  const lines = writer
    ? ["click #btn-write", "wait window.__writerFlowTest.on()", "eval window.__writerFlowTest.openVisual(window.__splitpageFormats.state().rows[1].id)"]
    : ["caret #rows .row:nth-of-type(2) .visual-cell .cell-editable", "key end"];
  lines.push("key Space", "press prop:", "expect document.querySelector('.plain-tag-keyword') !== null", ...openTagTypingSamples(`${fixture} ${surface}`));
  if (writer) lines.push("eval document.querySelector('.wr-flow-visual-close').click()", "key Escape");
  return lines;
}

export function openTagTypingSamples(label) {
  const lines = ["eval window.__perf.reset()"];
  for (let i = 0; i < 20; i++) lines.push("key Space", `sleep ${KEY_GAP_MS}`);
  lines.push("sleep 200", `eval window.__perf.take('${label} open tag spaces')`, "eval window.__perf.reset()");
  for (const token of "abcdefghijabcdefghij") lines.push(`press ${token}`, `sleep ${KEY_GAP_MS}`);
  lines.push("sleep 200", `eval window.__perf.take('${label} open tag name')`, "key Escape");
  return lines;
}

function rowEdits(fixture) {
  const lines = ["eval window.__perf.reset()"];
  for (let i = 0; i < SPLITS; i++) lines.push("caret #rows .row:nth-of-type(2) .audio-cell .cell-editable", "key ctrl Enter", "sleep 400");
  lines.push("sleep 800", `eval window.__perf.take('${fixture} new scene')`);
  return lines;
}

function bulk(fixture) {
  return [
    "eval document.activeElement && document.activeElement.blur()",
    "eval (function(){ var r = document.querySelectorAll('#rows .row'); window.__sceneSelectTest.select(r[0].dataset.id, r[r.length - 1].dataset.id); return window.__sceneSelectTest.ids().length; })()",
    "sleep 300",
    "eval window.__perf.reset()",
    "key delete",
    "sleep 1500",
    `eval window.__perf.take('${fixture} delete every scene')`,
    "key ctrl keyz",
    "sleep 1500",
    `eval window.__perf.take('${fixture} undo the delete')`,
    "expect document.querySelectorAll('#rows .row').length > 1"
  ];
}

function redraws() {
  return [
    `eval ${oneLine(BEATS)}`,
    "eval window.__perfScene.stamp()",
    "eval window.__perfScene.hide()",
    "eval window.__settingsTest.open()",
    "wait window.__settingsTest.isOpen()",
    "eval window.__perfScene.preference()",
    "key Escape"
  ];
}

function imageSuite() {
  const inject = ["goto /index.html", "sleep 2500", `eval ${oneLine(IMAGES)}`];
  const lines = ["open", "viewport 1400 900", "sleep 2000", `eval ${oneLine(IMAGES)}`, "eval window.__perfImg.quiet()", `eval ${oneLine(ENVIRONMENT)}`];
  for (let i = 0; i < IMAGE_TRIALS; i++) lines.push("eval window.__perfImg.open()", "sleep 500");
  for (let i = 0; i < IMAGE_TRIALS; i++) lines.push(...inject, `eval window.__perfImg.load(${i})`);
  lines.push(...inject);
  for (let i = 0; i < IMAGE_TRIALS; i++) lines.push("eval window.__perfImg.merge()", "sleep 2000");
  lines.push("expect document.querySelectorAll('#rows .row').length > 0");
  return lines.join("\n") + "\n";
}

const LONG_DEMO_START = [
  "open /index.html?newtab=1",
  "viewport 1400 900",
  "wait document.getElementById('newtab-page').hidden == false",
  "click [data-newtab-action=\"long-demo\"]",
  "wait document.querySelectorAll('#rows .row').length == 30"
];

function footprintSuite(fixture) {
  const probes = [`eval ${oneLine(PROBE)}`, `eval ${oneLine(MEMORY)}`, `eval ${oneLine(SCALE)}`];
  const lines = fixture === "footprint-long" ? [...LONG_DEMO_START] : ["open", "viewport 1400 900", "sleep 2000", `eval ${oneLine(ENVIRONMENT)}`];
  const name = fixture === "footprint-long" ? "long" : "short";
  if (name === "short") {
    for (let i = 0; i < LOAD_RUNS; i++) lines.push("goto /index.html", "sleep 1500", `eval ${oneLine(loadProbe("short load"))}`);
    lines.push("goto /index.html", "sleep 1500");
  }
  lines.push(...probes, "sleep 2000");
  if (name === "long") lines.push(`eval ${oneLine(ENVIRONMENT)}`);
  lines.push(`eval window.__perfMem.take('${name} heap after load')`, `eval window.__perfScale.facts('${name} footprint')`);
  for (let i = 0; i < OPEN_RUNS; i++) lines.push(`eval window.__perfScale.open('${name} open file')`, "sleep 500");
  lines.push(...typing(name, "footprint typing"), `eval window.__perfMem.take('${name} heap after typing')`, "expect document.querySelectorAll('#rows .row').length > 0");
  return lines.join("\n") + "\n";
}

function largeSuite() {
  const probes = [`eval ${oneLine(PROBE)}`, `eval ${oneLine(MEMORY)}`, `eval ${oneLine(SCALE)}`];
  const lines = [...LONG_DEMO_START, ...probes, `eval ${oneLine(ENVIRONMENT)}`];
  for (let i = 0; i < OPEN_RUNS; i++) lines.push(`eval window.__perfScale.open('large open file', ${LARGE_COPIES})`, "sleep 500");
  lines.push(`wait document.querySelectorAll('#rows .row').length == ${30 * LARGE_COPIES}`, "sleep 2000", "eval window.__perfMem.take('large heap after load')", "eval window.__perfScale.facts('large footprint')");
  lines.push(...typing("large"), "eval window.__perfMem.take('large heap after typing')", ...rowEdits("large"), ...bulk("large"), `eval ${oneLine(EXPORTS).replace("'export'", "'large export'")}`);
  return lines.join("\n") + "\n";
}

export function suiteText(fixture, size) {
  if (fixture === "images") return imageSuite();
  if (fixture.startsWith("footprint")) return footprintSuite(fixture);
  if (fixture === "large") return largeSuite();
  if (fixture === "mixed") return mixedSuite({ start: LONG_DEMO_START, probes: [PROBE, MEMORY, SCALE], environment: ENVIRONMENT, size });
  const lines = fixture === "long"
    ? [
      "open /index.html?newtab=1",
      "viewport 1400 900",
      "wait document.getElementById('newtab-page').hidden == false",
      "click [data-newtab-action=\"long-demo\"]",
      "wait document.querySelectorAll('#rows .row').length == 30"
    ]
    : ["open", "viewport 1400 900"];
  lines.push(`eval ${oneLine(PROBE)}`, "sleep 2000", `eval ${oneLine(ENVIRONMENT)}`);
  lines.push(...typing(fixture), ...openTagTyping(fixture, false), ...openTagTyping(fixture, true), ...rowEdits(fixture), ...bulk(fixture), `eval ${oneLine(EXPORTS).replace("'export'", `'${fixture} export'`)}`);
  if (fixture === "long") lines.push(...redraws());
  return lines.join("\n") + "\n";
}

export function parsePerf(stdout) {
  return stdout.split("\n").filter((l) => l.startsWith("PERF ")).map((l) => JSON.parse(l.slice(5))).map((row) => {
    if (!Array.isArray(row.latencies)) return row;
    const { latencies, label, ...rest } = row;
    return { label, ...latencyFigures(latencies), ...rest };
  });
}

export function parseTrials(stdout) {
  return stdout.split("\n").filter((l) => l.startsWith("TRIAL ")).map((l) => JSON.parse(l.slice(6)));
}

const IMAGE_CASES = [
  { label: "images open", pictures: PICTURES, comments: PICTURES },
  { label: "images load from IndexedDB", pictures: PICTURES, comments: undefined },
  { label: "images merge", pictures: 2 * PICTURES, comments: 2 * PICTURES }
];

function middle(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  return n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
}

export function imageProblems(trials) {
  const problems = [];
  for (const spec of IMAGE_CASES) {
    const mine = trials.filter((t) => t.label === spec.label);
    if (mine.length !== IMAGE_TRIALS) problems.push(`${spec.label}: ${mine.length} of ${IMAGE_TRIALS} trials`);
    for (const t of mine) {
      const bad = [];
      if (!(t.ms > 0)) bad.push("no time");
      if (t.pictures !== spec.pictures) bad.push(`${t.pictures} pictures, expected ${spec.pictures}`);
      if (spec.comments !== undefined && t.comments !== spec.comments) bad.push(`${t.comments} comments, expected ${spec.comments}`);
      if (t.label === "images load from IndexedDB") {
        if (t.before !== 0) bad.push(`${t.before} pictures were in memory before the load`);
        if (t.missing !== 0 || t.held !== t.pictures) bad.push(`${t.missing} pictures did not load`);
      } else {
        if (t.held !== t.pictures) bad.push(`${t.held} of ${t.pictures} pictures in the registry`);
        if (t.inline !== false) bad.push("a picture stayed inline");
        if (t.durable !== true) bad.push("the pictures were not stored in time");
      }
      if (t.label === "images open" && t.opened !== true) bad.push("the file did not open");
      if (t.label === "images merge" && (t.done !== true || t.ms >= MERGE_WAIT_MS)) bad.push("the merge did not finish in time");
      if (t.label !== "images load from IndexedDB" && t.known !== 0) bad.push(`${t.known} of the new pictures were in the registry before the timer`);
      if (bad.length) problems.push(`${spec.label}: ${bad.join("; ")}`);
    }
  }
  return problems;
}

export function imageRows(trials) {
  return IMAGE_CASES.map((spec) => {
    const times = trials.filter((t) => t.label === spec.label).map((t) => t.ms);
    return times.length ? { label: spec.label, pictures: spec.pictures, trials: times, first: times[0], median: median(times) } : null;
  }).filter(Boolean);
}

function cpuTimes() {
  return cpus().reduce((a, c) => ({ idle: a.idle + c.times.idle, total: a.total + Object.values(c.times).reduce((x, y) => x + y, 0) }), { idle: 0, total: 0 });
}

export function busyPercent(from, to) {
  const total = to.total - from.total;
  return total > 0 ? Math.round(100 * (1 - (to.idle - from.idle) / total)) : 0;
}

function sampleBusy(ms) {
  const from = cpuTimes();
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  return busyPercent(from, cpuTimes());
}

function machine() {
  const c = cpus();
  return { platform: `${platform()} ${release()} ${arch()}`, cpu: `${c[0]?.model ?? "unknown"} x${c.length}`, memoryGb: +(totalmem() / 2 ** 30).toFixed(1), node: process.version };
}

export function report(results, env, when) {
  const rows = results.filter((r) => r.keys !== undefined);
  const mixed = results.some((r) => r.label.startsWith("mixed "));
  const fixedTyping = rows.some((r) => !r.label.startsWith("mixed "));
  const work = results.filter((r) => r.kind === "work");
  const exports = results.filter((r) => r.label.endsWith("export"));
  const browsers = results.filter((r) => r.label === "environment");
  const images = results.filter((r) => r.trials !== undefined);
  const beats = (fixture) => browsers.find((b) => b.fixture === fixture)?.scenes;
  const loads = results.filter((r) => r.kind === "load");
  const opens = results.filter((r) => r.kind === "open");
  const heaps = [...results.filter((r) => r.kind === "load").map((r) => ({ ...r, label: r.label.replace(" load", " heap after load") })), ...results.filter((r) => r.kind === "heap")];
  const footprints = results.filter((r) => r.kind === "footprint");
  const grouped = (list) => [...new Set(list.map((r) => r.label))].map((label) => list.filter((r) => r.label === label));
  const mid = (list, key) => +middle(list.map((r) => r[key]).filter((v) => v !== null && v !== undefined)).toFixed(2);
  const fixtureLines = [
    beats("short") !== undefined ? `short is the seed script (${beats("short")} scenes)` : null,
    beats("long") !== undefined ? `long is the long demo (${beats("long")} scenes)` : null,
    footprints.length && beats("short") === undefined ? "short is the seed script and long is the long demo; their counts are in the footprint table" : null,
    results.some((r) => r.label.startsWith("large ")) ? `large is the long demo repeated ${LARGE_COPIES} times with fresh ids, built in the page and opened with openFile` : null,
    mixed ? MIXED_FIXTURE : null,
    images.length ? `images is the seed script with ${PICTURES} comments, each holding a fresh ${PICTURE_BYTES / 1024 / 1024} MiB PNG (a 1x1 image with a private chunk of random bytes)` : null
  ].filter(Boolean);
  const lines = [
    "# Performance record",
    "",
    `Recorded ${when} by \`node tools/perf-record.mjs\`, once. The numbers describe this machine and browser; compare a later run only under the same conditions.`,
    "",
    "## Conditions",
    "",
    `- Machine: ${env.platform}, ${env.cpu}, ${env.memoryGb} GB, Node ${env.node}`,
    `- Browser: ${browsers[0]?.userAgent ?? "unknown"}, headless, viewport ${browsers[0]?.viewport ?? "?"} at ${browsers[0]?.devicePixelRatio ?? "?"}x`,
    `- Script font: \`${browsers[0]?.cellFont ?? "?"}\`; ${browsers[0]?.firstFont} ${browsers[0]?.firstFontRendered ? "is installed and used" : "is not installed, so a fallback family drew the text"}`,
    ...(env.busy ? [`- Machine load: ${env.busy.before}% of the CPU busy in the second before the run and ${env.busy.after}% in the second after it`] : []),
    ...(env.freeGb !== undefined ? [`- Free memory at the start: ${env.freeGb} GB`] : []),
    `- Fixtures: ${fixtureLines.join("; ")}`,
    ...(fixedTyping ? [`- Typing: ${TYPED.length} characters, one real key event every ${KEY_GAP_MS} ms, into scene 2's audio cell; latency is key-down to the frame after it; ${PERCENTILE_RULE}`, `- ${EARLIER_RECORDS}`] : []),
    ...(mixed ? mixedConditions(PERCENTILE_RULE) : []),
    ...(rows.some((r) => r.label.endsWith("display preference")) ? [`- Redraw scenes (long script): one click per sample, measured from the click to the frame after it, ${SETTLE_MS} ms apart; stamp cycles the status of scenes ${STAMP_ROWS.join(", ")} twice, hide toggles Hide shot scenes ${HIDE_TOGGLES} times, display preference switches the clock between 24 and 12 hours ${PREFERENCE_CHANGES} times`] : []),
    "",
    ...(rows.length ? [
      "## Input latency (ms)",
      "",
      "| Case | Keys | p50 | p95 | Max | Long tasks | Long-task ms | Range rect reads |",
      "| --- | --- | --- | --- | --- | --- | --- | --- |",
      ...rows.map((r) => `| ${r.label} | ${r.keys} | ${r.p50 ?? "—"} | ${r.p95 ?? "—"} | ${r.max ?? "—"} | ${r.longTasks} | ${r.longTaskMs} | ${r.rangeRects ?? "—"} |`),
      ""
    ] : []),
    ...workReport(work),
    ...(exports.length ? [
      `## Export (median of ${EXPORT_RUNS} runs, ms)`,
      "",
      "| Fixture | .splitpage | .md project | Standalone HTML |",
      "| --- | --- | --- | --- |",
      ...exports.map((r) => `| ${r.label.replace(" export", "")} | ${r.splitpage} | ${r.markdown} | ${r.standaloneHtml} |`),
      "",
      ".docx, PDF, CSV and .xlsx have no page hook to time them by and are not measured.",
      ""
    ] : []),
    ...(loads.length ? [
      `## Initial load (median of ${loads.length} navigations, ms from navigation start)`,
      "",
      "Each navigation is a fresh `goto /index.html`. Dom interactive, DOMContentLoaded and load end come from the navigation entry; first paint and largest paint from the paint timeline. Editable says whether a scene cell was present in the page when the probe ran, 1.6 s after the load.",
      "",
      "| Case | Navigations | Dom interactive | DOMContentLoaded | Load end | First paint | Largest paint | Editable |",
      "| --- | --- | --- | --- | --- | --- | --- | --- |",
      ...grouped(loads).map((g) => `| ${g[0].label} | ${g.length} | ${mid(g, "domInteractive")} | ${mid(g, "domContentLoaded")} | ${mid(g, "loadEnd")} | ${mid(g, "firstPaint")} | ${mid(g, "largestPaint")} | ${g.every((r) => r.editable) ? "yes" : "no"} |`),
      ""
    ] : []),
    ...(opens.length ? [
      `## Open a script (ms)`,
      "",
      "`openFile` on a .splitpage built from the current script, until the frame after it: reading, parsing, migrating and drawing every scene.",
      "",
      "| Case | Scenes drawn | Trials | Median |",
      "| --- | --- | --- | --- |",
      ...grouped(opens).map((g) => `| ${g[0].label} | ${g[0].beats} | ${g.map((r) => r.ms).join(", ")} | ${mid(g, "ms")} |`),
      ""
    ] : []),
    ...(heaps.length ? [
      "## JS heap after a forced collection (MiB)",
      "",
      "`performance.memory.usedJSHeapSize` of the page after two `gc()` calls, with the browser started with `--enable-precise-memory-info --js-flags=--expose-gc`.",
      "",
      "| Case | Samples | MiB |",
      "| --- | --- | --- |",
      ...grouped(heaps).map((g) => `| ${g[0].label} | ${g.length} | ${mid(g, "heapMb")}${g.every((r) => r.collected) ? "" : " (not collected)"} |`),
      ""
    ] : []),
    ...(footprints.length ? [
      "## Script size and stored bytes",
      "",
      "Counts are of the script open in the page. Stored bytes are UTF-8: .splitpage and .md project from the export builders, and the state JSON, which is the body of a version history snapshot and the `stateJson` of a draft.",
      "",
      "| Script | Beats | Scene headers | Comments | People | Tags | Text characters | HTML characters | .splitpage | .md project | State JSON |",
      "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
      ...footprints.map((r) => `| ${r.label.replace(" footprint", "")} | ${r.beats} | ${r.sceneHeaders} | ${r.comments} | ${r.people} | ${r.tags} | ${r.textChars} | ${r.htmlChars} | ${r.splitpageBytes} | ${r.markdownBytes} | ${r.stateJsonBytes} |`),
      ""
    ] : []),
    ...(images.length ? [
      `## Image-heavy load and merge (${IMAGE_TRIALS} trials each, ms)`,
      "",
      "Each trial uses pictures no earlier trial has seen. Open is `openFile` on a .splitpage whose comment bodies hold the pictures as data URLs, until the frame after it. Load from IndexedDB is `ensureBytes` for the pictures of an earlier open, on a freshly loaded page, so the registry reads them back from the store. Merge is a save that finds the file changed on disk, to a document that adds ten new pictures, into a document that added ten others, through the file merge and its review (both confirmed by the tool), until the frame after it.",
      "",
      "| Case | Pictures | Trials | First | Median |",
      "| --- | --- | --- | --- | --- |",
      ...images.map((r) => `| ${r.label} | ${r.pictures} | ${r.trials.join(", ")} | ${r.first} | ${r.median} |`),
      ""
    ] : [])
  ];
  return lines.join("\n");
}

export function buildArgs(source) {
  return /process\.argv\.includes\(\s*["']--test["']\s*\)/.test(source) ? ["build.mjs", "--test"] : ["build.mjs"];
}

export function parseArgs(argv) {
  const rest = [];
  let built = false;
  let only = FIXTURES;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--built") built = true;
    else if (argv[i] === "--only") only = (argv[++i] ?? "").split(",").filter(Boolean);
    else rest.push(argv[i]);
  }
  const unknown = only.filter((f) => !FIXTURES.includes(f) && !OPT_IN_FIXTURES.includes(f));
  return { out: rest[0] ? resolve(rest[0]) : null, only, built, error: unknown.length || !only.length ? `unknown fixture ${unknown.join(", ") || "(none given)"}; use ${FIXTURES.join(", ")}, or ${OPT_IN_FIXTURES.join(", ")} when named` : null };
}

export function main(argv) {
  const freeGb = +(freemem() / 2 ** 30).toFixed(1);
  const args = parseArgs(argv);
  if (args.error) {
    console.error(`perf-record: ${args.error}`);
    return 2;
  }
  const ports = parsePortBase(process.env.PERF_PORT_BASE);
  if (ports.error) {
    console.error(`perf-record: ${ports.error}`);
    return 2;
  }
  const out = args.out;
  if (args.built && !existsSync(join(REPO, "index.html"))) {
    console.error("perf-record: index.html is not built; run `node build.mjs --test` first");
    return 2;
  }
  if (!args.built) {
    const build = buildArgs(readFileSync(join(REPO, "build.mjs"), "utf8"));
    console.error(`perf-record: building with node ${build.join(" ")}${build.length === 1 ? " (legacy build; --test unavailable)" : ""}`);
    const result = spawnSync(process.execPath, build, { cwd: REPO, encoding: "utf8" });
    if (result.status !== 0) {
      console.error(result.stdout ?? "", result.stderr ?? "", result.error ?? "");
      return 1;
    }
  }
  const work = mkdtempSync(join(tmpdir(), "splitpage-perf-"));
  const results = [];
  const busyBefore = sampleBusy(1000);
  for (const fixture of args.only) {
    const suite = join(work, `${fixture}.txt`);
    writeFileSync(suite, suiteText(fixture));
    const chromeArgs = OPT_IN_FIXTURES.includes(fixture) ? [process.env.SPLITPAGE_CHROME_ARGS, MEMORY_FLAGS].filter(Boolean).join(" ") : process.env.SPLITPAGE_CHROME_ARGS;
    const env = { ...process.env, ...(chromeArgs ? { SPLITPAGE_CHROME_ARGS: chromeArgs } : {}) };
    const r = spawnSync(process.execPath, [DRIVER, "--script", suite, "--port", String(ports.base), "--cdp-port", String(ports.base + CDP_PORT_OFFSET), "--shot-dir", work], {
      cwd: REPO, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 5 * 60 * 1000, env
    });
    const stdout = r.stdout ?? "";
    const found = parsePerf(stdout).map((p) => ({ ...p, fixture }));
    const trials = fixture === "images" ? parseTrials(stdout) : [];
    const problems = fixture === "images" ? imageProblems(trials) : [];
    if (r.status !== 0 || found.length !== EXPECTED_PERF[fixture] || problems.length) {
      stdout.split("\n").filter((l) => /^(ERROR|FAIL)\b/.test(l)).forEach((l) => console.error(`perf-record: ${l.slice(0, 500)}`));
      console.error(stdout.split("\n").filter((l) => !l.startsWith("pressed") && !l.startsWith("TRIAL ")).slice(-30).join("\n"));
      console.error((r.stderr ?? "").split("\n").slice(-20).join("\n"));
      problems.forEach((p) => console.error(`perf-record: ${p}`));
      console.error(`perf-record: the ${fixture} run failed (exit ${r.status ?? r.signal}, ${found.length} of ${EXPECTED_PERF[fixture]} measurements)`);
      rmSync(work, { recursive: true, force: true });
      return 1;
    }
    results.push(...found, ...imageRows(trials));
  }
  const busyAfter = sampleBusy(1000);
  const text = report(results, { ...machine(), freeGb, busy: { before: busyBefore, after: busyAfter } },new Date().toISOString().slice(0, 10));
  if (out) writeFileSync(out, text);
  console.log(text);
  rmSync(work, { recursive: true, force: true });
  return 0;
}

if (isMain(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}

