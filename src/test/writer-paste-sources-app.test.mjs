import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { captureNotices, openEditor, settle } from "./_solo-format4.mjs";
import { select } from "./_shared-writer.mjs";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { rowSlots } from "../core/document/gallery.ts";

await bootApp(undefined, { onboarded: true });
after(closeApp);

const TIDES = "https://example.com/tides", BOATS = "https://example.com/boats", FILM = "https://www.youtube.com/watch?v=abc123";
const link = (text, href = TIDES) => `<a href="${href}" target="_blank" rel="noopener">${text}</a>`;
const copied = (text, href = TIDES) => `<a href="${href}">${text}</a>`;
const ALIEN = "https://example.com/Alien_(film)";
const page = body => `<html>\r\n<body>\r\n<!--StartFragment-->${body}<!--EndFragment-->\r\n</body>\r\n</html>`;
const word = body => `<html xmlns:w="urn:schemas-microsoft-com:office:word"><head><meta name=Generator content="Microsoft Word 15"></head><body>${body}</body></html>`;
const reviewed = `<p class=MsoNormal>Do <b>go</b><a style='mso-comment-reference:AS_1' href="#_msocom_1">[AS1]</a></p>` +
  `<div style='mso-element:comment-list'><p class=MsoCommentText>Ask Ann first</p></div>`;
const labelled = `<p class=MsoNormal>Do <b>go</b><span class=MsoCommentReference><a class=msocomanchor href="#_msocom_1">[AS1]</a></span></p>` +
  `<div style='mso-element:comment-list'><div style='mso-element:comment'><p class=MsoCommentText><span class=MsoCommentReference>` +
  `<a class=msocomoff href="#_msoanchor_1">[AS1]</a></span>Ask Ann first</p></div></div>`;
const noted = body => labelled.replace("Ask Ann first", `See ${body}`);

const kept = {
  "a title with an address in brackets that ends in a bracket": [`Alien (${ALIEN})`, copied("Alien", ALIEN), link("Alien", ALIEN)],
  "a sentence around an address in brackets that ends in a bracket": [`See Alien (${ALIEN}). Then go.`, `See ${copied("Alien", ALIEN)}. Then <b>go</b>.`, `See ${link("Alien", ALIEN)}. Then <strong>go</strong>.`],
  "a Markdown link whose address ends in a bracket": [`[Alien](${ALIEN})`, copied("Alien", ALIEN), link("Alien", ALIEN)],
  "a link whose plain text is its address": [TIDES, copied("Tide tables"), link("Tide tables")],
  "an address bar's link and page title": [TIDES, `<meta charset='utf-8'>${copied("Tide tables | Harbour")}`, link("Tide tables | Harbour")],
  "a link with tracking in its address": [`${TIDES}?utm_source=mail&id=4`, copied("Tide tables", `${TIDES}?utm_source=mail&amp;id=4`), link("Tide tables", `${TIDES}?id=4`)],
  "a link whose addresses differ by a last slash": ["https://example.com", copied("Harbour", "https://example.com/"), link("Harbour", "https://example.com/")],
  "a video link": [FILM, copied("Tide film", FILM), link("Tide film", FILM)],
  "a mail link": ["mailto:ann@example.com", copied("Ann", "mailto:ann@example.com"), link("Ann", "mailto:ann@example.com")],
  "a link that is partly bold": [`See ${TIDES} today`, `See ${copied("Tide <b>tables</b>")} today`, `See ${link("Tide <strong>tables</strong>")} today`],
  "a link selected on a page": ["See Tides today", page(`<span>See </span>${copied("Tides")}<span> today</span>`), ` See ${link("Tides")} today`],
  "an address in place of the title inside a sentence": [`See ${TIDES} today.`, `See ${copied("Tides")} today.`, `See ${link("Tides")} today.`],
  "an address after the title in a chat": [`See Tides (${TIDES}) today`, `<p>See ${copied("Tides")} <b>today</b></p>`, `See ${link("Tides")} <strong>today</strong>`],
  "an address after the title in a mail": [`See Tides<${TIDES}> today`, `<p>See ${copied("Tides")} today</p>`, `See ${link("Tides")} today`],
  "a Markdown link": [`See [Tides](${TIDES}) **today**`, `<p>See ${copied("Tides")} <strong>today</strong></p>`, `See ${link("Tides")} <strong>today</strong>`],
  "an address that is its own title": [TIDES, copied(TIDES), link(TIDES)],
  "an address with no HTML": [TIDES, "", link(TIDES)],
  "several links": [`${TIDES}\n${BOATS}`, `${copied("Tides")}<br>${copied("Boats", BOATS)}`, link("Tides"), link("Boats", BOATS)],
  "several links in paragraphs": [`${TIDES}\r\n${BOATS}`, `<p>${copied("Tides")}</p><p>${copied("Boats", BOATS)}</p>`, link("Tides"), link("Boats", BOATS)],
  "a Markdown list of links": [`- [Tides](${TIDES})\n- [Boats](${BOATS})`, `<ul><li>${copied("Tides")}</li><li>${copied("Boats", BOATS)}</li></ul>`,
    `• ${link("Tides")}`,`• ${link("Boats", BOATS)}`],
  "a numbered Markdown list of links": [`1. [Tides](${TIDES})\n2. [Boats](${BOATS})`, `<ol><li>${copied("Tides")}</li><li>${copied("Boats", BOATS)}</li></ol>`,
    `1. ${link("Tides")}`, `2. ${link("Boats", BOATS)}`],
  "the same link twice": [`${TIDES}\n${TIDES}`, `<p>${copied("Tides")}</p><p>${copied("Tide tables")}</p>`, link("Tides"), link("Tide tables")],
  "a link between paragraphs": [`One two\n\nRead ${TIDES}\n\nLast words`, `<p>One <b>two</b></p><p>Read ${copied("the tides")}</p><p>Last words</p>`,
    "One <strong>two</strong>", `Read ${link("the tides")}`, "Last words"],
  "Markdown bold": ["Do **not** go", "<p>Do <strong>not</strong> go</p>", "Do <strong>not</strong> go"],
  "a Markdown list": ["- One\n- **Two**", "<ul><li>One</li><li><strong>Two</strong></li></ul>", "• One","• <strong>Two</strong>"],
  "a Markdown heading": ["# Shop\n\nBuy **milk**", "<h1>Shop</h1><p>Buy <strong>milk</strong></p>", "Shop","Buy <strong>milk</strong>"],
  "words with no plain text": ["", "before <b>and</b> after", "before <strong>and</strong> after"],
  "words with blank plain text": ["  ", "before <b>and</b> after", "before <strong>and</strong> after"],
  "words beside a picture the plain text names": ["Desk image.png", '<b>Desk</b> <img src="https://example.com/image.png" alt="image.png">', "<strong>Desk</strong>"],
  "words with a Word review note in the plain text": ["Do go[AS1]\nAsk Ann first", word(reviewed), "Do <strong>go</strong>"],
  "words with a Word review note only in the HTML": ["Do go", word(reviewed), "Do <strong>go</strong>"],
  "words with a Word review note labelled in both": ["Do go[AS1]\n\n[AS1]Ask Ann first", word(labelled), "Do <strong>go</strong>"],
  "words with a Word review note labelled only in the HTML": ["Do go[AS1]\n\nAsk Ann first", word(labelled), "Do <strong>go</strong>"],
  "words with a Word review note labelled only in the plain text": ["Do go[AS1]\n\n[AS1] Ask Ann first", word(reviewed.replace("Ask", "[AS1]Ask")), "Do <strong>go</strong>"],
  "words with a Word review note and no mark in the plain text": ["Do go\n\nAsk Ann first", word(labelled), "Do <strong>go</strong>"],
  "words with a Word review note whose mark has a space": ["Do go[A S1]\n\nAsk Ann first", word(labelled.replaceAll("[AS1]", "[A S1]")), "Do <strong>go</strong>"],
  "words whose plain text is a picture's file name": ["image.png", 'Buy <b>rope</b> <img src="https://example.com/a.png">', "Buy <strong>rope</strong>"],
  "one word whose plain text is a picture's file name": ["image.png", '<b>Rope</b><img src="https://example.com/a.png">', "<strong>Rope</strong>"],
  "words whose plain text is a film's file name": ["clip.mp4", "Buy <b>rope</b>", "Buy <strong>rope</strong>"],
  "words whose plain text is the sign for an object": ["\uFFFC", "Buy <b>rope</b>", "Buy <strong>rope</strong>"],
  "words with a Word review note whose link is an address": ["Do go[AS1]\n\n[AS1]See https://example.com/boats", word(noted(copied("Boats", BOATS))), "Do <strong>go</strong>"],
  "words with a Word review note whose link is an address, without marks": ["Do go\n\nSee https://example.com/boats", word(noted(copied("Boats", BOATS))), "Do <strong>go</strong>"],
  "words with a Word review note whose link is a title and an address": ["Do go\n\nSee Boats (https://example.com/boats) now", word(noted(`${copied("Boats", BOATS)} now`)), "Do <strong>go</strong>"],
  "words with a Word review note whose link is a title": ["Do go\n\nSee Boats", word(noted(copied("Boats", BOATS))), "Do <strong>go</strong>"],
  "words with a Word review note that holds a link twice": ["Do go\n\nSee https://example.com/boats https://example.com/boats", word(noted(`${copied("Boats", BOATS)} ${copied(BOATS, BOATS)}`)), "Do <strong>go</strong>"],
  "a link and a Word review note with the same link": [`Do go ${BOATS}[AS1]\n\n[AS1]See ${BOATS}`, word(noted(copied("Boats", BOATS)).replace("<b>go</b>", `<b>go</b> ${copied("there", BOATS)}`)), `Do <strong>go</strong> ${link("there", BOATS)}`],
  "words with a Word review note of two paragraphs": ["Do go\n\nAsk Ann first\nThen Bob", word(labelled.replace("first</p>", "first</p><p class=MsoCommentText>Then Bob</p>")), "Do <strong>go</strong>"]
};

const lost = {
  "a word beside an address in brackets that ends in a bracket": [`Not Alien (${ALIEN})`, copied("Alien", ALIEN), `Not Alien (${link(ALIEN, ALIEN)})`],
  "a word beside a link": [`Do not read ${TIDES}`, `Do <b>read</b> ${copied("the tides")}`, `Do not read ${link(TIDES)}`],
  "another address": [BOATS, copied("Tides"), link(BOATS, BOATS)],
  "a repeated address": [`${TIDES}\n${TIDES}\nGo`, `<p>${copied("Tides")}</p><p>Go</p>`, link(TIDES), link(TIDES), "Go"],
  "a repeated address that is its own title": [`${TIDES}\n${TIDES}\nGo`, `<p>${copied(TIDES)}</p><p>Go</p>`, link(TIDES), link(TIDES), "Go"],
  "a word that a link's title holds on another line": [`${TIDES}\ndo not`, `<p>${copied("do not")}</p><p><b>do</b></p>`, link(TIDES), "do not"],
  "the place of a link in a sentence": [`Go ${TIDES} now`, `Go <b>now</b> ${copied("Tides")}`, `Go ${link(TIDES)} now`],
  "the address of a link with no words": [`Read ${TIDES}`, `<b>Read</b> ${copied("")}`, `Read ${link(TIDES)}`],
  "the address of a blank link": [`Read ${TIDES}`, `<b>Read</b>${copied(" ")}`, `Read ${link(TIDES)}`],
  "a word beside a Word review note": ["Do not go[AS1]", word(reviewed), "Do not go[AS1]"],
  "a word beside a labelled Word review note": ["Do not go[AS1]\n\nAsk Ann first", word(labelled), "Do not go[AS1]", "Ask Ann first"],
  "a word in a Word review note": ["Do go[AS1]\n\nDo not ask Ann first", word(labelled), "Do go[AS1]", "Do not ask Ann first"],
  "a word before the mark that the Word review note also has": ["Do go first[AS1]", word(labelled), "Do go first[AS1]"],
  "a word that the Word review note also has": ["Do go first", word(labelled), "Do go first"],
  "a word after a space that the Word review note also has": ["Do go first", word(labelled.replace("</b><span", "</b> <span")), "Do go first"],
  "a word before the mark and the whole Word review note": ["Do go first[AS1]\n\n[AS1]Ask Ann first", word(labelled), "Do go first[AS1]", "[AS1]Ask Ann first"],
  "a line that is one word of the Word review note": ["Do go\nAnn", word(labelled), "Do go", "Ann"],
  "a line that is the end of the Word review note": ["Do go\n\nAnn first", word(labelled), "Do go", "Ann first"],
  "a word before the mark that is the whole Word review note": ["Do go OK[AS1]", word(labelled.replace("Ask Ann first", "OK")), "Do go OK[AS1]"],
  "a word beside a Word review note whose link is an address": [`Do not go\n\nSee ${BOATS}`, word(noted(copied("Boats", BOATS))), "Do not go"],
  "an address whose link is missing beside a Word review note with a link": [`Do go <${TIDES}>[AS1]\n\n[AS1]See ${BOATS}`, word(noted(copied("Boats", BOATS))), `Do go &lt;${link(TIDES)}&gt;`],
  "an address whose link is blank beside a Word review note with a link": [`Do go <${TIDES}>[AS1]\n\n[AS1]See ${BOATS}`, word(noted(copied("Boats", BOATS)).replace("<b>go</b>", `<b>go</b> ${copied(" ")}`)), `Do go &lt;${link(TIDES)}&gt;`],
  "an initial beside a Word review note with a link": [`J. Smith\n\nSee ${BOATS}`, word(noted(copied("Boats", BOATS)).replace("Do <b>go</b>", `<ul><li>${copied("Smith")}</li></ul>`)), "J. Smith"],
  "a particle in a script without spaces": ["今日は行く", "<b>今日</b> 行く", "今日は行く"],
  "a word that became two": ["Stop", "<b>Go now</b>", "Stop"],
  "a letter": ["x", "Buy <b>rope</b>", "x"],
  "an emoji that the HTML spells out": ["👍", "<span>thumbs up</span>", "👍"],
  "an email address that ends like a film": ["mailto:editor@studio.mov", copied("Contact us"), link("mailto:editor@studio.mov", "mailto:editor@studio.mov")],
  "an email address without its scheme": ["editor@studio.mov", copied("Contact us"), "editor@studio.mov"],
  "a site that ends like a film": ["www.studio.mov", copied("Contact us"), link("www.studio.mov", "https://www.studio.mov")],
  "a file name that the HTML links to": ["boat.png", '<a href="/boat.png">Download</a>', "boat.png"],
  "a film's file name that the HTML links to": ["Café.mp4", '<a href="https://example.com/Caf%C3%A9.mp4?dl=1">Download</a>', "Café.mp4"],
  "a file name whose words the HTML also has": ["boat.png", "The <b>boat</b>", "boat.png"],
  "a line with another address than the Word review note's": [`Do go\n\nSee ${TIDES}`, word(noted(copied("Boats", BOATS))), "Do go", `See ${link(TIDES)}`],
  "a word in a Word review note whose link is an address": [`Do go\n\nNever see ${BOATS}`, word(noted(copied("Boats", BOATS))), "Do go", `Never see ${link(BOATS, BOATS)}`],
  "a changed word": ["Stop", "<b>Go</b>", "Stop"],
  "a changed word in a sentence": ["Stop the boat", "Move <b>the</b> boat", "Stop the boat"],
  "words run together": ["OneTwoThree", "<b>One</b> Two", "OneTwoThree"],
  "an address whose link was dropped": [TIDES, '<a href="/tides">Tide <b>tables</b> today</a>', link(TIDES)],
  "a word that is the whole Word review note": ["Do go now", word(labelled.replace("Ask Ann first", "now")), "Do go now"]
};

const headings = {
  "a link whose plain text is its address": [TIDES, copied("Tides"), "Tides"],
  "an address bar's link and page title": [TIDES, `<meta charset='utf-8'>${copied("Tides | Harbour")}`, "Tides | Harbour"],
  "a link in a sentence": [`Read ${TIDES} now`, `Read ${copied("Tides")} <b>now</b>`, "Read Tides now"],
  "a link with a word that only the plain text holds": [`Not ${TIDES}`, copied("Tides"), `Not ${TIDES}`],
  "a link with no title": [TIDES, copied(""), TIDES],
  "a link around a picture": [TIDES, copied('<img src="https://example.com/image.png">'), TIDES],
  "a link around a picture and its title": [TIDES, copied('<img src="https://example.com/image.png">Tides'), "Tides"],
  "a link to a video": [FILM, copied("Boat film", FILM), "Boat film"],
  "a number in front of a link from a list": [`1. ${TIDES}`, `<ul><li>${copied("Tides")}</li></ul>`, `1. ${TIDES}`],
  "an address with no HTML": [TIDES, "", TIDES],
  "words with formatting": ["Do go", "Do <b>go</b>", "Do go"]
};

// why: Write may paste these as Markdown or as formatting, but it must never lose a word of them
const markdown = {
  "a quote": ["> Do **not** go", "<blockquote><p>Do <strong>not</strong> go</p></blockquote>"],
  "code in a line": ["Do `not` go", "<p>Do <code>not</code> <b>go</b></p>"],
  "a deletion": ["Do ~~not~~ go", "<p>Do <del>not</del> <b>go</b></p>"],
  "a table": ["| Do | not |\n|---|---|\n| go | there |", "<table><tr><th>Do</th><th>not</th></tr><tr><td>go</td><td>there</td></tr></table>"],
  "a fence": ["```\nDo not\n```\ngo", "<pre><code>Do not</code></pre><p><b>go</b></p>"],
  "a task list": ["- [x] Do not\n- [ ] go", "<ul><li><input type=checkbox checked> Do <b>not</b></li><li><input type=checkbox> go</li></ul>"],
  "a picture": [`Do not\n\n![image.png](https://example.com/image.png)\n\ngo`, `<p>Do <b>not</b></p><img src="https://example.com/image.png"><p>go</p>`]
};

for (const mode of ["native", "shared"]) {
  const beats = () => currentDocument().rows.map(row => row.audioText);
  const synced = () => { if (mode === "shared") assert.deepEqual(window.__sharedTest.read().peer, window.__sharedTest.read().app); };

  async function paste(t, plain, html, at = { kind: "beat", rowId: "r1", offset: 0 }, head = at) {
    captureNotices(t);
    await openEditor(t, mode, { schema: 5, title: "Paste", rows: [
      { id: "r1", audioText: "", visualText: "" }, { id: "r2", audioText: "Next", visualText: "", paragraphStart: true }
    ], sections: at.kind === "heading" ? [{ id: "s1", name: "Dock", firstSceneId: "r1" }] : [] });
    writerControls().openWriter();
    t.after(() => writerControls().closeWriter());
    await settle();
    select(at, head);
    const store = new Map([["text/plain", plain], ["text/html", html]].filter(([, value]) => value));
    const event = new window.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: {
      files: [], items: [], types: [...store.keys()], getData: key => store.get(key) ?? "", setData() {}
    } });
    document.getElementById("writer-doc").dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
    await settle();
    await settle();
  }

  async function history(redo) {
    document.getElementById("writer-doc").dispatchEvent(new window.KeyboardEvent("keydown", {
      bubbles: true, cancelable: true, key: "z", ctrlKey: true, shiftKey: redo
    }));
    await settle();
  }

  for (const [name, [plain, html, ...expected]] of Object.entries(kept)) {
    test(`${mode} Writer: ${name} keeps its title or formatting, in one undo step`, async t => {
      await paste(t, plain, html);
      assert.deepEqual(beats(), [...expected, "Next"]);
      assert.equal(rowSlots(currentDocument().rows[0]).length, 0);
      synced();
      await history(false);
      assert.deepEqual(beats(), ["", "Next"]);
      synced();
      await history(true);
      assert.deepEqual(beats(), [...expected, "Next"]);
      synced();
    });
  }

  for (const [name, [plain, html, ...expected]] of Object.entries(lost)) {
    test(`${mode} Writer: ${name} that only the plain text holds is kept`, async t => {
      await paste(t, plain, html);
      assert.deepEqual(beats(), [...expected, "Next"]);
      synced();
    });
  }

  for (const [name, [plain, html, expected]] of Object.entries(headings)) {
    test(`${mode} Writer: ${name} goes into a scene heading as plain words, in one undo step`, async t => {
      const at = offset => ({ kind: "heading", sceneId: "s1", offset }), name = () => currentDocument().sections[0].name;
      await paste(t, plain, html, at(1), at(3));
      assert.equal(name(), `D${expected}k`);
      assert.deepEqual(beats(), ["", "Next"]);
      synced();
      await history(false);
      assert.equal(name(), "Dock");
      synced();
    });
  }

  for (const [name, [plain, html]] of Object.entries(markdown)) {
    test(`${mode} Writer: no word of ${name} in Markdown is lost`, async t => {
      await paste(t, plain, html);
      const holder = document.createElement("div");
      holder.innerHTML = beats().slice(0, -1).join("\n").replaceAll("<br>", "\n");
      assert.match(holder.textContent, /Do\W+not\W+(?:x\W+|image\W+png\W+|https\W+example\W+com\W+image\W+png\W+)*go/);
      synced();
    });
  }
}
