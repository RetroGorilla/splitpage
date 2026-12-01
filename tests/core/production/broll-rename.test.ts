import { test } from "node:test";
import assert from "node:assert/strict";
import { brollInCell, brollMarkerLines, brollNameReplaced } from "../../../src/core/production/broll.ts";
import { explode } from "../../../src/core/text/edits.ts";
import { normalizeCell } from "../../../src/core/text/runs.ts";
import type { Marks, Run } from "../../../src/core/text/runs.ts";
import { B, T, tag } from "./cells.ts";
import { rng } from "../text/cells.ts";

const VIDEO: Run = { atom: "video", href: "https://youtu.be/x", host: "youtu.be", text: "", marks: {} };

const IMAGE: Run = { atom: "image", ref: { sha256: "a".repeat(64), width: 10, height: 10, mime: "image/png" }, text: "", marks: {} };

const renamed = (cell: Run[], was: string, now: string, ordinal = 0, id = "b1") =>
  brollNameReplaced(normalizeCell(cell), ordinal, id, was, now);

const charsOf = (cell: readonly Run[]) => explode(cell).map((c) => JSON.stringify(c));

function nameSpan(cell: readonly Run[], ordinal: number, name: string) {
  const target = brollMarkerLines(cell)[ordinal];
  assert.ok(target?.marker.rest);
  const at: number[] = [];
  let text = "";
  for (const item of target.marker.rest) {
    text += item.text;
    for (let k = 0; k < item.text.length; k++) at.push(item.atom ? item.pos : item.pos + k);
  }
  const lead = text.length - text.trimStart().length;
  return { from: at[lead] as number, to: (at[lead + name.length - 1] as number) + 1, text, lead };
}

function assertOnlyNameChanged(before: Run[], after: readonly Run[], was: string, now: string, ordinal = 0) {
  const cell = normalizeCell(before);
  const name = nameSpan(cell, ordinal, was);
  const old = charsOf(cell), next = charsOf(after);
  const shift = next.length - old.length;
  assert.deepEqual(next.slice(0, name.from), old.slice(0, name.from), "nothing before the name changes");
  assert.deepEqual(next.slice(name.to + shift), old.slice(name.to), "nothing after the name changes");
  const line = brollMarkerLines(after)[ordinal];
  assert.ok(line?.marker.rest);
  const text = line.marker.rest.map((item) => item.text).join("");
  assert.equal(text, name.text.slice(0, name.lead) + now + name.text.slice(name.lead + was.length));
}

test("a rename changes only the edited characters: a prop tag elsewhere on the line stays", () => {
  const before = [T("Desk\n"), B("b1"), T(" a pen on the desk with the "), tag("prop", "toothpick"), T("\nslowly")];
  const out = renamed(before, "a pen on the desk with the toothpick", "A pen on the desk with the toothpick");
  assert.deepEqual(out, normalizeCell([T("Desk\n"), B("b1"), T(" A pen on the desk with the "), tag("prop", "toothpick"), T("\nslowly")]));
  const more = renamed(before, "a pen on the desk with the toothpick", "a pen on the desk with the toothpick, slow");
  assert.deepEqual(more, normalizeCell([T("Desk\n"), B("b1"), T(" a pen on the desk with the "), tag("prop", "toothpick"), T(", slow\nslowly")]),
    "text typed after a tag stays outside it");
});

test("a rename keeps a comment anchored on a word of the line, and its marks", () => {
  const before = [B("b1", "B-roll:", { cmt: ["c2"] }), T(" close on the "), T("shutter", { cmt: ["c1"], b: true }), T(" release")];
  assert.deepEqual(renamed(before, "close on the shutter release", "close on the shutter release (tripod)"),
    normalizeCell([B("b1", "B-roll:", { cmt: ["c2"] }), T(" close on the "), T("shutter", { cmt: ["c1"], b: true }), T(" release (tripod)")]));
  assert.deepEqual(renamed(before, "close on the shutter release", "close on the Shutter release"),
    normalizeCell([B("b1", "B-roll:", { cmt: ["c2"] }), T(" close on the "), T("Shutter", { cmt: ["c1"], b: true }), T(" release")]),
    "a replaced letter takes the marks of the letter it replaces");
});

test("a rename keeps the line past the 200-character name, and extra spaces after the key", () => {
  const long = "slow push across the market stalls at dawn ".repeat(7).trim();
  const shown = brollInCell(normalizeCell([B("b1"), T(" " + long)]))[0]?.name ?? "";
  assert.ok(long.length > 280 && shown.length <= 200 && long.startsWith(shown));
  assert.deepEqual(renamed([B("b1"), T(" " + long)], shown, shown.replace("market", "Market")),
    normalizeCell([B("b1"), T(" " + long.replace("market", "Market"))]));

  const name = "w".repeat(200);
  const spaced = renamed([B("b1"), T("   " + name + "\nnext")], name, "W" + name.slice(1));
  assert.deepEqual(spaced, normalizeCell([B("b1"), T("   W" + name.slice(1) + "\nnext")]));
  assert.equal(brollInCell(spaced ?? [])[0]?.name, "W" + name.slice(1), "the saved name is the whole new name");
});

test("a name cut inside a word keeps the hidden rest of the word right after the name's characters", () => {
  const line = "a ".repeat(95) + "on the careful after";
  const shown = brollInCell(normalizeCell([B("b1"), T(" " + line)]))[0]?.name ?? "";
  assert.ok(shown.endsWith("the car"));
  const cell = [B("b1"), T(" " + line)];
  assert.deepEqual(renamed(cell, shown, shown.replace(/the car$/, "the bus")), normalizeCell([B("b1"), T(" " + line.replace("the careful", "the buseful"))]));
  assert.deepEqual(renamed(cell, shown, "A " + shown.slice(2)), normalizeCell([B("b1"), T(" A " + line.slice(2))]));
  assertOnlyNameChanged(cell, renamed(cell, shown, shown + " and more") ?? [], shown, shown + " and more");
});

test("a rename never joins two spans of one tag that carry different links or comments", () => {
  const u1 = "https://e.x/1", u2 = "https://e.x/2";
  const desk = (text: string, marks: Marks) => tag("prop", "desk", text, marks);
  assert.deepEqual(renamed([B("b1"), T(" "), desk("Desk ", { href: u1 }), T("and "), desk("desk", { href: u2 })], "Desk and desk", "Desk desk"),
    normalizeCell([B("b1"), T(" "), desk("Desk", { href: u1 }), T(" "), desk("desk", { href: u2 })]));
  assert.deepEqual(renamed([B("b1"), T(" "), desk("Desk ", { cmt: ["c1"] }), T("and "), desk("desk", {})], "Desk and desk", "Desk desk"),
    normalizeCell([B("b1"), T(" "), desk("Desk", { cmt: ["c1"] }), T(" "), desk("desk", {})]));
  const glued = [B("b1"), T(" "), desk("Desk", { href: u1 }), T("-"), desk("desk", { href: u2 })];
  assert.equal(renamed(glued, "Desk-desk", "Deskdesk"), null, "no placement keeps both links, so the rename is refused");
});

test("a rename that edits both ends of a name keeps the marks on the unchanged words between, in one result", () => {
  const u1 = "https://e.x/1";
  const before = [B("b1"), T(" wide on "), T("shutter", { cmt: ["c1"] }), T(" by the "), tag("prop", "desk", "desk", { href: u1 }), T(" at dawn")];
  assert.deepEqual(renamed(before, "wide on shutter by the desk at dawn", "tight on shutter by the desk at dusk"),
    normalizeCell([B("b1"), T(" tight on "), T("shutter", { cmt: ["c1"] }), T(" by the "), tag("prop", "desk", "desk", { href: u1 }), T(" at dusk")]));
  assert.deepEqual(renamed(before, "wide on shutter by the desk at dawn", "on shutter by a desk"),
    normalizeCell([B("b1"), T(" on "), T("shutter", { cmt: ["c1"] }), T(" by a "), tag("prop", "desk", "desk", { href: u1 })]));
});

test("a one-character replacement between two spans of one tag with different links keeps both links", () => {
  const u1 = "https://e.x/1", u2 = "https://e.x/2";
  const desk = (text: string, marks: Marks) => tag("prop", "desk", text, marks);
  assert.deepEqual(renamed([B("b1"), T(" "), desk("Desk", { href: u1 }), T("-"), desk("desk", { href: u2 })], "Desk-desk", "Desk/desk"),
    normalizeCell([B("b1"), T(" "), desk("Desk", { href: u1 }), T("/"), desk("desk", { href: u2 })]));
});

test("a formatted key, a legacy key and a typed marker before a key rewrite the line with the record's key, as before", () => {
  assert.deepEqual(renamed([T("x\n"), B("b1", "B-roll:", { b: true }), T(" the gulls")], "the gulls", "the terns"),
    normalizeCell([T("x\n"), B("b1"), T(" the terns")]), "a bold key");
  assert.deepEqual(renamed([T("x\n", { b: true }), B("b1", "B-roll:", { b: true }), T(" y", { b: true })], "y", "z"),
    normalizeCell([T("x\n", { b: true }), B("b1"), T(" z")]), "a key inside bold text");
  const legacy = [T("x\n"), B("old", "B-roll: Wide", { b: true }), T(" Desk")];
  assert.deepEqual(renamed(legacy, "Wide Desk", "Tight Desk", 0, "old"), normalizeCell([T("x\n"), B("old"), T(" Tight Desk")]));
  const doubled = [T("B-roll: "), B("b1", "B-roll: Mid"), T(" shot")];
  assert.equal(brollInCell(normalizeCell(doubled))[0]?.name, "B-roll: Mid shot");
  assert.deepEqual(renamed(doubled, "B-roll: Mid shot", "Wide shot"), normalizeCell([B("b1"), T(" Wide shot")]));
  for (const out of [renamed([T("x\n"), B("b1", "B-roll:", { b: true }), T(" the gulls")], "the gulls", "the terns"),
    renamed(legacy, "Wide Desk", "Tight Desk", 0, "old"), renamed(doubled, "B-roll: Mid shot", "Wide shot")]) {
    assert.ok(out && brollInCell(out)[0]?.id, "the rewritten line is read with its key's id, so the record stays with it");
  }
});

test("a line rewrite that would lose a comment, link, tag, card, another key or words past the name is refused", () => {
  const u1 = "https://e.x/1";
  const rest = "w".repeat(230), long = [T("B-roll: "), B("b1", "B-roll: Mid"), T(" " + rest)];
  const shown = brollInCell(normalizeCell(long))[0]?.name ?? "";
  assert.equal(shown, ("B-roll: Mid " + rest).slice(0, 200));
  assert.equal(renamed(long, shown, "Wide " + shown.slice("B-roll: Mid ".length)), null, "the words past the 200-character name");
  assert.equal(renamed([T("B-roll:", { cmt: ["c1"] }), T(" "), B("b1", "B-roll: Mid"), T(" shot")], "B-roll: Mid shot", "Mid shot"), null,
    "a comment on the typed marker");
  assert.equal(renamed([T("B-roll: ", { href: u1 }), B("b1", "B-roll: Mid"), T(" shot")], "B-roll: Mid shot", "Mid shot"), null,
    "a link on the typed marker");
  const bold = (...after: Run[]) => [T("x\n"), B("b1", "B-roll:", { b: true }), ...after];
  assert.equal(renamed(bold(T(" the "), tag("prop", "gull")), "the gull", "the tern"), null, "a prop tag");
  assert.equal(renamed(bold(T(" the "), T("gull", { cmt: ["c1"] })), "the gull", "the tern"), null, "a comment");
  assert.equal(renamed(bold(T(" the "), T("gull", { href: u1 })), "the gull", "the tern"), null, "a link");
  assert.equal(renamed([T("x\n"), B("b1", "B-roll:", { b: true, cmt: ["k"] }), T(" the gull")], "the gull", "the tern"), null, "a comment on the key");
  assert.equal(renamed(bold(T(" the "), VIDEO, T("gull")), "the gull", "the tern"), null, "a video card");
  assert.equal(renamed(bold(T(" the gull "), B("b2")), "the gull B-roll:", "the tern B-roll:"), null, "another key");
});

test("an edit whose changed stretch would cover a mark's edge is refused", () => {
  const u1 = "https://e.x/1";
  for (const desk of [T("desk", { href: u1 }), tag("prop", "desk", "desk", { href: u1 }), T("desk", { cmt: ["c1"] }), T("desk", { b: true })]) {
    const cell = [B("b1"), T(" wide-"), desk, T("-dawn")];
    assert.equal(renamed(cell, "wide-desk-dawn", "tight-desk-dusk"), null, JSON.stringify(desk));
    assert.deepEqual(renamed(cell, "wide-desk-dawn", "wide-desk-dusk"), normalizeCell([B("b1"), T(" wide-"), desk, T("-dusk")]),
      "an edit inside one stretch of marks still goes through");
  }
});

test("a rename leaves the key, the other lines and their links, tags, comments and media as they were", () => {
  const u1 = "https://e.x/1", u2 = "https://e.x/2";
  const before = [
    T("intro "), VIDEO, T(" "), tag("prop", "desk", "Desk", { href: u1 }), T(" "), tag("prop", "desk", "desk", { href: u2 }), T("\n"),
    B("b1", "B-roll:", { cmt: ["k"] }), T(" wide "), tag("prop", "lamp", "lamp", { cmt: ["c1"] }), T(" on the "), T("desk", { href: u1, i: true }), IMAGE,
    T("\n"), T("after", { b: true, cmt: ["c3"] }), VIDEO
  ];
  for (const now of ["Wide lamp on the desk", "wide lamp on a desk", "wide lamp", "tight shot of the lamp on the desk"]) {
    const out = renamed(before, "wide lamp on the desk", now);
    assert.ok(out, now);
    assertOnlyNameChanged(before, out, "wide lamp on the desk", now);
  }
});

test("a rename around a picture or video card keeps it, and one that would cross it is refused", () => {
  const before = [B("b1"), T(" drone"), VIDEO, T("shot over the pier")];
  assert.deepEqual(renamed(before, "droneshot over the pier", "droneshot over the quay"),
    normalizeCell([B("b1"), T(" drone"), VIDEO, T("shot over the quay")]));
  assert.deepEqual(renamed(before, "droneshot over the pier", "Droneshot over the pier"),
    normalizeCell([B("b1"), T(" Drone"), VIDEO, T("shot over the pier")]));
  assert.equal(renamed(before, "droneshot over the pier", "plane over the pier"), null);
  assert.equal(renamed(before, "droneshot over the pier", "drone-shot over the pier"), null, "an insertion at the card is not placed by guess");
});

test("a rename is refused on a line it cannot read the name of exactly", () => {
  assert.equal(renamed([T("B-roll: the gulls")], "the gulls", "the terns", 0, "bsNew"), null, "an unkeyed line");
  assert.equal(renamed([B("other"), T(" gulls")], "gulls", "terns"), null, "a key holding another shot's id");
  assert.equal(renamed([T("x\n"), B("old", "B-roll: Wide", { b: true }), T(" Desk")], "Wide Desk", "Tight Desk", 0, "bsNew"), null,
    "a legacy key holding another shot's id");
  assert.equal(renamed([T("B-"), VIDEO, T("roll: Wide Desk")], "Wide Desk", "Tight Desk", 0, "bsNew"), null, "a card inside an unkeyed marker");
  assert.equal(renamed([T("B-roll: "), B("b1", "B-roll: Mid"), T(" shot")], "Mid shot", "Wide shot"), null, "a name that isn't what the line reads");
  assert.equal(renamed([T("x\n"), B("b1", "B-roll:", { b: true }), T(" gulls\n"), B("b1", "B-roll:", { b: true }), T(" terns")], "gulls", "skuas"), null,
    "a formatted key whose id is on two keys can't be told apart");
  assert.equal(renamed([B("b2", "B-roll:", { b: true }), B("b1", "B-roll:", { b: true }), T(" gulls")], "B-roll: gulls", "B-roll: skuas"), null,
    "a formatted key after another key");
  assert.equal(renamed([B("b1"), T(" gulls")], "terns", "skuas"), null, "the line no longer holds the old name");
  assert.equal(renamed([B("b1"), T(" gulls")], "gulls", "terns", 1), null, "a line that is gone");
  assert.equal(renamed([B("b1"), T(" x "), B("b2"), T(" y")], "x B-roll: y", "x B-rolls: y"), null, "an edit inside another key");
  assert.deepEqual(renamed([B("b1"), T(" x "), B("b2"), T(" y")], "x B-roll: y", "x B-roll: yz"), normalizeCell([B("b1"), T(" x "), B("b2"), T(" yz")]));
  const same = normalizeCell([B("b1"), T(" gulls")]);
  assert.equal(brollNameReplaced(same, 0, "b1", "gulls", "gulls"), same, "no change returns the cell itself");
});

test("a key with no name on its line gets a space and the new name at the end of the line", () => {
  const next = renamed([B("b1"), T("\nthe gulls")], "", "the terns");
  assert.deepEqual(next, normalizeCell([B("b1"), T(" the terns\nthe gulls")]));
  assert.equal(brollInCell(next ?? [])[0]?.name, "the terns");
  assert.deepEqual(renamed([T("x\n"), B("b1", "B-roll:", { cmt: ["k"] })], "", "Wide"),
    normalizeCell([T("x\n"), B("b1", "B-roll:", { cmt: ["k"] }), T(" Wide")]), "the new name stays outside the key's comment");
  assert.deepEqual(renamed([B("b1"), T("  ", { cmt: ["c1"] }), T("\n"), tag("prop", "lamp"), VIDEO], "", "Wide"),
    normalizeCell([B("b1"), T("  ", { cmt: ["c1"] }), T(" Wide\n"), tag("prop", "lamp"), VIDEO]), "blank text after the key is kept");
  assert.deepEqual(renamed([B("b1"), IMAGE, T("\nnext")], "", "Wide"), normalizeCell([B("b1"), IMAGE, T(" Wide\nnext")]));
  assert.deepEqual(renamed([B("b1"), T("\nthe gulls")], "the gulls", "the terns"), normalizeCell([B("b1"), T(" the terns\nthe gulls")]),
    "a name shown from the next line is written on the key's line");
  assert.equal(renamed([B("other"), T("\nthe gulls")], "", "the terns"), null, "a key holding another shot's id");
  const bare = normalizeCell([B("b1")]);
  assert.equal(brollNameReplaced(bare, 0, "b1", "", "  "), bare, "a blank new name changes nothing");
});

test("seeded: a rename changes only the old name's characters, whatever surrounds and fills the line", () => {
  const r = rng(0x1884);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(r() * list.length)] as T;
  const looks: Marks[] = [{}, {}, { b: true }, { cmt: ["c1"] }, { href: "https://e.x/1" }, { href: "https://e.x/2" }, { i: true, cmt: ["c2"] },
    { tag: "t:prop:desk" }, { tag: "t:prop:desk", href: "https://e.x/2" }, { tag: "t:prop:lamp", cmt: ["c3"] }];
  const words = ["desk", "lamp", "the", "on", "wide", "shot", "Ü", "a&b", "<x>", "pier"];
  function wordsRun(count: number): Run[] {
    const out: Run[] = [];
    for (let k = 0; k < count; k++) {
      if (r() < 0.12) out.push(pick([VIDEO, IMAGE]));
      out.push(T(pick(words) + (r() < 0.8 ? " " : ""), pick(looks)));
    }
    return out;
  }
  let changed = 0, refused = 0, spanned = 0;
  for (let round = 0; round < 1500; round++) {
    const cell = normalizeCell([...wordsRun(Math.floor(r() * 4)), T("\n"), B("b1", "B-roll:", r() < 0.3 ? { cmt: ["k"] } : {}),
      T(pick([" ", "  ", ""])), ...wordsRun(1 + Math.floor(r() * 7)), T("\n"), ...wordsRun(Math.floor(r() * 4))]);
    const was = brollInCell(cell)[0]?.name ?? "";
    if (!was) continue;
    const cut = Math.floor(r() * (was.length + 1)), drop = Math.floor(r() * 5);
    const now = (was.slice(0, cut) + pick(["", "x", " the ", "Ü", "&", "<b>", "desk "]) + was.slice(cut + drop)).trim();
    if (!now || now === was) continue;
    const out = brollNameReplaced(cell, 0, "b1", was, now);
    if (!out) { refused++; continue; }
    assertOnlyNameChanged(cell, out, was, now);
    if (cell.some((run) => run.atom === "video" || run.atom === "image")) spanned++;
    changed++;
  }
  assert.ok(changed > 900, "renamed " + changed + ", refused " + refused);
  assert.ok(refused < changed / 4, "refused " + refused);
  assert.ok(spanned > 300, "renames in cells holding media: " + spanned);
});
