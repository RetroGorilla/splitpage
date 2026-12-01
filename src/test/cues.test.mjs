import "./_production-tags-started.mjs";
import "./_dom.mjs";
import { text as portText } from "../bootstrap/wiring/ports/text.ts";
import "./_export-services-started.mjs";
import "./_preferences-started.mjs";
import { liveDoc, liveWithAssets } from "./_export-now.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { rowSeconds } from "../core/production/timing.ts";
import { productionReaders } from "../bootstrap/document-ports.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { mergeStates } from "../bootstrap/wiring/document-merge.ts";
import "./_merge-started.mjs";
import { sanitizeHtml } from "../bootstrap/richtext.ts";
import { breakLine, deleteRange, insertText } from "../core/text/edits.ts";
import { cellLength, normalizeCell } from "../core/text/runs.ts";
import { cueShortcut, cuesInCell, editCues, flattenCues, importCues, withoutCues } from "../core/text/cues.ts";
import { fromHtml } from "../bootstrap/richtext.ts";
import { mergeCells } from "../core/merge/cells.ts";
import { spokenText, toDocxRuns, toMarkdown, toPlainText } from "../core/text/projections.ts";
import { toHtml } from "../core/text/html.ts";
import { mountProductionTagsFeature as initTags } from "../bootstrap/wiring/production-tags.ts";
import { healTagRegistry, tagsInField } from "../features/tags/production-tags.ts";

import { removeTag, renameTag } from "../application/commands/production-actions.ts";
import { runDocumentEdit, sessionStamps, readSession, currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { retagRewrites as planRetagRewrites, retagMentions as countRetagMentions } from "../application/commands/tag-rewrites.ts";

const retagText = portText;
const retagRewrites = (tags, toName) => planRetagRewrites(retagText, tags, toName);
const retagMentions = (doc, tags) => countRetagMentions(retagText, doc, tags);
import { productionIndex } from "../application/production/index-owner.ts";
import { zipRead } from "../adapters/formats/zip.ts";
import { audioDirectionsHtml, buildDocx, buildNarrationText } from "../adapters/formats/docx.ts";
import { prompterBeatHtml, trimPrompterCell } from "../features/prompter/prompter.ts";
import { loadTestDocument } from "./_document.mjs";

initTags();

const T = (text, marks) => ({ text, marks: marks || {} });
const C = (text, marks) => ({ text, marks: Object.assign({ cue: true }, marks || {}) });
const CUE = (inner) => `<span class="audio-cue">${inner}</span>`;

function withState(s, fn) {
  const was = currentDocument();
  loadTestDocument(s);
  try { return fn(s); } finally { loadTestDocument(was); }
}

function cueDoc() {
  return migrateRows({ schema: 2, title: "Cues", wordsPerMinute: 150, rows: [
    { id: "r1", visualText: "Kitchen", audioText: "Welcome back.<br>" + CUE("SFX: door slam") + "<br>Today, the kettle." },
    { id: "r2", visualText: "", audioText: CUE("Music: upbeat intro") }
  ] });
}

test("stored as a span round the whole line, read back as the cue mark, a fixed point of the sanitiser", () => {
  const html = "Hello.<br>" + CUE("SFX: door slam") + "<br>On.";
  const cell = fromHtml(html);
  assert.deepEqual(cell, [T("Hello.\n"), C("SFX: door slam"), T("\nOn.")]);
  assert.equal(toHtml(cell), html);
  assert.equal(sanitizeHtml(html), html);
  assert.deepEqual(fromHtml(toHtml(cell)), normalizeCell(cell));
  assert.equal(sanitizeHtml('<span class="audio-cue x" style="color:red" onclick="x()">SFX: a</span>'), CUE("SFX: a"));
});

test("the mark covers whole lines that start with the keyword, and only those", () => {
  assert.deepEqual(normalizeCell([C("SFX:"), T(" door")]), [C("SFX: door")]);
  assert.deepEqual(normalizeCell([C("SFX: a\nb")]), [C("SFX: a"), T("\nb")]);
  assert.deepEqual(normalizeCell([C("door slam")]), [T("door slam")]);
  assert.deepEqual(normalizeCell([T("x "), C("SFX: a")]), [T("x SFX: a")]);
  assert.deepEqual(normalizeCell([C("  music : theme")]), [C("  music : theme")]);
  const cell = [C("SFX: "), C("door", { b: true, cmt: ["c1"] })];
  assert.equal(toHtml(cell), CUE('SFX: <span class="cmt-anchor" data-cmt="c1"><strong>door</strong></span>'));
});

test("typing the colon after SFX or Music at a line's start makes the line a cue", () => {
  const cell = fromHtml("Hello.<br>SFX:");
  const got = cueShortcut(cell, cellLength(cell));
  assert.equal(toHtml(got), "Hello.<br>" + CUE("SFX:"));
  const more = insertText(got, cellLength(got), " door slam");
  assert.equal(toHtml(more), "Hello.<br>" + CUE("SFX: door slam"));
  const br = breakLine(more, cellLength(more), cellLength(more));
  const next = insertText(br.cell, br.pos, "Next.");
  assert.equal(toHtml(next), "Hello.<br>" + CUE("SFX: door slam") + "<br>Next.<br>");
  const mid = fromHtml("music: big theme");
  assert.equal(toHtml(cueShortcut(mid, 6)), CUE("music: big theme"));
  assert.equal(toHtml(cueShortcut(fromHtml("  Sfx:"), 6)), CUE("  Sfx:"));
});

test("mid-sentence, other words, or already a cue: nothing", () => {
  assert.equal(cueShortcut(fromHtml("Cue the SFX:"), 12), null);
  assert.equal(cueShortcut(fromHtml("VFX:"), 4), null);
  assert.equal(cueShortcut(fromHtml("SFXs:"), 5), null);
  assert.equal(cueShortcut(fromHtml("SFX"), 3), null, "no colon typed");
  assert.equal(cueShortcut(fromHtml(CUE("SFX: a")), 4), null);
});

test("readers: plain text keeps it as a line, the words said leave it out", () => {
  const cell = fromHtml("Welcome back.<br>" + CUE("SFX: door slam") + "<br>Today.");
  assert.equal(toPlainText(cell), "Welcome back.\nSFX: door slam\nToday.");
  assert.equal(spokenText(cell), "Welcome back.\nToday.");
  assert.equal(toPlainText(cell, { cues: "omit" }), "Welcome back.\nToday.");
  assert.equal(toHtml(withoutCues(fromHtml(CUE("Music: a") + "<br>Hi"))), "Hi");
  assert.equal(toHtml(withoutCues(fromHtml("Hi<br>" + CUE("Music: a")))), "Hi");
  assert.equal(toHtml(withoutCues(fromHtml(CUE("Music: a")))), "");
  assert.deepEqual(cuesInCell(cell), [{ kind: "sfx", name: "door slam", text: "SFX: door slam" }]);
});

test("Markdown sets it in italics on its own line; Word runs carry cue", () => {
  const cell = fromHtml("Hi.<br>" + CUE("SFX: door") + "<br>On.");
  assert.equal(toMarkdown(cell), "Hi.\n*SFX: door*\nOn.");
  const runs = toDocxRuns(cell);
  assert.deepEqual(runs.map((r) => [r.text, !!r.cue]), [["Hi.", false], ["\n", false], ["SFX: door", true], ["\n", false], ["On.", false]]);
});

test("coming in: a line starting SFX: or Music: in the Audio column becomes one; mid-line it does not", () => {
  assert.equal(toHtml(importCues(fromHtml("a<br>sfx: boom<br>b SFX: x"))), "a<br>" + CUE("sfx: boom") + "<br>b SFX: x");
  assert.equal(audioDirectionsHtml("Hi<br>Music: theme"), "Hi<br>" + CUE("Music: theme"));
  assert.equal(audioDirectionsHtml("Nothing here"), "Nothing here");
});

test("coming in: SFX: or Music: inside a stage direction never starts a cue, so the words after it stay spoken", () => {
  const dir = (inner) => `<span class="stage-dir">${inner}</span>`;
  assert.equal(audioDirectionsHtml("((SFX: tap)) Hello audience."), dir("SFX: tap") + " Hello audience.");
  assert.equal(audioDirectionsHtml("Hi<br>  ((Music: sting)) On we go.<br>SFX: boom"),
    "Hi<br>  " + dir("Music: sting") + " On we go.<br>" + CUE("SFX: boom"));
  assert.equal(audioDirectionsHtml(dir("SFX: tap") + " Hello."), dir("SFX: tap") + " Hello.");
  assert.equal(audioDirectionsHtml("SFX: boom ((loud))"), CUE("SFX: boom " + dir("loud")));
  const cell = fromHtml(audioDirectionsHtml("((SFX: tap)) Hello audience."));
  assert.deepEqual(cuesInCell(cell), []);
  assert.equal(spokenText(cell), "Hello audience.");
});

test("coming in: a direction holding only the SFX: label still starts the cue, as the editor counts it", () => {
  const dir = (inner) => `<span class="stage-dir">${inner}</span>`;
  assert.equal(audioDirectionsHtml("((SFX:)) door slam"), CUE(dir("SFX:") + " door slam"));
  assert.equal(audioDirectionsHtml(dir("SFX:") + " door slam"), CUE(dir("SFX:") + " door slam"));
  assert.deepEqual(cuesInCell(fromHtml(audioDirectionsHtml(dir("SFX:") + " door slam"))).map((c) => c.name), ["door slam"]);
  assert.equal(audioDirectionsHtml("((SFX: door)) slam"), dir("SFX: door") + " slam");
});

test("coming in: a direction on the leading space alone does not stop a plain SFX: line being a cue", () => {
  const nbsp = String.fromCharCode(0xa0);
  const cell = fromHtml(audioDirectionsHtml(`<span class="stage-dir">${nbsp}</span>SFX: boom`));
  assert.deepEqual(cuesInCell(cell).map((c) => c.name), ["boom"]);
  assert.equal(spokenText(cell), "");
});

test("the Visual column has none: a pasted one is its words", () => {
  assert.deepEqual(flattenCues(fromHtml(CUE("SFX: a"))), [T("SFX: a")]);
});

test("merge: a cue made on one side and words changed on the other both land", () => {
  const base = "Hi.<br>SFX: door<br>On.";
  const mine = "Hi.<br>" + CUE("SFX: door") + "<br>On.";
  const got = mergeCells(fromHtml(base), fromHtml(mine), fromHtml("Hi there.<br>SFX: door<br>On."));
  assert.equal(got.conflict, false);
  assert.equal(toHtml(got.cell), "Hi there.<br>" + CUE("SFX: door") + "<br>On.");
  const longer = mergeCells(fromHtml(base), fromHtml(mine), fromHtml("Hi.<br>SFX: door slam<br>On."));
  assert.equal(toHtml(longer.cell), "Hi.<br>" + CUE("SFX: door slam") + "<br>On.");
});

test("mergeStates carries a cue through the document merge", () => {
  const doc = (audio) => migrateRows({ schema: 2, title: "M", docId: "d" + "a".repeat(32), rows: [{ id: "r1", audioText: audio, visualText: "" }] });
  const base = doc("Hello.<br>SFX: door<br>More words");
  const mine = doc("Hello.<br>" + CUE("SFX: door") + "<br>More words");
  const theirs = doc("Hello.<br>SFX: door<br>Even more words");
  const out = mergeStates(base, mine, theirs).merged;
  assert.equal(out.rows[0].audioText, "Hello.<br>" + CUE("SFX: door") + "<br>Even more words");
  assert.equal(out.comments.length, 0, "no conflict card");
});

test("the teleprompter never shows one, and voice follow has no word of it", () => {
  const cell = trimPrompterCell(withoutCues(fromHtml("Hello.<br>" + CUE("SFX: door slam") + "<br>World.")));
  const view = prompterBeatHtml(cell);
  assert.equal(view.words, 2);
  assert.ok(!view.html.includes("door") && !view.html.includes("audio-cue"));
});

test("read time: a cue takes none", () => {
  const TEN = "one two three four five six seven eight nine ten";
  const s = migrateRows({ schema: 2, title: "R", wordsPerMinute: 150, rows: [
    { id: "r1", audioText: TEN },
    { id: "r2", audioText: TEN + "<br>" + CUE("SFX: a long and winding rumble of thunder over the hills") }
  ] });
  withState(s, () => {
    assert.equal(productionReaders.wordCount(s.rows[1].audioText), 10);
    assert.equal(rowSeconds(s.rows[0], s, productionReaders), rowSeconds(s.rows[1], s, productionReaders));
  });
});

test("the Production panel lists it under Music/SFX, with the tags of the same name, tracked by the registry", () => {
  const s = cueDoc();
  s.rows[0].visualText = 'Kitchen <span class="tag-anchor" data-tag-cat="sound" data-tag-name="door slam" contenteditable="false">door slam</span>';
  withState(s, () => {
    healTagRegistry();
    const sound = productionIndex().entries(currentDocument()).filter((e) => e.cat.id === "sound");
    assert.deepEqual(sound.map((e) => [e.name, e.mentions.length]).sort(), [["door slam", 2], ["upbeat intro", 1]]);
    assert.ok(s.productionTags.some((t) => t.cat === "sound" && t.name === "upbeat intro" && t.status === "needed"));
    assert.deepEqual(tagsInField(CUE("SFX:")), []);
  });
});

test("an edited cue keeps its item: renamed in place with its status, no entry left per wording", () => {
  const s = cueDoc();
  s.rows.push({ id: "r3", visualText: "", audioText: "", status: "todo" });
  const sound = () => s.productionTags.filter((t) => t.cat === "sound").map((t) => t.name + "/" + t.status).sort();
  withState(s, () => {
    healTagRegistry();
    s.rows[2].audioText = CUE("Music: slow");
    healTagRegistry();
    s.rows[2].audioText = CUE("Music: slow piano");
    healTagRegistry();
    s.rows[2].audioText = CUE("Music: slow piano intro");
    healTagRegistry();
    assert.deepEqual(sound(), ["door slam/needed", "slow piano intro/needed", "upbeat intro/needed"]);
    const id = s.productionTags.find((t) => t.name === "slow piano intro").id;
    s.productionTags.find((t) => t.name === "slow piano intro").status = "have";
    s.productionTags.find((t) => t.name === "slow piano intro").notes = "the Rhodes take";
    s.rows[2].audioText = CUE("Music: slow piano intros");
    healTagRegistry();
    assert.deepEqual(sound(), ["door slam/needed", "slow piano intros/have", "upbeat intro/needed"]);
    const e = s.productionTags.find((t) => t.name === "slow piano intros");
    assert.equal(e.id, id, "the same entry");
    assert.equal(e.notes, "the Rhodes take");
    assert.deepEqual(productionIndex().entries(currentDocument()).filter((x) => x.cat.id === "sound").map((x) => [x.name, x.orphaned]).sort(),
      [["door slam", false], ["slow piano intros", false], ["upbeat intro", false]]);
  });
});

test("an edited cue leaves the item alone while its old name is still in the script, or the new one is tracked", () => {
  const s = cueDoc();
  s.rows[1].audioText = CUE("SFX: door slam");
  withState(s, () => {
    healTagRegistry();
    s.productionTags.find((t) => t.name === "door slam").status = "have";
    s.rows[1].audioText = CUE("SFX: door slams");
    healTagRegistry();
    assert.deepEqual(s.productionTags.filter((t) => t.cat === "sound").map((t) => t.name + "/" + t.status).sort(),
      ["door slam/have", "door slams/needed", "upbeat intro/needed"]);
  });
  const v = cueDoc();
  v.rows[0].visualText = 'Kitchen <span class="tag-anchor" data-tag-cat="sound" data-tag-name="door slam" contenteditable="false">door slam</span>';
  withState(v, () => {
    healTagRegistry();
    v.rows[0].audioText = "Welcome back.<br>" + CUE("SFX: door bang");
    healTagRegistry();
    assert.deepEqual(v.productionTags.filter((t) => t.cat === "sound").map((t) => t.name).sort(),
      ["door bang", "door slam", "upbeat intro"]);
  });
  const t = cueDoc();
  withState(t, () => {
    healTagRegistry();
    t.rows[1].audioText = CUE("Music: door slam");
    t.rows[0].audioText = "Welcome back.";
    healTagRegistry();
    t.rows[0].audioText = "Welcome back.<br>" + CUE("SFX: upbeat intro");
    healTagRegistry();
    assert.deepEqual(t.productionTags.filter((x) => x.cat === "sound").map((x) => x.name).sort(), ["door slam", "upbeat intro"]);
  });
});

function twoCueDoc() {
  return migrateRows({ schema: 2, title: "Two cues", wordsPerMinute: 150, rows: [
    { id: "r1", visualText: "", audioText: CUE("SFX: door slam") + "<br>Then.<br>" + CUE("SFX: kettle whistle") },
    { id: "r2", visualText: "", audioText: CUE("Music: theme") }
  ] });
}
const soundItems = (s) => s.productionTags.filter((t) => t.cat === "sound").map((t) => t.name + "/" + t.status).sort();

test("one cue deleted and another edited in the same cell: the edited one keeps its item, with its status, notes and id (#282)", () => {
  for (const [label, edited, keep, gone, newName] of [
    ["the first deleted, the second edited", "Then.<br>" + CUE("SFX: kettle whistling"), "kettle whistle", "door slam", "kettle whistling"],
    ["the first edited, the second deleted", CUE("SFX: door slams") + "<br>Then.", "door slam", "kettle whistle", "door slams"]
  ]) {
    const s = twoCueDoc();
    withState(s, () => {
      healTagRegistry();
      const kept = s.productionTags.find((t) => t.name === keep);
      Object.assign(kept, { status: "have", notes: "the good take" });
      s.productionTags.find((t) => t.name === gone).status = "ordered";
      s.rows[0].audioText = edited;
      healTagRegistry();
      assert.deepEqual(soundItems(s), [gone + "/ordered", newName + "/have", "theme/needed"].sort(), label);
      const e = s.productionTags.find((t) => t.name === newName);
      assert.equal(e.id, kept.id, label + ": the same entry");
      assert.equal(e.notes, "the good take", label);
      assert.deepEqual(productionIndex().entries(currentDocument()).filter((x) => x.orphaned).map((x) => x.name), [gone], label);
    });
  }
});

test("both cues in a cell edited at once: each keeps its own item, by its line", () => {
  const s = twoCueDoc();
  withState(s, () => {
    healTagRegistry();
    s.productionTags.find((t) => t.name === "door slam").status = "have";
    s.rows[0].audioText = CUE("SFX: door slams") + "<br>Then.<br>" + CUE("SFX: kettle whistles");
    healTagRegistry();
    assert.deepEqual(soundItems(s), ["door slams/have", "kettle whistles/needed", "theme/needed"]);
  });
});

test("renaming the item rewrites the cue's words; removing it makes the line plain words", () => {
  const s = cueDoc();
  withState(s, () => {
    healTagRegistry();
    renameTag("sound", "upbeat intro", "Main theme", { run: runDocumentEdit, rewrites: retagRewrites, stamps: sessionStamps });
    assert.equal(s.rows[1].audioText, CUE("Music: Main theme"));
    assert.equal(removeTag("sound", "door slam", { run: runDocumentEdit, read: readSession, mentions: retagMentions, rewrites: retagRewrites, stamps: sessionStamps }), 1);
    assert.equal(s.rows[0].audioText, "Welcome back.<br>SFX: door slam<br>Today, the kettle.");
  });
  assert.equal(toHtml(editCues(fromHtml(CUE("Music:theme")), () => true, "Big theme")), CUE("Music: Big theme"));
});

test("a tag or a direction on a cue line is not part of its name, and a rename leaves both", () => {
  const tag = (cat, name) => `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="${name}" contenteditable="false">${name}</span>`;
  const dir = (t) => `<span class="stage-dir">${t}</span>`;
  const line = CUE("SFX: door " + tag("prop", "slam") + " " + dir("loud"));
  assert.deepEqual(cuesInCell(fromHtml(line)).map((c) => c.name), ["door"]);
  const renamed = toHtml(editCues(fromHtml(line), (n) => n === "door", "door bang"));
  assert.equal(renamed, CUE("SFX: door bang " + tag("prop", "slam") + " " + dir("loud")));
  assert.deepEqual(cuesInCell(fromHtml(renamed)).map((c) => c.name), ["door bang"]);

  const split = CUE("SFX: big " + tag("prop", "slam") + " door");
  assert.deepEqual(cuesInCell(fromHtml(split)).map((c) => c.name), ["big door"]);
  assert.equal(toHtml(editCues(fromHtml(split), () => true, "huge door")), CUE("SFX: huge door " + tag("prop", "slam")));

  const allTag = CUE("Music: " + tag("sound", "intro sting"));
  assert.deepEqual(cuesInCell(fromHtml(allTag)).map((c) => c.name), [""]);
  assert.deepEqual(tagsInField(allTag).map((t) => [t.catId, t.name]), [["sound", "intro sting"]]);
  assert.equal(toHtml(editCues(fromHtml(allTag), () => true, "x")), allTag);
});

test("narration export leaves cues out, directions or not", () => {
  withState(cueDoc(), () => {
    assert.equal(buildNarrationText(liveDoc(), { directions: true }), "Cues\n\nWelcome back.\nToday, the kettle.\n");
    assert.equal(buildNarrationText(liveDoc(), { directions: false }), "Cues\n\nWelcome back.\nToday, the kettle.\n");
  });
});

test("the script .docx writes a cue in its own style, small and in the Music/SFX colour", async () => {
  const bytes = await withState(cueDoc(), () => buildDocx(...liveWithAssets()));
  const zip = await zipRead(bytes.buffer ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) : bytes);
  const xml = new TextDecoder().decode(await zip.get("word/document.xml"));
  assert.match(xml, /<w:rStyle w:val="SplitpageCue"\/><w:color w:val="AB413E"\/><w:sz w:val="18"\/><\/w:rPr><w:t xml:space="preserve">SFX: door slam<\/w:t>/);
  const styles = new TextDecoder().decode(await zip.get("word/styles.xml"));
  assert.ok(styles.includes('w:styleId="SplitpageCue"'));
});

test("migrateRows keeps a cue as it is, and deleting its keyword ends it", () => {
  const s = cueDoc();
  assert.equal(s.rows[0].audioText, "Welcome back.<br>" + CUE("SFX: door slam") + "<br>Today, the kettle.");
  assert.deepEqual(migrateRows(JSON.parse(JSON.stringify(s))).rows[0].audioText, s.rows[0].audioText);
  const cell = fromHtml(CUE("SFX: door slam"));
  assert.equal(toHtml(deleteRange(cell, 0, 4)), " door slam");
});
