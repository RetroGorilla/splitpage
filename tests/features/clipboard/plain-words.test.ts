import "../../../src/test/_dom.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { holdsCellWords, lacksWords, losesPlainWords, losesSplitWords, visibleLinks, withoutWordNotes } from "../../../src/features/clipboard/plain-words.ts";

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

const ITEMS = "<ul> <li>Buy milk</li> <li>two more</li> </ul> <p>Go on</p>";
const CODE = "<pre>run()</pre> <p>Go on</p>";
const SIGN = '<img src="https://example.com/sign.png" alt="Boat"> <p>Go on</p>';
const fence = (opening: string) => opening + "\nrun()\n```\nGo on";

for (const [name, html, plain, lost] of [
  ["a ticked box", ITEMS, "- [x] Buy milk\n- [ ] two more\nGo on", false],
  ["a numbered, quoted ticked box", ITEMS, "> 1. [X] Buy milk\nGo on", false],
  ["a ticked box before a code span", ITEMS, "* [x] Buy `milk`\nGo on", false],
  ["a plus bullet", ITEMS, "+ Buy milk\nGo on", false],
  ["a fence with a language", CODE, fence("```js"), false],
  ["a tilde fence with a language", CODE, fence("~~~py").replace("\n```", "\n~~~"), false],
  ["a dotted word after a fence's language", CODE, fence("```js Stop.now"), true],
  ["a fence with a range and a path", CODE, fence("```ts {1,3} src/app.ts"), true],
  ["a fence with a quoted title", CODE, fence('~~~py title="app.py"').replace("\n```", "\n~~~"), true],
  ["words in a fence's title", CODE, fence('```js title="Do not run this"'), true],
  ["words in a fence's braces", CODE, fence("```js {do not run}"), true],
  ["dotted words on a fence line", CODE, fence("``` Stop.Now Wait.There"), true],
  ["a second marker behind a bullet", ITEMS, "- J. Buy milk\nGo on", true],
  ["a second marker behind a plus", ITEMS, "+ 5. Buy milk\nGo on", true],
  ["a second marker behind a box", ITEMS, "- [x] J. Buy milk\nGo on", true],
  ["a plus before the start of a longer item", "<p>2 is four</p> <ul><li>2 is four too</li></ul>", "+ 2 is four\n- 2 is four too", true],
  ["a plus after its item is taken", ITEMS + " <p>Buy milk</p>", "- Buy milk\n+ Buy milk\nGo on", true],
  ["an underline under other words", "<h1>Shop</h1> <p>x y</p>", "Shop\n\nx\n==\ny", true],
  ["a description its picture's lacks", SIGN, "![Do not enter](https://example.com/sign.png)\nGo on", true],
  ["a title beside a picture", SIGN, '![Boat](https://example.com/sign.png "Never leave")\nGo on', true],
  ["a picture with no address", '<img alt="Boat"> <p>Go on</p>', "![Never leave]()\nGo on", true],
  ["a description the text holds", '<img src="https://example.com/sign.png"> <p>Do not enter</p>', "![Do not enter](https://example.com/sign.png)", false],
  ["a line only a picture's description repeats", SIGN, "![Boat](https://example.com/sign.png)\nBoat\nGo on", true],
  ["a heading's underline", "<h1>Go on</h1>", "Go on\n=====", false],
  ["a picture by its address", SIGN, "![image.png](https://example.com/sign.png)\nGo on", false],
  ["a picture by its description", SIGN, '![Boat](attachment:12 "Boat")\nGo on', false],
  ["the word x", ITEMS, "Buy x milk\nGo on", true],
  ["the word x after a box", ITEMS, "- [x] Buy x milk\nGo on", true],
  ["a box with no bullet", ITEMS, "[x] Buy milk\nGo on", true],
  ["a ticked box no list item holds", ITEMS, "- [x] Go on", true],
  ["the word no", ITEMS, "no\nGo on", true],
  ["the word plus", ITEMS, "two plus more\nGo on", true],
  ["a leading plus no list item holds", ITEMS, "+ Go on", true],
  ["a plus inside a sentence", ITEMS, "Buy + milk\nGo on", true],
  ["a sentence that starts with a dash", ITEMS, "- never stop\nGo on", true],
  ["a cue in brackets", ITEMS, "[laughs]\nGo on", true],
  ["a cue in parentheses", ITEMS, "- [x] Buy milk (beat)\nGo on", true],
  ["a file name in a sentence", CODE, "Open app.js\nGo on", true],
  ["a sentence after a fence", CODE, fence("``` do not run"), true],
  ["a fence with a file name and no code", "<p>run()</p> <p>Go on</p>", fence("```js app.js"), true],
  ["an underline with no heading", ITEMS, "=====\nGo on", true],
  ["a picture the HTML does not hold", ITEMS, "![Do not enter](https://example.com/sign.png)\nGo on", true],
  ["another picture", SIGN, "![Do not enter](https://example.com/other.png)\nGo on", true],
  ["a word beside a picture", SIGN, "Do not ![Boat](x.png) Go on", true],
  ["a letter at the start of a line", ITEMS, "B. Go on", true],
  ["a number at the start of a line", ITEMS, "2. Go on", true]
] as const) {
  test("Markdown symbols in a Split paste: " + name, () => {
    const body = document.createElement("div");
    body.innerHTML = html;
    assert.equal(losesSplitWords(() => body, plain, [{ text: body.textContent, marks: {} }], []), lost);
  });
}

for (const [name, held, plain, expected] of [
  ["a short word and a full stop", "Go.", "No. Go.", true],
  ["a number no line of the HTML starts", "Go.", "5. Go.", true],
  ["a letter no line of the HTML starts", "Go.", "I. Go.", true],
  ["the letter o", "Go.", "o Go.", true],
  ["a numbered line the HTML numbers differently", "1. Go.", "5. Go.", false],
  ["a numbered line the HTML bullets", "• Go.", "a) Go.", false],
  ["a letter behind a bullet", "• Smith enters", "- J. Smith enters", true],
  ["a number behind a bullet", "• Stop there", "- 5. Stop there", true],
  ["an outline number", "1. Two", "1.1. Two", true]
] as const) {
  test("a line's marker: " + name, () => { assert.equal(lacksWords(held, plain), expected); });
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

test("each list item is prepared once, however many lines match none", t => {
  const items = Array.from({ length: 200 }, (_, at) => ({ forms: ["ITEM" + at], label: "", list: null, position: at + 1 }));
  const plain = Array.from({ length: 200 }, (_, at) => "- other " + at).join("\n");
  const prepared = t.mock.method(String.prototype, "normalize");
  assert.equal(lacksWords("Go", plain, items), true);
  assert.ok(prepared.mock.callCount() < 1000, `${prepared.mock.callCount()} texts prepared`);
});

const comment = (inner: string) => {
  const body = document.createElement("div");
  body.innerHTML = `<p>Go</p><div style="mso-element:comment-list"><p>${inner}</p></div>`;
  return body;
};
const boats = '<a href="https://example.com/b">Boats</a>';

for (const [name, inner, plain, script] of [
  ["a title, an address and both", `See ${boats}, ${boats}, ${boats}.`, "Go\n\nSee Boats, https://example.com/b, Boats (https://example.com/b).", "Go"],
  ["the title's word in front of the link", `Boats ${boats}`, "Go\n\nBoats https://example.com/b", "Go"],
  ["brackets of its own around the link", `See (${boats})`, "Go\n\nSee (https://example.com/b)", "Go"],
  ["another word in front of the address", `See ${boats}`, "Go\n\nSee no https://example.com/b", "Go\n\nSee no https://example.com/b"],
  ["a second copy of the address", `See ${boats}`, "Go\n\nSee https://example.com/b https://example.com/b", "Go\n\nSee https://example.com/b https://example.com/b"]
] as const) {
  test("a Word note written with " + name, () => { assert.equal(withoutWordNotes(comment(inner), plain).script, script); });
}

test("each title of a Word note is prepared once, however many links the note has", t => {
  const links = Array.from({ length: 200 }, (_, at) => `<a href="https://example.com/p${at}">Page ${at}</a>`).join("<br>");
  const plain = "Go\n" + Array.from({ length: 200 }, (_, at) => `https://example.com/p${at}`).join("\n");
  const prepared = t.mock.method(String.prototype, "normalize");
  assert.equal(withoutWordNotes(comment(links), plain).script, "Go");
  assert.ok(prepared.mock.callCount() < 1000, `${prepared.mock.callCount()} texts prepared`);
});

test("a gallery video holds every copy of its address, and a link only one", () => {
  const film = "https://www.youtube.com/watch?v=abc123", cell = [{ text: "Go", marks: {} }];
  const loses = (links: readonly string[], videos: readonly string[]) => losesSplitWords(() => {
    const body = document.createElement("div");
    body.innerHTML = "<p>Go</p>";
    return body;
  }, `Go ${film}\n${film}`, cell, links, videos);
  assert.equal(loses([], [film]), false);
  assert.equal(loses([film], []), true);
  assert.equal(loses([film, film], []), false);
});

test("a link that shows nothing holds no address, and one title of two runs is one link", () => {
  const href = "https://example.com/a", other = "https://example.com/b";
  assert.deepEqual(visibleLinks([
    { text: "Tide ", marks: { href } }, { text: "tables", marks: { href, b: true } }, { text: " and ", marks: {} },
    { text: " \u200b", marks: { href: other } }, { text: "\n", marks: {} }, { text: "→", marks: { href } }
  ]), [href, href]);
});

test("a link's address can stand for its title beside the other words", () => {
  assert.equal(holdsCellWords("Do not read https://example.com/a", [
    { text: "Do read ", marks: {} }, { text: "the tides", marks: { href: "https://example.com/a" } }
  ]), true);
});

const TITLED = [{ text: "Tides", marks: { href: "https://example.com/a" } }];

for (const [name, plain, cell, expected] of [
  ["the address of a titled link", "https://example.com/a", TITLED, false],
  ["the same address with a last slash", "https://example.com/a/", TITLED, false],
  ["an address before a full stop", "Tides (https://example.com/a).", TITLED, false],
  ["an address that ends in a bracket", "https://example.com/a_(b)", [{ text: "Tides", marks: { href: "https://example.com/a_(b)" } }], false],
  ["one address for a title of two runs", "https://example.com/a", [...TITLED, { text: " today", marks: { href: "https://example.com/a", b: true } }], false],
  ["a second copy of the address", "https://example.com/a https://example.com/a", TITLED, true],
  ["a second copy of an address that is its own title", "https://example.com/a https://example.com/a",
    [{ text: "https://example.com/a", marks: { href: "https://example.com/a" } }], true],
  ["an address no link has", "https://example.com/b", TITLED, true],
  ["an address whose title is only a space", "https://example.com/a", [{ text: " ", marks: { href: "https://example.com/a" } }], true],
  ["a word before the address", "Not https://example.com/a", TITLED, true],
  ["a word the title repeats", "Tides https://example.com/a Tides", TITLED, true]
] as const) {
  test("plain words a Writer paste lacks beside a link: " + name, () => {
    const body = document.createElement("div");
    cell.forEach(run => {
      const link = document.createElement("a");
      link.setAttribute("href", run.marks.href);
      link.textContent = run.text;
      body.append(link);
    });
    assert.equal(losesPlainWords(() => body, plain, cell), expected);
  });
}

test("a Split paste whose words all arrive reads the HTML no second time", () => {
  const parse = () => assert.fail("the HTML was read again");
  assert.equal(losesSplitWords(parse, "Do not go", [{ text: "Do not go", marks: {} }], []), false);
  assert.equal(losesSplitWords(parse, "Tides https://example.com/a", [{ text: "Tides", marks: {} }], TIDES), false);
});
