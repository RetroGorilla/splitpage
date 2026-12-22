import { test } from "node:test";
import assert from "node:assert/strict";
import { pastedTagRemovalNotice, pastedTagWords } from "../../../src/core/production/tag-rename.ts";
import type { PastedTagRemoval } from "../../../src/core/production/tag-rename.ts";
import type { RegistryList } from "../../../src/core/production/tags.ts";
import { normalizeCell } from "../../../src/core/text/runs.ts";
import type { Marks, Run } from "../../../src/core/text/runs.ts";
import { B, T, tag } from "./cells.ts";

const MUG: RegistryList = [{ id: "t_mug", cat: "prop", name: "blue mug", owner: "", notes: "", status: "needed" }];

function pasted(cell: readonly Run[], registry: RegistryList = MUG): readonly Run[] {
  return pastedTagWords(normalizeCell(cell), registry);
}

function nested(outer: string, inner: string, text: string, marks?: Marks): Run {
  return T(text, Object.assign({ tag: outer, innerTags: [inner] }, marks || {}));
}

test("a pasted mention that reads differently becomes the item's name", { timeout: 5000 }, () => {
  const out = pasted([T("Pick up the "), tag("prop", "blue mug", "cup"), T(".")]);
  assert.deepEqual(out, normalizeCell([T("Pick up the "), tag("prop", "blue mug"), T(".")]));
});

test("a pasted mention whose item this script lacks is written as the label's name", { timeout: 5000 }, () => {
  const out = pasted([T("Pick up the "), tag("prop", "blue mug", "cup"), T(".")], []);
  assert.deepEqual(out, normalizeCell([T("Pick up the "), tag("prop", "blue mug"), T(".")]));
});

test("a pasted mention is written in this script's spelling of the item", { timeout: 5000 }, () => {
  const lopez = pasted([tag("cast", "maya lopez", "she")], [{ id: "t_maya", cat: "cast", name: "Maya Lopez ", owner: "", notes: "", status: "needed" }]);
  assert.deepEqual(lopez, normalizeCell([tag("cast", "Maya Lopez")]));
  assert.deepEqual(pasted([tag("prop", "Blue Mug", "cup")]), normalizeCell([tag("prop", "blue mug")]));
});

test("a difference in letter case only is not a difference: the paste is left as it came", { timeout: 5000 }, () => {
  const cell = normalizeCell([tag("prop", "blue mug", "Blue Mug"), T(" and "), tag("prop", "Blue Mug", "BLUE  MUG")]);
  assert.equal(pastedTagWords(cell, MUG), cell);
});

test("Music/SFX and VFX mentions paste exactly as they came", { timeout: 5000 }, () => {
  const cell = normalizeCell([tag("sound", "rain", "drizzle"), T(" "), tag("vfx", "lens flare", "a glow")]);
  assert.equal(pastedTagWords(cell, [{ id: "t_rain", cat: "sound", name: "rain", owner: "", notes: "", status: "needed" }]), cell);
});

test("the new words take the first letter's formatting, and keep a link and a comment that covered the mention", { timeout: 5000 }, () => {
  const bold: Marks = { b: true, href: "https://example.com/", cmt: ["c1"] };
  const italic: Marks = { i: true, href: "https://example.com/", cmt: ["c1"] };
  const out = pasted([T("the "), tag("prop", "blue mug", "c", bold), tag("prop", "blue mug", "up", italic)]);
  assert.deepEqual(out, normalizeCell([T("the "), tag("prop", "blue mug", "blue mug", bold)]));
});

test("a pasted mention longer than 80 characters loses its tag and keeps its words; the rest of the paste is unchanged", { timeout: 5000 }, () => {
  const long = "the battered old enamel mug that sat on the windowsill of the kitchen every winter";
  assert.equal(Array.from(long).length, 82);
  const out = pasted([T("Pick up "), tag("prop", "blue mug", long, { b: true }), T(" and "), tag("prop", "blue mug", "cup")]);
  assert.deepEqual(out, normalizeCell([T("Pick up "), T(long, { b: true }), T(" and "), tag("prop", "blue mug")]));
  const eighty = long.slice(0, 80);
  assert.deepEqual(pasted([tag("prop", "blue mug", eighty)]), normalizeCell([tag("prop", "blue mug")]), "80 characters is still a name's length");
});

test("a pasted mention split by a card loses its tag on both sides and keeps every word and the card", { timeout: 5000 }, () => {
  const out = pasted([tag("prop", "blue mug", "old "), B("bs1"), tag("prop", "blue mug", " cup"), T(" then "), tag("prop", "blue mug", "cup")]);
  assert.deepEqual(out, normalizeCell([T("old "), B("bs1"), T(" cup then "), tag("prop", "blue mug")]));
});

test("a mention that already reads as its name pastes as it came, whatever card touches it", { timeout: 5000 }, () => {
  const maya: Run = { atom: "who", name: "Maya", text: "@Maya", marks: {} };
  const person = normalizeCell([tag("prop", "blue mug"), maya, tag("prop", "blue mug")]);
  assert.equal(pastedTagWords(person, MUG), person);
  const shots = normalizeCell([B("bs1"), tag("prop", "blue mug", "Blue Mug"), B("bs2")]);
  assert.equal(pastedTagWords(shots, MUG), shots);
});

test("a ruled mention inside a Music/SFX mention is rewritten and keeps the outer label", { timeout: 5000 }, () => {
  const out = pasted([nested("t:sound:rain on cup", "t:prop:blue mug", "cup")]);
  assert.deepEqual(out, normalizeCell([nested("t:sound:rain on cup", "t:prop:blue mug", "blue mug")]));
});

const KITCHEN: RegistryList = [
  { id: "t_kitchen", cat: "location", name: "Maya's kitchen", owner: "", notes: "", status: "needed" },
  { id: "t_maya", cat: "cast", name: "Maya", owner: "", notes: "", status: "needed" }
];
const MAYA = "t:cast:Maya", ROOM = "t:location:Maya's kitchen";

test("a ruled mention holding another ruled mention is written as its name, with the inner label on its words in that name", { timeout: 5000 }, () => {
  const named = normalizeCell([T("At "), nested(ROOM, MAYA, "Maya"), tag("location", "Maya's kitchen", "'s kitchen"), T(".")]);
  for (const [inner, rest] of [["Maya", "'s place"], ["she", "'s kitchen"], ["she", "'s place"]] as const) {
    const cell = [T("At "), nested(ROOM, MAYA, inner), tag("location", "Maya's kitchen", rest), T(".")];
    for (const registry of [KITCHEN, []]) assert.deepEqual(pasted(cell, registry), named, JSON.stringify([inner, rest, registry.length]));
  }
  const spelled = pasted([nested("t:location:maya's kitchen", "t:cast:maya", "she"), tag("location", "maya's kitchen", "'s place")], KITCHEN);
  assert.deepEqual(spelled, normalizeCell([nested(ROOM, MAYA, "Maya"), tag("location", "Maya's kitchen", "'s kitchen")]));
  assert.equal(pastedTagWords(named, KITCHEN), named);
});

test("three ruled labels inside each other each read their own name", { timeout: 5000 }, () => {
  const run = (text: string, ...stack: string[]): Run => T(text, { tag: stack[0] as string, innerTags: stack.slice(1) });
  const set = "t:prop:Maya's kitchen set";
  const out = pasted([run("she", set, ROOM, MAYA), run("'s place", set, ROOM), tag("prop", "Maya's kitchen set", " stuff")], KITCHEN);
  assert.deepEqual(out, normalizeCell([run("Maya", set, ROOM, MAYA), run("'s kitchen", set, ROOM), tag("prop", "Maya's kitchen set", " set")]));
});

test("a ruled mention whose name has no place for the ruled label inside it pastes as it came, both of them", { timeout: 5000 }, () => {
  for (const [name, inner, rest] of [["the kitchen", "Maya", "'s place"], ["her kitchen", "her", " kitchen"]] as const) {
    const cell = normalizeCell([nested("t:location:" + name, MAYA, inner), tag("location", name, rest)]);
    assert.equal(pastedTagWords(cell, KITCHEN), cell, name);
  }
});

test("a ruled mention that loses its tag leaves the ruled mention inside it written as its name", { timeout: 5000 }, () => {
  const long = " walks past the battered old enamel mug on the windowsill of the kitchen every winter";
  const removed: PastedTagRemoval[] = [];
  const out = pastedTagWords(normalizeCell([nested(ROOM, MAYA, "she"), tag("location", "Maya's kitchen", long)]), KITCHEN, removed);
  assert.deepEqual(out, normalizeCell([tag("cast", "Maya"), T(long)]));
  assert.deepEqual(removed, [{ cat: "location", name: "Maya's kitchen", why: "long" }]);
  const split: PastedTagRemoval[] = [];
  const parts = pastedTagWords(normalizeCell([nested(ROOM, MAYA, "Ma"), B("bs1"), nested(ROOM, MAYA, "y"), tag("location", "Maya's kitchen", "'s place")]), KITCHEN, split);
  assert.deepEqual(parts, normalizeCell([T("Ma"), B("bs1"), T("y's place")]));
  assert.deepEqual(new Set(split.map(item => item.cat + " " + item.why)), new Set(["cast split", "location split"]));
});

test("a free label inside a ruled mention moves onto its words in the name, or the mention pastes as it came", { timeout: 5000 }, () => {
  const fits = pasted([tag("prop", "blue mug", "the "), nested("t:prop:blue mug", "t:vfx:glow", "mug")]);
  assert.deepEqual(fits, normalizeCell([tag("prop", "blue mug", "blue "), nested("t:prop:blue mug", "t:vfx:glow", "mug")]));
  const lost = normalizeCell([tag("prop", "blue mug", "the "), nested("t:prop:blue mug", "t:vfx:glow", "cup")]);
  assert.equal(pastedTagWords(lost, MUG), lost);
});

test("a pasted mention that loses its tag is reported, and the notice names the item and why", { timeout: 5000 }, () => {
  const long = "the battered old enamel mug that sat on the windowsill of the kitchen every winter";
  const removed: PastedTagRemoval[] = [];
  pastedTagWords(normalizeCell([T("Pick up "), tag("prop", "blue mug", long), T(" and "), tag("prop", "blue mug", "cup")]), MUG, removed);
  assert.deepEqual(removed, [{ cat: "prop", name: "blue mug", why: "long" }]);
  assert.equal(pastedTagRemovalNotice(removed), "The Prop tag blue mug was taken off the pasted words: they run past 80 characters.");
  const split: PastedTagRemoval[] = [];
  pastedTagWords(normalizeCell([tag("prop", "blue mug", "old "), B("bs1"), tag("prop", "blue mug", " cup")]), MUG, split);
  assert.deepEqual(split, [{ cat: "prop", name: "blue mug", why: "split" }, { cat: "prop", name: "blue mug", why: "split" }]);
  assert.equal(pastedTagRemovalNotice(split), "The Prop tag blue mug was taken off the pasted words: a picture or card splits them.");
  assert.equal(pastedTagRemovalNotice([...removed, ...split]),
    "The Prop tag blue mug was taken off the pasted words: they were too long or split by a picture or card.");
  assert.equal(pastedTagRemovalNotice([...removed, { cat: "prop", name: "red cup", why: "split" }]),
    "2 tags were taken off the pasted words: their words were too long or split by a picture or card.");
});

test("a paste that keeps every tag reports nothing", { timeout: 5000 }, () => {
  const removed: PastedTagRemoval[] = [];
  pastedTagWords(normalizeCell([T("Pick up the "), tag("prop", "blue mug", "cup"), T(" and "), tag("sound", "rain", "drizzle")]), MUG, removed);
  assert.deepEqual(removed, []);
  assert.equal(pastedTagRemovalNotice(removed), null);
});

test("a 200,000 character cell pastes whole, with no tag, a tag before or after the text, or a tag over all of it", { timeout: 5000 }, () => {
  const long = "word ".repeat(40000);
  const plain = normalizeCell([T(long)]);
  assert.equal(pastedTagWords(plain, MUG), plain);
  const named = normalizeCell([tag("prop", "blue mug"), T(" " + long)]);
  assert.equal(pastedTagWords(named, MUG), named);
  assert.deepEqual(pasted([tag("prop", "blue mug", "cup"), T(" " + long)]), named);
  assert.deepEqual(pasted([T(long), tag("prop", "blue mug", "cup")]), normalizeCell([T(long), tag("prop", "blue mug")]));
  assert.deepEqual(pasted([tag("prop", "blue mug", long)]), plain);
});

test("a paste with no ruled mention, or none that differs, is returned as it came", { timeout: 5000 }, () => {
  const plain = normalizeCell([T("no tags here", { b: true })]);
  assert.equal(pastedTagWords(plain, MUG), plain);
  const same = normalizeCell([tag("prop", "blue mug")]);
  assert.equal(pastedTagWords(same, MUG), same);
});
