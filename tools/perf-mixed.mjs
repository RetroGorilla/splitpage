import { crc32, deflateSync } from "node:zlib";

export const MIXED_BEATS = 300;
export const MIXED_GROUPS = Object.freeze([12, 48, 30, 18, 42, 24, 36, 30, 24, 36]);
export const MIXED_FOLDED = Object.freeze(["s3", "s8"]);
export const MIXED_POSITIONS = Object.freeze({ start: "m2", middle: "m156", end: "m299" });
export const MIXED_TYPED = " The quick brown fox films a take by the window at dusk.".repeat(3);
export const MIXED_TRIALS = 5;
export const MIXED_BULK_TRIALS = 3;
export const MIXED_OPENS = 3;
export const MIXED_MEASUREMENTS = 28;
const SCROLL_STEPS = 40;
const SCROLL_START = 400;
const SCROLL_CLEAR = 160;
const SWITCHES = 5;
const KEY_GAP_MS = 60;
const PICTURE_WIDTH = 320;
const PICTURE_HEIGHT = 180;
const STATUSES = ["todo", "ready", "shot"];
const SENTENCES = [
  "Hold on the workbench until the hands come in.",
  "This is the part that takes the longest, so go slowly and check each step before moving on.",
  "It works.",
  "The old seals lift out in strips, and the channel underneath should be bare metal from one end to the other."
];

const beatId = (index) => `m${index + 1}`;
const oneLine = (code) => code.replace(/\n\s*/g, " ");

function pngChunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const length = Buffer.alloc(4);
  const check = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  check.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, check]);
}

function picture(seed) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(PICTURE_WIDTH, 0);
  header.writeUInt32BE(PICTURE_HEIGHT, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const stride = 1 + PICTURE_WIDTH * 3;
  const pixels = Buffer.alloc(stride * PICTURE_HEIGHT);
  for (let y = 0; y < PICTURE_HEIGHT; y++) {
    pixels.set([1, (seed * 7) & 255, (y + seed * 13) & 255, seed & 255], y * stride);
    for (let x = 1; x < PICTURE_WIDTH; x++) pixels[y * stride + 1 + x * 3] = 1;
  }
  const bytes = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header), pngChunk("IDAT", deflateSync(pixels)), pngChunk("IEND", Buffer.alloc(0))
  ]);
  return "data:image/png;base64," + bytes.toString("base64");
}

export function mixedDocument() {
  let pictures = 0;
  const nextPicture = () => picture(++pictures);
  const rows = Array.from({ length: MIXED_BEATS }, (_, i) => {
    const row = {
      id: beatId(i),
      status: STATUSES[i % STATUSES.length],
      visualText: `Shot ${i + 1} on the bench.`,
      audioText: `Beat ${i + 1}. ` + Array.from({ length: 1 + i % 3 }, (_, n) => SENTENCES[(i + n) % SENTENCES.length]).join(" ")
    };
    if (i % 5 === 0) row.lengthSeconds = 3 + i % 4 * 9;
    if (i % 5 === 1) row.visualImage = nextPicture();
    if (i % 10 === 3) row.imageLinks = [{ href: `https://example.com/reference-${i + 1}.mp4` }];
    if (i % 25 === 6) row.moreImages = Array.from({ length: 3 }, () => ({ visualImage: nextPicture() }));
    return row;
  });
  let first = 0;
  const sections = MIXED_GROUPS.map((size, i) => {
    const section = { id: `s${i + 1}`, name: `Scene ${i + 1}`, firstSceneId: beatId(first) };
    first += size;
    return section;
  });
  return { schema: 2, title: "Mixed performance fixture", wordsPerMinute: 150, rows, sections, comments: [], people: [], productionTags: [] };
}

export const MIXED = `(function () {
  if (window.__perfMixed) return 'ready';
  var F = window.__splitpageFormats, perf = window.__perf;
  var buckets = {}, baseline = null, baseIds = null, inserted = null, chosen = null, watch = null, file = null;
  var need = function (ok, what) { if (!ok) throw new Error('mixed fixture: ' + what); };
  var wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  var frame = function () { return new Promise(function (r) { requestAnimationFrame(function () { setTimeout(r, 0); }); }); };
  var plain = function (html) { var d = document.createElement('div'); d.innerHTML = html || ''; return d.textContent.replace(/\\u200B/g, ''); };
  var shown = function () { return Array.from(document.querySelectorAll('#rows > .row')); };
  var ids = function () { return F.state().rows.map(function (r) { return r.id; }); };
  var bucket = function (label) { return buckets[label] || (buckets[label] = { lat: [], long: [], rects: 0 }); };
  var keep = function (label) {
    var b = bucket(label);
    b.lat = b.lat.concat(perf.lat); b.long = b.long.concat(perf.long); b.rects += perf.rects;
    perf.reset();
  };
  var signature = function () {
    var s = F.state();
    return JSON.stringify([s.rows.map(function (r) {
      return [r.id, r.status, r.visualText, r.audioText, r.lengthSeconds, r.imageRef, r.imageLinks, r.moreImages];
    }), s.sections]);
  };
  var checkScreen = function (what) {
    var s = F.state(), starts = {}, scene = 0, number = 0, folded = false, expected = [];
    s.sections.forEach(function (x) { starts[x.firstSceneId] = x.id; });
    s.rows.forEach(function (r) {
      if (starts[r.id]) {
        var fold = document.querySelector('#rows > .section-header[data-section-id="' + starts[r.id] + '"] .section-fold');
        need(fold, what + ': no header for ' + starts[r.id]);
        folded = fold.getAttribute('aria-expanded') === 'false';
        scene++; number = 0;
      }
      number++;
      if (!folded) expected.push([r.id, String.fromCharCode(64 + scene) + number, plain(r.visualText), plain(r.audioText)]);
    });
    var actual = shown().map(function (el) {
      return [el.getAttribute('data-id'), el.querySelector('.row-num').textContent.replace('.', ''),
        plain(el.querySelector('.visual-cell .cell-editable').innerHTML), plain(el.querySelector('.audio-cell .cell-editable').innerHTML)];
    });
    need(JSON.stringify(actual) === JSON.stringify(expected), what + ': the screen does not match the document');
  };
  var checkStep = function (step, anchor, what) {
    if (step === 'insert') {
      var now = ids(), at = now.indexOf(anchor) + 1, added = now[at];
      need(now.length === baseIds.length + 1 && baseIds.indexOf(added) === -1, what + ': no new beat below ' + anchor);
      need(JSON.stringify(now.filter(function (id) { return id !== added; })) === JSON.stringify(baseIds), what + ': the other beats moved');
      var active = document.activeElement, sel = getSelection();
      need(active && active.matches('.cell-editable[data-field="audioText"]') && active.getAttribute('data-id') === added, what + ': the new Audio cell is not focused');
      need(sel.rangeCount === 1 && sel.isCollapsed && active.contains(sel.anchorNode), what + ': the caret is not in the new beat');
      inserted = signature();
    } else need(signature() === (step === 'redo' ? inserted : baseline), what + ': ' + step + ' did not restore the content');
    var focus = document.activeElement && document.activeElement.closest('#rows > .row');
    need(!focus || ids().indexOf(focus.getAttribute('data-id')) !== -1, what + ': focus is in a beat that is gone');
    checkScreen(what);
  };
  window.__perfMixed = {
    open: async function (doc) {
      if (doc) file = new File([JSON.stringify(doc)], 'perf-mixed.splitpage', { type: 'application/json' });
      await frame();
      var t = performance.now(), ok = await F.openFile(file);
      await frame();
      var ms = performance.now() - t;
      need(ok === true && F.state().rows.length === ${MIXED_BEATS} && F.state().sections.length === ${MIXED_GROUPS.length}, 'the script did not open');
      return 'PERF ' + JSON.stringify({ label: 'mixed open file', kind: 'open', ms: +ms.toFixed(1), opened: true, beats: shown().length });
    },
    prepare: async function () {
      var folds = ${JSON.stringify(MIXED_FOLDED)}, sizes = ${JSON.stringify(MIXED_GROUPS)}, hidden = 0;
      for (var i = 0; i < folds.length; i++) {
        document.querySelector('#rows > .section-header[data-section-id="' + folds[i] + '"] .section-fold').click();
        hidden += sizes[Number(folds[i].slice(1)) - 1];
        await frame();
      }
      need(shown().length === ${MIXED_BEATS} - hidden, 'the groups did not fold');
      if (document.querySelector('#rundown.is-min')) { document.querySelector('#rundown .rundown-toggle').click(); await frame(); }
      need(!document.querySelector('#rundown.is-min'), 'the full rundown strip did not open');
      var rows = F.state().rows;
      need(rows.filter(function (r) { return r.imageRef; }).length === ${MIXED_BEATS / 5}, 'the pictures did not load');
      need(rows.some(function (r) { return r.moreImages; }) && rows.some(function (r) { return r.imageLinks; }), 'the galleries did not load');
      baseline = signature(); baseIds = ids();
      checkScreen('prepare');
      return 'prepared ' + shown().length + ' of ' + rows.length;
    },
    arm: function () { perf.reset(); return true; },
    note: function (label, step, anchor) {
      need(perf.lat.length === 1, label + ': ' + perf.lat.length + ' samples for one key');
      keep(label);
      checkStep(step, anchor, label);
      return true;
    },
    check: function (step, anchor) { checkStep(step, anchor, 'reset'); return true; },
    typed: function (label, id, text) {
      need(perf.lat.length === text.length, label + ': ' + perf.lat.length + ' samples for ' + text.length + ' keys');
      keep(label);
      var before = JSON.parse(baseline)[0], rows = F.state().rows;
      need(rows.length === before.length && rows.every(function (r, i) {
        return r.id === before[i][0] && plain(r.visualText) === plain(before[i][2]) &&
          plain(r.audioText).replace(/\\u00A0/g, ' ') === plain(before[i][3]).replace(/\\u00A0/g, ' ') + (r.id === id ? text : '');
      }), label + ': the typed text is not in the document');
      var active = document.activeElement, sel = getSelection(), tail = document.createRange();
      need(active.getAttribute('data-id') === id && sel.isCollapsed && active.contains(sel.anchorNode), label + ': the caret left the cell');
      tail.selectNodeContents(active); tail.setStart(sel.anchorNode, sel.anchorOffset);
      need(tail.toString().replace(/\\u200B/g, '') === '', label + ': the caret is not after the typed text');
      checkScreen(label);
      baseline = signature();
      return true;
    },
    scroll: async function (label, steps) {
      var top = document.scrollingElement, rows = shown(), last = ${SCROLL_START};
      var bottom = function () { return top.scrollHeight - innerHeight; };
      var place = function (el) { return el.getBoundingClientRect().top; };
      window.scrollTo({ top: last, behavior: 'instant' });
      await wait(500);
      need(bottom() > last, 'the script does not scroll');
      perf.reset();
      for (var i = 1; i <= steps; i++) {
        var target = Math.round(last + (bottom() - last) / (steps - i + 1)), from = top.scrollTop;
        var seen = rows.filter(function (el) { return place(el) + from - target >= ${SCROLL_CLEAR}; })[0] || rows[rows.length - 1];
        var expected = place(seen) + from - target, t = performance.now();
        window.scrollTo({ top: target, behavior: 'instant' });
        await frame();
        perf.lat.push(performance.now() - t);
        need(Math.abs(place(seen) - expected) < 2, 'scroll step ' + i + ' shows beat ' + seen.getAttribute('data-id') + ' at ' + place(seen) + ', not ' + expected);
        need(top.scrollTop > last, 'scroll step ' + i + ' did not move down');
        last = top.scrollTop;
        await wait(50);
      }
      need(rows[rows.length - 1].getBoundingClientRect().bottom <= innerHeight, 'the last beat is not on screen after the last scroll step');
      keep(label);
      need(signature() === baseline, 'scrolling changed the script');
      return window.__perfMixed.take(label);
    },
    views: async function (writerLabel, splitLabel, times) {
      var go = async function (button, on, label) {
        perf.reset();
        var t = performance.now();
        document.querySelector(button).click();
        do { await frame(); need(performance.now() - t < 10000, label + ' did not finish'); } while (window.__writerFlowTest.on() !== on);
        perf.lat.push(performance.now() - t);
        await wait(500);
        keep(label);
        need(signature() === baseline, label + ' changed the script');
      };
      for (var i = 0; i < times; i++) {
        await go('#btn-write', true, writerLabel);
        await go('#btn-split', false, splitLabel);
        checkScreen(splitLabel);
      }
      return window.__perfMixed.take(writerLabel) + '\\n' + window.__perfMixed.take(splitLabel);
    },
    selectAll: function () {
      if (document.activeElement) document.activeElement.blur();
      window.__sceneSelectTest.select(baseIds[0], baseIds[baseIds.length - 1]);
      chosen = window.__sceneSelectTest.ids().slice();
      need(chosen.length > 1, 'no beats were selected');
      return chosen.length;
    },
    bulk: function (label, step) {
      need(perf.lat.length === 1, label + ': ' + perf.lat.length + ' samples for one key');
      keep(label);
      if (step === 'undo') { need(signature() === baseline, label + ': the script did not come back'); checkScreen(label); }
      else need(!ids().some(function (id) { return chosen.indexOf(id) !== -1; }), label + ': a selected beat is still there');
      return true;
    },
    watch: function () {
      var rows = new Map();
      shown().forEach(function (el) {
        rows.set(el.getAttribute('data-id'), { gutter: el.querySelector('.gutter'), number: el.querySelector('.row-num').textContent,
          cells: Array.from(el.querySelectorAll('.cell-editable')) });
      });
      var blocks = document.querySelector('#rundown .rundown-blocks'), query = Document.prototype.querySelectorAll;
      need(blocks && blocks.children.length, 'the timeline is not drawn');
      var run = { rows: rows, rebuilds: 0, added: 0, removed: 0, lookups: 0 };
      var size = blocks.childNodes.length;
      var count = function (records) {
        records.forEach(function (record) {
          var added = record.addedNodes.length, removed = record.removedNodes.length;
          if (size && removed === size && added) run.rebuilds++;
          run.added += added;
          run.removed += removed;
          size += added - removed;
        });
      };
      var observer = new MutationObserver(count);
      observer.observe(blocks, { childList: true });
      document.querySelectorAll = function (selector) { if (String(selector).indexOf('data-section-total') !== -1) run.lookups++; return query.call(document, selector); };
      run.stop = function () { count(observer.takeRecords()); observer.disconnect(); delete document.querySelectorAll; };
      window.__renderTest.reset();
      watch = run;
      return true;
    },
    work: function (label, step, anchor) {
      watch.stop();
      var run = watch, counts = window.__renderTest.counts();
      var out = { label: label, kind: 'work', renders: counts.render, rowsPainted: counts.rowsPainted, cellsPainted: counts.cellsPainted,
        guttersBuilt: 0, guttersReplaced: 0, labelsChanged: 0, cellsReplaced: 0, timelineRebuilds: run.rebuilds,
        timelineAdded: run.added, timelineRemoved: run.removed, sectionTotalLookups: run.lookups,
        controls: document.querySelectorAll('#rows button').length, elements: document.querySelectorAll('#rows *').length };
      watch = null;
      shown().forEach(function (el) {
        var was = run.rows.get(el.getAttribute('data-id'));
        if (!was) { out.guttersBuilt++; return; }
        if (el.querySelector('.gutter') !== was.gutter) out.guttersReplaced++;
        if (el.querySelector('.row-num').textContent !== was.number) out.labelsChanged++;
        out.cellsReplaced += Array.from(el.querySelectorAll('.cell-editable')).filter(function (cell, i) { return cell !== was.cells[i]; }).length;
      });
      checkStep(step, anchor, label);
      return 'PERF ' + JSON.stringify(out);
    },
    take: function (label) {
      var b = buckets[label];
      need(b && b.lat.length, 'no samples for ' + label);
      delete buckets[label];
      return 'PERF ' + JSON.stringify({ label: label, latencies: b.lat.sort(function (x, y) { return x - y; }), longTasks: b.long.length,
        longTaskMs: +b.long.reduce(function (x, y) { return x + y; }, 0).toFixed(1), rangeRects: b.rects });
    },
    finish: function () { need(signature() === baseline, 'the final content differs'); checkScreen('finish'); return true; }
  };
  return 'ready';
})()`;

const cell = (id) => `#rows .row[data-id="${id}"] .audio-cell .cell-editable`;
const call = (name, ...args) => `eval window.__perfMixed.${name}(${args.map((a) => JSON.stringify(a)).join(", ")})`;

function timedStep(key, label, step, anchor) {
  return [call("arm"), key, "sleep 400", call("note", label, step, anchor), "sleep 100"];
}

function insertions(trials) {
  const lines = [];
  for (const [place, anchor] of Object.entries(MIXED_POSITIONS)) {
    const labels = ["insert", "undo insert", "redo insert"].map((name) => `mixed ${name} near ${place}`);
    for (let i = 0; i < trials; i++) {
      lines.push(`caret ${cell(anchor)}`, "sleep 100",
        ...timedStep("key ctrl Enter", labels[0], "insert", anchor),
        ...timedStep("key ctrl keyz", labels[1], "undo", anchor),
        ...timedStep("key ctrl keyy", labels[2], "redo", anchor),
        "key ctrl keyz", "sleep 400", call("check", "undo", anchor));
    }
    lines.push(...labels.map((label) => call("take", label)));
  }
  return lines;
}

function sustainedTyping(text) {
  const label = "mixed sustained typing";
  const lines = [`caret ${cell(MIXED_POSITIONS.middle)}`, "key end", "sleep 500", call("arm")];
  for (const token of text.match(/ ?[^ ]/g)) lines.push(`press ${token}`, `sleep ${KEY_GAP_MS}`);
  lines.push("sleep 1200", call("typed", label, MIXED_POSITIONS.middle, text), call("take", label));
  return lines;
}

function renderWork() {
  const lines = [];
  for (const [place, anchor] of Object.entries(MIXED_POSITIONS)) {
    lines.push(`caret ${cell(anchor)}`, "sleep 100",
      call("watch"), "key ctrl Enter", "sleep 800", call("work", `mixed insert near ${place}`, "insert", anchor),
      call("watch"), "key ctrl keyz", "sleep 800", call("work", `mixed undo insert near ${place}`, "undo", anchor));
  }
  return lines;
}

function bulk(trials) {
  const labels = ["mixed delete every beat", "mixed undo the delete"];
  const lines = [];
  for (let i = 0; i < trials; i++) {
    lines.push(call("selectAll"), "sleep 300",
      call("arm"), "key delete", "sleep 1500", call("bulk", labels[0], "delete"), "sleep 100",
      call("arm"), "key ctrl keyz", "sleep 1500", call("bulk", labels[1], "undo"), "sleep 100");
  }
  return [...lines, ...labels.map((label) => call("take", label))];
}

export const MIXED_SIZE = Object.freeze({ edits: MIXED_TRIALS, typed: MIXED_TYPED, scrolls: SCROLL_STEPS, switches: SWITCHES, bulk: MIXED_BULK_TRIALS });

export function mixedSuite({ start, probes, environment, size = MIXED_SIZE }) {
  const lines = [...start, ...probes.map((probe) => `eval ${oneLine(probe)}`), `eval ${oneLine(MIXED)}`];
  for (let i = 0; i < MIXED_OPENS; i++) lines.push(i === 0 ? call("open", mixedDocument()) : call("open"), "sleep 500");
  lines.push("sleep 2000", `eval ${oneLine(environment)}`, call("prepare"), "sleep 500",
    "eval window.__perfMem.take('mixed heap after load')", "eval window.__perfScale.facts('mixed footprint')",
    ...insertions(size.edits), ...sustainedTyping(size.typed), "eval window.__perfMem.take('mixed heap after typing')",
    call("scroll", "mixed scroll", size.scrolls), call("views", "mixed open Writer", "mixed return to Split", size.switches),
    ...renderWork(), ...bulk(size.bulk), "expect window.__perfMixed.finish()");
  return lines.join("\n") + "\n";
}

export const WORK_COLUMNS = Object.freeze([
  ["renders", "Renders"], ["rowsPainted", "Rows painted"], ["cellsPainted", "Cells painted"],
  ["guttersBuilt", "Gutters built for new beats"], ["guttersReplaced", "Gutters replaced"], ["labelsChanged", "Beat labels changed"],
  ["cellsReplaced", "Cells replaced"], ["timelineRebuilds", "Timeline rebuilds"],
  ["timelineAdded", "Timeline blocks added"], ["timelineRemoved", "Timeline blocks removed"], ["sectionTotalLookups", "Scene total lookups"],
  ["controls", "Mounted controls"], ["elements", "Elements in the script"]
]);

export function workReport(rows) {
  if (!rows.length) return [];
  return [
    "## Render work",
    "",
    "One untimed edit per row, counted after the timed cases. Gutters and cells are compared by DOM identity for beats on screen before and after the edit.",
    "",
    `| Edit | ${WORK_COLUMNS.map(([, title]) => title).join(" | ")} |`,
    `| --- |${" --- |".repeat(WORK_COLUMNS.length)}`,
    ...rows.map((r) => `| ${r.label} | ${WORK_COLUMNS.map(([key]) => r[key]).join(" | ")} |`),
    ""
  ];
}

export function mixedConditions(percentileRule) {
  return [
    `- Mixed edits: at beats ${Object.values(MIXED_POSITIONS).join(", ")}, ${MIXED_TRIALS} trials each of one insert (Ctrl+Enter), undo and redo, with the content, numbering and caret checked after every step; ${percentileRule}`,
    `- Mixed typing: ${MIXED_TYPED.length} characters, one real key event every ${KEY_GAP_MS} ms, into the middle beat's Audio cell`,
    `- Mixed scroll: ${SCROLL_STEPS} even jumps from just below the top, where the top bar is already condensed, to the bottom, each timed to the frame after it and checked by where a beat appears on screen. View switches: ${SWITCHES} each way, from the click to the first frame with the view ready. Bulk delete and undo: ${MIXED_BULK_TRIALS} each`
  ];
}

export const MIXED_FIXTURE = `mixed is a fixed ${MIXED_BEATS}-beat script in ${MIXED_GROUPS.length} named scenes of uneven length, ${MIXED_FOLDED.length} of them folded, with set and estimated lengths, pictures, galleries and links`;
