import "../../../src/test/_dom.mjs";
import "../../../src/test/_preferences-started.mjs";
import "../../../src/test/_export-services-started.mjs";
import "../../../src/test/_project-file-services-started.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { migrateRows } from "../../../src/bootstrap/document-ports.ts";
import { applyMarkdownProject, buildMarkdownProject, parseMarkdownProject } from "../../../src/adapters/formats/project-file.ts";
import { exportDocumentOf } from "../../../src/bootstrap/wiring/export-capture.ts";
import { projectFileServices } from "../../../src/application/formats/project-file-services.ts";
import { LONG_DEMO } from "../../../src/starters/index.ts";

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const TAG = '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="gaffer tape">gaffer tape</span>';
const ANCHOR = '<span class="cmt-anchor" data-cmt="c2">Second</span>';

function acceptTableServices() {
  return { ...projectFileServices(), askMarkdownRows: async () => "table" };
}

function makeScript() {
  return migrateRows({
    schema: 2,
    title: "Table Match",
    rows: [
      { id: "ra", visualText: "Wide", audioText: "First", status: "todo" },
      { id: "rb", visualText: "Close", audioText: ANCHOR, status: "shot", paragraphStart: true },
      { id: "rc", visualText: "Insert", audioText: "Third", status: "ready" },
      { id: "rd", visualText: "Drone", audioText: "Fourth", status: "shot" }
    ],
    comments: [
      { id: "c1", rowId: "ra", field: "audioText", body: "Check First", resolved: false },
      { id: "c2", rowId: "rb", field: "audioText", anchorId: "c2", quotedText: "Second", body: "Re-record Second", resolved: false },
      { id: "c3", rowId: "rc", field: "audioText", body: "Tighten Third", resolved: false },
      { id: "c4", rowId: "rd", field: "audioText", body: "Hold Fourth", resolved: false }
    ]
  });
}

function splitTableDoc(md) {
  const lines = md.split("\n");
  const headerAt = lines.indexOf("| # | Visual | Audio | Status |");
  assert.ok(headerAt >= 0);
  const start = headerAt + 2;
  let end = start;
  while (end < lines.length && lines[end].startsWith("|")) end++;
  return {
    before: lines.slice(0, start),
    rows: lines.slice(start, end),
    after: lines.slice(end)
  };
}

function joinTableDoc(parts, rows) {
  return parts.before.concat(rows, parts.after).join("\n");
}

function commentsOn(doc, rowId) {
  return doc.comments.filter((c) => c.rowId === rowId).map((c) => c.id).sort();
}

test("deleting a middle table line keeps every surviving beat's id, status and comments", { timeout: 10000 }, async () => {
  const source = makeScript();
  const parts = splitTableDoc(buildMarkdownProject(exportDocumentOf(source)));
  const edited = joinTableDoc(parts, [parts.rows[0], parts.rows[2], parts.rows[3]]);
  const doc = await applyMarkdownProject(parseMarkdownProject(edited), {}, acceptTableServices());
  assert.deepEqual(doc.rows.map((r) => [r.id, r.audioText, r.status]), [
    ["ra", "First", "todo"],
    ["rc", "Third", "ready"],
    ["rd", "Fourth", "shot"]
  ]);
  assert.deepEqual(commentsOn(doc, "ra"), ["c1"]);
  assert.deepEqual(commentsOn(doc, "rc"), ["c3"]);
  assert.deepEqual(commentsOn(doc, "rd"), ["c4"]);
});

test("deleting the first line, the last line, or two adjacent lines keeps survivors' ids, status and comments", { timeout: 10000 }, async () => {
  const source = makeScript();
  const parts = splitTableDoc(buildMarkdownProject(exportDocumentOf(source)));

  const dropFirst = await applyMarkdownProject(
    parseMarkdownProject(joinTableDoc(parts, [parts.rows[1], parts.rows[2], parts.rows[3]])),
    {},
    acceptTableServices()
  );
  assert.deepEqual(dropFirst.rows.map((r) => [r.id, r.status, r.paragraphStart]), [
    ["rb", "shot", true],
    ["rc", "ready", undefined],
    ["rd", "shot", undefined]
  ]);
  assert.deepEqual(commentsOn(dropFirst, "rb"), ["c2"]);
  assert.deepEqual(commentsOn(dropFirst, "rc"), ["c3"]);
  assert.deepEqual(commentsOn(dropFirst, "rd"), ["c4"]);
  assert.equal(dropFirst.rows[0].audioText, ANCHOR);

  const dropLast = await applyMarkdownProject(
    parseMarkdownProject(joinTableDoc(parts, [parts.rows[0], parts.rows[1], parts.rows[2]])),
    {},
    acceptTableServices()
  );
  assert.deepEqual(dropLast.rows.map((r) => [r.id, r.status]), [
    ["ra", "todo"],
    ["rb", "shot"],
    ["rc", "ready"]
  ]);
  assert.deepEqual(commentsOn(dropLast, "ra"), ["c1"]);
  assert.deepEqual(commentsOn(dropLast, "rb"), ["c2"]);
  assert.deepEqual(commentsOn(dropLast, "rc"), ["c3"]);

  const dropTwo = await applyMarkdownProject(
    parseMarkdownProject(joinTableDoc(parts, [parts.rows[0], parts.rows[3]])),
    {},
    acceptTableServices()
  );
  assert.deepEqual(dropTwo.rows.map((r) => [r.id, r.status]), [
    ["ra", "todo"],
    ["rd", "shot"]
  ]);
  assert.deepEqual(commentsOn(dropTwo, "ra"), ["c1"]);
  assert.deepEqual(commentsOn(dropTwo, "rd"), ["c4"]);
});

test("editing one line's text keeps its id, status and comments and ignores edits to the table status column", { timeout: 10000 }, async () => {
  const source = makeScript();
  const parts = splitTableDoc(buildMarkdownProject(exportDocumentOf(source)));
  const rows = parts.rows.slice();
  rows[1] = "| 02 | Close | Second revised | todo |";
  const doc = await applyMarkdownProject(parseMarkdownProject(joinTableDoc(parts, rows)), {}, acceptTableServices());
  assert.deepEqual(doc.rows.map((r) => [r.id, r.status]), [
    ["ra", "todo"],
    ["rb", "shot"],
    ["rc", "ready"],
    ["rd", "shot"]
  ]);
  assert.equal(doc.rows[1].audioText, "Second revised");
  assert.equal(doc.rows[1].paragraphStart, true);
  assert.deepEqual(commentsOn(doc, "rb"), ["c2"]);
});

test("inserting a new line in the middle creates a new beat and keeps neighbours intact", { timeout: 10000 }, async () => {
  const source = makeScript();
  const parts = splitTableDoc(buildMarkdownProject(exportDocumentOf(source)));
  const inserted = joinTableDoc(parts, [
    parts.rows[0],
    "| 01b | Cutaway | Brand new beat | shot |",
    parts.rows[1],
    parts.rows[2],
    parts.rows[3]
  ]);
  const doc = await applyMarkdownProject(parseMarkdownProject(inserted), {}, acceptTableServices());
  assert.equal(doc.rows.length, 5);
  assert.equal(doc.rows[0].id, "ra");
  assert.equal(doc.rows[0].status, "todo");
  assert.equal(doc.rows[1].visualText, "Cutaway");
  assert.equal(doc.rows[1].audioText, "Brand new beat");
  assert.equal(doc.rows[1].status, "todo");
  assert.equal(doc.rows[1].paragraphStart, undefined);
  assert.ok(!["ra", "rb", "rc", "rd"].includes(doc.rows[1].id));
  assert.deepEqual(commentsOn(doc, doc.rows[1].id), []);
  assert.deepEqual(doc.rows.slice(2).map((r) => [r.id, r.status]), [
    ["rb", "shot"],
    ["rc", "ready"],
    ["rd", "shot"]
  ]);
  assert.equal(doc.rows[2].paragraphStart, true);
  assert.equal(doc.rows[2].audioText, ANCHOR);
  assert.deepEqual(commentsOn(doc, "rb"), ["c2"]);
  assert.deepEqual(commentsOn(doc, "rc"), ["c3"]);
  assert.deepEqual(commentsOn(doc, "rd"), ["c4"]);
});

test("swapping two table lines keeps each beat's id, status, comments and markup", { timeout: 10000 }, async () => {
  const source = makeScript();
  const parts = splitTableDoc(buildMarkdownProject(exportDocumentOf(source)));
  const swapped = joinTableDoc(parts, [parts.rows[0], parts.rows[2], parts.rows[1], parts.rows[3]]);
  const doc = await applyMarkdownProject(parseMarkdownProject(swapped), {}, acceptTableServices());
  assert.deepEqual(doc.rows.map((r) => [r.id, r.status]), [
    ["ra", "todo"],
    ["rc", "ready"],
    ["rb", "shot"],
    ["rd", "shot"]
  ]);
  assert.equal(doc.rows[2].audioText, ANCHOR);
  assert.equal(doc.rows[2].paragraphStart, true);
  assert.deepEqual(commentsOn(doc, "ra"), ["c1"]);
  assert.deepEqual(commentsOn(doc, "rc"), ["c3"]);
  assert.deepEqual(commentsOn(doc, "rb"), ["c2"]);
  assert.deepEqual(commentsOn(doc, "rd"), ["c4"]);
});

test("two identical beats: deleting the first pairs the survivor in order without crashing", { timeout: 10000 }, async () => {
  const adjacent = migrateRows({
    schema: 2,
    title: "Adjacent Duplicates",
    rows: [
      { id: "r1", visualText: "Same visual", audioText: "Same audio", status: "shot" },
      { id: "r2", visualText: "Same visual", audioText: "Same audio", status: "ready" },
      { id: "r3", visualText: "After", audioText: "Tail", status: "todo" }
    ],
    comments: [
      { id: "ca", rowId: "r1", field: "audioText", body: "On first copy", resolved: false },
      { id: "cb", rowId: "r2", field: "audioText", body: "On second copy", resolved: false },
      { id: "cc", rowId: "r3", field: "audioText", body: "On tail", resolved: false }
    ]
  });
  const adjParts = splitTableDoc(buildMarkdownProject(exportDocumentOf(adjacent)));
  const adjOut = await applyMarkdownProject(
    parseMarkdownProject(joinTableDoc(adjParts, [adjParts.rows[1], adjParts.rows[2]])),
    {},
    acceptTableServices()
  );
  assert.deepEqual(adjOut.rows.map((r) => [r.id, r.status]), [
    ["r1", "shot"],
    ["r3", "todo"]
  ]);
  assert.deepEqual(commentsOn(adjOut, "r1"), ["ca"]);
  assert.deepEqual(commentsOn(adjOut, "r3"), ["cc"]);

  const separated = migrateRows({
    schema: 2,
    title: "Separated Duplicates",
    rows: [
      { id: "r1", visualText: "Same visual", audioText: "Same audio", status: "shot" },
      { id: "rm", visualText: "Middle", audioText: "Pivot", status: "todo" },
      { id: "r2", visualText: "Same visual", audioText: "Same audio", status: "ready" }
    ],
    comments: [
      { id: "ca", rowId: "r1", field: "audioText", body: "On first copy", resolved: false },
      { id: "cm", rowId: "rm", field: "audioText", body: "On middle", resolved: false },
      { id: "cb", rowId: "r2", field: "audioText", body: "On second copy", resolved: false }
    ]
  });
  const sepParts = splitTableDoc(buildMarkdownProject(exportDocumentOf(separated)));
  const sepOut = await applyMarkdownProject(
    parseMarkdownProject(joinTableDoc(sepParts, [sepParts.rows[1], sepParts.rows[2]])),
    {},
    acceptTableServices()
  );
  assert.deepEqual(sepOut.rows.map((r) => [r.id, r.status]), [
    ["rm", "todo"],
    ["r2", "ready"]
  ]);
  assert.deepEqual(commentsOn(sepOut, "rm"), ["cm"]);
  assert.deepEqual(commentsOn(sepOut, "r2"), ["cb"]);
});

test("deleting one line and editing the next in the same pass pairs the unanchored gap in order", { timeout: 10000 }, async () => {
  const source = makeScript();
  const parts = splitTableDoc(buildMarkdownProject(exportDocumentOf(source)));
  const edited = joinTableDoc(parts, [
    parts.rows[0],
    "| 03 | Insert | Third rewritten | ready |",
    parts.rows[3]
  ]);
  const doc = await applyMarkdownProject(parseMarkdownProject(edited), {}, acceptTableServices());
  assert.deepEqual(doc.rows.map((r) => [r.id, r.audioText, r.status]), [
    ["ra", "First", "todo"],
    ["rb", "Third rewritten", "shot"],
    ["rd", "Fourth", "shot"]
  ]);
  assert.equal(doc.rows[1].visualText, "Insert");
  assert.deepEqual(commentsOn(doc, "ra"), ["c1"]);
  assert.deepEqual(commentsOn(doc, "rb"), ["c2"]);
  assert.deepEqual(commentsOn(doc, "rd"), ["c4"]);
});

test("a beat carrying an inline image keeps its image and identity when an earlier line is deleted", { timeout: 10000 }, async () => {
  const source = migrateRows({
    schema: 2,
    title: "Image Match",
    rows: [
      { id: "r1", visualText: "Intro", audioText: "One", status: "todo" },
      { id: "r2", visualText: "Host on camera.", visualImage: PNG, audioText: "Bring " + TAG, status: "shot" }
    ],
    productionTags: [{ cat: "prop", name: "gaffer tape", owner: "", notes: "", status: "needed" }],
    comments: [{ id: "cimg", rowId: "r2", field: "audioText", body: "Keep shot", resolved: false }]
  });
  const parts = splitTableDoc(buildMarkdownProject(exportDocumentOf(source)));
  const doc = await applyMarkdownProject(
    parseMarkdownProject(joinTableDoc(parts, [parts.rows[1]])),
    {},
    acceptTableServices()
  );
  assert.equal(doc.rows.length, 1);
  assert.equal(doc.rows[0].id, "r2");
  assert.equal(doc.rows[0].status, "shot");
  assert.deepEqual(doc.rows[0].imageRef, source.rows[1].imageRef);
  assert.equal(doc.rows[0].visualText, source.rows[1].visualText);
  assert.equal(doc.rows[0].audioText, source.rows[1].audioText);
  assert.deepEqual(commentsOn(doc, "r2"), ["cimg"]);
});

test("unchanged table round-trips existing fixtures byte for byte", { timeout: 10000 }, async () => {
  const fixtures = [
    migrateRows(JSON.parse(JSON.stringify(LONG_DEMO.state))),
    makeScript()
  ];
  for (const source of fixtures) {
    const md = buildMarkdownProject(exportDocumentOf(source));
    const back = await applyMarkdownProject(parseMarkdownProject(md), { noAsk: true });
    assert.equal(buildMarkdownProject(exportDocumentOf(back)), md, source.title);
    assert.deepEqual(back.rows, source.rows, source.title);
  }
});

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("seeded random table hand edits keep unique ids and every unedited survivor's status and comments", { timeout: 15000 }, async () => {
  const statuses = ["todo", "ready", "shot"];
  const rand = mulberry32(20261208);
  const pick = (n) => Math.floor(rand() * n);

  for (let trial = 0; trial < 40; trial++) {
    const count = 2 + pick(10);
    const rows = [];
    const comments = [];
    const byId = new Map();
    for (let i = 0; i < count; i++) {
      const id = "r" + trial + "_" + i;
      const status = statuses[pick(statuses.length)];
      const visualText = "Visual " + trial + "-" + i + (i % 3 === 0 ? " | angle" : "");
      const audioText = "Audio " + trial + "-" + i + (i % 4 === 0 ? " **bold**" : "");
      rows.push({ id, visualText, audioText, status, paragraphStart: rand() < 0.35 ? true : undefined });
      const cid = "c" + trial + "_" + i;
      const hasComment = rand() < 0.7;
      if (hasComment) {
        comments.push({ id: cid, rowId: id, field: "audioText", body: "Note " + i, resolved: false });
      }
      byId.set(id, { id, status, commentIds: hasComment ? [cid] : [] });
    }

    const source = migrateRows({ schema: 2, title: "Seed " + trial, paragraphsDecided: true, rows, comments });
    const md = buildMarkdownProject(exportDocumentOf(source));
    const unchanged = await applyMarkdownProject(parseMarkdownProject(md), { noAsk: true });
    assert.equal(buildMarkdownProject(exportDocumentOf(unchanged)), md, "trial " + trial + " unchanged round trip");

    const parts = splitTableDoc(md);
    const entries = parts.rows.map((line, i) => ({ line, origId: source.rows[i].id, unedited: true }));
    const ops = 1 + pick(5);
    let serial = 0;
    for (let op = 0; op < ops; op++) {
      const kind = pick(4);
      if (kind === 0 && entries.length > 0) {
        entries.splice(pick(entries.length), 1);
      } else if (kind === 1 && entries.length > 0) {
        const at = pick(entries.length);
        serial++;
        entries[at] = {
          line: "| 99 | Edited V " + trial + "-" + serial + " | Edited A " + trial + "-" + serial + " | todo |",
          origId: null,
          unedited: false
        };
      } else if (kind === 2) {
        const at = pick(entries.length + 1);
        serial++;
        entries.splice(at, 0, {
          line: "| 99 | New V " + trial + "-" + serial + " | New A " + trial + "-" + serial + " | shot |",
          origId: null,
          unedited: false
        });
      } else if (kind === 3 && entries.length >= 2) {
        const a = pick(entries.length);
        let b = pick(entries.length - 1);
        if (b >= a) b++;
        const tmp = entries[a];
        entries[a] = entries[b];
        entries[b] = tmp;
      }
    }

    const editedMd = joinTableDoc(parts, entries.map((e) => e.line));
    const back = await applyMarkdownProject(parseMarkdownProject(editedMd), {}, acceptTableServices());
    assert.equal(back.rows.length, entries.length, "trial " + trial + " row count");
    const ids = back.rows.map((r) => r.id);
    assert.equal(new Set(ids).size, ids.length, "trial " + trial + " unique ids");

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (!entry.unedited) continue;
      const expected = byId.get(entry.origId);
      const actual = back.rows[i];
      assert.equal(actual.id, expected.id, "trial " + trial + " row " + i + " id");
      assert.equal(actual.status, expected.status, "trial " + trial + " row " + i + " status");
      assert.deepEqual(commentsOn(back, actual.id), expected.commentIds, "trial " + trial + " row " + i + " comments");
    }
  }
});
