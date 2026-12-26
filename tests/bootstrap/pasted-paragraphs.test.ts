import assert from "node:assert/strict";
import { test } from "node:test";
import { lacksWords, pastedParagraphs } from "../../src/bootstrap/wiring/pasted-paragraphs.ts";
import type { Run } from "../../src/core/text/runs.ts";

const plain = (text: string): Run => ({ text, marks: {} });
const bold = (text: string): Run => ({ text, marks: { b: true } });
const texts = (cell: readonly Run[], lines: readonly string[]) =>
  pastedParagraphs(cell, lines).map(({ runs }) => runs.map(run => run.marks.b ? `*${run.text}*` : run.text).join(""));

for (const [name, cell, lines, expected] of [
  ["breaks where the plain text does", [plain("One "), bold("two"), plain("\n\nThree")], ["One two", "Three"], ["One *two*", "Three"]],
  ["keeps a trailing empty beat", [bold("One")], ["One", ""], ["*One*", ""]],
  ["keeps a leading empty beat and drops the line break before the words", [plain("\n"), bold("One")], ["", "One"], ["", "*One*"]],
  ["keeps a beat of spaces", [plain("One\n\u00a0\nTwo")], ["One", " ", "Two"], ["One", " ", "Two"]],
  ["keeps spaces at both ends", [plain(" "), bold("One"), plain(" ")], [" One "], [" *One* "]],
  ["keeps list markers the plain text lacks", [plain("• One\n1. "), bold("Two")], ["One", "Two"], ["• One", "1. *Two*"]],
  ["keeps its own marker over the plain text's", [plain("• One\n• Two")], ["·       One", "·       Two"], ["• One", "• Two"]],
  ["splits a line the plain text wraps", [plain("One "), bold("long line")], ["One long", "line"], ["One *long*", "*line*"]],
  ["keeps a line break the plain text does not have", [plain("One\nTwo")], ["One Two"], ["One\nTwo"]],
  ["uses its own lines when the words differ", [plain("One\n\n"), bold("Two")], ["ONE", "TWO", ""], ["One", "*Two*"]],
  ["uses its own lines without plain text", [plain("One\n"), bold("Two")], [""], ["One", "*Two*"]],
  ["keeps the line breaks around a list", [plain("\n• One\n• Two\n")], ["One", "Two"], ["\n• One", "• Two\n"]],
  ["drops a blank list item the plain text lacks", [plain("• One\n• \n• "), bold("Two")], ["One", "Two"], ["• One", "• *Two*"]],
  ["drops two blank numbered items", [plain("1. One\n2. \n3. \n4. Two")], ["One", "Two"], ["1. One", "4. Two"]],
  ["drops blank list items at both ends", [plain("• \n• One\n• Two\n• ")], ["One", "Two"], ["• One", "• Two"]],
  ["drops a blank item after a leading line break", [plain("\n• \n• One")], ["One"], ["• One"]],
  ["keeps a blank list item the plain text has", [plain("• One\n• \n• Two")], ["• One", "• ", "• Two"], ["• One", "• ", "• Two"]],
  ["keeps a blank list item the plain text has as spaces", [plain("• One\n• \n• Two")], ["One", " ", "Two"], ["• One", "• ", "• Two"]],
  ["keeps a last blank item the plain text ends with", [plain("• One\n• ")], ["One", ""], ["• One", "• "]],
  ["drops a blank bullet before a paragraph", [plain("• One\n• \n"), bold("Three")], ["One", "Three"], ["• One", "*Three*"]],
  ["drops a blank number before a paragraph", [plain("1. One\n2. \nThree")], ["One", "Three"], ["1. One", "Three"]],
  ["drops blank lettered and roman items", [plain("a. One\nb. \nc. Two\niv. \nThree")], ["One", "Two", "Three"], ["a. One", "c. Two", "Three"]],
  ["pastes only line breaks as plain does", [plain("\n")], ["", ""], ["", ""]]
] as const satisfies readonly (readonly [string, readonly Run[], readonly string[], readonly string[]])[]) {
  test("a formatted paste " + name, () => { assert.deepEqual(texts(cell, lines), expected); });
}

test("a formatted paste slices emoji and many paragraphs with their own formatting", () => {
  const names = Array.from({ length: 2000 }, (_, index) => "Line " + index + " 🌊 ");
  const cell = names.flatMap((name, index) => [plain((index ? "\n" : "") + name), bold("tide 🌊")]);
  assert.deepEqual(texts(cell, names.map(name => name + "tide 🌊")), names.map(name => name + "*tide 🌊*"));
});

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
