import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { createSavePicks } = require("../save-picks.ts");

function world(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-save-picks-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const picks = createSavePicks();
  let minted = 0;
  const pick = (tabId, absPath, keep = true) => picks.claim(tabId === null ? null : picks.ticket(tabId), absPath, keep, () => "id" + (++minted));
  return { root, picks, pick };
}

test("a file one tab picked for a save that has not landed is refused to every other tab, and its own tab may pick it again", async t => {
  const { root, pick } = world(t);
  const file = path.join(root, "Script.md");
  assert.equal(await pick("A", file), "id1");
  assert.equal(await pick("B", file), null, "another tab cannot pick it");
  assert.equal(await pick("B", path.join(root, ".", "Script.md")), null, "nor the same path written differently");
  assert.equal(await pick(null, file), null, "nor a dialog that no longer has a tab");
  assert.equal(await pick("A", file), "id2", "the tab that picked it may pick it again");
  assert.equal(await pick("B", path.join(root, "Other.md")), "id3", "another file is free");
});

test("a picked file is refused through a folder link, whether the file exists yet or not", async t => {
  const { root, pick } = world(t);
  const real = path.join(root, "Real");
  fs.mkdirSync(real);
  fs.writeFileSync(path.join(real, "Existing.md"), "abc");
  const linked = path.join(root, "Linked");
  fs.symlinkSync(real, linked, "junction");
  assert.ok(await pick("A", path.join(real, "Existing.md")));
  assert.equal(await pick("B", path.join(linked, "Existing.md")), null, "an existing file reached through the link");
  assert.ok(await pick("A", path.join(linked, "New.md")));
  assert.equal(await pick("B", path.join(real, "New.md")), null, "a file not written yet, picked through the link");
  assert.ok(await pick("B", path.join(linked, "Else.md")), "another name in the same folder is free");
});

test("a pick is let go when its tab releases it, and only its own tab can release it", async t => {
  const { root, picks, pick } = world(t);
  const file = path.join(root, "Script.md");
  const id = await pick("A", file);
  picks.release("B", id);
  assert.equal(await pick("B", file), null, "another tab's release changes nothing");
  picks.release("A", "unknown");
  assert.equal(await pick("B", file), null, "releasing an id main never held changes nothing");
  picks.release("A", id);
  assert.ok(await pick("B", file), "the released file can be picked from another tab");
});

test("every pick of a tab is let go when the tab is forgotten, and the other tabs keep theirs", async t => {
  const { root, picks, pick } = world(t);
  const first = path.join(root, "First.md");
  const second = path.join(root, "Second.md");
  const theirs = path.join(root, "Theirs.md");
  await pick("A", first);
  await pick("A", second);
  await pick("C", theirs);
  picks.forgetTab("A");
  assert.ok(await pick("B", first));
  assert.ok(await pick("B", second));
  assert.equal(await pick("B", theirs), null, "another tab's pick is kept");
});

test("a pick whose tab was forgotten while its dialog was open is not kept", async t => {
  const { root, picks } = world(t);
  const file = path.join(root, "Script.md");
  const asked = picks.ticket("A");
  picks.forgetTab("A");
  assert.equal(await picks.claim(asked, file, true, () => "late"), "late", "the dialog's answer is still given");
  assert.equal(await picks.claim(picks.ticket("B"), file, true, () => "other"), "other", "but nothing holds the file");
  const again = picks.ticket("A");
  assert.notDeepEqual(again, asked, "the tab's next dialog is a new one");
});

test("a pick that is not a script save is checked but not kept", async t => {
  const { root, pick } = world(t);
  const file = path.join(root, "Export.docx");
  assert.ok(await pick("A", file, false));
  assert.ok(await pick("B", file), "nothing holds an export's file");
  assert.equal(await pick("A", file, false), null, "and an export cannot pick a file another tab holds");
});

test("two tabs picking one file at the same moment: exactly one keeps it", async t => {
  const { root, pick } = world(t);
  const file = path.join(root, "Script.md");
  const answers = await Promise.all([pick("A", file), pick("B", file)]);
  assert.equal(answers.filter(Boolean).length, 1, JSON.stringify(answers));
});

test("a pick released while another tab's pick of the same file is still being checked refuses that other pick", async t => {
  const { root, picks, pick } = world(t);
  const file = path.join(root, "Script.md");
  const id = await pick("A", file);
  const checking = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const held = t.mock.method(fs.promises, "realpath", async p => { checking.resolve(); await resume.promise; return p; });
  const second = pick("B", file);
  await checking.promise;
  picks.release("A", id);
  resume.resolve();
  assert.equal(await second, null, "the first save landed after the second dialog answered");
  held.mock.restore();
  assert.ok(await pick("B", file), "and the refused pick holds nothing");
});

for (const [settles, write, outcome] of [
  ["succeeds", async () => "written", { value: "written" }],
  ["fails", async () => { throw new Error("disk full"); }, { error: "disk full" }],
  ["throws at once", () => { throw new Error("bad data"); }, { error: "bad data" }]
]) {
  test("a pick whose tab goes during its write stays held until that write " + settles + ", then is let go", async t => {
    const { root, picks, pick } = world(t);
    const file = path.join(root, "Script.md");
    const id = await pick("A", file);
    const gate = Promise.withResolvers();
    const writing = picks.whileWriting(id, async () => { await gate.promise; return write(); })
      .then(value => ({ value }), error => ({ error: error.message }));
    picks.forgetTab("A");
    assert.equal(await pick("B", file), null, "the write is still running");
    assert.equal(await pick("A", file), null, "a reloaded page in the same tab is another script");
    picks.release("A", id);
    assert.equal(await pick("B", file), null, "and its word does not free the file");
    gate.resolve();
    assert.deepEqual(await writing, outcome, "the write's own answer is passed on");
    assert.ok(await pick("B", file), "the settled write frees the file");
  });
}

test("a pick with two writes running is let go only when both have settled", async t => {
  const { root, picks, pick } = world(t);
  const file = path.join(root, "Script.md");
  const id = await pick("A", file);
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const writes = [picks.whileWriting(id, () => first.promise), picks.whileWriting(id, () => second.promise)];
  picks.forgetTab("A");
  first.resolve();
  await writes[0];
  assert.equal(await pick("B", file), null);
  second.resolve();
  await writes[1];
  assert.ok(await pick("B", file));
});

test("a settled write keeps the pick of a tab that is still there, and a file nobody holds is just written", async t => {
  const { root, picks, pick } = world(t);
  const file = path.join(root, "Script.md");
  const id = await pick("A", file);
  await picks.whileWriting(id, async () => {});
  assert.equal(await pick("B", file), null, "the tab has not said its save settled");
  picks.release("A", id);
  assert.equal(await picks.whileWriting(id, async () => "in place"), "in place");
  assert.ok(await pick("B", file));
});
