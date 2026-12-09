import assert from "node:assert/strict";
import { test } from "node:test";
import { cellOf, scriptCellOf } from "../../../../src/bootstrap/richtext.ts";
import { noFreeze } from "../../../../src/core/document/freeze.ts";
import { createProductionReaders } from "../../../../src/core/production/readers.ts";
import { bulkTagCell } from "../../../../src/core/production/tags.ts";
import { compoundSeed } from "./compound-harness.ts";
import { noticeCopy, noticeDeliver, noticeRange } from "./notice-harness.ts";

const tag = (words: string, name = "cup", cat = "prop") =>
  '<span class="tag-anchor" data-tag-cat="' + cat + '" data-tag-name="' + name + '" contenteditable="false">' + words + "</span>";

test("bulk labels match standalone across formats and overlaps, in one update and one history step", t => {
  const seed = compoundSeed({ A: "cup cup", B: "Audio", C: "" }, {
    A: "Cup <strong>cup</strong> cup cups",
    B: '<a href="https://example.com/">cup</a> cup, ' + tag("cup", "cup", "gear") + ' cup',
    C: "cup <span class=\"cmt-anchor\" data-cmt=\"c1\">cup</span> cup cup"
  });
  const writer = noticeCopy(seed, 2), peer = noticeCopy(seed, 3);
  t.after(() => { writer.close(); peer.close(); });
  const before = writer.document();
  const standalone = before.rows.map(row => bulkTagCell(row.visualText, "cup cup", "prop", "cup cup", false, false,
    { cellOf, scriptCellOf }, () => null));
  assert.deepEqual(standalone.map(({ hits, inTags, skipped }) => [hits, inTags, skipped]), [[1, 0, 0], [0, 1, 1], [1, 0, 1]]);
  const receipt = writer.captureBulkTags(before.rows, "cup cup", false);
  assert.ok(receipt);
  assert.equal(receipt.hits, 2);
  let updates = 0;
  writer.subscribeLocalUpdates(() => { updates++; });
  assert.deepEqual(writer.commands.bulkTagVisual(receipt, "prop"), { kind: "written", hits: 2 });
  assert.equal(updates, 1);
  const applied = writer.document();
  assert.deepEqual(applied.rows.map(row => row.visualText), standalone.map(cell => cell.html));
  assert.deepEqual(applied.rows.map(row => row.audioText), before.rows.map(row => row.audioText));
  const entry = applied.productionTags.find(item => item?.name === "cup cup");
  assert.ok(entry?.id);
  noticeDeliver(writer, peer);
  assert.deepEqual(peer.document(), applied);

  assert.equal(peer.commands.changeRegistry({ kind: "set", collection: "tags", ids: [entry.id], fields: { notes: "Peer notes" } }).kind, "written");
  noticeDeliver(peer, writer);
  assert.equal(writer.commands.undo().kind, "written");
  assert.deepEqual(writer.document().rows, before.rows);
  assert.equal(writer.document().productionTags.find(item => item?.id === entry.id)?.notes, "Peer notes");
  assert.equal(writer.commands.undo().kind, "unchanged");
  noticeDeliver(writer, peer);
  assert.deepEqual(peer.document(), writer.document());
  assert.equal(writer.commands.redo().kind, "written");
  noticeDeliver(writer, peer);
  assert.deepEqual(peer.document(), writer.document());
  assert.deepEqual(peer.document().rows.map(row => row.visualText), standalone.map(cell => cell.html));
  assert.equal(peer.document().productionTags.find(item => item?.id === entry.id)?.notes, "Peer notes");
});

test("bulk labels keep shifted targets and skip deleted or newly ineligible targets", t => {
  const seed = compoundSeed({ A: "One", B: "Two", C: "Three" }, { A: "cup cup", B: "cup", C: "cup" });
  const writer = noticeCopy(seed, 2), peer = noticeCopy(seed, 3);
  t.after(() => { writer.close(); peer.close(); });
  const receipt = writer.captureBulkTags(writer.document().rows, "cup", false);
  assert.ok(receipt);
  assert.equal(receipt.hits, 4);
  assert.equal(peer.commands.replaceText(noticeRange(peer, "A", "visual", 0, 3), [{ text: "mug", marks: {} }]).kind, "written");
  assert.equal(peer.commands.typeText(noticeRange(peer, "B", "visual", 0), "another ", {}).kind, "written");
  assert.equal(peer.commands.typeText(noticeRange(peer, "C", "visual", 3), "s", {}).kind, "written");
  noticeDeliver(peer, writer);
  const edited = writer.document().rows;
  assert.deepEqual(writer.commands.bulkTagVisual(receipt, "prop"), { kind: "written", hits: 2 });
  noticeDeliver(writer, peer);
  assert.deepEqual(peer.document(), writer.document());
  assert.deepEqual(peer.document().rows.map(row => row.visualText), ["mug " + tag("cup"), "another " + tag("cup"), "cups"]);
  assert.equal(writer.commands.undo().kind, "written");
  assert.deepEqual(writer.document().rows, edited);

  const stale = writer.captureBulkTags(writer.document().rows, "mug", false);
  assert.ok(stale);
  noticeDeliver(writer, peer);
  assert.equal(peer.commands.deleteText(noticeRange(peer, "A", "visual", 0, 3)).kind, "written");
  assert.equal(peer.commands.typeText(noticeRange(peer, "A", "visual", 0), "mug", {}).kind, "written");
  noticeDeliver(peer, writer);
  const before = writer.document();
  assert.deepEqual(writer.commands.bulkTagVisual(stale, "prop"), { kind: "unchanged" });
  assert.deepEqual(writer.document(), before);
  assert.equal(writer.commands.undo().kind, "unchanged");
});

test("bulk labels tag each joined Visual member without touching the synthetic break or B-roll key", t => {
  const key = '<span class="broll-key" data-broll-id="b1" contenteditable="false">B-roll:</span>';
  const seed = compoundSeed({ A: "One", B: "Two" }, { A: "cup", B: key + " cup" });
  const writer = noticeCopy(seed, 2), peer = noticeCopy(seed, 3);
  t.after(() => { writer.close(); peer.close(); });
  assert.equal(writer.commands.joinRow("B", "A", " ").kind, "written");
  const before = writer.document(), receipt = writer.captureBulkTags(before.rows, "cup", false);
  assert.equal(before.rows.length, 1);
  assert.ok(receipt);
  assert.equal(receipt.hits, 2);
  assert.deepEqual(writer.commands.bulkTagVisual(receipt, "prop"), { kind: "written", hits: 2 });
  noticeDeliver(writer, peer);
  assert.deepEqual(peer.document(), writer.document());
  assert.equal(peer.document().rows[0]?.visualText, tag("cup") + "<br>" + key + " " + tag("cup"));
  assert.equal(writer.commands.undo().kind, "written");
  assert.deepEqual(writer.document().rows, before.rows);
});

test("bulk labels count a phrase interrupted by media once and leave the picture unchanged", t => {
  const sha256 = "a".repeat(64);
  const image = '<img class="comment-img" data-blob="' + sha256 + '" data-w="10" data-h="10" data-mime="image/png">';
  const writer = noticeCopy(compoundSeed({ A: "One" }, { A: "cup" }), 2);
  t.after(() => writer.close());
  assert.equal(writer.commands.replaceText(noticeRange(writer, "A", "visual", 2), [
    { atom: "image", ref: { sha256, width: 10, height: 10, mime: "image/png" }, text: "", marks: {} }
  ]).kind, "written");
  const before = writer.document(), receipt = writer.captureBulkTags(before.rows, "cup", false);
  assert.equal(before.rows[0]?.visualText, "cu" + image + "p");
  assert.ok(receipt);
  assert.equal(receipt.hits, 1);
  assert.deepEqual(writer.commands.bulkTagVisual(receipt, "prop"), { kind: "written", hits: 1 });
  const html = writer.document().rows[0]?.visualText;
  assert.equal(html, tag("cu") + image + tag("p"));
  assert.deepEqual(createProductionReaders(cellOf, noFreeze).tagsInField(html), [{ catId: "prop", name: "cup", text: "cup" }]);
  assert.equal(writer.commands.undo().kind, "written");
  assert.deepEqual(writer.document().rows, before.rows);
});

for (const localFirst of [true, false]) {
  test("bulk labels and a concurrent Visual insertion converge through undo and redo, local delivered " + (localFirst ? "first" : "last"), t => {
    const seed = compoundSeed({ A: "One", B: "Two" }, { A: "cup", B: "cup" });
    const writer = noticeCopy(seed, 2), peer = noticeCopy(seed, 3);
    t.after(() => { writer.close(); peer.close(); });
    const target = writer.captureBulkTags(writer.document().rows, "cup", true);
    assert.ok(target);
    assert.equal(writer.commands.bulkTagVisual(target, "prop").kind, "written");
    assert.equal(peer.commands.typeText(noticeRange(peer, "A", "visual", 1), "hic", {}).kind, "written");
    if (localFirst) { noticeDeliver(writer, peer); noticeDeliver(peer, writer); }
    else { noticeDeliver(peer, writer); noticeDeliver(writer, peer); }
    const applied = writer.document();
    assert.deepEqual(peer.document(), applied);
    assert.match(applied.rows[0]?.visualText ?? "", /hic/);
    assert.equal(applied.rows[1]?.visualText, tag("cup"));
    assert.equal(writer.commands.undo().kind, "written");
    noticeDeliver(writer, peer);
    assert.deepEqual(peer.document(), writer.document());
    assert.deepEqual(peer.document().rows.map(row => row.visualText), ["chicup", "cup"]);
    assert.equal(writer.commands.redo().kind, "written");
    noticeDeliver(writer, peer);
    assert.deepEqual(peer.document(), applied);
  });
}
