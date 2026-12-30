import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as Y from "yjs";
import { convertGalleryHead } from "../../../../src/adapters/collab/native/convert-gallery.ts";
import { convertJoinHead, returningJoinCopy } from "../../../../src/adapters/collab/native/convert-joins.ts";
import { declareNativeRoots } from "../../../../src/adapters/collab/native/roots.ts";
import { parseSplitpageFile } from "../../../../src/adapters/formats/splitpage-file.ts";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { anchor, open, seed, view, written } from "./restore-harness.ts";
import type { RestoreTestSession } from "./restore-harness.ts";
import { openNativeScript } from "../../../../src/adapters/collab/native/script.ts";
import { storeJoin } from "./stored-records.ts";

function cut(session: RestoreTestSession) {
  return Y.encodeSnapshotV2(Y.snapshot(session.ydoc));
}

function rows(session: RestoreTestSession) {
  return session.document().rows.map(row => row.audioText);
}

function joined(bytes: Uint8Array, glue: string): Uint8Array {
  const doc = new Y.Doc({ gc: false }), script = openNativeScript(doc);
  try {
    Y.applyUpdate(doc, bytes);
    storeJoin(script, "B", "A", glue);
    return Y.encodeStateAsUpdate(doc);
  } finally { doc.destroy(); }
}

const picture = { sha256: "1".repeat(64), width: 1, height: 1, mime: "image/png" };
for (const format of [1, 2]) {
  for (const glue of ["", " ", " / ", "\u{1f3a5}"]) {
    test(`format ${format} preserves joined text and pictures through a new saved format with ${JSON.stringify(glue)}`, t => {
      const bytes = seed({ rows: [
        { id: "A", audioText: "<strong>ab</strong>", visualText: "Desk", imageRef: picture },
        { id: "B", audioText: "cd", visualText: "Window" }
      ] });
      const base = open(bytes), source = open(joined(format === 1 ? bytes : convertGalleryHead(bytes, []).state, glue), 1103);
      t.after(() => { source.close(); base.close(); });
      const input = source.encodeState(), original = input.slice();
      const result = convertJoinHead(input, [cut(base), cut(source)]);
      assert.equal(result.cuts, 2);
      assert.deepEqual(result.original, original);
      assert.deepEqual(input, original);
      const upgraded = open(result.state, 1104);
      t.after(() => upgraded.close());
      assert.deepEqual(view(upgraded), view(source));
      assert.equal(upgraded.commands.undo().kind, "unchanged");
      assert.equal(returningJoinCopy(result.state, input).kind, "covered");
      assert.equal(returningJoinCopy(result.state, bytes).kind, "covered");
      written(upgraded.commands.replaceText(anchor(upgraded, 1), [{ text: "X", marks: {} }]));
      const edited = view(upgraded);
      const reopened = open(upgraded.encodeState(), 1105);
      t.after(() => reopened.close());
      assert.deepEqual(view(reopened), edited);
      assert.equal(returningJoinCopy(reopened.encodeState(), input).kind, "covered");
    });
  }
}

test("legacy joins without an occurrence gain exactly one set of units and a start for each beat", t => {
  const source = open(seed());
  t.after(() => source.close());
  const member = declareNativeRoots(source.ydoc).beats.get("B");
  assert(member);
  member.set("joined", { into: "A", glue: " / " });
  const session = open(convertJoinHead(source.encodeState()).state, 1106);
  t.after(() => session.close());
  assert.deepEqual(view(session), view(source));
  const roots = declareNativeRoots(session.ydoc);
  const stored = roots.beats.get("B")?.get("joined") as { occurrence: string };
  assert(stored.occurrence);
  const text = roots.segments.get("b:A")?.get("text");
  assert(text instanceof Y.Text);
  const starts = new Map<string, string>();
  roots.segments.get("b:A")?.forEach((beat: unknown, key) => {
    if (!key.startsWith("start:")) return;
    assert.equal(typeof beat, "string");
    assert.match(key, /^start:s[0-9a-z]+-[0-9a-z]+$/);
    assert.ok(typeof beat === "string" && !starts.has(beat));
    starts.set(beat, key.slice(6));
  });
  assert.deepEqual([...starts.keys()].sort(), ["A", "B", "C"]);
  assert.deepEqual(text.toDelta(), [
    { insert: { beatStart: "A", startId: starts.get("A") } }, { insert: "alpha" }, { insert: { b: "B" } },
    ...[32, 47, 32].map(code => ({ insert: { joinUnit: ["B", stored.occurrence, code] } })),
    { insert: { beatStart: "B", startId: starts.get("B") } }, { insert: "x" },
    { insert: { b: "C" } }, { insert: { beatStart: "C", startId: starts.get("C") } }, { insert: "charlie" }
  ]);
  assert.deepEqual(rows(session), ["alpha / x", "charlie"]);
});

for (const edit of ["insert", "delete", "missing baseline"]) {
  test(`older offline device gets independent editable recovery on ${edit}`, t => {
    const bytes = seed(), device = open(bytes), upgraded = open(convertJoinHead(bytes).state, 1103);
    t.after(() => { device.close(); upgraded.close(); });
    if (edit === "insert") written(device.commands.replaceText(anchor(device, 1), [{ text: "X", marks: {} }]));
    if (edit === "delete") written(device.commands.deleteText(anchor(device, 1, 2)));
    if (edit === "missing baseline") upgraded.ydoc.getMap("meta").delete("joinBaseline");
    const current = upgraded.encodeState(), old = device.encodeState();
    const result = returningJoinCopy(current, old);
    assert.equal(result.kind, "recover");
    assert.deepEqual(result.original, device.encodeState());
    assert.deepEqual(current, upgraded.encodeState());
    const file = parseSplitpageFile(result.file);
    assert(!Object.hasOwn(file, "docId"));
    const independent = migrateRows(file);
    assert.notEqual(independent.docId, device.document().docId);
    assert.deepEqual(independent.rows.map(row => row.audioText), rows(device));
    assert.deepEqual(rows(upgraded), ["alpha", "x", "charlie"]);
  });
}

test("foreign history, incompatible copies and partial inputs fail closed", t => {
  const bytes = seed(), upgraded = convertJoinHead(bytes), other = open(seed({}, 1234));
  t.after(() => other.close());
  assert.throws(() => convertJoinHead(bytes, [cut(other)]), /outside/);
  assert.throws(() => convertJoinHead(upgraded.state), /previous/);
  assert.throws(() => convertJoinHead(bytes.slice(0, -3)));
  assert.throws(() => returningJoinCopy(upgraded.state, other.encodeState()), /Different/);
  assert.throws(() => returningJoinCopy(upgraded.state, seed({ docId: "other" })), /Different/);
});

test("the offline tool creates a new directory, preserves inputs and recovers later devices separately", t => {
  const dir = mkdtempSync(join(tmpdir(), "join-upgrade-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, "source.yjs"), device = join(dir, "local.yjs"), marker = join(dir, "cut");
  const target = join(dir, "new"), next = join(dir, "return");
  const bytes = seed(), old = open(bytes);
  t.after(() => old.close());
  writeFileSync(source, bytes);
  writeFileSync(marker, cut(old));
  written(old.commands.deleteText(anchor(old, 0, 1)));
  writeFileSync(device, old.encodeState());
  const run = (...args: string[]) => spawnSync(process.execPath, ["tools/upgrade-joined-script.mjs", ...args], { encoding: "utf8", windowsHide: true });
  const created = run("upgrade", source, target, "--history", marker);
  assert.equal(created.status, 0, created.stderr);
  const upgraded = join(target, "upgraded.yjs"), saved = readFileSync(upgraded);
  assert.deepEqual(readFileSync(join(target, "original.yjs")), Buffer.from(bytes));
  assert.deepEqual(readFileSync(join(target, "history-0.snapshot")), readFileSync(marker));
  assert.notEqual(run("upgrade", source, target).status, 0);
  const recovered = run("recover", upgraded, next, "--device", device);
  assert.equal(recovered.status, 0, recovered.stderr);
  assert.deepEqual(readdirSync(next).sort(), ["device.yjs", "recovery.splitpage"]);
  assert.deepEqual(readFileSync(join(next, "device.yjs")), Buffer.from(old.encodeState()));
  assert.deepEqual(readFileSync(upgraded), saved);
  assert.deepEqual(readFileSync(source), Buffer.from(bytes));
  assert.equal(migrateRows(parseSplitpageFile(readFileSync(join(next, "recovery.splitpage"), "utf8"))).rows[0]?.audioText, "lpha");
});

test("a join with no displayed separator preserves the original history and an empty member", t => {
  const source = open(joined(seed({ rows: [{ id: "A", audioText: "" }, { id: "B", audioText: "cd" }] }), " / "));
  const local = open(convertJoinHead(source.encodeState()).state, 1402);
  t.after(() => { source.close(); local.close(); });
  assert.deepEqual(view(local), view(source));
  assert.deepEqual(rows(local), ["cd"]);
});

test("identical state vectors with conflicting edits cannot suppress recovery", t => {
  const bytes = seed(), a = open(bytes), b = open(bytes);
  t.after(() => { a.close(); b.close(); });
  written(a.commands.typeText(anchor(a, 1), "X", {}));
  written(b.commands.typeText(anchor(b, 1), "Y", {}));
  assert.deepEqual(Y.encodeStateVector(a.ydoc), Y.encodeStateVector(b.ydoc));
  const result = returningJoinCopy(convertJoinHead(a.encodeState()).state, b.encodeState());
  assert.equal(result.kind, "recover");
  const recovered = migrateRows(parseSplitpageFile(result.file));
  assert.equal(recovered.rows[0]?.audioText, "aYlpha");
  assert.equal(a.document().rows[0]?.audioText, "aXlpha");
});

test("malformed input never authorizes a conversion", t => {
  const damaged = open(seed());
  t.after(() => { damaged.close(); });
  declareNativeRoots(damaged.ydoc).visuals.delete("B");
  assert.throws(() => convertJoinHead(damaged.encodeState()), /malformed/);
});
