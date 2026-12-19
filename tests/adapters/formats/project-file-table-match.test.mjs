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

test("swapping two table lines keeps in-order LCS anchors and never carries identity across an anchor", { timeout: 10000 }, async () => {
  const source = makeScript();
  const parts = splitTableDoc(buildMarkdownProject(exportDocumentOf(source)));
  const swapped = joinTableDoc(parts, [parts.rows[0], parts.rows[2], parts.rows[1], parts.rows[3]]);
  const doc = await applyMarkdownProject(parseMarkdownProject(swapped), {}, acceptTableServices());
  assert.equal(doc.rows.length, 4);
  assert.equal(doc.rows[0].id, "ra");
  assert.equal(doc.rows[0].status, "todo");
  assert.equal(doc.rows[1].id, "rc");
  assert.equal(doc.rows[1].status, "ready");
  assert.equal(doc.rows[2].visualText, "Close");
  assert.equal(doc.rows[2].audioText, "Second");
  assert.ok(!["ra", "rb", "rc", "rd"].includes(doc.rows[2].id));
  assert.equal(doc.rows[2].status, "todo");
  assert.equal(doc.rows[2].paragraphStart, undefined);
  assert.deepEqual(commentsOn(doc, doc.rows[2].id), []);
  assert.equal(doc.rows[3].id, "rd");
  assert.equal(doc.rows[3].status, "shot");
  assert.deepEqual(commentsOn(doc, "ra"), ["c1"]);
  assert.deepEqual(commentsOn(doc, "rc"), ["c3"]);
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
      const kind = pick(3);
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

test("deleting a beat before anchors and adding a same-text line after anchors never carries identity across the gap", { timeout: 10000 }, async () => {
  const source = migrateRows({
    schema: 2,
    title: "Cross Gap",
    paragraphsDecided: true,
    rows: [
      { id: "rRep", visualText: "Wide", audioText: "Repeat", status: "shot", paragraphStart: true },
      { id: "rA", visualText: "Medium", audioText: "A", status: "ready" },
      { id: "rB", visualText: "Close", audioText: "B", status: "shot", paragraphStart: true }
    ],
    comments: [
      { id: "cRep", rowId: "rRep", field: "audioText", body: "Note on Repeat", resolved: false },
      { id: "cA", rowId: "rA", field: "audioText", body: "Note on A", resolved: false },
      { id: "cB", rowId: "rB", field: "audioText", body: "Note on B", resolved: false }
    ]
  });
  const parts = splitTableDoc(buildMarkdownProject(exportDocumentOf(source)));
  const edited = joinTableDoc(parts, [parts.rows[1], parts.rows[2], "| 04 | Wide | Repeat | todo |"]);
  const doc = await applyMarkdownProject(parseMarkdownProject(edited), {}, acceptTableServices());
  assert.equal(doc.rows.length, 3);
  assert.equal(doc.rows[0].id, "rA");
  assert.equal(doc.rows[0].status, "ready");
  assert.deepEqual(commentsOn(doc, "rA"), ["cA"]);
  assert.equal(doc.rows[1].id, "rB");
  assert.equal(doc.rows[1].status, "shot");
  assert.equal(doc.rows[1].paragraphStart, true);
  assert.deepEqual(commentsOn(doc, "rB"), ["cB"]);
  assert.equal(doc.rows[2].visualText, "Wide");
  assert.equal(doc.rows[2].audioText, "Repeat");
  assert.notEqual(doc.rows[2].id, "rRep");
  assert.ok(!["rRep", "rA", "rB"].includes(doc.rows[2].id));
  assert.equal(doc.rows[2].status, "todo");
  assert.equal(doc.rows[2].paragraphStart, undefined);
  assert.deepEqual(commentsOn(doc, doc.rows[2].id), []);
});

test("identical beats keep their original ID order and pair earliest line with earliest beat", { timeout: 10000 }, async () => {
  const twoAnchorsSource = migrateRows({
    schema: 2,
    title: "No Reversed Duplicate IDs",
    rows: [
      { id: "x1", visualText: "Same", audioText: "Echo", status: "shot" },
      { id: "rA", visualText: "Pivot 1", audioText: "Anchor 1", status: "ready" },
      { id: "rB", visualText: "Pivot 2", audioText: "Anchor 2", status: "shot" },
      { id: "x2", visualText: "Same", audioText: "Echo", status: "todo" }
    ],
    comments: [
      { id: "cx1", rowId: "x1", field: "audioText", body: "First echo", resolved: false },
      { id: "cx2", rowId: "x2", field: "audioText", body: "Second echo", resolved: false }
    ]
  });
  const twoParts = splitTableDoc(buildMarkdownProject(exportDocumentOf(twoAnchorsSource)));
  const twoDoc = await applyMarkdownProject(
    parseMarkdownProject(joinTableDoc(twoParts, [
      twoParts.rows[1],
      twoParts.rows[2],
      twoParts.rows[3],
      "| 05 | Same | Echo | todo |"
    ])),
    {},
    acceptTableServices()
  );
  assert.equal(twoDoc.rows[0].id, "rA");
  assert.equal(twoDoc.rows[1].id, "rB");
  assert.equal(twoDoc.rows[2].id, "x2");
  assert.notEqual(twoDoc.rows[3].id, "x1");
  assert.ok(!["x1", "rA", "rB", "x2"].includes(twoDoc.rows[3].id));
  assert.equal(twoDoc.rows[3].status, "todo");
  assert.deepEqual(commentsOn(twoDoc, twoDoc.rows[3].id), []);

  const reversedSource = migrateRows({
    schema: 2,
    title: "Duplicate Order",
    rows: [
      { id: "x1", visualText: "Same", audioText: "Echo", status: "shot" },
      { id: "rA", visualText: "Pivot", audioText: "Anchor", status: "ready" },
      { id: "x2", visualText: "Same", audioText: "Echo", status: "todo" }
    ],
    comments: [
      { id: "cx1", rowId: "x1", field: "audioText", body: "First echo", resolved: false },
      { id: "cA", rowId: "rA", field: "audioText", body: "On anchor", resolved: false },
      { id: "cx2", rowId: "x2", field: "audioText", body: "Second echo", resolved: false }
    ]
  });
  const revParts = splitTableDoc(buildMarkdownProject(exportDocumentOf(reversedSource)));
  const revDoc = await applyMarkdownProject(
    parseMarkdownProject(joinTableDoc(revParts, [revParts.rows[1], revParts.rows[2], "| 04 | Same | Echo | todo |"])),
    {},
    acceptTableServices()
  );
  assert.equal(revDoc.rows[0].id, "rA");
  assert.equal(revDoc.rows[1].id, "x2");
  assert.notEqual(revDoc.rows[2].id, "x1");
  assert.ok(!["x1", "rA", "x2"].includes(revDoc.rows[2].id));
  assert.equal(revDoc.rows[2].status, "todo");
  assert.deepEqual(commentsOn(revDoc, revDoc.rows[2].id), []);

  const extraDupSource = migrateRows({
    schema: 2,
    title: "Earliest Line Match",
    rows: [
      { id: "rA", visualText: "Intro", audioText: "One", status: "ready" },
      { id: "x1", visualText: "Same", audioText: "Echo", status: "shot", paragraphStart: true }
    ],
    comments: [
      { id: "cx1", rowId: "x1", field: "audioText", body: "On x1", resolved: false }
    ]
  });
  const extraParts = splitTableDoc(buildMarkdownProject(exportDocumentOf(extraDupSource)));
  const extraDoc = await applyMarkdownProject(
    parseMarkdownProject(joinTableDoc(extraParts, [
      "| 01 | Intro edited | One edited | todo |",
      extraParts.rows[1],
      "| 03 | Same | Echo | todo |"
    ])),
    {},
    acceptTableServices()
  );
  assert.equal(extraDoc.rows[0].id, "rA");
  assert.equal(extraDoc.rows[0].status, "ready");
  assert.equal(extraDoc.rows[1].id, "x1");
  assert.equal(extraDoc.rows[1].status, "shot");
  assert.equal(extraDoc.rows[1].paragraphStart, true);
  assert.deepEqual(commentsOn(extraDoc, "x1"), ["cx1"]);
  assert.ok(!["rA", "x1"].includes(extraDoc.rows[2].id));
  assert.equal(extraDoc.rows[2].status, "todo");
  assert.equal(extraDoc.rows[2].paragraphStart, undefined);
  assert.deepEqual(commentsOn(extraDoc, extraDoc.rows[2].id), []);
});

function stableLcsAnchors(oldKeys, tableKeys) {
  const n = oldKeys.length;
  const m = tableKeys.length;
  const cols = m + 1;
  const dp = new Int32Array((n + 1) * cols);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      if (oldKeys[i] === tableKeys[j]) {
        dp[i * cols + j] = dp[(i + 1) * cols + (j + 1)] + 1;
      } else {
        const down = dp[(i + 1) * cols + j];
        const right = dp[i * cols + j + 1];
        dp[i * cols + j] = down >= right ? down : right;
      }
    }
  }
  const anchors = [];
  let curO = 0;
  let curT = 0;
  let remaining = dp[0];
  while (remaining > 0) {
    let foundO = -1;
    let foundT = -1;
    for (let t = curT; t < m && dp[curO * cols + t] === remaining; t++) {
      for (let o = curO; o < n && dp[o * cols + t] === remaining; o++) {
        if (oldKeys[o] === tableKeys[t] && dp[(o + 1) * cols + (t + 1)] + 1 === remaining) {
          foundO = o;
          foundT = t;
          break;
        }
      }
      if (foundO !== -1) break;
    }
    anchors.push([foundO, foundT]);
    curO = foundO + 1;
    curT = foundT + 1;
    remaining--;
  }
  return anchors;
}

test("seeded duplicate-heavy edits never cross alignment gaps or reverse identical beat IDs", { timeout: 15000 }, async () => {
  const statuses = ["todo", "ready", "shot"];
  const pool = [
    ["Wide", "Alpha"],
    ["Close", "Beta"],
    ["Insert", "Gamma"],
    ["Drone", "Delta"]
  ];
  const rand = mulberry32(20261209);
  const pick = (n) => Math.floor(rand() * n);

  for (let trial = 0; trial < 60; trial++) {
    const count = 3 + pick(9);
    const rows = [];
    const comments = [];
    const oldKeys = [];
    const origIndexById = new Map();
    const byId = new Map();
    for (let i = 0; i < count; i++) {
      const id = "d" + trial + "_" + i;
      const pair = pool[pick(pool.length)];
      const status = statuses[pick(statuses.length)];
      const paragraphStart = rand() < 0.35 ? true : undefined;
      rows.push({ id, visualText: pair[0], audioText: pair[1], status, paragraphStart });
      oldKeys.push(pair[0] + "\0" + pair[1]);
      origIndexById.set(id, i);
      const cid = "dc" + trial + "_" + i;
      const hasComment = rand() < 0.7;
      if (hasComment) {
        comments.push({ id: cid, rowId: id, field: "audioText", body: "Dup note " + i, resolved: false });
      }
      byId.set(id, { id, status, paragraphStart, commentIds: hasComment ? [cid] : [] });
    }

    const source = migrateRows({ schema: 2, title: "DupSeed " + trial, paragraphsDecided: true, rows, comments });
    const md = buildMarkdownProject(exportDocumentOf(source));
    const unchanged = await applyMarkdownProject(parseMarkdownProject(md), { noAsk: true });
    assert.equal(buildMarkdownProject(exportDocumentOf(unchanged)), md, "dup trial " + trial + " unchanged");
    assert.deepEqual(unchanged.rows.map((r) => r.id), source.rows.map((r) => r.id), "dup trial " + trial + " unchanged ids");

    const parts = splitTableDoc(md);
    const entries = parts.rows.map((line, i) => ({ line, key: oldKeys[i] }));
    const ops = 1 + pick(6);
    let serial = 0;
    for (let op = 0; op < ops; op++) {
      const kind = pick(4);
      if (kind === 0 && entries.length > 0) {
        entries.splice(pick(entries.length), 1);
      } else if (kind === 1 && entries.length > 0) {
        const at = pick(entries.length);
        serial++;
        if (rand() < 0.5) {
          const pair = pool[pick(pool.length)];
          entries[at] = { line: "| 99 | " + pair[0] + " | " + pair[1] + " | todo |", key: pair[0] + "\0" + pair[1] };
        } else {
          const v = "FreshV " + trial + "-" + serial;
          const a = "FreshA " + trial + "-" + serial;
          entries[at] = { line: "| 99 | " + v + " | " + a + " | todo |", key: v + "\0" + a };
        }
      } else if (kind === 2) {
        const at = pick(entries.length + 1);
        serial++;
        if (rand() < 0.65) {
          const pair = pool[pick(pool.length)];
          entries.splice(at, 0, { line: "| 99 | " + pair[0] + " | " + pair[1] + " | shot |", key: pair[0] + "\0" + pair[1] });
        } else {
          const v = "NewV " + trial + "-" + serial;
          const a = "NewA " + trial + "-" + serial;
          entries.splice(at, 0, { line: "| 99 | " + v + " | " + a + " | shot |", key: v + "\0" + a });
        }
      } else if (kind === 3 && entries.length >= 2) {
        const from = pick(entries.length);
        const [moved] = entries.splice(from, 1);
        entries.splice(pick(entries.length + 1), 0, moved);
      }
    }

    const editedMd = joinTableDoc(parts, entries.map((e) => e.line));
    const back = await applyMarkdownProject(parseMarkdownProject(editedMd), {}, acceptTableServices());
    assert.equal(back.rows.length, entries.length, "dup trial " + trial + " row count");
    const ids = back.rows.map((r) => r.id);
    assert.equal(new Set(ids).size, ids.length, "dup trial " + trial + " unique ids");

    let lastOrigIdx = -1;
    for (let t = 0; t < back.rows.length; t++) {
      const idx = origIndexById.get(back.rows[t].id);
      if (idx === undefined) continue;
      assert.ok(idx > lastOrigIdx, "dup trial " + trial + " row " + t + " reversed or crossed order");
      lastOrigIdx = idx;
    }

    const tableKeys = entries.map((e) => e.key);
    const anchors = stableLcsAnchors(oldKeys, tableKeys);
    const expectedOld = new Array(entries.length).fill(-1);
    for (const [o, t] of anchors) expectedOld[t] = o;
    let prevO = -1;
    let prevT = -1;
    for (let a = 0; a <= anchors.length; a++) {
      const nextO = a < anchors.length ? anchors[a][0] : oldKeys.length;
      const nextT = a < anchors.length ? anchors[a][1] : entries.length;
      const gapCount = Math.min(nextO - prevO - 1, nextT - prevT - 1);
      for (let d = 0; d < gapCount; d++) expectedOld[prevT + 1 + d] = prevO + 1 + d;
      prevO = nextO;
      prevT = nextT;
    }

    for (let t = 0; t < entries.length; t++) {
      const actual = back.rows[t];
      const expOld = expectedOld[t];
      if (expOld === -1) {
        assert.equal(origIndexById.has(actual.id), false, "dup trial " + trial + " row " + t + " should be new");
        assert.equal(actual.status, "todo", "dup trial " + trial + " row " + t + " new status");
        assert.equal(actual.paragraphStart, undefined, "dup trial " + trial + " row " + t + " new paragraphStart");
        assert.deepEqual(commentsOn(back, actual.id), [], "dup trial " + trial + " row " + t + " new comments");
      } else {
        const expected = byId.get(source.rows[expOld].id);
        assert.equal(actual.id, expected.id, "dup trial " + trial + " row " + t + " id");
        assert.equal(actual.status, expected.status, "dup trial " + trial + " row " + t + " status");
        assert.equal(actual.paragraphStart, expected.paragraphStart, "dup trial " + trial + " row " + t + " paragraphStart");
        assert.deepEqual(commentsOn(back, actual.id), expected.commentIds, "dup trial " + trial + " row " + t + " comments");
      }
    }
  }
});

test("editing a saved table's cell keeps each beat's own effect on its words", { timeout: 10000 }, async () => {
  const label = name => `<span class="tag-anchor" data-tag-cat="vfx" data-tag-name="${name}">zoom</span>`;
  const names = ["zoom ~abcdefgh1", "zoom ~abcdefgh2", "zoom"];
  const source = migrateRows({ schema: 2, title: "Effects",
    rows: names.map((name, i) => ({ id: "r" + i, visualText: "Start " + label(name), audioText: "Line " + i, status: "todo" })),
    productionTags: names.map((name, i) => ({ id: "t_" + i, cat: "vfx", name, status: ["have", "sourcing", "needed"][i] })) });
  const parts = splitTableDoc(buildMarkdownProject(exportDocumentOf(source)));
  assert.equal(parts.rows.join("\n").includes("abcdefgh"), false, "the table shows words only");
  const doc = await applyMarkdownProject(parseMarkdownProject(joinTableDoc(parts, parts.rows.map(row => row.replace("Start", "Open on")))), {}, acceptTableServices());
  assert.deepEqual(doc.rows.map(row => /data-tag-name="([^"]+)"/.exec(row.visualText)?.[1]), names);
  assert.ok(doc.rows.every(row => row.visualText.startsWith("Open on ")));
});

async function reopenedCells(cells, change) {
  const label = (name, words) => `<span class="tag-anchor" data-tag-cat="vfx" data-tag-name="${name}">${words}</span>`;
  const names = [...new Set(cells.flat().flatMap(part => typeof part === "string" ? [...part.matchAll(/data-tag-name="([^"]+)"/g)].map(found => found[1]) : [part[0]]))];
  const source = migrateRows({ schema: 2, title: "Effects",
    rows: cells.map((cell, at) => ({ id: "r" + at, audioText: "Line " + at, status: "todo", visualText: cell.map(part => typeof part === "string" ? part : label(...part)).join("") })),
    productionTags: names.map((name, at) => ({ id: "t_" + at, cat: "vfx", name, status: "have", notes: "note " + at })) });
  const parts = splitTableDoc(buildMarkdownProject(exportDocumentOf(source)));
  const restored = await applyMarkdownProject(parseMarkdownProject(joinTableDoc(parts, change(parts.rows))), {}, acceptTableServices());
  return restored.rows.map(row => row.visualText);
}

async function editedEffects(cells, change) {
  return (await reopenedCells(cells, change)).map(html => [...html.matchAll(/data-tag-name="([^"]+)"[^>]*>([^<]*)</g)].map(found => [found[1], found[2]]));
}

test("editing table cells keeps each effect on its own beat and words, and tags no other mention of them", async () => {
  const first = ["rapi ~abcdefgh1", "rapid zoom"], second = ["rapi ~abcdefgh2", "rapid zoom"];
  const reopen = rows => rows.map(row => row.replace("Start", "Open on"));
  assert.deepEqual(await editedEffects([["Start ", first], ["Start rapi"], ["Start ", second]], reopen), [[first], [], [second]]);
  assert.deepEqual(await editedEffects([["Start rapid zoom, ", first, " and ", second]], reopen), [[first, second]]);
  assert.deepEqual(await editedEffects([["Start ", first], ["Start rapid zoom"]], reopen), [[first], []]);
});

test("a moved effect lands on the words its new cell gained, and an edit elsewhere in a cell keeps a label on part of a word", async () => {
  const zoom = ["zoom ~abcdefgh1", "zoom"], plain = "Keep plain zoom here";
  const move = rows => [rows[0].replace("Move zoom now", "Move now"), rows[1].replace(plain, plain + ", then zoom")];
  const restored = await reopenedCells([["Move ", zoom, " now"], [plain]], move);
  assert.equal(restored[0], "Move now");
  assert.ok(restored[1].startsWith(plain + ", then <span"), restored[1]);
  assert.deepEqual(await editedEffects([["Start ", zoom, "ing now"]], rows => rows.map(row => row.replace("Start", "Open"))), [[zoom]]);
  assert.deepEqual(await editedEffects([["Start ", ["zoom ~abcdefgh1", "zoom in"]]], rows => rows.map(row => row.replace("zoom in", "zoom slowly in"))),
    [[["zoom ~abcdefgh1", "zoom slowly in"]]]);
});

test("edits at both ends of a long table cell leave its label where it is, and text too long to compare gains none", async () => {
  const zoom = ["zoom ~abcdefgh1", "zoom"];
  for (const [count, kept] of [[620, true], [3200, false]]) {
    const words = (from, to) => Array.from({ length: to - from }, (_, at) => "w" + (from + at)).join(" ");
    const cell = ["First " + words(0, 10) + " zoom " + words(10, count - 10) + " ", zoom, " " + words(count - 10, count) + " last"];
    const [html] = await reopenedCells([cell], rows => rows.map(row => row.replace("First", "Opening").replace(" last", " closing")));
    const before = html.slice(0, html.indexOf("<span"));
    assert.equal(html.includes("<span"), kept, String(count));
    if (kept) assert.ok(before.includes(" w9 zoom w10 "), "the earlier plain mention stays plain");
  }
});

test("moved text takes its labels along: one inside another, and one on part of a word", async () => {
  const label = (name, words) => `<span class="tag-anchor" data-tag-cat="vfx" data-tag-name="${name}">${words}</span>`;
  const zoom = label("zoom ~abcdefgh1", "zoom"), nested = label("other ~abcdefgh2", zoom + " in");
  const move = words => rows => [rows[0].replace(words, "still"), rows[1].replace("Wide", "Wide " + words)];
  const nestedName = /data-tag-name="other ~abcdefgh2"[^>]*><span[^>]*data-tag-name="zoom ~abcdefgh1"[^>]*>zoom<\/span> in<\/span>/;
  const [left, moved] = await reopenedCells([["Start " + nested], ["Wide"]], move("zoom in"));
  assert.equal(left.includes("<span"), false);
  assert.match(moved, nestedName);
  assert.deepEqual(await editedEffects([["Start " + zoom + "ing"], ["Wide"]], move("zooming")), [[], [["zoom ~abcdefgh1", "zoom"]]]);
  assert.deepEqual(await editedEffects([["Start " + zoom], ["Wide"]], rows => [rows[0].replace("zoom", "still"), rows[1].replace("Wide", "Wide zooming")]), [[], []]);
});

test("an edit elsewhere in a table cell keeps an effect inside another one", async () => {
  const label = (name, words) => `<span class="tag-anchor" data-tag-cat="vfx" data-tag-name="${name}">${words}</span>`;
  const nested = label("other ~abcdefgh2", "hold " + label("zoom ~abcdefgh1", "zoom") + " now");
  const [before] = await reopenedCells([["Start " + nested]], rows => rows), [after] = await reopenedCells([["Start " + nested]], rows => rows.map(row => row.replace("Start", "Open")));
  assert.equal((before.match(/data-tag-name/g) ?? []).length, 2);
  assert.equal(after, before.replace("Start", "Open"));
});

test("an effect whose words left its table cell follows them to the one cell that gained them", async () => {
  const zoom = ["rapi ~abcdefgh1", "rapid zoom"];
  const move = rows => [rows[0].replace("rapid zoom", "still"), rows[1].replace("Wide", "Wide rapid zoom"), rows[2]];
  assert.deepEqual(await editedEffects([["Start ", zoom], ["Wide"], ["Plain rapid zoom"]], move), [[], [zoom], []]);
});
