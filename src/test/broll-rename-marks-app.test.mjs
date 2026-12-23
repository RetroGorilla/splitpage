import { bootApp, closeApp } from "./_app-boot.mjs";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { cellOf } from "../bootstrap/richtext.ts";
import { adoptReplacement, currentDocument, projectedSession, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { setSoloFormat4Enabled, soloFormat4Enabled } from "../bootstrap/wiring/solo-format4.ts";
import { currentBrollRecords } from "../bootstrap/wiring/broll.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { toHtml } from "../core/text/html.ts";
import { namedTagId, normalizeCell, projection } from "../core/text/runs.ts";

window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const hook = window.__sharedTest;
const settled = () => new Promise(setImmediate);
const run = (text, marks = {}) => ({ text, marks });
const prop = name => ({ tag: namedTagId("prop", name) });
const note = id => ({ cmt: [id] });
const link = url => ({ href: "https://example.com/" + url });
const bold = { b: true };
const KEY = { atom: "broll", id: "bs1", text: "B-roll:", marks: {} };
const keyed = (...name) => [KEY, run(" "), ...name];
const CHIP = { atom: "who", name: "Ann", text: "@Ann", marks: note("c5") };
const UNTOUCHED = [run("one", { ...prop("Reel"), ...link("a") }), run("two", { ...prop("Tape"), ...link("b") })];
const around = line => [...line, run("\n"), ...UNTOUCHED, run(" at dawn", bold)];
const html = runs => toHtml(normalizeCell(runs));
const stored = text => html(cellOf(text));

function onEveryEditor(title, body, modes = ["old engine", "solo Format 4", "shared Format 4"]) {
  test(title, async parent => {
    const previous = soloFormat4Enabled();
    for (const mode of modes) await parent.test(mode, async t => {
      const shared = mode === "shared Format 4";
      setSoloFormat4Enabled(mode !== "old engine");
      t.after(() => {
        if (sharedSession()) assert.deepEqual(hook.leave(), { ok: true });
        setSoloFormat4Enabled(previous);
      });
      await body(t, async (line, name) => {
        if (sharedSession()) assert.deepEqual(hook.leave(), { ok: true });
        writerControls().closeWriter();
        adoptReplacement(migrateRows({ schema: 2, title: "Rename", paragraphsDecided: true, rows: [
          { id: "r1", audioText: "Sea", visualText: html(around(line)) }, { id: "r2", audioText: "Sky", visualText: html(UNTOUCHED) }
        ], brollShots: [{ id: "bs1", name, status: "shot", notes: "Keep", origin: "script" }] }));
        if (shared) assert.deepEqual(await hook.enter(), { ok: true });
        else assert.equal(projectedSession(), mode === "solo Format 4");
        await settled();
      });
    });
  });
}

const visual = (index = 0) => stored(currentDocument().rows[index].visualText);

async function press(shiftKey) {
  document.body.dispatchEvent(new window.KeyboardEvent("keydown", { key: shiftKey ? "Z" : "z", ctrlKey: true, shiftKey, bubbles: true, cancelable: true }));
  await settled();
}

async function rename(name) {
  const records = currentBrollRecords(), entry = records.brollEntries()[0];
  assert.deepEqual(records.renameBrollInScript(entry, name), { changed: true, held: false });
  await settled();
  assert.equal(currentDocument().brollShots[0].name, name);
}

async function renamed(open, line, was, name, expected) {
  await open(line, was);
  const before = [visual(), visual(1)];
  await rename(name);
  assert.equal(visual(), html(around(expected)), was + " -> " + name);
  assert.equal(visual(1), before[1]);
  const written = currentDocument().brollShots[0].id;
  await press(false);
  assert.deepEqual([visual(), visual(1), currentDocument().brollShots[0].name], [...before, was], "one undo");
  await press(true);
  assert.deepEqual([visual(), currentDocument().brollShots[0].id, currentDocument().brollShots[0].name], [html(around(expected)), written, name], "redo");
}

const marked = (first, second) => keyed(run(first, note("c1")), run(" and the "), run(second, prop("Toothpick")));

onEveryEditor("a letter's case keeps the comment and tag on the other words", async (t, open) => {
  await renamed(open, keyed(run("the "), run("shutter", note("c1")), run(" and the "), run("toothpick", prop("Toothpick"))),
    "the shutter and the toothpick", "The shutter and the toothpick",
    keyed(run("The "), run("shutter", note("c1")), run(" and the "), run("toothpick", prop("Toothpick"))));
});

onEveryEditor("changes at the start, middle and end leave marks on unchanged words", async (t, open) => {
  const line = [...keyed(run("wide", bold), run(" "), run("shutter", { ...note("c1"), ...link("s") }), run(" by the "),
    run("desk", prop("Desk")), run(" at dawn"))];
  const name = "wide shutter by the desk at dawn";
  const unchanged = [run(" "), run("shutter", { ...note("c1"), ...link("s") }), run(" by the "), run("desk", prop("Desk"))];
  await renamed(open, line, name, "tight shutter by the desk at dawn", keyed(run("tight", bold), ...unchanged, run(" at dawn")));
  await renamed(open, line, name, "wide shutter by my desk at dawn",
    keyed(run("wide", bold), run(" "), run("shutter", { ...note("c1"), ...link("s") }), run(" by my "), run("desk", prop("Desk")), run(" at dawn")));
  await renamed(open, line, name, "wide shutter by the desk at dusk", keyed(run("wide", bold), ...unchanged, run(" at dusk")));
});

onEveryEditor("changed words keep their first letter's tag, comment, link and bold", async (t, open) => {
  for (const marks of [prop("Lamp"), note("c2"), link("l"), bold]) {
    await renamed(open, keyed(run("the "), run("lamp", marks), run(" here")), "the lamp here", "the torch here",
      keyed(run("the "), run("torch", marks), run(" here")));
  }
});

onEveryEditor("a letter typed inside a tagged word stays in the tag", async (t, open) => {
  await renamed(open, keyed(run("a "), run("tothpick", prop("Pick"))), "a tothpick", "a toothpick",
    keyed(run("a "), run("toothpick", prop("Pick"))));
});

onEveryEditor("several places change at once and the words between them keep their marks", async (t, open) => {
  await renamed(open, marked("shutter", "toothpick"), "shutter and the toothpick", "Shutter and one toothpick",
    keyed(run("Shutter", note("c1")), run(" and one "), run("toothpick", prop("Toothpick"))));
});

onEveryEditor("a word added or removed, including a repeated one, changes only that word", async (t, open) => {
  await renamed(open, marked("shutter", "toothpick"), "shutter and the toothpick", "shutter and the red toothpick",
    keyed(run("shutter", note("c1")), run(" and the red "), run("toothpick", prop("Toothpick"))));
  await renamed(open, marked("shutter", "toothpick"), "shutter and the toothpick", "shutter and toothpick",
    keyed(run("shutter", note("c1")), run(" and "), run("toothpick", prop("Toothpick"))));
  const once = keyed(run("the", prop("The")), run(" "), run("end", note("c1")));
  const twice = keyed(run("the", prop("The")), run(" the "), run("end", note("c1")));
  await renamed(open, twice, "the the end", "the end", once);
  await renamed(open, once, "the end", "the the end", twice);
});

onEveryEditor("a key or a typed marker in the middle of a line leaves the words before it", async (t, open) => {
  const lead = [run("Rain", { ...note("c3"), ...bold }), run(" / ")];
  await renamed(open, [...lead, ...keyed(run("gulls "), run("over", link("o")))], "gulls over", "terns over",
    [...lead, ...keyed(run("terns "), run("over", link("o")))]);
  for (const before of [[], lead]) {
    await renamed(open, [...before, run("B-roll:", note("c4")), run(" "), run("gulls ", prop("Gulls")), run("over", link("o"))],
      "gulls over", "gulls Over",
      [...before, { ...KEY, marks: note("c4") }, run(" "), run("gulls ", prop("Gulls")), run("Over", link("o"))]);
  }
});

onEveryEditor("a person chip inside the name stays, with its comment", async (t, open) => {
  const line = keyed(run("Interview with "), CHIP, run(" outside"));
  const was = "Interview with  outside";
  await renamed(open, line, was, "Interview outside", keyed(run("Interview "), CHIP, run("outside")));
  await renamed(open, line, was, "Interview-only", keyed(run("Interview-only"), CHIP));
  await renamed(open, line, was, "Interview-inside", keyed(run("Interview-in"), CHIP, run("side")));
  await renamed(open, line, was, "Interview near  outside", keyed(run("Interview near "), CHIP, run(" outside")));
  await renamed(open, line, was, "Interview with  indoors", keyed(run("Interview with "), CHIP, run(" indoors")));
});

onEveryEditor("a person chip inside a typed marker stays", async (t, open) => {
  await renamed(open, [run("B-roll"), CHIP, run(": gulls")], "gulls", "Gulls", [KEY, CHIP, run(" Gulls")]);
});

onEveryEditor("two changes inside a second key's label are written as one", async (t, open) => {
  const line = keyed(run("gulls "), { ...KEY, id: "bs2" }, run(" pier"));
  await renamed(open, line, "gulls B-roll: pier", "gulls C-roll; pier", keyed(run("gulls C-roll; pier")));
}, ["old engine"]);

onEveryEditor("a co-writer's typing in the renamed line survives the rename", async (t, open) => {
  const line = marked("shutter", "toothpick");
  await open(line, "shutter and the toothpick");
  hook.nativePeer.hold();
  const end = projection(line).length;
  assert.equal(hook.nativePeer.replaceHtml({ beat: "r1", cell: "visual" }, end, end, " now").kind, "written");
  await rename("Shutter and the toothpick");
  hook.nativePeer.deliver();
  await settled();
  const expected = html(around([...marked("Shutter", "toothpick"), run(" now")]));
  assert.equal(visual(), expected);
  assert.equal(stored(hook.read().peer.rows[0].visualText), expected);
  await press(false);
  assert.equal(visual(), html(around([...line, run(" now")])), "undo takes only the rename");
}, ["shared Format 4"]);
