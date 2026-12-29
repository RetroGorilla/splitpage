import "../../../src/test/_dom.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { holdsCellWords, lacksWords, losesSplitWords } from "../../../src/features/clipboard/plain-words.ts";

for (const [name, held, text, expected] of [
  ["the same words", "One two", "One\n\ntwo", false],
  ["a missing emoji", "Hello  world", "Hello 👋 world", true],
  ["a missing word", "One two", "One two three", true],
  ["a fragment inside a longer word", "notify", "not", true],
  ["words in a different order", "One two", "two One", true],
  ["extra words in the HTML", "One more two", "One two", false],
  ["repeated cells", "OneOneTwo", "One\tOne\tTwo", false],
  ["a missing repeated cell", "OneTwo", "One\tOne\tTwo", true],
  ["capitals the page only draws", "One two", "ONE TWO", false],
  ["list markers", "• One\n• Two", "  1. One\n  o Two", false],
  ["an address written after its link", "Read the tides", "Read the tides <https://example.com/tides>", false],
  ["cells with no space between them", "OneTwo", "One\tTwo", false],
  ["other quotation marks and invisible characters", "“One” two\u200b", "\"One\" t\u00adwo", false],
  ["no plain text", "One", "", false]
] as const) {
  test("words the HTML lacks: " + name, () => { assert.equal(lacksWords(held, text), expected); });
}

test("removing any occurrence from a sequence of short and overlapping words loses text", () => {
  const words = ["I", "will", "not", "notify", "🌊"];
  for (const a of words) for (const b of words) for (const c of words) {
    const line = [a, b, c], text = line.join(" ");
    assert.equal(lacksWords(line.join("\n"), text), false, text);
    for (const at of line.keys()) {
      assert.equal(lacksWords(line.toSpliced(at, 1).join(" "), text), true, text);
    }
  }
});

const TIDES = ["https://example.com/a"], LIST = "<ol><li>Let him go.</li><li>One</li></ol>";
const mso = (label: string, text: string) => `<p style="mso-list:l0 level1"><span style="mso-list:Ignore">${label}&nbsp;&nbsp; </span>${text}</p>`;

for (const [name, html, text, links, expected] of [
  ["the address of a kept link", "<b>Tides</b>", TIDES[0], TIDES, false],
  ["the same address without its last slash", "Tides", "https://example.com", ["https://example.com/"], false],
  ["an address in Markdown brackets", "Tides", "[Tides](https://example.com/a).", TIDES, false],
  ["an address that ends in a bracket", "Tides", "https://example.com/a_(b)", ["https://example.com/a_(b)"], false],
  ["an email address after its link", "Write to Ann", "Write to Ann <mailto:ann@example.com>", ["mailto:ann@example.com"], false],
  ["an address of another link", "Tides", "Tides <https://example.com/b>", TIDES, true],
  ["an address whose link was dropped", '<a href="https://example.com/a">Tides</a>', "Tides <https://example.com/a>", [], true],
  ["a missing word beside a kept link", "Tides", "Not https://example.com/a", TIDES, true],
  ["a one-word sentence", "Let him go.", "No. Let him go.", [], true],
  ["a one-word sentence before a list item's words", LIST, "Stop. Let him go.\n2. One", [], true],
  ["a word that reads as a Roman number", LIST, "Mix. Let him go.", [], true],
  ["a Markdown fence", "Do not go", "```txt\nDo not go\n```", [], false],
  ["a compact Markdown divider", "Do go a b", "| Do | go |\n|---|---|\n| a | b |", [], false],
  ["a Markdown quote", "Do not go", "> Do **not** go", [], false],
  ["a Markdown code span", "Do not go", "Do `not` go", [], false],
  ["a Markdown table row", "Do not go", "| Do | not go |", [], false],
  ["a Markdown deletion", "Do not go", "Do ~~not~~ go", [], false],
  ["a number outside a list", "<p>Let him go.</p>", "5. Let him go.", [], true],
  ["a number before words no list item starts with", LIST + "<p>Wait here.</p>", "1. Let him go.\n2. One\n5. Wait here.", [], true],
  ["a list's own numbers", LIST, "3. Let him go.\n4. One", [], false],
  ["a list's nested numbers", LIST, "1.1. Let him go.\n1.2. One", [], false],
  ["a list's letters", LIST, "a) Let him go.\nb) One", [], false],
  ["a list's Roman numbers", LIST, "iii. Let him go.\niv. One", [], false],
  ["a Word list's bullets", mso("o", "Let him go.") + mso("·", "One"), "o   Let him go.\n·   One", [], false],
  ["a drawn bullet outside a list", "Let him go.", "■ Let him go.", [], false],
  ["words missing beside a media element", "Let him go.<video>film</video>", "Do not let him go.", [], true]
] as const) {
  test("plain words a Split paste lacks: " + name, () => {
    const body = document.createElement("div");
    body.innerHTML = html;
    let parsed = 0;
    const cell = [{ text: body.textContent, marks: {} }];
    assert.equal(losesSplitWords(() => { parsed++; return body; }, text ?? "", cell, links), expected);
    assert.ok(parsed <= 1, "the HTML is read again at most once");
  });
}

for (const [name, held, plain, expected] of [
  ["a placeholder", "before after", "x", false],
  ["a longer placeholder that shares a word", "Before the storm we wait", "the copied item", false],
  ["the name of a media element", "Desk", "movie", false],
  ["one of two repeated words and nothing else", "Wait wait here now", "Wait", false],
  ["all the words and one more", "Do notify the owner", "Do not notify the owner", true],
  ["the words in another order", "Ready go set", "Ready set go", true],
  ["words absent beside an unrelated address", "Do read the tides", "Do not read https://example.com/a", false]
] as const) {
  test("the plain text may replace the HTML's words: " + name, () => {
    assert.equal(holdsCellWords(plain, [{ text: held, marks: {} }]), expected);
  });
}

test("a link's address can stand for its title beside the other words", () => {
  assert.equal(holdsCellWords("Do not read https://example.com/a", [
    { text: "Do read ", marks: {} }, { text: "the tides", marks: { href: "https://example.com/a" } }
  ]), true);
});

test("a Split paste whose words all arrive reads the HTML no second time", () => {
  const parse = () => assert.fail("the HTML was read again");
  assert.equal(losesSplitWords(parse, "Do not go", [{ text: "Do not go", marks: {} }], []), false);
  assert.equal(losesSplitWords(parse, "Tides https://example.com/a", [{ text: "Tides", marks: {} }], TIDES), false);
});
