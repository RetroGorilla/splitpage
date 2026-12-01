import "./_dom.mjs";
import "./_preferences-started.mjs";
import "./_export-services-started.mjs";
import "./_project-file-services-started.mjs";
import "./_merge-started.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as Y from "yjs";
import { openNativeScript } from "../adapters/collab/native/script.ts";
import { buildSplitpageFile, parseProjectFileState } from "../adapters/formats/project-file.ts";
import { parseSplitpageFile } from "../adapters/formats/splitpage-file.ts";
import { captureExportDocument } from "../application/save/capture.ts";
import { mergeIncoming } from "../application/session/merge-incoming.ts";
import { migrateRows, productionReaders } from "../bootstrap/document-ports.ts";
import { mergeStates } from "../bootstrap/wiring/document-merge.ts";
import { exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { applyBrollRecords, brollEntries, brollLineKey, brollMarkerLines, legacyBrollRecordIds, planBrollAnchors, planBrollRecords } from "../core/production/broll.ts";
import { isDocumentObject } from "../core/migrate.ts";
import { toPlainText } from "../core/text/projections.ts";
import { rng } from "./_stored-cells.mjs";

const key = (id, text = "B-roll:") => `<span class="broll-key" data-broll-id="${id}" contenteditable="false">${text}</span>`;
const row = (id, visualText, audioText = "") => ({ id, visualText, audioText });
const shot = (id, name, extra = {}) => ({ id, name, status: "unshot", origin: "script", ...extra });
const script = (rows, brollShots = []) => ({ schema: 2, docId: "d" + "1".repeat(32), rows, brollShots });
const bold = html => "<strong>" + html + "</strong>";
const gullKey = key("bs-gull");
const gull = shot("bs-gull", "the gulls", { status: "shot", notes: "Low tide" });
const tern = shot("bs-tern", "the terns");
const deterministicIds = { id: prefix => prefix + "-new", docId: () => "d" + "1".repeat(32) };
const plainText = html => toPlainText(productionReaders.cellOf(html || ""));

function panel(doc) {
  let next = 0;
  return brollEntries(doc, productionReaders, { docId: () => doc.docId, id: () => "unstored-" + ++next }, plainText);
}

function live(rows, brollShots = [gull, tern]) {
  return structuredClone({ ...script(rows, brollShots), productionTags: [], brollKeys: true });
}

for (const [label, html] of [
  ["plain leading key", gullKey],
  ["bold key", bold(gullKey)],
  ["bold key and name", bold(gullKey + " the terns")],
  ["bold legacy key", bold(key("bs-gull", "B-roll: Wide"))],
  ["typed marker before a key", "B-roll: " + gullKey]
]) {
  test(label + " keeps the Filmed record through a script rename and leaving the cell", () => {
    const visual = html.includes("the terns") ? html : html + " the terns";
    const doc = live([row("r1", visual)]);
    const before = panel(doc)[0];
    assert.deepEqual([before.id, before.name, before.status, before.notes], [gull.id, "the terns", "shot", "Low tide"]);
    const plan = planBrollRecords(doc, productionReaders, deterministicIds, plainText, null);
    assert.deepEqual(plan.create, []);
    applyBrollRecords(doc.brollShots, plan);
    assert.equal(doc.brollShots[0].name, "the terns");
    assert.deepEqual(Object.entries(planBrollAnchors(doc, productionReaders, deterministicIds)), []);
    assert.equal(doc.rows[0].visualText, visual);
  });
}

test("a keyless line takes the matching stored shot by name and anchors to that id", () => {
  const doc = live([row("r1", "B-roll: the gulls")]);
  assert.deepEqual(panel(doc).map(entry => [entry.rowId, entry.id, entry.markerless]), [
    ["r1", gull.id, true], [null, tern.id, false]
  ]);
  assert.equal(planBrollAnchors(doc, productionReaders, deterministicIds)[brollLineKey("r1", 0)], gull.id);
});

test("a later bold marker holds its record against an earlier same-named keyless line", () => {
  const doc = live([row("r1", "B-roll: the gulls"), row("r2", bold(gullKey) + " the gulls")]);
  assert.deepEqual(panel(doc).map(entry => [entry.rowId, entry.id, entry.markerless]), [
    ["r1", "unstored-1", true], ["r2", gull.id, false], [null, tern.id, false]
  ]);
});

test("only the first repeated key uses the id and the next line reads as unanchored", () => {
  const doc = live([row("r1", gullKey + " the gulls"), row("r2", bold(gullKey) + " the terns")]);
  assert.deepEqual(panel(doc).map(entry => [entry.rowId, entry.id, entry.markerless]), [
    ["r1", gull.id, false], ["r2", tern.id, true]
  ]);
});

test("a key in Audio does not hold its record and a second key on a Visual line is text", () => {
  const audioOnly = live([row("r1", "B-roll: the gulls", gullKey)]);
  assert.equal(panel(audioOnly)[0].id, gull.id);
  const twoKeys = live([row("r1", gullKey + " the gulls " + key(tern.id) + " the terns")]);
  assert.deepEqual(panel(twoKeys).map(entry => [entry.rowId, entry.id, entry.name]), [
    ["r1", gull.id, "the gulls B-roll: the terns"], [null, tern.id, tern.name]
  ]);
});

test("a bold-key rename to another bold-key line's name keeps both records in place", () => {
  const doc = live([row("r1", bold(key(tern.id)) + " the terns"), row("r2", bold(gullKey) + " the gulls")]);
  doc.rows[1].visualText = bold(gullKey) + " the terns";
  const expected = [["r1", tern.id, "unshot"], ["r2", gull.id, "shot"]];
  const associations = () => panel(doc).map(entry => [entry.rowId, entry.id, entry.status]);
  assert.deepEqual(associations(), expected);
  applyBrollRecords(doc.brollShots, planBrollRecords(doc, productionReaders, deterministicIds, plainText, null));
  assert.deepEqual(associations(), expected);
});

test("load re-keys leading markers with missing records to the shots already shown on their lines", () => {
  const audio = key("bs-missing1");
  const input = script([
    row("r1", key("bs-missing1") + " Gull<br>Low tide", audio),
    row("r2", key("bs-missing2") + " <strong>Tern</strong>")
  ], [shot("bs-gull", "Gull", { status: "shot", notes: "Wind" }), shot("bs-tern", "Tern", { status: "shot", notes: "Backlight" })]);
  const loaded = migrateRows(input);
  assert.equal(loaded.brollKeys, true);
  assert.equal(loaded.rows[0].visualText, key("bs-gull") + " Gull<br>Low tide");
  assert.equal(loaded.rows[1].visualText, key("bs-tern") + " <strong>Tern</strong>");
  assert.equal(loaded.rows[0].audioText, audio);
  assert.deepEqual(panel(loaded).map(e => [e.rowId, e.id, e.name, e.desc, e.status, e.notes]), [
    ["r1", "bs-gull", "Gull", "Low tide", "shot", "Wind"],
    ["r2", "bs-tern", "Tern", "", "shot", "Backlight"]
  ]);
});

for (const space of ["&nbsp;", "\u2003"]) {
  test("a newly recognised marker after " + JSON.stringify(space) + " does not take the next source line's record", () => {
    const doc = migrateRows(script([
      row("r1", space + bold(key("bs-pier")) + " Pier<br>" + gullKey + " Gull")
    ], [shot(gull.id, "Gull", { status: "shot", notes: "Low tide" })]));
    assert.deepEqual(panel(doc).map(e => [e.name, e.id, e.status, e.notes]), [
      ["Pier", "bs-pier", "unshot", ""], ["Gull", gull.id, "shot", "Low tide"]
    ]);
  });
}

test("load repairs a truncated legacy record name before assigning the formatted key", () => {
  const name = "a".repeat(199) + "\u{1f600}";
  const doc = migrateRows(script([
    row("r1", bold(key("bs-detached")) + " " + name)
  ], [
    shot("bs-detached", "Detached"),
    shot(gull.id, name.slice(0, 200), { status: "shot", notes: "Low tide" })
  ]));
  assert.equal(doc.rows[0].visualText, bold(gullKey) + " " + name);
  assert.deepEqual(panel(doc).map(e => [e.rowId, e.name, e.id, e.status, e.notes]), [
    ["r1", name, gull.id, "shot", "Low tide"], [null, "Detached", "bs-detached", "unshot", ""]
  ]);
});

for (const [label, wrapper] of [
  ["stage direction", '<span class="stage-dir">'],
  ["audio cue", '<span class="audio-cue">'],
  ["prop tag", '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="Cup &amp; lid" contenteditable="false">']
]) {
  test("re-keying preserves the " + label + " wrapper and adjacent key through save and reopen", () => {
    const missing = key("bs-missing");
    const html = wrapper + missing + "</span> Gull &amp; pier " + missing + " detail";
    const name = "Gull & pier B-roll: detail";
    const records = [shot(gull.id, name, { status: "shot", notes: "Low tide" })];
    const raw = () => script([row("r1", html)], structuredClone(records));
    const control = migrateRows(script([row("r1", html)], [shot("bs-missing", name, { status: "shot", notes: "Low tide" })]));
    const reopenedControl = migrateRows(parseSplitpageFile(buildSplitpageFile(exportDocumentOf(control))));
    for (const saved of [control, reopenedControl]) {
      assert.equal(saved.rows[0].visualText, html);
      assert.deepEqual(panel(saved).map(e => [e.name, e.id, e.status, e.notes]), [[name, "bs-missing", "shot", "Low tide"]]);
    }
    const expected = html.replace('data-broll-id="bs-missing"', 'data-broll-id="' + gull.id + '"');
    const doc = migrateRows(raw());
    const file = buildSplitpageFile(exportDocumentOf(doc));
    const reopened = migrateRows(parseSplitpageFile(file));
    for (const saved of [doc, reopened]) {
      assert.equal(saved.rows[0].visualText, expected);
      assert.deepEqual(panel(saved).map(e => [e.name, e.id, e.status, e.notes]), [[name, gull.id, "shot", "Low tide"]]);
    }
  });
}

test("a marked file creates a record for the usable key instead of taking a same-named record", () => {
  const loaded = migrateRows({ ...script([row("r1", key("bs-missing") + " Gull")], [shot("bs-gull", "Gull", { status: "shot" })]), brollKeys: true });
  assert.deepEqual(panel(loaded).map(e => [e.rowId, e.id, e.status]), [["r1", "bs-missing", "unshot"], [null, "bs-gull", "shot"]]);
});

test("a .splitpage save and reopen keep the migration marker and the keyed shot below a same-named keyless line", () => {
  const state = migrateRows({ ...script([
    row("r1", "B-roll: Gull"),
    row("r2", "<strong>" + key("bs-gull") + "</strong> Gull")
  ], [shot("bs-gull", "Gull", { status: "shot", notes: "Low tide" })]), brollKeys: true });
  assert.equal(legacyBrollRecordIds(state, productionReaders).get(brollLineKey("r1", 0)), "bs-gull");
  assert.equal(panel(state).find(entry => entry.rowId === "r2").id, "bs-gull");
  const file = parseSplitpageFile(buildSplitpageFile(exportDocumentOf(state)));
  assert.equal(file.brollKeys, true);
  const reopened = migrateRows(file);
  assert.deepEqual(reopened.rows, state.rows);
  assert.deepEqual(panel(reopened), panel(state));
});

test("saving an old native room without an edit preserves both Gull records on reopen", async () => {
  const doc = new Y.Doc();
  try {
    const native = openNativeScript(doc);
    const update = readFileSync(new URL("./fixtures/native-broll-before-key-migration.yjs", import.meta.url));
    Y.applyUpdate(doc, update, "remote");
    const version = Y.encodeStateAsUpdate(doc);
    const state = native.reader.document();
    const associations = doc => panel(doc).map(e => [e.rowId, e.id, e.status, e.notes]);
    const expected = [
      ["r1", "bs-load-a6fb13fbdd5f91e4111f5193-1", "unshot", ""],
      ["r2", "bs-gull", "shot", "Low tide"]
    ];
    assert.equal(state.brollKeys, undefined);
    assert.deepEqual(associations(state), expected);
    const capture = captureExportDocument({
      read: fn => fn(state),
      readModels: current => ({ production: [], commentNumbers: {}, broll: panel(current) }),
      clock: { nowIso: () => "2026-11-30T00:00:00Z" }
    });
    const bytes = buildSplitpageFile(capture);
    const reopened = await parseProjectFileState({ name: "Gull.splitpage", text: async () => bytes });
    assert.equal(reopened.kind, "splitpage");
    assert.deepEqual(associations(reopened.state), expected);
    assert.deepEqual(reopened.state.rows.map(r => r.visualText), state.rows.map(r => r.visualText));
    assert.equal(reopened.state.brollKeys, true);
    const legacy = await parseProjectFileState({ name: "Gull.splitpage", text: async () => JSON.stringify(state) });
    assert.equal(legacy.kind, "splitpage");
    assert.deepEqual(associations(legacy.state), [
      ["r1", "bs-gull", "shot", "Low tide"],
      ["r2", "bs-load-a6fb13fbdd5f91e4111f5193-1", "unshot", ""]
    ]);
    assert.deepEqual(Y.encodeStateAsUpdate(doc), version);
  } finally {
    doc.destroy();
  }
});

test("mergeIncoming gives a repaired keyed line the same new id on all three sides", () => {
  const makeSide = (name, audio) => script([
    row("r1", key("bs-gull") + " Gull"),
    row("r2", key("bs-gull") + " " + name, audio),
    row("r3", key("bs-missing") + " Pier")
  ], [shot("bs-gull", "Gull", { status: "shot" }), shot("bs-pier", "Pier", { notes: "North side" })]);
  const input = {
    base: makeSide("Tern", "Original."), mine: makeSide("Tern at sunset", "Original."), theirs: makeSide("Tern", "Their audio.")
  };
  const keyId = doc => productionReaders.cellOf(doc.rows[1].visualText)[0].id;
  const independentlyLoaded = Object.values(input).map(raw => keyId(migrateRows(structuredClone(raw))));
  const migrated = [];
  const { merged, conflicts } = mergeIncoming(input, isDocumentObject, {
    entry(raw, lines) {
      const doc = migrateRows(raw, lines);
      migrated.push(doc);
      return doc;
    },
    merge: mergeStates
  });
  assert.equal(conflicts.length, 0);
  assert.ok(migrated.every(doc => doc.brollKeys === true));
  const ids = migrated.map(keyId);
  const [id] = ids;
  assert.notEqual(id, "bs-gull");
  assert.deepEqual(ids, [id, id, id]);
  assert.deepEqual(independentlyLoaded, ids);
  assert.equal(merged.brollKeys, true);
  assert.equal(merged.rows[1].visualText, key(id) + " Tern at sunset");
  assert.equal(merged.rows[1].audioText, "Their audio.");
  assert.deepEqual(panel(merged).map(entry => [entry.rowId, entry.id, entry.name]), [
    ["r1", "bs-gull", "Gull"], ["r2", id, "Tern at sunset"], ["r3", "bs-pier", "Pier"]
  ]);
});

test("mergeIncoming keeps the filmed repair when their legacy beat gains an earlier unrelated shot", () => {
  const legacy = () => script([row("r1", gullKey + " Gull<br>" + gullKey + " Tern")],
    [shot(gull.id, "Gull", { status: "shot", notes: "Low tide" })]);
  const mine = migrateRows(legacy());
  const repaired = mine.brollShots.find(record => record.name === "Tern");
  assert.ok(repaired && repaired.id !== gull.id);
  repaired.status = "shot";
  repaired.notes = "Backlight";
  const theirs = legacy();
  theirs.rows[0].visualText = key("bs-pier") + " Pier<br>" + theirs.rows[0].visualText;
  const { merged, conflicts } = mergeIncoming({ base: legacy(), mine, theirs }, isDocumentObject, { entry: migrateRows, merge: mergeStates });
  assert.deepEqual(conflicts, []);
  assert.deepEqual(panel(merged).map(e => [e.rowId, e.name, e.id, e.status, e.notes]), [
    ["r1", "Pier", "bs-pier", "unshot", ""],
    ["r1", "Gull", gull.id, "shot", "Low tide"],
    ["r1", "Tern", repaired.id, "shot", "Backlight"]
  ]);
});

test("keyless fallback can take a detached record even with migration disabled", () => {
  const raw = script([
    row("r1", "B-roll: Gull"),
    row("r2", "B-roll: " + key("bs-other") + " Tern")
  ], [shot("bs-gull", "Gull", { status: "shot", notes: "Low tide" })]);
  const migrated = panel(migrateRows(structuredClone(raw)));
  const marked = panel(migrateRows({ ...structuredClone(raw), brollKeys: true }));
  assert.deepEqual(migrated, marked);
  assert.deepEqual(marked.map(entry => [entry.rowId, entry.id, entry.name, entry.status, entry.notes]), [
    ["r1", "bs-gull", "Gull", "shot", "Low tide"], ["r2", "bs-other", "Tern", "unshot", ""]
  ]);
});

test("re-keying a typed marker leaves the original shot available to deliberate keyless fallback", () => {
  const raw = script([
    row("r1", "B-roll: Gull"),
    row("r2", "B-roll: " + key("bs-gull") + " Tern")
  ], [shot("bs-gull", "Gull", { status: "shot", notes: "Low tide" })]);
  const migrated = migrateRows(structuredClone(raw));
  const id = productionReaders.brollInField(migrated.rows[1].visualText)[0].id;
  assert.notEqual(id, "bs-gull");
  raw.rows[1].visualText = "B-roll: " + key(id) + " Tern";
  const marked = migrateRows({ ...raw, brollKeys: true });
  assert.deepEqual(panel(migrated), panel(marked));
  assert.deepEqual(panel(marked).map(entry => [entry.id, entry.status, entry.notes]), [
    ["bs-gull", "shot", "Low tide"], [id, "unshot", ""]
  ]);
});

function lineIds(doc, known) {
  return new Map(panel(doc).filter(entry => entry.rowId && known.has(entry.id))
    .map(entry => [brollLineKey(entry.rowId, entry.ordinal), entry.id]));
}

function checkLoad(raw) {
  const legacy = legacyBrollRecordIds(raw, productionReaders);
  const before = new Map();
  for (const row of raw.rows) {
    for (const [ordinal, line] of brollMarkerLines(productionReaders.cellOf(row.visualText || "")).entries()) {
      const id = legacy.get(brollLineKey(row.id, line.index));
      if (id) {
        before.set(brollLineKey(row.id, ordinal), id);
        legacy.delete(brollLineKey(row.id, line.index));
      }
    }
  }
  assert.equal(legacy.size, 0, JSON.stringify(raw));
  const known = new Set(raw.brollShots.map(record => record.id));
  const loaded = migrateRows(structuredClone(raw));
  const after = lineIds(loaded, known);
  const moved = [...before].filter(([line, id]) => after.get(line) !== id);
  assert.deepEqual(moved, [], JSON.stringify(raw));
  const attached = new Set(before.values());
  for (const [line, id] of after) {
    if (before.has(line)) continue;
    assert.ok(!attached.has(id), JSON.stringify(raw));
    const [rowId, ordinal] = line.split("\u0000");
    const source = raw.rows.find(row => row.id === rowId);
    assert.equal(productionReaders.brollInField(source.visualText)[Number(ordinal)].id, id, JSON.stringify(raw));
  }
  return { before, known, loaded };
}

test("legacy stored shot associations survive the saved project corpus", () => {
  for (const name of ["split-broll-older", "splitpage-0.3.0-seed", "splitpage-0.3.0-spot"]) {
    const raw = parseSplitpageFile(readFileSync(new URL(`./fixtures/${name}.splitpage`, import.meta.url), "utf8"));
    raw.brollShots ??= [];
    checkLoad(raw);
  }
});

function seededScript(random) {
  const draw = n => Math.floor(random() * n);
  const names = ["gulls", "terns", "pier", "quay", "Gulls"];
  const ids = ["bs0", "bs1", "bs2", "bs3", "bs4", "bs5"];
  function line() {
    const id = ids[draw(ids.length)], other = ids[draw(ids.length)];
    const name = names[draw(names.length)];
    return [
      key(id) + " " + name,
      '<span class="cmt-anchor" data-cmt="c1">' + key(id) + "</span> " + name,
      "<strong>" + key(id) + "</strong> " + name,
      "<strong>" + key(id) + " " + name + "</strong>",
      "<strong>" + key(id, "B-roll: Wide") + "</strong> " + name,
      "B-roll: " + key(id) + " " + name,
      "B-roll: " + name,
      key(id) + " " + name + " " + key(other) + " x"
    ][draw(8)];
  }
  return script(Array.from({ length: 1 + draw(3) }, (_, index) => row("r" + index,
    Array.from({ length: 1 + draw(3) }, line).join("<br>"))),
  ids.filter(() => random() < 0.6).map(id => shot(id, names[draw(names.length)], { status: draw(2) ? "shot" : "unshot", notes: id })));
}

test("seeded legacy associations survive load and the disabled migration loses associations", () => {
  for (const seed of [1, 7]) {
    const random = rng(seed);
    let rekeyed = 0, movedWithoutStep = 0;
    for (let index = 0; index < 3000; index++) {
      const raw = seededScript(random);
      const { before, known, loaded } = checkLoad(raw);
      const marked = migrateRows({ ...structuredClone(raw), brollKeys: true });
      const withoutStep = lineIds(marked, known);
      const keyIds = doc => doc.rows.map(row => productionReaders.cellOf(row.visualText).filter(run => run.atom === "broll").map(run => run.id));
      if (JSON.stringify(keyIds(loaded)) !== JSON.stringify(keyIds(marked))) rekeyed++;
      movedWithoutStep += [...before].filter(([line, id]) => withoutStep.get(line) !== id).length;
    }
    assert.ok(rekeyed > 100, `seed ${seed}: changed ${rekeyed} documents`);
    assert.ok(movedWithoutStep > 100, `seed ${seed}: control moved ${movedWithoutStep} associations`);
  }
});
