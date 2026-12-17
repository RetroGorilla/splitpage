import test from "node:test";
import assert from "node:assert/strict";
import type { TagCategoryId, TagStatusId } from "../../../src/core/document/tags.ts";
import type { BrollEntry } from "../../../src/core/production/broll.ts";
import { overviewHeading, overviewSummary, productionOverview } from "../../../src/features/tags/overview-model.ts";
import type { OverviewItemInput, OverviewScriptInput, OverviewShotInput } from "../../../src/features/tags/overview-model.ts";
import { createProductionSheetViews } from "../../../src/features/tags/sheet.ts";
import { click, sheetFixture } from "./sheet-support.ts";

function item(cat: TagCategoryId, name: string, status: TagStatusId, owner = "", rows: readonly string[] = []): OverviewItemInput {
  return { key: cat + " " + name.toLowerCase(), name, cat: { id: cat }, status, owner, mentions: rows.map(rowId => ({ rowId })) };
}

function shot(id: string, name: string, status: "unshot" | "shot"): OverviewShotInput {
  return { id, name, desc: "", status };
}

const SCRIPT: OverviewScriptInput = {
  rows: [{ id: "a1", status: "shot" }, { id: "a2", status: "shot" }, { id: "a3", status: "todo" }, { id: "b1" }, { id: "c1" }],
  people: [{ id: "p1", name: "Jordan Sato" }, { id: "p2", name: "Ada Brenner" }],
  scenes: [{ start: 0, end: 3 }, { start: 3, end: 4 }, { start: 4, end: 5 }],
  beatNumber: rowId => ({ a1: "A.1", a2: "A.2", a3: "A.3", b1: "B.1", c1: "C.1" } as Record<string, string>)[rowId] ?? ""
};

const ITEMS: readonly OverviewItemInput[] = [
  item("prop", "Fishing nets", "have", "p1", ["a2", "a3"]),
  item("prop", "Kettle", "sourcing", "", ["b1"]),
  item("prop", "Brass thimble", "needed", "", ["c1"]),
  item("prop", "Old tide ledger", "needed", "p2", ["a3"]),
  item("prop", "Enamel mugs", "needed", "p2", ["b1"]),
  item("prop", "Spare rope", "returned", "", ["a1"]),
  item("location", "Harbour wall", "have", "p1", ["a1", "a2", "a3"]),
  item("location", "Mara's kitchen", "needed", "", ["c1"]),
  item("cast", "Mara Quist", "have", "p2", ["a3", "c1"]),
  item("gear", "Gimbal", "needed", "gone", ["a3"]),
  item("gear", "Tripod", "have", "p1", ["a1", "b1"])
];

test("the overview counts what is left to prep, filmed beats and the scenes the items touch", () => {
  const model = productionOverview(ITEMS, [shot("s1", "gulls", "shot"), shot("s2", "rope", "unshot")], SCRIPT);
  assert.equal(model.empty, false);
  assert.equal(model.toPrep, 6);
  assert.deepEqual([model.filmed, model.beats, model.items, model.scenes], [2, 5, 11, 3]);
  assert.equal(overviewHeading(model), "6 things still to prep");
  assert.equal(overviewSummary(model), "2 of 5 beats filmed · 11 items across 3 scenes");
});

test("each on-set category and B-roll gets a row with its track, its next three open items and a tab to open", () => {
  const model = productionOverview(ITEMS, [shot("s1", "gulls", "shot"), shot("s2", "rope", "unshot"), shot("s3", "steam", "unshot"),
    shot("s4", "", "unshot"), shot("s5", "sign", "unshot")], SCRIPT);
  assert.deepEqual(model.rows.map(row => [row.id, row.label, row.total, row.view]),
    [["prop", "Props", 6, "items"], ["location", "Locations", 2, "shoot"], ["cast", "Cast", 1, "items"], ["gear", "Gear", 2, "packing"], ["broll", "B-roll", 5, "broll"]]);
  const props = model.rows[0];
  assert.deepEqual(props?.segments.map(seg => [seg.id, seg.count]), [["needed", 3], ["sourcing", 1], ["have", 1], ["returned", 1]]);
  assert.deepEqual(props?.next.map(next => [next.name, next.status]), [["Kettle", "sourcing"], ["Brass thimble", "needed"], ["Old tide ledger", "needed"]]);
  assert.equal(props?.more, 1);
  assert.deepEqual(model.rows[2]?.next, []);
  const broll = model.rows[4];
  assert.deepEqual(broll?.segments.map(seg => [seg.id, seg.count]), [["tofilm", 4], ["filmed", 1]]);
  assert.deepEqual(broll?.next.map(next => [next.key, next.name, next.status]), [["s2", "rope", "tofilm"], ["s3", "steam", "tofilm"], ["s4", "Untitled shot", "tofilm"]]);
  assert.equal(broll?.more, 1);
});

test("needs attention lists unowned open items, unsorted locations and gear missing for the next unfilmed beat", () => {
  const model = productionOverview(ITEMS, [], SCRIPT);
  assert.deepEqual(model.attention.map(entry => [entry.kind, entry.title, entry.detail, entry.view]), [
    ["owner", "4 items have nobody on them", "Kettle, Brass thimble, Mara's kitchen, Gimbal", "people"],
    ["location", "Mara's kitchen isn't sorted", "1 beat shoots there", "shoot"],
    ["gear", "Gimbal still needed for A.3", "the next unfilmed beat", "packing"]
  ]);
});

test("needs attention shows only the entries that apply and names more than one in a short list", () => {
  const ready = productionOverview([item("prop", "Hat", "have", "p1", ["a3"]), item("gear", "Drone", "needed", "p1", ["b1"])], [], SCRIPT);
  assert.deepEqual(ready.attention, []);
  const many = productionOverview([
    item("location", "Quay", "needed", "p1", ["a3"]), item("location", "Loft", "sourcing", "p1", ["b1"]),
    item("gear", "Gimbal", "needed", "p1", ["a3"]), item("gear", "Slider", "sourcing", "p2", ["a3"])
  ], [], SCRIPT);
  assert.deepEqual(many.attention.map(entry => [entry.title, entry.detail]), [
    ["2 locations aren't sorted", "Quay, Loft"],
    ["2 gear items still needed for A.3", "Gimbal, Slider · the next unfilmed beat"]
  ]);
  const allFilmed = productionOverview([item("gear", "Gimbal", "needed", "p1", ["a1"])], [], { ...SCRIPT, rows: [{ id: "a1", status: "shot" }] });
  assert.deepEqual(allFilmed.attention, []);
});

test("an unsorted location no longer in the script links to Items, since the Shoot tab leaves it out", () => {
  const gone = { ...item("location", "Beach", "needed", "p1"), orphaned: true };
  const alone = productionOverview([gone], [], SCRIPT);
  assert.deepEqual(alone.attention.map(entry => [entry.title, entry.view, entry.viewLabel]), [["Beach isn't sorted", "items", "Items"]]);
  const mixed = productionOverview([gone, item("location", "Quay", "needed", "p1", ["a3"])], [], SCRIPT);
  assert.deepEqual(mixed.attention.map(entry => [entry.title, entry.view]), [["2 locations aren't sorted", "items"]]);
  const inScript = productionOverview([item("location", "Quay", "needed", "p1", ["a3"])], [], SCRIPT);
  assert.deepEqual(inScript.attention.map(entry => entry.view), ["shoot"]);
});

test("the crew lists every person's load and a Nobody line for items without a known owner", () => {
  const model = productionOverview(ITEMS, [], SCRIPT);
  assert.deepEqual(model.crew.map(line => [line.personId, line.name, line.items, line.toPrep]), [
    ["p1", "Jordan Sato", 3, 0], ["p2", "Ada Brenner", 3, 2], [null, "Nobody", 5, 4]
  ]);
  const owned = productionOverview([item("prop", "Hat", "needed", "p1")], [], SCRIPT);
  assert.deepEqual(owned.crew.map(line => line.name), ["Jordan Sato", "Ada Brenner"]);
});

test("the overview is empty only with no on-set items and no B-roll shots", () => {
  const empty = productionOverview([], [], SCRIPT);
  assert.equal(empty.empty, true);
  assert.equal(overviewHeading(empty), "Nothing tracked yet");
  assert.equal(productionOverview([], [shot("s1", "gulls", "unshot")], SCRIPT).empty, false);
  const done = productionOverview([item("prop", "Hat", "have", "p1", ["a1"])], [], SCRIPT);
  assert.equal(done.empty, false);
  assert.equal(overviewHeading(done), "Nothing left to prep");
  assert.equal(overviewSummary(productionOverview([item("gear", "Case", "needed")], [], { ...SCRIPT, rows: [{ id: "a1" }] })),
    "0 of 1 beat filmed · 1 item");
});

function overviewView(h: ReturnType<typeof sheetFixture>) {
  const set = createProductionSheetViews(h.ports);
  const view = set.views.find(candidate => candidate.id === "overview");
  if (!view) throw new Error("missing overview");
  return { set, view };
}

test("the Overview renders a row per category with tracks, chips and tab links that reach the shell", () => {
  const shots = [{ id: "bs1", name: "gulls over the nets", desc: "", status: "unshot" }] as unknown as BrollEntry[];
  const h = sheetFixture({ shots });
  const { set, view } = overviewView(h);
  assert.equal(view.printOnly, true);
  assert.equal(view.count, undefined);
  view.render(h.list, h.ctx);
  assert.equal(h.list.querySelector(".ov-head h2")?.textContent, "5 things still to prep");
  assert.equal(h.list.querySelector(".ov-head p")?.textContent, "1 of 4 beats filmed · 5 items across 1 scene");
  const rows = [...h.list.querySelectorAll<HTMLElement>("[data-ov-row]")];
  assert.deepEqual(rows.map(row => [row.dataset["ovRow"], row.querySelector(".ov-n")?.textContent, !!row.querySelector(".ov-track")]),
    [["prop", "1", true], ["location", "1", true], ["cast", "1", true], ["gear", "2", true], ["broll", "1", true]]);
  assert.equal(h.list.querySelector('[data-ov-row="gear"] .ov-track')?.getAttribute("aria-label"), "2 needed");
  assert.deepEqual([...h.list.querySelectorAll<HTMLElement>('[data-ov-row="gear"] [data-ov-open]')].map(chip => [chip.dataset["ovOpen"], chip.className]),
    [["gear drone", "ov-chip is-needed"], ["gear tripod", "ov-chip is-needed"]]);
  click(h.list.querySelector('[data-ov-row="location"] [data-ov-view]'));
  click(h.list.querySelector('[data-ov-open="gear drone"]'));
  click(h.list.querySelector('[data-ov-open="bs1"]'));
  click(h.list.querySelector("[data-ov-script]"));
  assert.deepEqual(h.calls, [["view", "shoot"], ["open-item", "gear drone"], ["open-item", "bs1"], ["script"]]);
  assert.deepEqual([...h.list.querySelectorAll<HTMLElement>("[data-ov-attention]")].map(li => [li.dataset["ovAttention"], li.querySelector(".ov-what")?.firstChild?.textContent]),
    [["owner", "4 items have nobody on them"], ["location", "Beach isn't sorted"]]);
  assert.deepEqual([...h.list.querySelectorAll(".ov-crew li")].map(li => li.textContent), ["AAda Crew1 item · 1 to prep", "?Nobody4 items · 4 to prep"]);
  set.dispose();
});

test("the empty Overview shows how to tag each category, a demo, and adds crew through the person writer", () => {
  const h = sheetFixture();
  h.document.replace({ ...h.doc, productionTags: [], rows: h.doc.rows.map(row => ({ ...row, visualText: "Plain" })), people: [] });
  const { set, view } = overviewView(h);
  view.render(h.list, h.ctx);
  assert.equal(h.list.querySelector(".ov-head h2")?.textContent, "Nothing tracked yet");
  assert.equal(h.list.querySelector(".ov-head .btn-accent")?.textContent, "Tag in the script");
  assert.equal(h.list.querySelectorAll(".ov-track").length, 0);
  assert.deepEqual([...h.list.querySelectorAll<HTMLElement>("[data-ov-row]")].map(row => row.querySelector(".ov-how")?.textContent), [
    "Wrap words in [ ] or type Prop: then Tab", "Wrap words in { } or type Loc: then Tab", "Wrap words in ^ ^ or type Cast: then Tab",
    "Wrap words in < > or type Gear: then Tab", "Start a Visual line with B-roll: and describe the shot"
  ]);
  assert.equal(h.list.querySelector('[data-ov-row="location"] .ov-chip.is-example')?.textContent, "harbour wall");
  assert.match(h.list.querySelector(".ov-demo")?.textContent ?? "", /Grab the \[gaffer tape\] in the \{kitchen\}\./);
  assert.equal(h.list.querySelector("[data-ov-attention]"), null);
  const field = h.list.querySelector<HTMLInputElement>("[data-ov-crew-form] input[name='name']");
  assert.ok(field);
  field.value = "  Jordan Sato ";
  const form = h.list.querySelector("[data-ov-crew-form]");
  form?.dispatchEvent(new (h.win as Window & typeof globalThis).Event("submit", { bubbles: true, cancelable: true }));
  assert.deepEqual(h.calls, [["person", "Jordan Sato"]]);
  assert.equal(h.shell.renders, 1);
  click(h.list.querySelector("[data-ov-script]"));
  assert.deepEqual(h.calls.at(-1), ["script"]);
  set.dispose();
});

test("with items, the crew Add opens the field, keeps the typed name across redraws and Cancel closes it", () => {
  const h = sheetFixture();
  const { set, view } = overviewView(h);
  const ctx = { ...h.ctx, render: () => { view.render(h.list, ctx); } };
  const rerender = ctx.render;
  view.render(h.list, ctx);
  assert.equal(h.list.querySelector("[data-ov-crew-form]"), null);
  click(h.list.querySelector('[data-ov-crew="start"]'));
  const field = h.list.querySelector<HTMLInputElement>("[data-ov-crew-form] input[name='name']");
  assert.ok(field);
  field.value = "Ada";
  rerender();
  assert.equal(h.list.querySelector<HTMLInputElement>("[data-ov-crew-form] input[name='name']"), field);
  assert.equal(h.list.querySelector('[data-ov-crew="start"]'), null);
  click(h.list.querySelector('[data-ov-crew="cancel"]'));
  assert.equal(h.list.querySelector("[data-ov-crew-form]"), null);
  assert.deepEqual(h.calls, []);
  set.dispose();
});

test("a crew name typed on the empty Overview stays open when someone else's first tag ends the empty state", () => {
  const h = sheetFixture();
  const full = h.doc;
  h.document.replace({ ...full, productionTags: [], rows: full.rows.map(row => ({ ...row, visualText: "Plain" })), people: [] });
  const { set, view } = overviewView(h);
  const ctx = { ...h.ctx, render: () => { view.render(h.list, ctx); } };
  view.render(h.list, ctx);
  const field = h.list.querySelector<HTMLInputElement>("[data-ov-crew-form] input[name='name']");
  assert.ok(field);
  field.value = "Jordan";
  h.document.edit(full);
  view.render(h.list, ctx);
  assert.notEqual(h.list.querySelector(".ov-head h2")?.textContent, "Nothing tracked yet");
  assert.equal(h.list.querySelector<HTMLInputElement>("[data-ov-crew-form] input[name='name']"), field);
  assert.equal(field.value, "Jordan");
  assert.ok(h.list.querySelector('[data-ov-crew="cancel"]'));
  click(h.list.querySelector('[data-ov-crew="cancel"]'));
  assert.equal(h.list.querySelector("[data-ov-crew-form]"), null);
  set.dispose();
});

test("an empty crew field on the empty Overview closes quietly when the first tag arrives", () => {
  const h = sheetFixture();
  const full = h.doc;
  h.document.replace({ ...full, productionTags: [], rows: full.rows.map(row => ({ ...row, visualText: "Plain" })), people: [] });
  const { set, view } = overviewView(h);
  view.render(h.list, h.ctx);
  assert.ok(h.list.querySelector("[data-ov-crew-form]"));
  h.document.edit(full);
  view.render(h.list, h.ctx);
  assert.equal(h.list.querySelector("[data-ov-crew-form]"), null);
  set.dispose();
});

test("a row for a category with nothing tagged shows how to tag it while the others show their tracks", () => {
  const h = sheetFixture();
  h.document.replace({ ...h.doc, productionTags: h.doc.productionTags.filter(tag => tag?.cat !== "cast"),
    rows: h.doc.rows.map(row => row.id === "r2" ? { ...row, visualText: "Plain" } : row) });
  const { set, view } = overviewView(h);
  view.render(h.list, h.ctx);
  const cast = h.list.querySelector<HTMLElement>('[data-ov-row="cast"]');
  assert.equal(cast?.classList.contains("is-empty"), true);
  assert.equal(cast?.querySelector(".ov-how")?.textContent, "Wrap words in ^ ^ or type Cast: then Tab");
  assert.ok(h.list.querySelector('[data-ov-row="prop"] .ov-track'));
  set.dispose();
});
