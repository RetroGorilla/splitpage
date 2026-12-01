import "./_dom.mjs";
import { text as portText } from "../bootstrap/wiring/ports/text.ts";
import "./_export-services-started.mjs";
import { liveDoc } from "./_export-now.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { cappedName, cappedText, escapeHtml } from "../core/document/text-policy.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { inertBody, sanitizeHtml } from "../bootstrap/richtext.ts";
import { cellOf, scriptCellOf } from "../bootstrap/richtext.ts";
import { normalizeCell } from "../core/text/runs.ts";
import { explode } from "../core/text/edits.ts";
import { toHtml } from "../core/text/html.ts";
import { BROLL_MARKER_RE, brollPropKey } from "../core/document/broll.ts";
import { brollInCell, brollMarkerLines, brollNameReplaced, brollPropsInCell } from "../core/production/broll.ts";
import { recordPastedBroll } from "../application/production/broll-records.ts";
import { htmlToPlainText as brollPlainText } from "../bootstrap/plain-text.ts";
import { broll } from "./_broll-mounted.mjs";
const { addBrollProp, renameBrollInScript } = broll;
import { anchorBrollInRows } from "../adapters/production/broll-anchors.ts";
import { productionReaders } from "../bootstrap/document-ports.ts";
import { randomIds } from "../adapters/identity/ids.ts";
import { removeBrollProp, renameTag } from "../application/commands/production-actions.ts";
import { runDocumentEdit, sessionStamps, currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { retagRewrites as planRetagRewrites } from "../application/commands/tag-rewrites.ts";

const retagText = portText;
const retagRewrites = (tags, toName) => planRetagRewrites(retagText, tags, toName);

import { buildBreakdownCsv, buildBrollCsv } from "../adapters/formats/csv.ts";
import { exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { beatFacts } from "../adapters/formats/export-projections.ts";
import { STORED, rng, tagSpan } from "./_stored-cells.mjs";
import { loadTestDocument } from "./_document.mjs";

function brollFieldLines(body) {
  hoistNestedBrs(body);
  var kids = Array.prototype.slice.call(body.childNodes);
  var lines = [], start = 0;
  kids.forEach(function (n, i) {
    if (n.nodeType === 1 && n.tagName === "BR") {
      lines.push({ nodes: kids.slice(start, i), br: n });
      start = i + 1;
    }
  });
  lines.push({ nodes: kids.slice(start), br: null });
  return lines;
}
function hoistNestedBrs(body) {
  var guard = 0;
  while (guard++ < 1000) {
    var brs = body.getElementsByTagName("br");
    var br = null;
    for (var i = 0; i < brs.length; i++) {
      if (brs[i].parentNode !== body) { br = brs[i]; break; }
    }
    if (!br) return;
    var parent = br.parentNode;
    var grand = parent.parentNode;
    if (!grand) return;
    var tail = parent.cloneNode(false);
    while (br.nextSibling) tail.appendChild(br.nextSibling);
    parent.removeChild(br);
    var ref = parent.nextSibling;
    grand.insertBefore(br, ref);
    if (tail.childNodes.length) grand.insertBefore(tail, ref);
  }
}
function brollLineText(nodes) {
  return nodes.map(function (n) { return n.textContent || ""; }).join("");
}
function brollLineMarker(nodes) {
  for (var i = 0; i < nodes.length; i++) {
    var n = nodes[i];
    if (n.nodeType === 3 && !(n.nodeValue || "").trim()) continue;
    if (n.nodeType === 1 && n.classList && n.classList.contains("broll-key")) {
      return { id: n.getAttribute("data-broll-id") || "", el: n, rest: nodes.slice(i + 1) };
    }
    break;
  }
  var m = BROLL_MARKER_RE.exec(brollLineText(nodes));
  return m ? { id: "", el: null, rest: null, strip: m[0].length } : null;
}
function oldBrollInField(html) {
  var out = [], open = null;
  brollFieldLines(inertBody(html)).forEach(function (line) {
    var marker = brollLineMarker(line.nodes);
    if (marker) {
      var name = marker.rest
        ? brollLineText(marker.rest)
        : brollLineText(line.nodes).slice(marker.strip);
      open = { id: marker.id, name: name.trim().slice(0, 200), desc: [] };
      out.push(open);
      return;
    }
    if (open) open.desc.push(brollLineText(line.nodes));
  });
  out.forEach(function (item) {
    item.desc = item.desc.join("\n").replace(/\s+$/, "").slice(0, 2000);
  });
  return out;
}
function brollKeyHtml(id, text) {
  return '<span class="broll-key" data-broll-id="' + escapeHtml(id) +
    '" contenteditable="false">' + escapeHtml(text) + '</span>';
}
function brollLineTextNodes(nodes) {
  var out = [];
  (function walk(list) {
    for (var i = 0; i < list.length; i++) {
      var n = list[i];
      if (n.nodeType === 3) out.push(n);
      else if (n.nodeType === 1) walk(n.childNodes);
    }
  })(nodes);
  return out;
}
function brollPruneEmpty(el, body) {
  while (el && el !== body && el.parentNode && !el.childNodes.length) {
    var parent = el.parentNode;
    parent.removeChild(el);
    el = parent;
  }
}
function brollWrapLineMarker(body, line, id) {
  var m = BROLL_MARKER_RE.exec(brollLineText(line.nodes));
  if (!m) return false;
  var left = m[0].length;
  brollLineTextNodes(line.nodes).forEach(function (t) {
    if (left <= 0) return;
    var val = t.nodeValue || "";
    if (val.length > left) { t.nodeValue = val.slice(left); left = 0; return; }
    left -= val.length;
    var parent = t.parentNode;
    if (!parent) return;
    parent.removeChild(t);
    brollPruneEmpty(parent, body);
  });
  var ref = null;
  for (var i = 0; i < line.nodes.length && !ref; i++) {
    if (line.nodes[i].parentNode === body) ref = line.nodes[i];
  }
  if (!ref) ref = line.br;
  var holder = document.createElement("div");
  holder.innerHTML = brollKeyHtml(id, m[1] + m[2]) + " ";
  Array.prototype.slice.call(holder.childNodes).forEach(function (n) {
    body.insertBefore(n, ref);
  });
  return true;
}
function oldAnchor(html, idFor) {
  var body = inertBody(html);
  var ordinal = -1, n = 0;
  brollFieldLines(body).forEach(function (line) {
    var marker = brollLineMarker(line.nodes);
    if (!marker) return;
    ordinal++;
    if (marker.el) return;
    var id = idFor(ordinal);
    if (id && brollWrapLineMarker(body, line, id)) n++;
  });
  return n ? sanitizeHtml(body.innerHTML) : html;
}
const KEY = (id) => `<span class="broll-key" data-broll-id="${id}" contenteditable="false">B-roll:</span>`;

function brollCell(r) {
  const pieces = ["B-roll:", "b roll -", "  B-Roll — ", "the gulls", " ", "  ", "drone", "B-roll", "x: y", "&nbsp;", "é"];
  let h = "";
  const n = Math.floor(r() * 14);
  for (let i = 0; i < n; i++) {
    const roll = r();
    let p;
    if (roll < 0.2) p = KEY("bs" + Math.floor(r() * 4));
    else if (roll < 0.35) p = "<br>";
    else p = pieces[Math.floor(r() * pieces.length)];
    const w = r();
    if (w < 0.1) p = "<strong>" + p + "</strong>";
    else if (w < 0.15) p = "<em>" + p + "</em>";
    else if (w < 0.2) p = '<span class="cmt-anchor" data-cmt="c1">' + p + "</span>";
    else if (w < 0.23) p = '<a href="https://e.x/">' + p + "</a>";
    else if (w < 0.27 && p.indexOf("broll-key") === -1) p = tagSpan("prop", "It", p);
    h += p;
  }
  return sanitizeHtml(h);
}

const BROLL_CELLS = (() => {
  const r = rng(7);
  const out = [
    "B-roll: the gulls<br>over the pier<br>B-roll — drone",
    "<strong>B-roll:</strong> the gulls",
    "<strong>x<br>B-roll: y</strong>",
    "<strong>x<br>" + KEY("b1") + " y</strong>",
    "  " + KEY("b1") + " gulls<br>desc<br><br>",
    "<strong> </strong>" + KEY("b1") + " gulls",
    '<span class="cmt-anchor" data-cmt="c1">' + KEY("b1") + " gulls</span>",
    '<span class="cmt-anchor" data-cmt="c1">B-roll: gulls and</span> more'
  ].map((h) => sanitizeHtml(h));
  for (let i = 0; i < 2500; i++) out.push(brollCell(r));
  return out;
})();

function commentsAKeyOrBlank(html) {
  return Array.prototype.some.call(inertBody(html).querySelectorAll(".cmt-anchor"),
    (el) => !!el.querySelector(".broll-key") || !(el.textContent || "").trim());
}

function withoutComments(html) {
  const body = inertBody(html);
  body.querySelectorAll(".cmt-anchor").forEach((el) => {
    while (el.firstChild) el.parentNode.insertBefore(el.firstChild, el);
    el.remove();
  });
  return body.innerHTML;
}

test("reading: every stored cell and every b-roll cell reads exactly as the HTML reader read it", () => {
  let markers = 0, keyed = 0, plain = 0, covered = 0;
  for (const html of STORED.concat(BROLL_CELLS)) {
    const before = oldBrollInField(html);
    const now = brollInCell(cellOf(html));
    if (commentsAKeyOrBlank(html)) {
      const bare = oldBrollInField(withoutComments(html));
      assert.equal(now.length, bare.length, html);
      assert.deepEqual(now, bare, html);
      const keyIds = Array.prototype.map.call(inertBody(html).querySelectorAll(".broll-key"), (el) => el.getAttribute("data-broll-id"));
      now.forEach((b) => assert.ok(!b.id || keyIds.includes(b.id), html));
      covered++;
    } else assert.deepEqual(now, before, html);
    markers += before.length;
    before.forEach((b) => { if (b.id) keyed++; else plain++; });
  }
  assert.ok(keyed > 500 && plain > 500, "the cells exercise both kinds of marker: " + keyed + " keyed, " + plain + " plain");
  assert.ok(markers > 1000);
  assert.ok(covered > 10, "keys under a comment: " + covered);
});

test("reading: where the model reads differently, by design", () => {
  const read = (h) => brollInCell(cellOf(sanitizeHtml(h)));
  assert.deepEqual(oldBrollInField("B-roll: a\nb"), [{ id: "", name: "a\nb", desc: "" }]);
  assert.deepEqual(read("B-roll: a\nb"), [{ id: "", name: "a b", desc: "" }]);
  assert.deepEqual(oldBrollInField("​B-roll: a"), []);
  assert.deepEqual(read("​B-roll: a"), [{ id: "", name: "a", desc: "" }]);
  const empty = sanitizeHtml("<strong></strong>" + KEY("b1") + " gulls");
  assert.deepEqual(oldBrollInField(empty), [{ id: "", name: "gulls", desc: "" }]);
  assert.deepEqual(read(empty), [{ id: "b1", name: "gulls", desc: "" }]);
  const inTag = sanitizeHtml(tagSpan("prop", "It", KEY("b1") + " gulls"));
  assert.deepEqual(oldBrollInField(inTag), [{ id: "", name: "gulls", desc: "" }]);
  assert.deepEqual(read(inTag), [{ id: "b1", name: "gulls", desc: "" }]);
  const commented = '<span class="cmt-anchor" data-cmt="c1">' + KEY("b1") + " gulls</span>";
  assert.deepEqual(oldBrollInField(sanitizeHtml(commented)), [{ id: "", name: "gulls", desc: "" }]);
  assert.deepEqual(read(commented), [{ id: "b1", name: "gulls", desc: "" }]);
});

test("anchoring: a key a comment covers keeps its id and its comment, and a repeated one keeps the comment", () => {
  const commented = sanitizeHtml('<span class="cmt-anchor" data-cmt="c1">' + KEY("bsA") + " the gulls</span>");
  loadTestDocument({
    rows: [
      { id: "r0", visualText: commented, audioText: "" },
      { id: "r1", visualText: "B-roll: drone", audioText: "" }
    ],
    brollShots: [{ id: "bsA", name: "the gulls", desc: "", status: "shot", origin: "script" }],
    productionTags: []
  });
  assert.equal(anchorBrollInRows(currentDocument(), undefined, { readers: productionReaders, ids: randomIds, cellOf: cellOf, scriptCellOf: scriptCellOf, inertBody: inertBody, sanitize: sanitizeHtml, declined: () => false }), 1);
  assert.equal(currentDocument().rows[0].visualText, commented);
  assert.match(currentDocument().rows[1].visualText, /^<span class="broll-key"/);

  currentDocument().rows.push({ id: "r2", visualText: commented, audioText: "" });
  assert.equal(anchorBrollInRows(currentDocument(), undefined, { readers: productionReaders, ids: randomIds, cellOf: cellOf, scriptCellOf: scriptCellOf, inertBody: inertBody, sanitize: sanitizeHtml, declined: () => false }), 1);
  assert.equal(currentDocument().rows[0].visualText, commented);
  const after = currentDocument().rows[2].visualText;
  assert.match(after, /data-cmt="c1"/);
  const read = brollInCell(cellOf(after));
  assert.deepEqual(read.map((b) => b.name), ["the gulls"]);
  assert.ok(read[0].id && read[0].id !== "bsA");
  assert.deepEqual(cellOf(after)[0].marks, { cmt: ["c1"] });
});

function bareBreaks(cell) {
  const runs = [];
  for (const r of cell) {
    if (r.atom) { runs.push(r); continue; }
    r.text.split(/(\n)/).forEach((t) => { if (t) runs.push({ text: t, marks: t === "\n" ? {} : r.marks }); });
  }
  return normalizeCell(runs);
}

function withRow(html, fn) {
  loadTestDocument({ rows: [{ id: "r0", visualText: html, audioText: "" }], brollShots: [], productionTags: [], comments: [] });
  return fn(currentDocument().rows[0], currentDocument());
}

test("anchoring: every unanchored line gets its key where the old pass put it", () => {
  let anchored = 0;
  for (const html of STORED.concat(BROLL_CELLS)) {
    const before = brollInCell(cellOf(html));
    if (!before.some((b) => !b.id)) continue;
    if (repeatsAnId(before) || commentsAKeyOrBlank(html)) continue;
    const after = withRow(html, (row, doc) => {
      const n = anchorBrollInRows(doc, [row], { readers: productionReaders, ids: randomIds, cellOf: cellOf, scriptCellOf: scriptCellOf, inertBody: inertBody, sanitize: sanitizeHtml, declined: () => false });
      assert.equal(n, before.filter((b) => !b.id).length, html);
      return row.visualText;
    });
    const read = brollInCell(cellOf(after));
    assert.equal(read.length, before.length, html);
    assert.ok(read.every((b) => b.id), "every line now has a key: " + after);
    const old = oldAnchor(html, (k) => read[k].id);
    assert.deepEqual(bareBreaks(cellOf(after)), bareBreaks(cellOf(old)), html);
    assert.deepEqual(read.map((b) => [b.name, b.desc]), before.map((b) => [b.name, b.desc]), "anchoring changes no name: " + html);
    assert.equal(sanitizeHtml(after), after, "written canonical");
    anchored++;
  }
  assert.ok(anchored > 300, "anchored " + anchored);
});

function repeatsAnId(read) {
  const ids = read.filter((b) => b.id).map((b) => b.id);
  return new Set(ids).size !== ids.length;
}

function idsBlanked(cell, at) {
  let pos = 0;
  return cell.map((r) => {
    const here = pos;
    pos += r.atom ? 1 : r.text.length;
    return r.atom && at.includes(here) ? Object.assign({}, r, { id: "" }) : r;
  });
}

test("anchoring: a key repeating an id an earlier line holds gets an id of its own, and nothing else changes", () => {
  let healed = 0;
  for (const html of STORED.concat(BROLL_CELLS)) {
    const before = brollInCell(cellOf(html));
    if (!repeatsAnId(before)) continue;
    const seen = new Set();
    const repeats = [];
    before.forEach((b, k) => {
      if (b.id && seen.has(b.id)) repeats.push(k);
      if (b.id) seen.add(b.id);
    });
    const after = withRow(html, (row, doc) => {
      assert.equal(anchorBrollInRows(doc, [row], { readers: productionReaders, ids: randomIds, cellOf: cellOf, scriptCellOf: scriptCellOf, inertBody: inertBody, sanitize: sanitizeHtml, declined: () => false }), repeats.length + before.filter((b) => !b.id).length, html);
      return row.visualText;
    });
    const read = brollInCell(cellOf(after));
    assert.deepEqual(read.map((b) => [b.name, b.desc]), before.map((b) => [b.name, b.desc]), html);
    assert.ok(read.every((b) => b.id), "every line has a key: " + after);
    assert.equal(new Set(read.map((b) => b.id)).size, read.length, "every id once: " + after);
    before.forEach((b, k) => {
      if (b.id && !repeats.includes(k)) assert.equal(read[k].id, b.id, "the first line keeps its id: " + html);
    });
    if (before.every((b) => b.id)) {
      const cellBefore = cellOf(html), cellAfter = cellOf(after);
      const at = [];
      let pos = 0;
      cellAfter.forEach((r, i) => {
        if (r.atom && r.id !== cellBefore[i].id) at.push(pos);
        pos += r.atom ? 1 : r.text.length;
      });
      assert.equal(at.length, repeats.length, html);
      assert.deepEqual(idsBlanked(cellAfter, at), idsBlanked(cellBefore, at), html);
    }
    assert.equal(sanitizeHtml(after), after, "written canonical");
    healed++;
  }
  assert.ok(healed > 10, "healed " + healed);

  loadTestDocument({
    rows: [
      { id: "r0", visualText: KEY("bsA") + " the gulls", audioText: "" },
      { id: "r1", visualText: "intro<br>" + KEY("bsA") + " the gulls", audioText: "" }
    ],
    brollShots: [{ id: "bsA", name: "the gulls", desc: "", status: "shot", origin: "script" }],
    productionTags: []
  });
  assert.equal(anchorBrollInRows(currentDocument(), undefined, { readers: productionReaders, ids: randomIds, cellOf: cellOf, scriptCellOf: scriptCellOf, inertBody: inertBody, sanitize: sanitizeHtml, declined: () => false }), 1);
  const ids = currentDocument().rows.map((r) => brollInCell(cellOf(r.visualText))[0].id);
  assert.equal(ids[0], "bsA");
  assert.ok(ids[1] && ids[1] !== "bsA");
  assert.equal(currentDocument().rows[1].visualText, "intro<br>" + KEY(ids[1]) + " the gulls");
  const card = '<a class="video-embed-card" href="https://youtu.be/x">x</a>';
  currentDocument().rows[1].visualText = sanitizeHtml(card + "<br>" + KEY("bsA") + " the gulls");
  assert.equal(anchorBrollInRows(currentDocument(), undefined, { readers: productionReaders, ids: randomIds, cellOf: cellOf, scriptCellOf: scriptCellOf, inertBody: inertBody, sanitize: sanitizeHtml, declined: () => false }), 1);
  assert.match(currentDocument().rows[1].visualText, /video-embed-card/);
  const moved = brollInCell(cellOf(currentDocument().rows[1].visualText));
  assert.deepEqual(moved.map((b) => b.name), ["the gulls"]);
  assert.ok(moved[0].id && moved[0].id !== "bsA");
});

test("anchoring: an unanchored line never takes the record a keyed line further down holds", () => {
  loadTestDocument({
    rows: [
      { id: "r0", visualText: "B-roll: the gulls", audioText: "" },
      { id: "r1", visualText: KEY("bsA") + " the gulls", audioText: "" }
    ],
    brollShots: [{ id: "bsA", name: "the gulls", desc: "", status: "shot", origin: "script" }],
    productionTags: []
  });
  assert.equal(anchorBrollInRows(currentDocument(), undefined, { readers: productionReaders, ids: randomIds, cellOf: cellOf, scriptCellOf: scriptCellOf, inertBody: inertBody, sanitize: sanitizeHtml, declined: () => false }), 1);
  const id = brollInCell(cellOf(currentDocument().rows[0].visualText))[0].id;
  assert.ok(id && id !== "bsA", "a new id, not the keyed line's: " + id);
  assert.equal(currentDocument().rows[1].visualText, KEY("bsA") + " the gulls");
});

function nameRange(cell, ordinal, name) {
  const target = brollMarkerLines(cell)[ordinal];
  if (!target.marker.rest) return { from: target.line.start, to: target.line.end };
  const at = [];
  let text = "";
  for (const item of target.marker.rest) {
    text += item.text;
    for (let k = 0; k < item.text.length; k++) at.push(item.atom ? item.pos : item.pos + k);
  }
  if (!text.trim()) return { from: target.line.end, to: target.line.end };
  const lead = text.length - text.trimStart().length;
  return { from: at[lead], to: at[lead + name.length - 1] + 1 };
}

const charsOf = (cell) => explode(cell).map((c) => JSON.stringify(c));

function assertOutsideNameKept(html, after, ordinal, name) {
  const was = charsOf(scriptCellOf(html)), now = charsOf(scriptCellOf(after));
  const range = nameRange(scriptCellOf(html), ordinal, name), shift = now.length - was.length;
  assert.deepEqual(now.slice(0, range.from), was.slice(0, range.from), html);
  assert.deepEqual(now.slice(range.to + shift), was.slice(range.to), html);
}

function renameRow(html, entry, name, shots = []) {
  return withRow(html, () => {
    currentDocument().brollShots = shots.map((shot) => Object.assign({}, shot));
    const shotAt = () => broll.brollEntries().map((e) => e.rowId === "r0" && e.ordinal === entry.ordinal ? [e.id, e.name, e.status, e.notes] : null).filter(Boolean);
    const loose = () => broll.brollEntries().filter((e) => !e.rowId).map((e) => e.id);
    const was = { shot: shotAt(), loose: loose() };
    const run = renameBrollInScript(Object.assign({ rowId: "r0" }, entry), name);
    return { run, html: currentDocument().rows[0].visualText, was, now: { shot: shotAt(), loose: loose() } };
  });
}

function lineKeyId(cell, ordinal) {
  const atoms = brollMarkerLines(cell)[ordinal].line.items.filter((item) => item.atom);
  const id = atoms[0]?.atom.id;
  return id && cell.filter((run) => run.atom === "broll" && run.id === id).length === 1 ? id : "";
}

function markerText(cell, ordinal) {
  const target = brollMarkerLines(cell)[ordinal];
  if (target.marker.rest) return target.marker.rest.map((item) => item.text).join("");
  return target.line.items.map((item) => item.text).join("").slice(target.marker.strip);
}

function refusalReason(cell, ordinal, id) {
  const target = brollMarkerLines(cell)[ordinal];
  if (!target.line.items.some((item) => item.atom)) return "no key on the line";
  if (!target.line.items.some((item) => item.atom?.id === id)) return "the key's id is on another key too";
  if (!target.marker.key) return "an unkeyed line whose rewrite would lose a mark, a card, another key or words past the name";
  return "the edit would cross a card, a key or a mark's edge";
}

test("renaming: only the old name's characters change, and a line whose name can't be read exactly is refused and left alone", () => {
  let renamed = 0, refused = 0, rewritten = 0, kept = 0;
  const reasons = {};
  const r = rng(11);
  const pieces = ["", "x", " the ", "Ü", "<b> & ", "B-roll: "];
  for (const html of STORED.concat(BROLL_CELLS)) {
    const before = brollInCell(scriptCellOf(html));
    before.forEach((b, ordinal) => {
      const id = b.id || lineKeyId(scriptCellOf(html), ordinal) || "bsNew";
      const cut = Math.floor(r() * (b.name.length + 1));
      const edited = cappedText(b.name.slice(0, cut) + pieces[Math.floor(r() * pieces.length)] + b.name.slice(cut + Math.floor(r() * 4)), 200);
      const shots = [{ id, name: b.name, desc: b.desc, origin: "script", status: "shot", notes: "Kept", props: [] }];
      for (const name of ["a new <name> & more", edited]) {
        if (!name || name === b.name) continue;
        const planned = brollNameReplaced(scriptCellOf(html), ordinal, id, b.name, name);
        const out = renameRow(html, { ordinal, id, name: b.name }, name, shots);
        if (!planned || out.run.held) {
          assert.deepEqual(out.run, { changed: false, held: true }, html);
          assert.equal(out.html, html, "a refused rename changes nothing: " + html);
          const reason = planned ? "the model's form would drop a stored link, tag or comment" : refusalReason(scriptCellOf(html), ordinal, id);
          if (planned) assert.notEqual(toHtml(scriptCellOf(html)), html, html);
          reasons[reason] = (reasons[reason] ?? 0) + 1;
          refused++;
          continue;
        }
        assert.deepEqual(out.run, { changed: true, held: false }, html);
        assert.equal(out.html, toHtml(planned), html);
        const read = brollInCell(scriptCellOf(out.html));
        assert.equal(read.length, before.length, html);
        read.forEach((s, k) => { if (k !== ordinal) assert.deepEqual([s.id, s.name, s.desc], [before[k].id, before[k].name, before[k].desc], html); });
        assert.equal(read[ordinal].id, id, "the line is read with the record's id: " + html);
        if (b.id) {
          assertOutsideNameKept(html, out.html, ordinal, b.name);
          const hidden = b.name ? markerText(scriptCellOf(html), ordinal).trimStart().slice(b.name.length) : "";
          assert.equal(read[ordinal].name, cappedName(name + hidden, 200), html);
        } else {
          assert.equal(read[ordinal].name, cappedName(name, 200), html);
          rewritten++;
        }
        assert.equal(read[ordinal].desc, b.desc, html);
        const [wasShot] = out.was.shot;
        if (wasShot?.[0] === id) {
          assert.deepEqual(out.now.shot, [[id, read[ordinal].name, wasShot[2], wasShot[3]]], "the panel's record stays with the line: " + html);
          assert.deepEqual(out.now.loose, out.was.loose, "no record comes loose: " + html);
          if (wasShot[3] === "Kept") kept++;
        }
        renamed++;
      }
    });
  }
  console.log("rename corpus: renamed " + renamed + " (" + rewritten + " unkeyed lines rewritten, " + kept + " with their record checked), refused " +
    refused + " " + JSON.stringify(reasons));
  assert.ok(renamed > 1000 && refused > 2000 && rewritten > 50 && kept > renamed * 0.9, "renamed " + renamed + ", refused " + refused);
  assert.deepEqual(Object.keys(reasons).sort(), ["an unkeyed line whose rewrite would lose a mark, a card, another key or words past the name",
    "no key on the line", "the edit would cross a card, a key or a mark's edge", "the key's id is on another key too"]);
  withRow("no markers", () => {
    assert.deepEqual(renameBrollInScript({ rowId: "r0", ordinal: 0, id: "x", name: "n" }, "m"), { changed: false, held: false });
    assert.deepEqual(renameBrollInScript({ rowId: "r0", ordinal: -1, id: "x", name: "n" }, "m"), { changed: false, held: false });
  });
});

test("renaming from the panel keeps a prop tag, a comment and the words past the name limit (A, B, C)", () => {
  const stored = (h) => toHtml(scriptCellOf(sanitizeHtml(h)));
  const toothpick = tagSpan("prop", "toothpick", "toothpick");
  const a = stored("Desk<br>" + KEY("b1") + " a pen on the desk with the " + toothpick + "<br>slowly");
  const outA = renameRow(a, { ordinal: 0, id: "b1", name: "a pen on the desk with the toothpick" }, "A pen on the desk with the toothpick");
  assert.equal(outA.html, a.replace(" a pen", " A pen"));
  assert.deepEqual(brollPropsInCell(cellOf(outA.html)), [["toothpick"]]);

  const shutter = '<span class="cmt-anchor" data-cmt="c1">shutter</span>';
  const b = stored(KEY("b1") + " close on the " + shutter + " release");
  assert.equal(renameRow(b, { ordinal: 0, id: "b1", name: "close on the shutter release" }, "close on the shutter release (tripod)").html,
    b + " (tripod)");
  assert.equal(renameRow(b, { ordinal: 0, id: "b1", name: "close on the shutter release" }, "close on the Shutter release").html,
    b.replace(">shutter<", ">Shutter<"));

  const long = "slow push across the market stalls at dawn ".repeat(7).trim();
  const c = stored(KEY("b1") + " " + long + "<br>after");
  const name = brollInCell(cellOf(c))[0].name;
  assert.ok(long.length > 280 && long.startsWith(name) && name.length <= 200, name);
  const outC = renameRow(c, { ordinal: 0, id: "b1", name }, name.replace("market", "Market"));
  assert.equal(outC.html, c.replace("market", "Market"));
  assert.equal(outC.html.length, c.length);
});

test("renaming keeps the cases a whole-cell rewrite broke: links and tags beside the edit, joined tag spans, cards, legacy keys, spacing", () => {
  const stored = (h) => toHtml(scriptCellOf(sanitizeHtml(h)));
  const desk = (text, href) => tagSpan("prop", "desk", '<a href="' + href + '">' + text + "</a>");
  const link = (text) => '<a href="https://e.x/door">' + text + "</a>";
  const card = '<a class="video-embed-card" href="https://youtu.be/x">x</a>';
  const beside = stored(KEY("b1") + " the " + tagSpan("prop", "toothpick", "toothpick") + " by the " + link("door") + " now");
  const besideName = "the toothpick by the door now";
  assert.equal(renameRow(beside, { ordinal: 0, id: "b1", name: besideName }, "the toothpicks by the door now").html,
    beside.replace("toothpick</span>", "toothpick</span>s"), "text typed after a tag stays outside it");
  assert.equal(renameRow(beside, { ordinal: 0, id: "b1", name: besideName }, "the toothpick by the doors now").html,
    beside.replace("door</a>", "door</a>s"), "text typed after a link stays outside it");

  const untouched = "Intro " + desk("Desk", "https://e.x/1") + " " + desk("desk", "https://e.x/2");
  const joined = stored(untouched + "<br>" + KEY("b1") + " " + desk("Desk ", "https://e.x/1") + "and " + desk("desk", "https://e.x/2") + "<br>" + untouched);
  const outJoined = renameRow(joined, { ordinal: 0, id: "b1", name: "Desk and desk" }, "Desk desk");
  assert.equal(outJoined.run.changed, true);
  const lines = outJoined.html.split("<br>"), was = joined.split("<br>");
  assert.deepEqual([lines.length, lines[0], lines[2]], [3, was[0], was[2]], "the untouched lines are byte for byte the same");
  assert.deepEqual(scriptCellOf(outJoined.html).filter((run) => run.marks.tag).map((run) => [run.text, run.marks.href]),
    [["Desk", "https://e.x/1"], ["desk", "https://e.x/2"], ["Desk", "https://e.x/1"], ["desk", "https://e.x/2"], ["Desk", "https://e.x/1"], ["desk", "https://e.x/2"]],
    "every span of the shared tag keeps its own link");
  assertOutsideNameKept(joined, outJoined.html, 0, "Desk and desk");

  for (const [html, name] of [
    [sanitizeHtml("x<br>B-" + card + "roll: Wide Desk"), "Wide Desk"],
    [sanitizeHtml(KEY("b1") + " drone" + card + "shot over the pier"), "droneshot over the pier"]
  ]) {
    const out = renameRow(html, { ordinal: 0, id: "b1", name }, "plane over the quay");
    assert.deepEqual(out.run, { changed: false, held: true }, html);
    assert.equal(out.html, html, "refused, and nothing changes: " + html);
  }
  assert.match(document.getElementById("toast-host").textContent, /can.t be changed here/);

  const boldKey = (id, text) => '<strong><span class="broll-key" data-broll-id="' + id + '" contenteditable="false">' + text + "</span></strong>";
  const bold = stored("x<br>" + boldKey("b1", "B-roll:") + " the gulls");
  assert.equal(brollInCell(cellOf(bold))[0].id, "", "the panel reads a bold key's line as unkeyed");
  const outBold = renameRow(bold, { ordinal: 0, id: "b1", name: "the gulls" }, "the terns");
  assert.equal(outBold.html, "x<br>" + KEY("b1") + " the terns", "a bold key's line is rewritten with the record's key, as before");
  const legacy = stored("x<br>" + boldKey("b1", "B-roll: Wide") + " Desk");
  const outLegacy = renameRow(legacy, { ordinal: 0, id: "b1", name: "Wide Desk" }, "plane over the quay");
  assert.equal(outLegacy.html, "x<br>" + KEY("b1") + " plane over the quay");
  assert.deepEqual(brollInCell(cellOf(outLegacy.html)).map((b) => [b.id, b.name]), [["b1", "plane over the quay"]]);
  const keyMid = '<span class="broll-key" data-broll-id="b1" contenteditable="false">B-roll: Mid</span>';
  const doubled = stored("B-roll: " + keyMid + " " + "w".repeat(230));
  const doubledName = brollInCell(cellOf(doubled))[0].name;
  assert.equal(doubledName.length, 200);
  const outDoubled = renameRow(doubled, { ordinal: 0, id: "b1", name: doubledName }, "plane over the quay " + doubledName.slice(12));
  assert.deepEqual([outDoubled.run, outDoubled.html], [{ changed: false, held: true }, doubled], "a rewrite would drop the words past 200, so it is refused");
  const noted = stored('<span class="cmt-anchor" data-cmt="c1">B-roll:</span> ' + keyMid + " desk");
  const outNoted = renameRow(noted, { ordinal: 0, id: "b1", name: "B-roll: Mid desk" }, "Mid desk");
  assert.deepEqual([outNoted.run, outNoted.html], [{ changed: false, held: true }, noted], "removing the doubled marker would drop its comment");

  const u1 = "https://e.x/1";
  for (const desk of ['<a href="' + u1 + '">desk</a>', tagSpan("prop", "desk", '<a href="' + u1 + '">desk</a>')]) {
    const hyphened = stored(KEY("b1") + " wide-" + desk + "-dawn");
    const outHyphened = renameRow(hyphened, { ordinal: 0, id: "b1", name: "wide-desk-dawn" }, "tight-desk-dusk");
    assert.deepEqual([outHyphened.run, outHyphened.html], [{ changed: false, held: true }, hyphened], "the one-word edit would cover the link on desk");
  }

  const shutterLine = (first, last) => stored(KEY("b1") + " " + first + ' on <span class="cmt-anchor" data-cmt="c1">shutter</span> by the ' +
    desk("desk", u1) + " at " + last);
  assert.equal(renameRow(shutterLine("wide", "dawn"), { ordinal: 0, id: "b1", name: "wide on shutter by the desk at dawn" }, "tight on shutter by the desk at dusk").html,
    shutterLine("tight", "dusk"), "both ends edited, the comment and the linked tag between stay");
  const slash = (mark) => stored(KEY("b1") + " " + desk("Desk", u1) + mark + desk("desk", "https://e.x/2"));
  assert.equal(renameRow(slash("-"), { ordinal: 0, id: "b1", name: "Desk-desk" }, "Desk/desk").html, slash("/"));

  const wide = "w".repeat(200);
  const spaced = stored(KEY("b1") + "   " + wide + "<br>next");
  const outSpaced = renameRow(spaced, { ordinal: 0, id: "b1", name: wide }, "W" + wide.slice(1));
  assert.equal(outSpaced.html, spaced.replace(" " + wide, " W" + wide.slice(1)));
  assert.equal(brollInCell(cellOf(outSpaced.html))[0].name, "W" + wide.slice(1), "the saved name is the whole new name");

  const nameless = stored("x<br>" + KEY("b1") + "<br>the gulls");
  const outNameless = renameRow(nameless, { ordinal: 0, id: "b1", name: "" }, "the terns");
  assert.deepEqual(outNameless.run, { changed: true, held: false });
  assert.equal(outNameless.html, nameless.replace(KEY("b1"), KEY("b1") + " the terns"), "a key with no name gets a space and the name at the line's end");
  assert.equal(brollInCell(cellOf(outNameless.html))[0].name, "the terns");

  const cut = "a ".repeat(95) + "on the careful after";
  const tail = stored(KEY("b1") + " " + cut);
  const shown = brollInCell(cellOf(tail))[0].name;
  assert.ok(shown.endsWith("the car"));
  assert.equal(renameRow(tail, { ordinal: 0, id: "b1", name: shown }, shown.replace(/car$/, "bus")).html, tail.replace("careful", "buseful"),
    "the hidden rest of a cut name stays where it was");
});

test("renaming a cell not yet in stored form stores what typing in it would, unless that form drops a stored link", () => {
  const desk = (text, href) => tagSpan("prop", "desk", '<a href="' + href + '">' + text + "</a>");
  const card = '<a class="video-embed-card" href="https://youtu.be/x">x</a>';
  for (const html of [
    sanitizeHtml("Intro " + desk("Desk", "https://e.x/1") + desk("desk", "https://e.x/2") + "<br>" + KEY("b1") + " the gulls"),
    sanitizeHtml(card + "<br>Intro " + desk("Desk", "https://e.x/1") + desk("desk", "https://e.x/2") + "<br>" + KEY("b1") + " the gulls")
  ]) {
    assert.notEqual(toHtml(scriptCellOf(html)), html);
    assert.ok(brollNameReplaced(scriptCellOf(html), 0, "b1", "the gulls", "the terns"));
    const out = renameRow(html, { ordinal: 0, id: "b1", name: "the gulls" }, "the terns");
    assert.deepEqual(out.run, { changed: false, held: true }, html);
    assert.equal(out.html, html, "the two links on the untouched line stay: " + html);
  }

  const a = "https://e.x/a", b = "https://e.x/b";
  for (const head of ["", card + "<br>"]) {
    const html = sanitizeHtml(head + desk("Desk", a) + desk("desk", b) + "<br>" + KEY("b1") + " the gulls<br>" + desk("DESK", b) + desk("dEsk", a));
    assert.notEqual(toHtml(scriptCellOf(html)), html);
    const out = renameRow(html, { ordinal: 0, id: "b1", name: "the gulls" }, "the terns");
    assert.deepEqual([out.run, out.html], [{ changed: false, held: true }, html], "the model's form would swap links that have the same totals: " + html);
  }

  const loose = sanitizeHtml('Intro <strong><span class="cmt-anchor" data-cmt="c1">door</span></strong> <a href="https://e.x/1">pier</a><br>' + KEY("b1") + " the gulls");
  assert.notEqual(toHtml(scriptCellOf(loose)), loose);
  const out = renameRow(loose, { ordinal: 0, id: "b1", name: "the gulls" }, "the terns");
  assert.deepEqual(out.run, { changed: true, held: false });
  assert.equal(out.html, toHtml(brollNameReplaced(scriptCellOf(loose), 0, "b1", "the gulls", "the terns")));
  assertOutsideNameKept(loose, out.html, 0, "the gulls");
});

test("anchoring and renaming in a cell still holding a video card keep the card", () => {
  const card = '<a class="video-embed-card" href="https://youtu.be/x">x</a>';
  const html = sanitizeHtml("intro " + card + "<br><strong>B-roll:</strong> the gulls<br>" + KEY("b9") + " drone");
  withRow(html, (row, doc) => {
    assert.equal(anchorBrollInRows(doc, [row], { readers: productionReaders, ids: randomIds, cellOf: cellOf, scriptCellOf: scriptCellOf, inertBody: inertBody, sanitize: sanitizeHtml, declined: () => false }), 1);
    assert.match(row.visualText, /video-embed-card/);
    const read = brollInCell(cellOf(row.visualText));
    assert.deepEqual(read.map((b) => b.name), ["the gulls", "drone"]);
    assert.ok(read[0].id && read[1].id === "b9");
    assert.deepEqual(renameBrollInScript({ rowId: "r0", ordinal: 1, id: "b9", name: "drone" }, "high drone"), { changed: true, held: false });
    assert.match(row.visualText, /video-embed-card/);
    assert.deepEqual(brollInCell(cellOf(row.visualText)).map((b) => [b.id, b.name]), [[read[0].id, "the gulls"], ["b9", "high drone"]]);
  });
});

test("a pasted key's record is a new shot seeded from its scene; a moved one keeps the record it had", () => {
  const moved = { id: "bsMoved", name: "old name", desc: "", status: "shot", reshoot: false, notes: "got it", owner: "", audioRef: "", location: "", origin: "script" };
  const doc = {
    rows: [{
      id: "r0",
      visualText: KEY("bsNew") + " the gulls<br>over the pier<br>" + KEY("bsMoved") + " drone<br>mid-line " + KEY("bsLoose"),
      audioText: "Waves on the " + tagSpan("location", "Pier", "pier")
    }],
    brollShots: [moved],
    productionTags: []
  };
  loadTestDocument(doc);
  recordPastedBroll(doc, "r0", cellOf(doc.rows[0].visualText), ["bsNew", "bsMoved", "bsLoose"], { htmlToPlainText: brollPlainText, productionReaders: productionReaders }, randomIds);
  assert.deepEqual(currentDocument().brollShots.map((r) => r.id), ["bsMoved", "bsNew"]);
  assert.equal(currentDocument().brollShots[0], moved);
  assert.equal(moved.status, "shot");
  assert.equal(moved.notes, "got it");
  const rec = currentDocument().brollShots[1];
  assert.equal(rec.name, "the gulls");
  assert.equal(rec.desc, "over the pier");
  assert.equal(rec.status, "unshot");
  assert.equal(rec.notes, "");
  assert.equal(rec.origin, "script");
  assert.equal(rec.audioRef, "Waves on the pier");
  assert.equal(rec.location, "Pier");
});

test("brollPropsInCell: the prop tags on each item's own lines, one array per item, lined up with brollInCell", () => {
  const html = sanitizeHtml(
    "Open on the " + tagSpan("prop", "Kettle", "kettle") + "<br>" +
    KEY("b1") + " the " + tagSpan("prop", "Red mug", "red mug") + " on the sill<br>" +
    "with the " + tagSpan("prop", "Tea towel", "towel") + " and a " + tagSpan("location", "Kitchen", "kitchen") +
      " and the " + tagSpan("prop", "Red mug", "mug") + " again<br>" +
    "<strong>B-roll:</strong> steam, <strong>" + tagSpan("prop", "Kettle", "kettle") + "</strong><br>" +
    KEY("b3") + " nothing needed");
  const cell = cellOf(html);
  assert.deepEqual(brollInCell(cell).map((b) => b.name), ["the red mug on the sill", "steam, kettle", "nothing needed"]);
  assert.deepEqual(brollPropsInCell(cell), [["Red mug", "Tea towel"], ["Kettle"], []]);
  assert.deepEqual(brollPropsInCell(cellOf("no markers " + tagSpan("prop", "Kettle", "kettle"))), []);
});

function propsDoc() {
  loadTestDocument(migrateRows({
    schema: 2,
    rows: [
      { id: "r0", visualText: KEY("b1") + " the " + tagSpan("prop", "Red mug", "red mug") + " on the sill", audioText: "Morning." },
      { id: "r1", visualText: KEY("b2") + " drone over the pier", audioText: "" }
    ],
    productionTags: [{ cat: "prop", name: "Red mug", status: "have" }, { cat: "prop", name: "Kettle" }],
    brollShots: [{ id: "b1", name: "the red mug on the sill" }, { id: "b2", name: "drone over the pier" }]
  }));
  return currentDocument();
}
const shotsBy = () => {
  const out = {};
  const by = broll.brollShotsByProp();
  Object.keys(by).forEach((k) => { out[k] = by[k]; });
  return out;
};

test("addBrollProp: an existing prop by any spelling, or a new registry entry for a new name", () => {
  const s = propsDoc();
  const kettle = s.productionTags.find((t) => t.name === "Kettle");
  const added = { changed: true, held: false }, unchanged = { changed: false, held: false };
  assert.deepEqual(addBrollProp("b2", "  KETTLE "), added);
  assert.deepEqual(s.brollShots[1].props, [{ id: kettle.id, name: "Kettle" }]);
  assert.deepEqual(addBrollProp("b2", "kettle"), unchanged, "already there");
  assert.deepEqual(addBrollProp("b2", "Drone batteries"), added);
  const batteries = s.productionTags.find((t) => t.name === "Drone batteries");
  assert.ok(batteries && batteries.cat === "prop" && batteries.id, "registered as a prop, the way the Gear box registers a line");
  assert.deepEqual(s.brollShots[1].props.map((p) => p.id), [kettle.id, batteries.id]);
  assert.deepEqual(addBrollProp("b2", "   "), unchanged);
  assert.deepEqual(addBrollProp("nope", "Kettle"), unchanged);
});

test("removeBrollProp takes a hand-added prop off by its key and leaves the breakdown alone", () => {
  const s = propsDoc();
  addBrollProp("b2", "Kettle");
  const key = brollPropKey(s.brollShots[1].props[0].id, "Kettle");
  assert.equal(removeBrollProp("b2", key, { run: runDocumentEdit }), true);
  assert.deepEqual(s.brollShots[1].props, []);
  assert.ok(s.productionTags.some((t) => t.name === "Kettle"));
  assert.equal(removeBrollProp("b2", key, { run: runDocumentEdit }), false);
});

test("the shots a prop is needed by: tagged on the line or added by hand, each once", () => {
  propsDoc();
  addBrollProp("b1", "red mug");
  addBrollProp("b2", "Red mug");
  addBrollProp("b2", "Kettle");
  assert.deepEqual(shotsBy(), {
    "prop red mug": ["A.1.1 the red mug on the sill", "A.2.1 drone over the pier"],
    "prop kettle": ["A.2.1 drone over the pier"]
  });
});

test("renaming a prop in the breakdown carries through to the shots that need it", () => {
  const s = propsDoc();
  addBrollProp("b2", "Kettle");
  const id = s.brollShots[1].props[0].id;
  assert.ok(renameTag("prop", "Kettle", "Whistling kettle", { run: runDocumentEdit, rewrites: retagRewrites, stamps: sessionStamps }));
  assert.deepEqual(s.brollShots[1].props, [{ id: id, name: "Whistling kettle" }]);
  assert.deepEqual(shotsBy()["prop whistling kettle"], ["A.2.1 drone over the pier"]);
});

test("renaming a prop onto another's name re-points the shots at the one it folded into", () => {
  const s = propsDoc();
  addBrollProp("b2", "Kettle");
  const mug = s.productionTags.find((t) => t.name === "Red mug");
  renameTag("prop", "Kettle", "red mug", { run: runDocumentEdit, rewrites: retagRewrites, stamps: sessionStamps });
  assert.equal(s.productionTags.filter((t) => t.cat === "prop").length, 1);
  assert.deepEqual(s.brollShots[1].props, [{ id: mug.id, name: "Red mug" }]);
});

test("a prop deleted from the breakdown still shows on the shot by its name, with no status", () => {
  const s = propsDoc();
  addBrollProp("b2", "Kettle");
  s.productionTags = s.productionTags.filter((t) => t.name !== "Kettle");
  assert.deepEqual(shotsBy()["prop kettle"], ["A.2.1 drone over the pier"]);
});

test("a pasted copy of a shot's line gets none of its hand-added props", () => {
  const s = propsDoc();
  addBrollProp("b1", "Kettle");
  s.rows[1].visualText = KEY("bsPasted") + " the " + tagSpan("prop", "Red mug", "red mug") + " on the sill";
  recordPastedBroll(s, "r1", cellOf(s.rows[1].visualText), ["bsPasted"], { htmlToPlainText: brollPlainText, productionReaders: productionReaders }, randomIds);
  const rec = s.brollShots.find((r) => r.id === "bsPasted");
  assert.ok(rec);
  assert.deepEqual(rec.props, []);
  assert.equal(s.brollShots[0].props.length, 1, "the original keeps its own");
});

test("the breakdown CSV names the b-roll shots each prop is needed for, after the old columns", () => {
  propsDoc();
  addBrollProp("b2", "Kettle");
  const lines = buildBreakdownCsv(liveDoc()).replace(/^\uFEFF/, "").split("\r\n");
  assert.equal(lines[0], "Category,Item,Status,Assigned to,Mentions,Beats,In script,Notes,B-roll shots,First beat at,Group");
  const kettle = lines.find((l) => l.startsWith("Prop,Kettle,"));
  assert.ok(kettle.endsWith(",A.2.1 drone over the pier,,Props & set dressing"), kettle);
  const mug = lines.find((l) => l.startsWith("Prop,Red mug,"));
  assert.ok(mug.endsWith(",A.1.1 the red mug on the sill,00:00,Props & set dressing"), mug);
});

test("the shot list CSV: one row per shot in script order, with a Props column, nothing written", () => {
  const s = propsDoc();
  addBrollProp("b2", "Kettle");
  s.brollShots[1].notes = "wide, then \"tight\"";
  s.brollShots[1].reshoot = true;
  s.rows.push({ id: "r2", visualText: "B-roll: an unanchored line", audioText: "" });
  const before = JSON.stringify(s.brollShots);
  const lines = buildBrollCsv(liveDoc()).replace(/^\uFEFF/, "").split("\r\n");
  assert.equal(JSON.stringify(s.brollShots), before, "building the file adds no record");
  assert.equal(lines[0], "Beat,Shot,Status,Flagged,Location,Props,Cuts against,Assigned to,Note,Description,Beat start");
  assert.equal(lines.length, 4);
  const at = (i) => beatFacts(exportDocumentOf(currentDocument()))[i].start;
  assert.equal(lines[1], "A.1,A.1.1 the red mug on the sill,To film,,,Red mug,,,,,00:00");
  assert.equal(lines[2], 'A.2,A.2.1 drone over the pier,To film,yes,,Kettle,,,"wide, then ""tight""",,' + at(1));
  assert.equal(lines[3], "A.3,A.3.1 an unanchored line,To film,,,,,,,," + at(2));
});
